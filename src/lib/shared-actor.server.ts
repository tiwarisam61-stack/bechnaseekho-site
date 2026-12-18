import { firebaseIdentity, IdentityError } from "@/lib/firebase-identity.server";
import { supabaseAdmin } from "@/integrations/supabase/client.server";

export async function sharedActor(request: Request, ...allowed: string[]) {
  const identity = await firebaseIdentity(
    request,
    Boolean(process.env.FIREBASE_ACCOUNT_LOOKUP_API_KEY?.trim()),
  );
  const { data, error } = await supabaseAdmin.rpc("careersync_actor", {
    firebase_uid: identity.uid,
  });
  if (error) throw new IdentityError(503);
  const record = data?.[0];
  const role = record?.actor_role ?? "candidate";
  if (allowed.length && !allowed.includes(role)) throw new IdentityError(403);
  if ((role === "company" || role === "admin") && !identity.email) throw new IdentityError(403);
  return { ...identity, role, profileId: record?.profile_id ?? null };
}
