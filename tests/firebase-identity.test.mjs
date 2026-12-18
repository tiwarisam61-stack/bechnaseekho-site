import { generateKeyPairSync, sign } from "node:crypto";
import assert from "node:assert/strict";
import { test } from "node:test";
import { firebaseIdentity } from "../src/lib/firebase-identity.server.ts";

test("Firebase identity is accepted only from the configured project with a valid, current signature", async (t) => {
  const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const otherKeys = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const project = "synthetic-careersync";
  process.env.FIREBASE_PROJECT_ID = project;
  t.after(() => delete process.env.FIREBASE_PROJECT_ID);
  let currentAccount;
  process.env.FIREBASE_ACCOUNT_LOOKUP_API_KEY = "synthetic-key";
  t.after(() => delete process.env.FIREBASE_ACCOUNT_LOOKUP_API_KEY);
  t.mock.method(globalThis, "fetch", async (input) =>
    String(input).includes("identitytoolkit.googleapis.com")
      ? Response.json({ users: [currentAccount] })
      : Response.json(
          { sample: keys.publicKey.export({ format: "pem", type: "spki" }) },
          { headers: { "cache-control": "public, max-age=60" } },
        ),
  );
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    aud: project,
    iss: "https://securetoken.google.com/" + project,
    sub: "synthetic-candidate",
    iat: now - 1,
    auth_time: now - 1,
    exp: now + 60,
    email: "CANDIDATE@example.invalid",
    email_verified: true,
    role: "admin",
  };
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  function request(overrides = {}, signingKey = keys.privateKey) {
    const body =
      encode({ alg: "RS256", kid: "sample" }) + "." + encode({ ...payload, ...overrides });
    const jwt =
      body + "." + sign("RSA-SHA256", Buffer.from(body), signingKey).toString("base64url");
    return new Request("http://localhost", { headers: { Authorization: "Bearer " + jwt } });
  }

  currentAccount = { localId: payload.sub, validSince: String(now - 1) };
  assert.equal((await firebaseIdentity(request(), true)).uid, payload.sub);
  currentAccount.validSince = String(now);
  await assert.rejects(() => firebaseIdentity(request(), true), { status: 401 });
  currentAccount = { localId: payload.sub, validSince: String(now - 1), disabled: true };
  await assert.rejects(() => firebaseIdentity(request(), true), { status: 403 });
  currentAccount = { localId: "wrong-user", validSince: String(now - 1) };
  await assert.rejects(() => firebaseIdentity(request(), true), { status: 403 });
  currentAccount = { localId: payload.sub };
  await assert.rejects(() => firebaseIdentity(request(), true), { status: 503 });
  assert.deepEqual(await firebaseIdentity(request()), {
    uid: "synthetic-candidate",
    email: "candidate@example.invalid",
  });
  assert.equal((await firebaseIdentity(request({ email_verified: false }))).email, null);
  assert.equal((await firebaseIdentity(request({ iat: now + 2, auth_time: now + 2 }))).uid, payload.sub);
  await assert.rejects(() => firebaseIdentity(request({ aud: "wrong-project" })), { status: 401 });
  await assert.rejects(() => firebaseIdentity(request({ exp: now })), { status: 401 });
  await assert.rejects(() => firebaseIdentity(request({ auth_time: now + 60 })), { status: 401 });
  await assert.rejects(() => firebaseIdentity(request({}, otherKeys.privateKey)), { status: 401 });
  await assert.rejects(() => firebaseIdentity(new Request("http://localhost")), { status: 401 });
});
