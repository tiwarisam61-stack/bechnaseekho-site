import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { sendStagingDialerWake } from "../src/lib/crm-dialer-push.server.ts";

test("FCM uses staging-only authorization, short TTL, and a generic wake notification", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "crm-fcm-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const path = join(folder, "sender.json");
  const project = "careersync-crm-staging";
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  await writeFile(path, JSON.stringify({
    type: "service_account",
    project_id: project,
    client_email: `dialer-test@${project}.iam.gserviceaccount.com`,
    private_key: privateKey.export({ type: "pkcs8", format: "pem" }),
  }));
  const keys = ["CRM_STAGING_LOCAL", "FIREBASE_PROJECT_ID", "CRM_DIALER_FCM_CREDENTIALS_FILE"];
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  t.after(() => {
    for (const key of keys) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  });
  process.env.CRM_STAGING_LOCAL = "true";
  process.env.FIREBASE_PROJECT_ID = "wrong-project";
  process.env.CRM_DIALER_FCM_CREDENTIALS_FILE = path;
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    requests.push({ url, options });
    return Response.json(url.includes("oauth2") ? { access_token: "synthetic-oauth", expires_in: 3600 } : {});
  });
  const deadline = new Date(Date.now() + 25_000).toISOString();
  assert.equal(await sendStagingDialerWake("synthetic-registration", deadline), "unavailable");
  assert.equal(requests.length, 0);
  process.env.FIREBASE_PROJECT_ID = project;
  assert.equal(await sendStagingDialerWake("synthetic-registration", deadline), "sent");
  const [oauth, send] = requests;
  assert.equal(oauth.url, "https://oauth2.googleapis.com/token");
  const claims = JSON.parse(Buffer.from(oauth.options.body.get("assertion").split(".")[1], "base64url"));
  assert.equal(claims.scope, "https://www.googleapis.com/auth/firebase.messaging");
  assert.equal(send.url, `https://fcm.googleapis.com/v1/projects/${project}/messages:send`);
  const { message } = JSON.parse(send.options.body);
  assert.deepEqual(Object.keys(message).sort(), ["android", "notification", "token"]);
  assert.equal(message.android.restricted_package_name, "com.careersync.dialer.staging");
  assert.ok(parseInt(message.android.ttl, 10) > 0 && parseInt(message.android.ttl, 10) <= 25);
  assert.equal(await sendStagingDialerWake("synthetic-registration", new Date(0).toISOString()), "unavailable");
  assert.equal(requests.length, 2);
});
