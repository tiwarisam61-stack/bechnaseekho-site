import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { firebaseIdentity } from "./firebase-identity.server";
import { hostedCrmStagingEnabled } from "./crm-hosted-staging.server";

const project = "careersync-crm-staging";
const roles = ["leader", "recruiter", "marketing"];
const failure = (status: number, error: string) => ({ status, body: { error } });

export async function createStagingEmployee(actorUid: string, input: Record<string, unknown>) {
  const key = process.env.FIREBASE_ACCOUNT_LOOKUP_API_KEY;
  const sender = process.env.FIREBASE_MESSAGING_SENDER_ID ?? process.env.VITE_FIREBASE_MESSAGING_SENDER_ID;
  if (!key || !sender || process.env.FIREBASE_PROJECT_ID !== project)
    return failure(404, "Employee creation is unavailable.");

  const name = typeof input.name === "string" ? input.name.trim() : "";
  const email = typeof input.email === "string" ? input.email.trim().toLowerCase() : "";
  const team = typeof input.team === "string" ? input.team : "";
  const role = typeof input.role === "string" ? input.role : "";
  const password = typeof input.password === "string" ? input.password : "";
  if (!name || name.length > 120 || email.length > 254 || !/^[a-z0-9._+-]+@example\.invalid$/.test(email) ||
      !roles.includes(role) || password.length < 12 || password.length > 128)
    return failure(400, "Enter a name, synthetic @example.invalid email, designation, and a password of at least 12 characters.");
  const hosted = hostedCrmStagingEnabled();
  const designation = input.designation === "manager" && hosted && role === "leader" ? "manager" : role;

  const options = await supabaseAdmin.rpc("careersync_crm", {
    actor_uid: actorUid, operation: "access_employee_options", input: { role },
  });
  if (options.error?.code === "42501") return failure(403, "Only the staging founder can create employees.");
  if (options.error || !Array.isArray(options.data)) return failure(503, "Employee creation is unavailable.");
  if (hosted && role === "recruiter" && !options.data.length)
    return failure(409, "The hosted pilot recruiter slot is already in use.");
  if (!options.data.includes(team)) return failure(400, "Select an available process.");

  const firebase = new URL("https://identitytoolkit.googleapis.com/v1/");
  function endpoint(path: string) {
    const url = new URL("./" + path, firebase);
    url.searchParams.set("key", key!);
    return url;
  }
  async function firebasePost(path: string, data: object) {
    return fetch(endpoint(path), {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data), signal: AbortSignal.timeout(10000),
    });
  }
  const projectResponse = await fetch(endpoint("projects"), { signal: AbortSignal.timeout(10000) });
  if (!projectResponse.ok) return failure(503, "The staging Firebase project could not be verified.");
  const config = await projectResponse.json();
  if (config.projectId !== sender || !config.authorizedDomains?.includes(project + ".firebaseapp.com"))
    return failure(503, "The staging Firebase project could not be verified.");

  const local = await supabaseAdmin.auth.admin.createUser({ email, user_metadata: { full_name: name } });
  if (local.error || !local.data.user) {
    if (local.error?.code === "email_exists" || local.error?.code === "user_already_exists")
      return failure(409, "An account already exists for this email. Review Access Management or Access Requests.");
    return failure(503, "The local employee profile could not be created.");
  }
  const profileId = local.data.user.id;
  let token: string | undefined;
  let applying = false;
  async function rollback() {
    if (token) {
      const removed = await firebasePost("accounts:delete", { idToken: token });
      if (!removed.ok) throw new Error("Firebase cleanup failed");
    }
    const removed = await supabaseAdmin.auth.admin.deleteUser(profileId);
    if (removed.error) throw new Error("Local profile cleanup failed");
  }
  try {
    const signup = await firebasePost("accounts:signUp", { email, password, returnSecureToken: true });
    const created = await signup.json();
    if (!signup.ok) {
      await rollback();
      const reason = created.error?.message;
      return reason === "EMAIL_EXISTS"
        ? failure(409, "This email already exists in staging Firebase. Review the existing account.")
        : failure(400, "Firebase could not create the account. Check the password requirements.");
    }
    if (typeof created.idToken !== "string") throw new Error("Signup returned no ID token");
    token = created.idToken;
    const identity = await firebaseIdentity(new Request("http://127.0.0.1", {
      headers: { Authorization: "Bearer " + token },
    }), true);
    if (identity.uid !== created.localId || created.email !== email)
      throw new Error("Created account did not match the request");
    applying = true;
    const applied = await supabaseAdmin.rpc("careersync_crm", {
      actor_uid: actorUid, operation: "access_provision_apply",
      input: { id: profileId, uid: identity.uid, email, name, team, role, designation },
    });
    if (!applied.error) return { status: 201, body: applied.data };
    throw new Error("Role binding failed");
  } catch {
    try {
      if (!token) return failure(503, "Account creation could not be confirmed. Check staging Firebase and the local profile before retrying.");
      if (applying) {
        const status = await supabaseAdmin.rpc("careersync_crm", { actor_uid: actorUid, operation: "access_requests", input: {} });
        if (status.error || !Array.isArray(status.data))
          return failure(503, "The result could not be confirmed. Check Access Management before retrying.");
        if (status.data.some((row) => row && typeof row === "object" && !Array.isArray(row) &&
            row.profile_id === profileId && row.decision === "approved"))
          return { status: 201, body: { email, name, team, role } };
      }
      await rollback();
      return failure(503, "The employee account was not activated. Please try again.");
    } catch {
      return failure(503, "Account creation needs reconciliation. Check staging Firebase and the local profile before retrying.");
    }
  }
}
