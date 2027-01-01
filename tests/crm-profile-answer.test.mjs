import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { answerProfile, checkProfile } from "../src/lib/crm-profile-answer.server.ts";
import { operation } from "../scripts/crm-integration/database.mjs";
import { createCallingFixture, migration } from "./fixtures/calling.mjs";

const env = {
  CRM_HOSTED_STAGING: "true", FIREBASE_PROJECT_ID: "careersync-crm-staging", CRM_FIREBASE_CHECK_ACCOUNT: "true",
  CRM_HOSTED_STAGING_SUPABASE_REF: "abcdefghijklmnopqrst", SUPABASE_URL: "https://abcdefghijklmnopqrst.supabase.co", FIREBASE_ACCOUNT_LOOKUP_API_KEY: "synthetic",
};

test("a candidate confirms their profile and chooses offers with one button, and only a button counts", async (t) => {
  const { db, lead, one } = await createCallingFixture();
  const previous = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  t.after(async () => {
    for (const [key, value] of Object.entries(previous)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
    await db.close();
  });
  Object.assign(process.env, env);
  // Only the parts of the WhatsApp number that this touches.
  await db.exec(`create table crm.whatsapp_consents(candidate_id uuid primary key references crm.candidates(id),state text not null,recorded_by text,recorded_at timestamptz default clock_timestamp());
    create function crm.whatsapp_choices(target uuid) returns table(key text,language text,meta_name text,label text,subject_id uuid,params text[],body text,place integer,at timestamptz)
      language sql stable as $$ select k,'en','m','l',target,array[]::text[],'b',1,now() from unnest(array['job_opening','interview_details']) k $$;
    create or replace function crm.call_number(target uuid) returns text language sql stable as $$ select null::text $$;`);
  await db.exec(await migration("20261227010500_local_website_profiles.sql"));
  await db.exec(await migration("20261227011200_local_profile_confirmation.sql"));

  const person = await lead("Synthetic Person", { recruiter: "recruiter" }), other = await lead("Another Person", { recruiter: "recruiter2" });
  const view = (id = person, uid = "recruiter") => operation(db, uid, "phase2_website_profile", { id });
  const create = async (id, uid) => {
    await one("select public.careersync_website_profile('start',$1::jsonb) x", [JSON.stringify({ actor_uid: uid, id, email: id + "@example.test", consent: true })]);
    return one("select public.careersync_website_profile('finish',$1::jsonb) x", [JSON.stringify({ id, state: "created", password_email: true })]);
  };
  assert.equal("confirm_code" in await view(), false);
  await create(person, "recruiter");
  await create(other, "recruiter2");
  const made = await view(), code = made.confirm_code;
  assert.match(code, /^[0-9a-f]{32}$/);
  assert.equal(made.answer, null);
  assert.notEqual((await view(other, "recruiter2")).confirm_code, code);
  await assert.rejects(view(other), { code: "42501" });

  const rpc = async (action, input) => {
    try { return { data: await one("select public.careersync_profile_answer($1,$2::jsonb) x", [action, JSON.stringify(input)]), error: null }; }
    catch (error) { return { data: null, error }; }
  };
  const check = async (value = code) => (await checkProfile(new Request("https://crm.example.test/api/public/confirm?code=" + value), rpc)).json();
  const press = async (button, extra = {}, headers = {}) => {
    const response = await answerProfile(new Request("https://crm.example.test/api/public/confirm", { method: "POST",
      headers: { "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin", ...headers }, body: JSON.stringify({ code, button, ...extra }) }), rpc);
    return response.json();
  };
  const saved = () => one("select count(*)::int x from crm.profile_answers");
  const offers = () => one("select array_agg(key order by key) x from crm.whatsapp_choices($1)", [person]);

  // Opening the link, as WhatsApp does for its preview, records nothing and shows little.
  const shown = await check();
  assert.deepEqual([shown.state, shown.name, shown.answer], ["open", "Synthetic", null]);
  assert.equal(shown.email, person.slice(0, 2) + "•••@example.test");
  assert.equal((await check("0".repeat(32))).state, "closed");
  assert.equal((await check("../x")).state, "closed");
  assert.equal((await press("all", {}, { "Sec-Fetch-Site": "cross-site" })).state, "error");
  assert.equal((await press("toString")).state, "invalid");
  assert.equal((await press("all", { code: "x" })).state, "closed");
  assert.equal(await saved(), 0);
  assert.deepEqual(await offers(), ["interview_details", "job_opening"]);

  // "Profile only" cannot carry offers, and then job offers are not available to the recruiter.
  assert.equal((await press("only", { email_offers: true, whatsapp_offers: true })).state, "open");
  assert.deepEqual({ ...(await view()).answer, at: 0 }, { answer: "confirmed", email_offers: false, whatsapp_offers: false, at: 0 });
  assert.deepEqual(await offers(), ["interview_details"]);
  assert.equal(await one("select count(*)::int x from crm.whatsapp_consents"), 0);

  // The same link changes the choices. The candidate's own words replace the recruiter's note of consent.
  await db.query("insert into crm.whatsapp_consents values($1,'agreed','recruiter')", [person]);
  await press("all");
  assert.deepEqual(await one("select jsonb_build_array(state,recorded_by) x from crm.whatsapp_consents"), ["agreed", null]);
  assert.deepEqual(await offers(), ["interview_details", "job_opening"]);
  const mixed = await press("save", { email_offers: true, whatsapp_offers: "yes" });
  assert.deepEqual([mixed.email_offers, mixed.whatsapp_offers], [true, false]);
  assert.equal(await one("select wording x from crm.profile_answers order by id desc limit 1"), "Save my choices: job offers by email, job offers by WhatsApp");

  // STOP from their own WhatsApp stays.
  await db.query("update crm.whatsapp_consents set state='stopped'");
  assert.equal((await press("all")).whatsapp_stopped, true);
  assert.equal(await one("select state x from crm.whatsapp_consents"), "stopped");

  await press("denied", { email_offers: true });
  const denied = (await view()).answer;
  assert.deepEqual([denied.answer, denied.email_offers, denied.whatsapp_offers], ["denied", false, false]);
  assert.equal(await saved(), 5, "every answer is kept");
  await db.query("insert into crm.profile_answers(candidate_id,answer,email,email_offers,whatsapp_offers,wording) select $1,'confirmed','x',false,false,'x' from generate_series(1,15)", [person]);
  assert.equal((await press("all")).state, "busy");

  for (const role of ["anon", "authenticated"])
    assert.equal(await one(`select has_function_privilege('${role}','public.careersync_profile_answer(text,jsonb)','execute') x`), false);
});

test("the hosted CRM's address filter lets visitors reach the confirm page", () => {
  const source = (path) => readFileSync(new URL("../src/" + path, import.meta.url), "utf8");
  const path = source("routes/api/public/confirm.ts").match(/createFileRoute\("([^"]+)"\)/)[1];
  assert.ok(source("server.ts").includes(`url.pathname !== "${path}"`));
  const pattern = new RegExp(source("server.ts").match(/!\/(\^\\\/confirm.*?\$)\/\.test/)[1]);
  assert.deepEqual(["/confirm/" + "a1".repeat(16), "/confirm", "/confirm/x"].map((value) => pattern.test(value)), [true, false, false]);
});
