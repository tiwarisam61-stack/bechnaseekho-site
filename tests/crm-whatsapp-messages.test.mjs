import assert from "node:assert/strict";
import { test } from "node:test";
import { operation } from "../scripts/crm-integration/database.mjs";
import { createCallingFixture, migration } from "./fixtures/calling.mjs";

test("WhatsApp: who may send what, consent, STOP, replies and the monthly limit", async () => {
  const { db, lead, one } = await createCallingFixture();
  try {
    const joining = await migration("20261227009500_local_selected_joining_no_show_recovery.sql");
    await db.exec(`
      alter table crm.recruitment_interviews add column if not exists role_title text, add column if not exists requirement_id uuid;
      create table if not exists crm.requirements(id uuid primary key default gen_random_uuid());
      alter table crm.requirements add column if not exists interview_address text, add column if not exists contact_person text, add column if not exists documents text;
      create table crm.joining_plans(interview_id uuid,status text,expected_on date);
      create or replace function crm.in_scope(caller crm.members,recruiter text) returns boolean language sql stable as $$ select caller.role='management' or recruiter=caller.uid $$;
      create or replace function crm.call_number(target uuid) returns text language sql stable as $$ select min(value) from crm.contact_keys where candidate_id=target and kind='phone' $$;
      create or replace function crm.test_channel_approved(target uuid,channel text) returns boolean language sql stable as $$ select true $$;`);
    assert.ok(joining.includes("create table crm.joining_plans"));
    await db.exec(await migration("20261227009600_local_whatsapp_business_number.sql"));
    await db.exec(await migration("20261227009900_local_whatsapp_settings_save.sql"));
    // Supabase's API refuses an update or delete without WHERE; this test database does not, so look for one.
    const bare = await db.query(`select p.proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      cross join lateral regexp_split_to_table(regexp_replace(p.prosrc,'--[^\\n]*','','g'),';') x(s)
      where n.nspname in ('crm','public') and p.proname like '%whatsapp%'
        and x.s ~* '\\m(update\\s+crm\\.\\w+(\\s+\\w+)?\\s+set|delete\\s+from)\\M' and x.s !~* '\\mwhere\\M'`);
    assert.deepEqual(bare.rows, []);
    const call = (actor, name, input = {}) => operation(db, actor, name, input);
    const server = (action, input) => one("select public.careersync_whatsapp($1,$2::jsonb) x", [action, JSON.stringify(input)]);
    const id = await lead("Synthetic {Lead}\n One"), stranger = await lead("Synthetic Stranger", { recruiter: "recruiter2" });
    const phone = await one("select value x from crm.contact_keys where candidate_id=$1", [id]);
    const place = await one("insert into crm.requirements(interview_address,documents) values('Plot 12,\nSector 63','Aadhaar') returning id x");
    const meeting = await one(`insert into crm.recruitment_interviews(candidate_id,recruiter_uid,company,role_title,interview_at,requirement_id)
      values($1,'recruiter','Synthetic Co','Telesales',now()+interval '2 days',$2) returning id x`, [id, place]);
    const send = (input = {}, actor = "recruiter") => server("prepare", { actor_uid: actor, id, key: "interview_details", language: "en", subject_id: meeting, agreed: true, ...input });

    // Off until Management turns it on.
    assert.deepEqual(await send(), { state: "blocked", reason: "off" });
    await assert.rejects(call("recruiter", "phase2_whatsapp_settings", { enabled: true }), { code: "42501" });
    for (const input of [{ monthly_limit: -1 }, { monthly_limit: "many" }, { enabled: "yes" }]) await assert.rejects(call("management", "phase2_whatsapp_settings", input), (e) => /^2[23]/.test(e.code));
    assert.deepEqual(await call("management", "phase2_whatsapp_settings", { enabled: true, monthly_limit: 6 }), { enabled: true, monthly_limit: 6, used: 0 });

    const view = await call("recruiter", "phase2_whatsapp", { id });
    assert.deepEqual(view.choices.map((c) => c.key + ":" + c.language), ["interview_details:en", "interview_details:hi", "interview_reminder:en", "interview_reminder:hi"]);
    assert.match(view.choices[0].preview, /Hello Synthetic Lead One, .*\n\nRole: Telesales\nCompany: Synthetic Co\n.*\nAddress: Plot 12, Sector 63\nContact person: Ask at the reception\nPlease bring: Aadhaar\n/s);
    assert.ok(view.choices.every((c) => !/[{}]/.test(c.preview)), "every value is filled in");
    assert.equal(JSON.stringify(view).includes(phone.slice(-10)), false, "the browser gets no phone number");
    await assert.rejects(call("recruiter2", "phase2_whatsapp", { id }), { code: "42501" });
    await assert.rejects(send({ id: stranger }), { code: "42501" });

    assert.deepEqual(await send({ agreed: false }), { state: "blocked", reason: "consent" });
    await assert.rejects(send({ key: "interview_missed" }), { code: "22023" }, "not a no-show");
    const first = await send();
    assert.deepEqual([first.state, first.phone, first.meta_name, first.params.length], ["ready", phone, "careersync_interview_details", 7]);
    assert.ok(first.params.every((value) => value && !/\s{2}|\n/.test(value)));
    assert.deepEqual(await send(), { state: "blocked", reason: "duplicate" });
    assert.deepEqual(await send({ key: undefined, text: "Hello" }), { state: "blocked", reason: "window" });

    // Notices only move a message forward; a failed one can be sent again and is not counted.
    const status = () => one("select status x from crm.whatsapp_messages where id=$1", [first.message_id]);
    await server("status", { message_id: first.message_id, wa_id: "wamid.1", status: "delivered" });
    await server("status", { wa_id: "wamid.1", status: "sent" });
    await server("status", { wa_id: "wamid.1", status: "failed", error: "late" });
    assert.equal(await status(), "delivered");
    const reminder = await send({ key: "interview_reminder", language: "hi" });
    await server("status", { message_id: reminder.message_id, status: "failed", error: "Synthetic" });
    assert.equal((await call("management", "phase2_whatsapp_settings")).used, 1);
    assert.equal((await send({ key: "interview_reminder", language: "hi" })).state, "ready");

    // A reply opens free text for 24 hours and shows as unread to the lead's recruiter only.
    const inbound = (text, wa_id, from = phone) => server("inbound", { phone: from, text, wa_id });
    assert.equal(await inbound("YES", "in.1"), true);
    await inbound("YES", "in.1");
    assert.equal(await inbound("hello", "in.2", "+919999999999"), false, "unknown numbers are not kept");
    assert.deepEqual((await call("recruiter", "phase2_whatsapp_inbox")).map((row) => row.body), ["YES"]);
    assert.deepEqual(await call("recruiter2", "phase2_whatsapp_inbox"), []);
    assert.equal((await call("recruiter", "phase2_whatsapp", { id })).window_open, true);
    assert.deepEqual(await call("recruiter", "phase2_whatsapp_inbox"), [], "read once opened");
    assert.deepEqual([(await send({ key: undefined, text: "See you there" })).text], ["See you there"]);
    await assert.rejects(send({ key: undefined, text: "x".repeat(1001) }), { code: "22023" });
    await db.exec("update crm.whatsapp_messages set created_at=now()-interval '25 hours' where direction='in'");
    assert.deepEqual(await send({ key: undefined, text: "Late" }), { state: "blocked", reason: "window" });

    // STOP is final until the candidate writes START.
    await inbound("Stop.", "in.3");
    assert.deepEqual(await send({ key: "interview_reminder" }), { state: "blocked", reason: "stopped" });
    await inbound("start", "in.4");
    assert.equal((await send({ key: "interview_reminder" })).state, "ready");

    await call("management", "phase2_whatsapp_settings", { monthly_limit: 4 });
    assert.deepEqual(await send({ language: "hi" }), { state: "blocked", reason: "limit" });
    await db.query("update crm.candidates set contact_status='Do Not Call' where id=$1", [id]);
    assert.deepEqual(await send({ language: "hi" }), { state: "blocked", reason: "restricted" });

    // Hindi is not registered with Meta, so it is neither offered nor sent.
    await db.exec(await migration("20261227009700_local_whatsapp_english_only.sql"));
    await db.query("update crm.candidates set contact_status='Available' where id=$1", [id]);
    await call("management", "phase2_whatsapp_settings", { monthly_limit: 100 });
    assert.deepEqual((await call("recruiter", "phase2_whatsapp", { id })).choices.map((c) => c.key + ":" + c.language), ["interview_details:en", "interview_reminder:en"]);
    await assert.rejects(send({ language: "hi" }), { code: "22023" });

    // Templates that can't be sent are still listed, with whether Meta has approved them.
    await db.exec(await migration("20261227010000_local_whatsapp_locked_templates.sql"));
    const listed = async () => (await call("recruiter", "phase2_whatsapp", { id })).templates.map((t) => t.key + ":" + t.approved);
    assert.deepEqual(await listed(), ["interview_details:true", "interview_reminder:true", "interview_missed:true", "joining_reminder:true"]);
    await db.exec("update crm.whatsapp_templates set active=false where language='en' and key='joining_reminder'");
    assert.equal((await listed())[3], "joining_reminder:false");
    await db.exec("update crm.whatsapp_templates set active=true where language='en' and key='joining_reminder'");

    // Three templates are registered under new names, as Utility.
    await db.exec(await migration("20261227009800_local_whatsapp_utility_template_names.sql"));
    assert.deepEqual((await db.query("select meta_name from crm.whatsapp_templates where active order by 1")).rows.map((row) => row.meta_name),
      ["careersync_interview_details", "careersync_interview_missed_v2", "careersync_interview_reminder_v2", "careersync_joining_reminder_v2"]);

    // A new lead can get one of the open jobs, once Meta has approved that template.
    await db.exec(`alter table crm.requirements add column if not exists company text, add column if not exists role_title text, add column if not exists city text,
      add column if not exists salary text, add column if not exists status text default 'Open';
      update crm.requirements set status='Closed';`);
    const job = await one("insert into crm.requirements(company,role_title,city,status) values('Synthetic Co','Telesales','Noida','Open') returning id x");
    await db.exec(await migration("20261227010100_local_whatsapp_job_opening.sql"));
    const fresh = await lead("Synthetic Fresh");
    const jobs = async (target) => (await call("recruiter", "phase2_whatsapp", { id: target })).choices.filter((c) => c.key === "job_opening");
    const offer = { id: fresh, key: "job_opening", subject_id: job };
    assert.deepEqual(await jobs(fresh), [], "locked until approved");
    await assert.rejects(send(offer), { code: "22023" });
    await db.exec("update crm.whatsapp_templates set active=true where key='job_opening'");
    assert.deepEqual(await jobs(id), [], "this lead has a coming interview");
    const [found, ...others] = await jobs(fresh);
    assert.deepEqual([found.label, found.subject_id, others.length], ["New job: Telesales, Synthetic Co", job, 0]);
    assert.match(found.preview, /^Hello Synthetic Fresh, .*\n\nRole: Telesales\nCompany: Synthetic Co\nCity: Noida\nSalary: We will discuss it with you\n\nReply YES/s);
    assert.deepEqual(await send({ ...offer, agreed: false }), { state: "blocked", reason: "consent" });
    const sent = await send(offer);
    assert.deepEqual([sent.state, sent.meta_name, sent.params.length], ["ready", "careersync_job_opening", 5]);
    assert.deepEqual(await jobs(fresh), [], "one job message a day");
    await db.query("update crm.whatsapp_messages set created_at=now()-interval '25 hours' where candidate_id=$1", [fresh]);
    assert.equal((await jobs(fresh)).length, 1);
    await db.query("update crm.requirements set status='Filled' where id=$1", [job]);
    assert.deepEqual(await jobs(fresh), [], "only open jobs");
    for (const role of ["anon", "authenticated"]) assert.equal(await one("select has_function_privilege($1,'public.careersync_whatsapp(text,jsonb)','execute') x", [role]), false);
  } finally {
    await db.close();
  }
});
