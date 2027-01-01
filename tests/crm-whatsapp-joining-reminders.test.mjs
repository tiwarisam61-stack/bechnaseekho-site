import assert from "node:assert/strict";
import { test } from "node:test";
import { operation } from "../scripts/crm-integration/database.mjs";
import { createCallingFixture, migration } from "./fixtures/calling.mjs";

test("the evening before a joining date, each agreed candidate gets one WhatsApp reminder", async () => {
  const { db, lead, one } = await createCallingFixture();
  try {
    await db.exec(`
      alter table crm.recruitment_interviews add column if not exists role_title text, add column if not exists requirement_id uuid;
      create unique index if not exists interviews_id on crm.recruitment_interviews(id);
      create table crm.requirements(id uuid primary key default gen_random_uuid(),company text,role_title text,city text,salary text,status text default 'Open',
        interview_address text,contact_person text,documents text);
      create table crm.joining_plans(interview_id uuid primary key,status text default 'Expected',expected_on date);
      create table crm.test_placements(candidate_id uuid,joined_on date);
      drop function if exists crm.placements() cascade;
      create function crm.placements() returns setof crm.test_placements language sql stable as $$ select * from crm.test_placements $$;
      create or replace function crm.in_scope(caller crm.members,recruiter text) returns boolean language sql stable as $$ select caller.role='management' or recruiter=caller.uid $$;
      create or replace function crm.call_number(target uuid) returns text language sql stable as $$ select min(value) from crm.contact_keys where candidate_id=target and kind='phone' $$;
      create or replace function crm.test_channel_approved(target uuid,channel text) returns boolean language sql stable as $$ select true $$;`);
    const confirm = await migration("20261224008800_local_interview_confirm_call_details.sql");
    await db.exec(confirm.slice(confirm.indexOf("create table crm.interview_confirmations"), confirm.indexOf("do $migration$")));
    const retry = await migration("20261224008700_local_callbacks_retry_script_whatsapp.sql");
    await db.exec(retry.slice(retry.indexOf("create function crm.call_slot"), retry.indexOf("-- The recruiter behind a paired phone")));
    for (const name of ["20261227009600_local_whatsapp_business_number", "20261227009700_local_whatsapp_english_only", "20261227009800_local_whatsapp_utility_template_names",
      "20261227009900_local_whatsapp_settings_save", "20261227010000_local_whatsapp_locked_templates", "20261227010100_local_whatsapp_job_opening",
      "20261227010200_local_whatsapp_yes_replies", "20261227010600_local_whatsapp_unread_count", "20261227010900_local_whatsapp_interview_reminders",
      "20261227011000_local_whatsapp_joining_reminders"]) await db.exec(await migration(name + ".sql"));
    await db.exec("update crm.whatsapp_templates set active=true where language='en'");

    const settings = (input = {}, actor = "management") => operation(db, actor, "phase2_whatsapp_settings", input);
    const next = async (clock = "18:05", kind = "joining_") => one(`select crm.whatsapp_next_${kind}reminder(((now() at time zone 'Asia/Kolkata')::date+$1::time) at time zone 'Asia/Kolkata') x`, [clock]);
    const day = (offset) => one("select ((now() at time zone 'Asia/Kolkata')::date+$1::int)::text x", [offset]);
    const select = async (name, offset, { agreed = true } = {}) => {
      const id = await lead(name, { recruiter: "recruiter" });
      if (agreed) await db.query("insert into crm.whatsapp_consents(candidate_id,state) values($1,'agreed')", [id]);
      const meeting = await one(`insert into crm.recruitment_interviews(candidate_id,recruiter_uid,company,role_title,interview_at)
        values($1,'recruiter','Synthetic Co','Telesales',now()-interval '5 days') returning id x`, [id]);
      await db.query("insert into crm.joining_plans(interview_id,expected_on) values($1,$2)", [meeting, await day(offset)]);
      return { id, meeting };
    };
    const state = async ({ meeting }, key = "interview_id") => (await one(`select crm.with_joining_reminder_states(
      (select jsonb_agg(jsonb_build_object($2::text,interview_id,'expected_on',expected_on)) from crm.joining_plans where interview_id=$1)) x`, [meeting, key]))[0].reminder;
    const reply = (message, text, wa_id) => one("select public.careersync_whatsapp('inbound',$1::jsonb) x", [JSON.stringify({ phone: message.phone, text, wa_id })]);
    const earlier = (message) => db.query("update crm.whatsapp_messages set status='delivered',created_at=now()-interval '1 minute' where id=$1", [message.message_id]);

    const guest = await select("Synthetic Guest", 1);
    await select("Synthetic Today", 0);
    await select("Synthetic Later", 2);
    // Its own switch: off at first, and the interview switch does not start it.
    await settings({ enabled: true, auto_reminder: true });
    assert.equal((await settings()).auto_joining, false);
    assert.equal(await next(), null);
    await assert.rejects(settings({ auto_joining: true }, "recruiter"), { code: "42501" });
    await assert.rejects(settings({ auto_joining: "yes" }), { code: "22023" });
    const on = await settings({ auto_joining: true });
    assert.deepEqual([on.auto_joining, on.auto_reminder], [true, true]);
    for (const clock of ["17:59", "20:31"]) assert.equal(await next(clock), null);

    // One message for tomorrow's joining; the interview reminder has nothing to send.
    assert.equal(await next("18:05", ""), null);
    const message = await next();
    assert.deepEqual([message.state, message.meta_name, message.params.length], ["ready", "careersync_joining_reminder_v2", 4]);
    assert.equal(await next(), null);
    await earlier(message);
    assert.deepEqual([await state(guest), await state(guest, "id")], ["delivered", "delivered"]);
    assert.deepEqual((await operation(db, "recruiter", "phase2_whatsapp", { id: guest.id })).messages.map((m) => m.sent_by), ["Automatic"]);

    // Another reply is not a YES. A YES counts for this date only and does not confirm the joining itself.
    await reply(message, "Who is this?", "jo.1");
    assert.equal(await state(guest), "replied");
    await reply(message, "YES", "jo.2");
    assert.equal(await state(guest), "yes");
    assert.equal(await one("select joined_on x from crm.recruitment_interviews where id=$1", [guest.meeting]), null);
    await db.query("update crm.joining_plans set expected_on=expected_on+3 where interview_id=$1", [guest.meeting]);
    assert.equal(await state(guest), undefined);

    // Skipped: no consent, STOP, backed out, already joined, and the same date sent by hand just now.
    const silent = await select("Synthetic Silent", 1, { agreed: false }), stopped = await select("Synthetic Stopped", 1);
    await db.query("update crm.whatsapp_consents set state='stopped' where candidate_id=$1", [stopped.id]);
    const gone = await select("Synthetic Gone", 1), joined = await select("Synthetic Joined", 1), byHand = await select("Synthetic By Hand", 1);
    await db.query("update crm.joining_plans set status='Backed out' where interview_id=$1", [gone.meeting]);
    await db.query("insert into crm.test_placements values($1,$2)", [joined.id, await day(0)]);
    assert.equal((await one("select public.careersync_whatsapp('prepare',$1::jsonb) x", [JSON.stringify({ actor_uid: "recruiter", id: byHand.id, key: "joining_reminder",
      language: "en", subject_id: byHand.meeting })])).state, "ready");
    // Just before the 18:05 run, whatever time this test itself runs at.
    await db.query("update crm.whatsapp_messages set created_at=((now() at time zone 'Asia/Kolkata')::date+time '18:00') at time zone 'Asia/Kolkata' where candidate_id=$1", [byHand.id]);
    assert.equal(await next(), null);
    assert.deepEqual([await state(silent), await state(stopped), await state(gone), await state(joined), await state(byHand)], ["consent", "stopped", undefined, undefined, undefined]);
    assert.equal(await one("select count(*)::int x from crm.whatsapp_messages where candidate_id=any($1)", [[silent.id, stopped.id, gone.id, joined.id]]), 0);
    assert.deepEqual((await settings()).joining_reminders, { sent: 1, not_sent: 2 });

    // At the monthly limit nothing is tried.
    const last = await select("Synthetic Last", 1);
    await settings({ monthly_limit: 2 });
    assert.equal(await next(), null);
    await settings({ monthly_limit: 9 });
    assert.equal((await next()).state, "ready");
    assert.equal(await state(last), "sending");
    for (const name of ["whatsapp_next_joining_reminder(timestamptz)", "with_joining_reminder_states(jsonb)"]) for (const role of ["anon", "authenticated", "service_role"])
      assert.equal(await one("select has_function_privilege($1,'crm.'||$2,'execute') x", [role, name]), false);
  } finally {
    await db.close();
  }
});
