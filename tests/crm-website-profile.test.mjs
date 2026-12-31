import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { createWebsiteProfile } from "../src/lib/crm-website-profile.server.ts";
import { operation } from "../scripts/crm-integration/database.mjs";
import { createCallingFixture, migration } from "./fixtures/calling.mjs";

const secret = "synthetic-secret-synthetic-secret-1234";

test("a recruiter creates the candidate's website profile once, with permission", async (t) => {
  const { db, lead, one } = await createCallingFixture();
  const previous = [process.env.CAREERSYNC_WEBSITE_RESUME_URL, process.env.CAREERSYNC_CRM_RESUME_SECRET];
  t.after(async () => {
    ["CAREERSYNC_WEBSITE_RESUME_URL", "CAREERSYNC_CRM_RESUME_SECRET"].forEach((key, index) => {
      if (previous[index] === undefined) delete process.env[key]; else process.env[key] = previous[index];
    });
    await db.close();
  });
  await db.exec("create or replace function crm.call_number(target uuid) returns text language sql stable as $$ select null::text $$");
  await db.exec(await migration("20261227010500_local_website_profiles.sql"));
  const rpc = async (action, input) => {
    try { return { data: await one("select public.careersync_website_profile($1,$2::jsonb) x", [action, JSON.stringify(input)]), error: null }; }
    catch (error) { return { data: null, error }; }
  };
  const sent = [];
  let answer = () => Response.json({ status: "created", passwordEmail: true }, { status: 201 });
  t.mock.method(globalThis, "fetch", async (url, options) => { sent.push({ url, ...options }); return answer(); });
  const create = async (id, change = {}, uid = "recruiter") => (await createWebsiteProfile(uid,
    { id, fullName: "Synthetic Person", email: "New.Person@example.test", consent: true, phone: "+919999999999", preferredCities: "Delhi, Noida", skills: "Sales", ...change }, rpc)).body;
  const view = (id, uid = "recruiter") => operation(db, uid, "phase2_website_profile", { id });

  const person = await lead("Synthetic Person"), other = await lead("Synthetic Other"), stopped = await lead("Synthetic Stopped"), theirs = await lead("Synthetic Theirs", { recruiter: "recruiter2" });
  await db.query("update crm.candidates set fields='{\"city\":\"Delhi\",\"experience\":\"2 years\"}' where id=$1", [person]);
  await db.query("insert into crm.contact_keys values('email','taken@example.test',$1)", [other]);
  await db.query("insert into crm.opt_out select kind,value from crm.contact_keys where candidate_id=$1", [stopped]);

  delete process.env.CAREERSYNC_CRM_RESUME_SECRET;
  process.env.CAREERSYNC_WEBSITE_RESUME_URL = "https://website.example.test/api";
  assert.deepEqual(await create(person), { state: "off" });
  process.env.CAREERSYNC_CRM_RESUME_SECRET = secret;

  const before = await view(person);
  assert.deepEqual([before.state, before.blocked, before.start.city, before.start.experience], ["none", null, "Delhi", "2 years"]);

  // Refused before anything is sent to the website.
  assert.equal((await create(person, { consent: "true" })).state, "invalid");
  assert.equal((await create(person, { email: "nobody" })).state, "invalid");
  assert.equal((await create(person, { email: "taken@example.test" })).state, "email_in_use");
  assert.deepEqual(await create(stopped), { state: "blocked", reason: "do_not_call" });
  assert.match((await create(theirs)).error, /do not have access/);
  assert.match((await create(person, {}, "marketing")).error, /do not have access/);
  assert.equal(sent.length, 0);

  // The website is down, then works. The phone always comes from the CRM's own record.
  answer = () => Response.json({ error: "no" }, { status: 503 });
  assert.equal((await create(person)).state, "failed");
  assert.equal((await view(person)).state, "failed");
  answer = () => Response.json({ status: "created", passwordEmail: true }, { status: 201 });
  assert.deepEqual(await create(person), { state: "created", password_email: true });
  const { url, headers, body } = sent.at(-1);
  assert.equal(url, "https://website.example.test/api");
  assert.equal(headers["X-CareerSync-CRM-Signature"], createHmac("sha256", secret).update(headers["X-CareerSync-CRM-Timestamp"] + "." + body).digest("hex"));
  const payload = JSON.parse(body);
  assert.deepEqual([payload.type, payload.consent, payload.email, payload.phone === before.start.phone, payload.preferredCities, payload.skills],
    ["crm-candidate-profile", true, "new.person@example.test", true, ["Delhi", "Noida"], ["Sales"]]);

  const after = await view(person);
  assert.deepEqual([after.state, after.email, after.by, after.password_email], ["created", "new.person@example.test", "Paras", true]);
  assert.equal((await create(person)).state, "exists");
  assert.equal((await create(other)).state, "email_in_use", "one email cannot serve two leads");
  assert.equal(sent.length, 2);
  await assert.rejects(view(theirs));
  assert.equal(await one("select count(*)::int x from crm.audit where action='website profile: created' and actor='recruiter'"), 1);

  // An account the candidate already made themselves; another email can still be tried.
  answer = () => Response.json({ status: "email_exists" });
  assert.equal((await create(other, { email: "own@example.test" })).state, "email_exists");
  assert.equal((await view(other)).state, "email_exists");
  assert.equal((await rpc("start", { actor_uid: "recruiter", id: other, email: "second@example.test", consent: true })).data.state, "ready");
  assert.equal((await create(other, { email: "second@example.test" })).state, "busy");

  for (const role of ["anon", "authenticated"])
    assert.equal(await one(`select has_function_privilege('${role}','public.careersync_website_profile(text,jsonb)','execute') x`), false);
});
