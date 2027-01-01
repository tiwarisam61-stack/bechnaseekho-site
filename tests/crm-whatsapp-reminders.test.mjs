import assert from "node:assert/strict";
import { test } from "node:test";
import { operation } from "../scripts/crm-integration/database.mjs";
import { createCallingFixture, migration } from "./fixtures/calling.mjs";

test("the evening before an interview, each agreed candidate gets one WhatsApp reminder", async () => {
  const { db, lead, one } = await createCallingFixture();
  try {
    await db.exec(`
      alter table crm.recruitment_interviews add column if not exists role_title text, add column if not exists requirement_id uuid;
      create unique index if not exists interviews_id on crm.recruitment_interviews(id);
      create table crm.requirements(id uuid primary key default gen_random_uuid(),company text,role_title text,city text,salary text,status text default 'Open',
        interview_address text,contact_person text,documents text);
      create table crm.joining_plans(interview_id uuid,status text,expected_on date);
      create or replace function crm.in_scope(caller crm.members,recruiter text) returns boolean language sql stable as $$ select caller.role='management' or recruiter=caller.uid $$;
      create or replace function crm.call_number(target uuid) returns text language sql stable as $$ select min(value) from crm.contact_keys where candidate_id=target and kind='phone' $$;
      create or replace function crm.test_channel_approved(target uuid,channel text) returns boolean language sql stable as $$ select true $$;`);
    const confirm = await migration("20261224008800_local_interview_confirm_call_details.sql");
    await db.exec(confirm.slice(confirm.indexOf("create table crm.interview_confirmations"), confirm.indexOf("do $migration$")));
    const retry = await migration("20261224008700_local_callbacks_retry_script_whatsapp.sql");
    await db.exec(retry.slice(retry.indexOf("create function crm.call_slot"), retry.indexOf("-- The recruiter behind a paired phone")));
    for (const name of ["20261227009600_local_whatsapp_business_number", "20261227009700_local_whatsapp_english_only", "20261227009800_local_whatsapp_utility_template_names", "20261227009900_local_whatsapp_settings_save",
      "20261227010000_local_whatsapp_locked_templates", "20261227010100_local_whatsapp_job_opening", "20261227010200_local_whatsapp_yes_replies",
      "20261227010600_local_whatsapp_unread_count", "20261227010900_local_whatsapp_interview_reminders"]) await db.exec(await migration(name + ".sql"));
    await db.exec("update crm.whatsapp_templates set active=true where language='en'");

    const settings = (input = {}, actor = "management") => operation(db, actor, "phase2_whatsapp_settings", input);
    const at = (clock) => one("select (((now() at time zone 'Asia/Kolkata')::date + $1::time) at time zone 'Asia/Kolkata') x", [clock]);
    const next = async (clock = "18:05") => one("select crm.whatsapp_next_reminder($1) x", [await at(clock)]);
    const meet = async (name, day, { agreed = true, recruiter = "recruiter" } = {}) => {
      const id = await lead(name, { recruiter });
      if (agreed) await db.query("insert into crm.whatsapp_consents(candidate_id,state) values($1,'agreed')", [id]);
      const meeting = await one(`insert into crm.recruitment_interviews(candidate_id,recruiter_uid,company,role_title,interview_at)
        values($1,$3,'Synthetic Co','Telesales',(((now() at time zone 'Asia/Kolkata')::date+$2::int)+time '11:00') at time zone 'Asia/Kolkata') returning id x`, [id, day, recruiter]);
      return { id, meeting };
    };
    const results = async () => (await db.query("select result from crm.whatsapp_reminders order by result")).rows.map((row) => row.result);
    const state = async ({ meeting }) => (await one("select crm.with_reminder_states($1::jsonb) x", [JSON.stringify([{ id: meeting }])]))[0].reminder;

    const guest = await meet("Synthetic Guest", 1);
    await meet("Synthetic Later", 2);
    // Off until Management starts it, and only in the evening.
    assert.equal((await settings()).auto_reminder, false);
    assert.equal(await next(), null);
    await settings({ enabled: true });
    assert.equal(await next(), null, "WhatsApp on alone sends nothing by itself");
    await assert.rejects(settings({ auto_reminder: true }, "recruiter"), { code: "42501" });
    await assert.rejects(settings({ auto_reminder: "yes" }), { code: "22023" });
    assert.equal((await settings({ auto_reminder: true })).auto_reminder, true);
    assert.equal((await settings({ monthly_limit: 50 })).auto_reminder, true, "other changes leave it alone");
    for (const clock of ["17:59", "20:31", "02:00"]) assert.equal(await next(clock), null);
    assert.deepEqual(await results(), []);

    // One message for tomorrow's interview, from the lead's own recruiter; never a second one.
    const message = await next();
    assert.deepEqual([message.state, message.meta_name, message.params.length], ["ready", "careersync_interview_reminder_v2", 5]);
    assert.equal(await next(), null);
    assert.equal(await state(guest), "sending");
    assert.deepEqual((await operation(db, "recruiter", "phase2_whatsapp", { id: guest.id })).messages.map((m) => m.sent_by), ["Automatic"]);
    await db.query("update crm.whatsapp_messages set status='delivered',created_at=now()-interval '1 minute' where id=$1", [message.message_id]);
    assert.equal(await state(guest), "delivered");

    // A YES confirms the interview, as for a reminder sent by hand.
    await one("select public.careersync_whatsapp('inbound',$1::jsonb) x", [JSON.stringify({ phone: message.phone, text: "YES", wa_id: "re.1" })]);
    assert.equal(await one("select crm.interview_response($1) x", [guest.meeting]), "Confirmed");
    assert.equal(await state(guest), "replied");

    // A moved interview gets its own reminder; its old one no longer counts.
    await db.query("update crm.recruitment_interviews set interview_at=interview_at+interval '2 hours' where id=$1", [guest.meeting]);
    assert.equal(await state(guest), undefined);
    assert.equal((await next()).state, "ready");

    // Skipped: no consent, STOP, Do Not Call, not coming, unassigned, and the same time sent by hand just now.
    const silent = await meet("Synthetic Silent", 1, { agreed: false }), stopped = await meet("Synthetic Stopped", 1);
    await db.query("update crm.whatsapp_consents set state='stopped' where candidate_id=$1", [stopped.id]);
    const closed = await meet("Synthetic Closed", 1);
    await db.query("update crm.candidates set contact_status='Do Not Call' where id=$1", [closed.id]);
    const absent = await meet("Synthetic Absent", 1);
    await db.query("insert into crm.interview_confirmations(interview_id,interview_at,response,recorded_by) select id,interview_at,'Not coming','recruiter' from crm.recruitment_interviews where id=$1", [absent.meeting]);
    await meet("Synthetic Nobody", 1, { recruiter: null }).catch(() => {});
    const byHand = await meet("Synthetic By Hand", 1);
    assert.equal((await one("select public.careersync_whatsapp('prepare',$1::jsonb) x", [JSON.stringify({ actor_uid: "recruiter", id: byHand.id, key: "interview_details",
      language: "en", subject_id: byHand.meeting })])).state, "ready");
    // Just before the 18:05 run, whatever time this test itself runs at.
    await db.query("update crm.whatsapp_messages set created_at=((now() at time zone 'Asia/Kolkata')::date+time '18:00') at time zone 'Asia/Kolkata' where candidate_id=$1", [byHand.id]);
    assert.equal(await next(), null);
    assert.deepEqual([await state(silent), await state(stopped), await state(absent), await state(byHand)], ["consent", "stopped", undefined, undefined]);
    assert.equal(await one("select count(*)::int x from crm.whatsapp_messages where candidate_id=any($1)", [[silent.id, stopped.id, closed.id, absent.id]]), 0);
    assert.equal((await settings()).reminders.sent, 2);

    // At the monthly limit nothing is tried, so it can still go once the limit is raised.
    const last = await meet("Synthetic Last", 1);
    await settings({ monthly_limit: 3 });
    assert.equal(await next(), null);
    assert.equal(await state(last), undefined);
    await settings({ monthly_limit: 9 });
    assert.equal((await next()).state, "ready");
    await settings({ auto_reminder: false });
    for (const name of ["whatsapp_next_reminder(timestamptz)", "with_reminder_states(jsonb)"]) for (const role of ["anon", "authenticated", "service_role"])
      assert.equal(await one("select has_function_privilege($1,'crm.'||$2,'execute') x", [role, name]), false);
  } finally {
    await db.close();
  }
});
