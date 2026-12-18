import assert from "node:assert/strict";
import test from "node:test";
import { hostedCrmStagingEnabled } from "../src/lib/crm-hosted-staging.server.ts";

test("hosted calling pilot requires its explicit gate, Firebase staging and matching Supabase reference", () => {
  const ref = "abcdefghijklmnopqrst";
  const env = {
    CRM_HOSTED_STAGING: "true",
    CRM_HOSTED_STAGING_SUPABASE_REF: ref,
    FIREBASE_PROJECT_ID: "careersync-crm-staging",
    FIREBASE_ACCOUNT_LOOKUP_API_KEY: "synthetic",
    CRM_FIREBASE_CHECK_ACCOUNT: "true",
    SUPABASE_URL: `https://${ref}.supabase.co`,
  };
  assert.equal(hostedCrmStagingEnabled(env), true);
  for (const overrides of [
    { CRM_HOSTED_STAGING: "false" },
    { FIREBASE_PROJECT_ID: "production" },
    { CRM_FIREBASE_CHECK_ACCOUNT: "false" },
    { SUPABASE_URL: "https://differentproject.supabase.co" },
    { SUPABASE_URL: "http://127.0.0.1:54321" },
    { SUPABASE_URL: `https://${ref}.supabase.co.example.invalid` },
  ]) assert.equal(hostedCrmStagingEnabled({ ...env, ...overrides }), false);
});
