import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { checkReferral, submitReferral } from "../src/lib/crm-referral.server.ts";

const env = {
  CRM_HOSTED_STAGING: "true", FIREBASE_PROJECT_ID: "careersync-crm-staging", CRM_FIREBASE_CHECK_ACCOUNT: "true",
  CRM_HOSTED_STAGING_SUPABASE_REF: "abcdefghijklmnopqrst", SUPABASE_URL: "https://abcdefghijklmnopqrst.supabase.co", FIREBASE_ACCOUNT_LOOKUP_API_KEY: "synthetic",
};

test("the public referral form passes on only its own fields, and only from its own page", async (t) => {
  const previous = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  t.after(() => { for (const [key, value] of Object.entries(previous)) if (value === undefined) delete process.env[key]; else process.env[key] = value; });
  Object.assign(process.env, env);
  const code = "0123456789abcdef", calls = [];
  let reply = { data: { state: "ok" }, error: null };
  const rpc = async (action, input) => { calls.push([action, input]); return reply; };
  const post = async (body, headers = {}) => {
    const response = await submitReferral(new Request("https://crm.example.test/api/public/refer", { method: "POST",
      headers: { "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) }), rpc);
    return [response.status, (await response.json()).state];
  };
  const form = { code, name: "  Synthetic   Friend ", phone: "9000000001", city: "Pune", preferred_role: "Telesales", experience: "Fresher", agreed: true, leave_empty: "", contact_status: "Interested" };

  assert.deepEqual(await post(form), [200, "ok"]);
  assert.deepEqual(calls.pop(), ["submit", { code, name: "Synthetic Friend", phone: "9000000001", city: "Pune", preferred_role: "Telesales", experience: "Fresher" }]);
  // None of these reach the database.
  assert.deepEqual(await post(form, { "Sec-Fetch-Site": "cross-site" }), [403, "error"]);
  assert.deepEqual(await post(form, { "Content-Type": "text/plain" }), [403, "error"]);
  assert.deepEqual(await post({ ...form, agreed: "on" }), [200, "invalid"]);
  assert.deepEqual(await post({ ...form, leave_empty: "https://spam.example" }), [200, "ok"]);
  assert.deepEqual(await post({ ...form, code: "x" }), [200, "closed"]);
  assert.deepEqual(await post("null"), [200, "closed"]);
  assert.deepEqual(await post("{"), [400, "invalid"]);
  assert.deepEqual(await post({ ...form, city: "x".repeat(5000) }), [413, "invalid"]);
  assert.equal(calls.length, 0);

  // A database problem is not shown to the visitor.
  reply = { data: null, error: { message: "private detail" } };
  assert.deepEqual(await post(form), [502, "error"]);
  reply = { data: { state: "open" }, error: null };
  const check = async (value) => (await (await checkReferral(new Request("https://crm.example.test/api/public/refer?code=" + value), rpc)).json()).state;
  assert.deepEqual([await check(code), await check("../x")], ["open", "closed"]);
  process.env.CRM_HOSTED_STAGING = "false";
  assert.deepEqual(await post(form), [404, "closed"]);
});

test("the hosted CRM's address filter lets visitors reach only the referral form", () => {
  const source = (path) => readFileSync(new URL("../src/" + path, import.meta.url), "utf8");
  const path = source("routes/api/public/refer.ts").match(/createFileRoute\("([^"]+)"\)/)[1];
  assert.ok(source("server.ts").includes(`url.pathname !== "${path}"`));
  const pattern = new RegExp(source("server.ts").match(/!\/(\^\\\/refer.*?\$)\/\.test/)[1]);
  assert.deepEqual(["/refer/0123456789abcdef", "/refer", "/refer/x", "/refer/0123456789abcdef/y"].map((value) => pattern.test(value)), [true, false, false, false]);
});
