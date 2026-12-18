import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import test from "node:test";
import { lookupUnlinkedPortalAccount } from "../src/lib/crm-portal-firebase-lookup.server.ts";

test("portal lookup checks both contacts in staging and keeps failures distinct from no match", async (t) => {
  const project = "careersync-crm-staging";
  const ref = "abcdefghijklmnopqrst";
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const credential = {
    type: "service_account", project_id: project,
    client_email: "careersync-portal-lookup@" + project + ".iam.gserviceaccount.com",
    private_key: privateKey.export({ type: "pkcs8", format: "pem" }),
  };
  const env = {
    CRM_HOSTED_STAGING: "true", CRM_FIREBASE_CHECK_ACCOUNT: "true",
    FIREBASE_PROJECT_ID: project, FIREBASE_ACCOUNT_LOOKUP_API_KEY: "synthetic",
    CRM_HOSTED_STAGING_SUPABASE_REF: ref, SUPABASE_URL: "https://" + ref + ".supabase.co",
    CRM_PORTAL_FIREBASE_LOOKUP_CREDENTIALS_B64: Buffer.from(JSON.stringify(credential)).toString("base64"),
  };
  for (const [key, value] of Object.entries(env)) {
    const previous = process.env[key];
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
    process.env[key] = value;
  }
  const contacts = { emails: ["candidate@example.invalid"], phones: ["+919000000001"] };
  let users;
  let fail = false;
  let requests = 0;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    requests++;
    if (url === "https://oauth2.googleapis.com/token") {
      return Response.json({ access_token: "synthetic", expires_in: 3600 });
    }
    assert.equal(url, "https://identitytoolkit.googleapis.com/v1/accounts:lookup");
    assert.deepEqual(JSON.parse(options.body), { targetProjectId: project, email: contacts.emails, phoneNumber: contacts.phones });
    if (fail) return new Response(null, { status: 403 });
    return Response.json({ kind: "identitytoolkit#GetAccountInfoResponse", users });
  });
  process.env.FIREBASE_PROJECT_ID = "other-project";
  assert.equal(await lookupUnlinkedPortalAccount(contacts), "Lookup Unavailable");
  assert.equal(requests, 0);
  process.env.FIREBASE_PROJECT_ID = project;
  assert.equal(await lookupUnlinkedPortalAccount(contacts), "Not Registered");
  users = [{ localId: "a" }, { localId: "a" }];
  assert.equal(await lookupUnlinkedPortalAccount(contacts), "Verification Pending");
  users.push({ localId: "b" });
  assert.equal(await lookupUnlinkedPortalAccount(contacts), "Identity Conflict");
  fail = true;
  assert.equal(await lookupUnlinkedPortalAccount(contacts), "Lookup Unavailable");
});
