import { test } from "node:test";
import assert from "node:assert/strict";
import { stagingEnvironment } from "../scripts/crm-integration/staging-local.mjs";

const fixture = {
  FIREBASE_PROJECT_ID: "crm-fixture-test",
  FIREBASE_ACCOUNT_LOOKUP_API_KEY: "fixture-browser",
  VITE_FIREBASE_API_KEY: "fixture-browser",
  VITE_FIREBASE_AUTH_DOMAIN: "crm-fixture-test.firebaseapp.com",
  VITE_FIREBASE_STORAGE_BUCKET: "crm-fixture-test.firebasestorage.app",
  VITE_FIREBASE_MESSAGING_SENDER_ID: "fixture-sender",
  VITE_FIREBASE_APP_ID: "fixture-app",
  SUPABASE_URL: "http://127.0.0.1:54321",
  SUPABASE_PUBLISHABLE_KEY: "fixture-publishable",
  SUPABASE_SERVICE_ROLE_KEY: "fixture-server",
};

test("local staging rejects cloud Supabase and mismatched Firebase projects and drops inherited integration settings", () => {
  for (const url of [
    "https://fixture.supabase.co",
    "http://127.0.0.1:54321@fixture.invalid",
    "http://127.0.0.1:54321/rest",
    "http://localhost:54321",
  ]) {
    assert.throws(() => stagingEnvironment({ ...fixture, SUPABASE_URL: url }), /127\.0\.0\.1/);
  }
  assert.throws(
    () => stagingEnvironment({ ...fixture, FIREBASE_PROJECT_ID: "bechnaseekho" }),
    /isolated Firebase/,
  );
  assert.throws(
    () => stagingEnvironment({ ...fixture, VITE_FIREBASE_AUTH_DOMAIN: "wrong.firebaseapp.com" }),
    /auth domain/,
  );
  const result = stagingEnvironment(
    { ...fixture, GOOGLE_SHEET_ID: "fixture-external" },
    {
      Path: "fixture-path",
      CRM_PILOT_ENABLED: "true",
      VITE_SUPABASE_URL: "https://fixture.supabase.co",
      NODE_OPTIONS: "--require=fixture",
    },
  );
  assert.equal(result.Path, "fixture-path");
  assert.equal(result.VITE_SUPABASE_URL, fixture.SUPABASE_URL);
  assert.equal(result.CRM_FIREBASE_CHECK_ACCOUNT, "true");
  for (const blocked of [
    "GOOGLE_SHEET_ID",
    "CRM_PILOT_ENABLED",
    "NODE_OPTIONS",
    "VITE_SUPABASE_SERVICE_ROLE_KEY",
  ])
    assert.equal(result[blocked], undefined);
});
