import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const root = resolve(process.argv[2] ?? ".");
const manifest = JSON.parse(
  await readFile(resolve(root, ".netlify/functions-internal/nitro.json"), "utf8"),
);
assert.equal(manifest.preset, "netlify");
assert.equal(manifest.serverEntry, "server/main.mjs");
assert.match(
  await readFile(resolve(root, "dist/_redirects"), "utf8"),
  /^\/\* \/\.netlify\/functions\/server 200$/m,
);
process.env.NODE_ENV = "production";
delete process.env.CRM_PILOT_ENABLED;
delete process.env.FIREBASE_ACCOUNT_LOOKUP_API_KEY;
process.env.CRM_LOCAL_ENABLED = "true";
process.env.SUPABASE_URL = "http://127.0.0.1:54321";
const { default: handler } = await import(
  pathToFileURL(resolve(root, ".netlify/functions-internal", manifest.serverEntry))
);
const origin = "http://127.0.0.1";
const page = await handler(new Request(origin + "/crm"));
assert.equal(page.status, 200);
assert.match(await page.text(), /CareerSync CRM is unavailable/);
const api = await handler(
  new Request(origin + "/api/careersync-crm", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: '{"operation":"session","input":{}}',
  }),
);
assert.equal(api.status, 404);
await api.text();
process.env.CRM_PILOT_ENABLED = "true";
const missingConfig = await handler(
  new Request(origin + "/api/careersync-crm", { method: "POST" }),
);
assert.equal(missingConfig.status, 404);
await missingConfig.text();
process.env.FIREBASE_PROJECT_ID = "synthetic-pilot";
process.env.FIREBASE_ACCOUNT_LOOKUP_API_KEY = "synthetic-key";
const configuredAnonymous = await handler(
  new Request(origin + "/api/careersync-crm", { method: "POST" }),
);
assert.equal(configuredAnonymous.status, 401);
await configuredAnonymous.text();
const signup = await handler(new Request(origin + "/signup"));
assert.equal(signup.status, 307);
assert.equal(signup.headers.get("location"), "/signup?role=candidate");
const candidateSignup = await handler(new Request(origin + "/signup?role=candidate"));
assert.equal(candidateSignup.status, 200);
await candidateSignup.text();
await signup.text();
console.log(
  "Netlify artifact smoke passed: SSR redirects, signup page, gated CRM shell and gated CRM API.",
);
