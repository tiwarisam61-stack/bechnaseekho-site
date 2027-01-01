import assert from "node:assert/strict";
import { test } from "node:test";
import { operation } from "../scripts/crm-integration/database.mjs";
import { createCallingFixture, migration, QUEUE } from "./fixtures/calling.mjs";

test("a YES on WhatsApp makes a lead Interested and next to call, and confirms an interview or a joining", async () => {
  const { db, lead, one } = await createCallingFixture();
  try {
    // The columns and tables of the live schema that these messages read.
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
    for (const name of ["20261227009600_local_whatsapp_business_number", "20261227009700_local_whatsapp_english_only", "20261227009900_local_whatsapp_settings_save",
      "20261227010000_local_whatsapp_locked_templates", "20261227010100_local_whatsapp_job_opening", "20261227010200_local_whatsapp_yes_replies",
      "20261227010600_local_whatsapp_unread_count", "20261227010700_local_whatsapp_alert_count"])
      await db.exec(await migration(name + ".sql"));
    await db.exec("update crm.whatsapp_templates set active=true where language='en'; update crm.whatsapp_settings set enabled=true");
    const job = await one("insert into crm.requirements(company,role_title,city) values('Synthetic Co','Telesales','Noida') returning id x");
    const call = (name, input = {}, actor = "recruiter") => operation(db, actor, name, input);
    const server = (action, input) => one("select public.careersync_whatsapp($1,$2::jsonb) x", [action, JSON.stringify(input)]);
    const status = (id) => one("select contact_status x from crm.candidates where id=$1", [id]);
    const next = () => one("select crm.phase2_queue(m,jsonb_build_object('queue_id',$1::text)) x from crm.members m where uid='recruiter'", [QUEUE]);
    let count = 0;
    // Sends a message, a minute ago, and returns a function that replies to it.
    const send = async (id, input) => {
      const sent = await server("prepare", { actor_uid: "recruiter", id, language: "en", agreed: true, ...input });
      assert.equal(sent.state, "ready");
      await db.query("update crm.whatsapp_messages set status='delivered',created_at=now()-interval '1 minute' where id=$1", [sent.message_id]);
      return (text) => server("inbound", { phone: sent.phone, text, wa_id: "in." + (count += 1) });
    };
    const answers = async (id) => (await call("phase2_whatsapp", { id })).messages.filter((m) => m.direction === "in").map((m) => m.answers ?? null);

    for (const text of ["YES", " yes. ", "Yes,  sir!", "हाँ", "haan ji"]) assert.equal(await one("select crm.whatsapp_is_yes($1) x", [text]), true, text);
    for (const text of ["no", "yes but not today", "ok", "yesterday", "STOP"]) assert.equal(await one("select crm.whatsapp_is_yes($1) x", [text]), false, text);

    // Job: a new lead that says YES is called before the older new lead.
    const older = await lead("Synthetic Older"), keen = await lead("Synthetic Keen"), unsure = await lead("Synthetic Unsure");
    assert.equal((await next()).id, older);
    await (await send(unsure, { key: "job_opening", subject_id: job }))("Yes but not today");
    assert.equal(await status(unsure), "Not Called", "only a plain YES counts");
    const reply = await send(keen, { key: "job_opening", subject_id: job });
    // "Next lead" had already passed this lead over; a later YES brings it back.
    await db.query("insert into crm.recruiter_queue_actions(actor_uid,candidate_id,queue_id,action,created_at) values('recruiter',$1,$2,'next',now()-interval '1 minute')", [keen, QUEUE]);
    await reply("YES");
    assert.equal(await status(keen), "Interested");
    assert.deepEqual([(await next()).id, (await next()).priority], [keen, 5]);
    assert.equal(await one("select crm.lead_stage($1) x", [keen]), "Valid (Not called)");
    assert.deepEqual((await call("phase2_whatsapp_inbox")).filter((row) => row.answers).map((row) => [row.candidate_id, row.answers]), [[keen, "job_opening"]]);
    assert.deepEqual(await answers(keen), ["job_opening"]);
    const due = await lead("Synthetic Callback", { status: "Callback Requested", callback: "now()-interval '5 minutes'" });
    assert.equal((await next()).id, due, "a due callback stays first");
    await db.query("insert into crm.call_interactions(candidate_id,recruiter_uid,outcome,created_at) values($1,'recruiter','Answered',clock_timestamp()),($2,'recruiter','Answered',clock_timestamp())", [keen, due]);
    assert.equal((await next()).id, older, "once called, the YES is done");
    assert.equal(await one("select count(*)::int x from crm.audit where subject=$1 and action like 'candidate said YES%'", [keen]), 1);

    // A lead already called today gets another call after a YES.
    const called = await lead("Synthetic Called", { days: 3, status: "Not Answered", calls: ["now()-interval '40 minutes'"] });
    assert.equal(await one("select crm.within_dial_limit($1,true) x", [called]), false);
    await (await send(called, { key: "job_opening", subject_id: job }))("yes");
    assert.equal((await next()).id, called);

    // Interview: confirmed only for the time in the message.
    const guest = await lead("Synthetic Guest");
    const meeting = await one(`insert into crm.recruitment_interviews(candidate_id,recruiter_uid,company,role_title,interview_at)
      values($1,'recruiter','Synthetic Co','Telesales',now()+interval '5 days') returning id x`, [guest]);
    const invite = await send(guest, { key: "interview_details", subject_id: meeting });
    await db.query("update crm.recruitment_interviews set interview_at=interview_at+interval '1 day' where id=$1", [meeting]);
    await invite("YES");
    assert.equal(await one("select crm.interview_response($1) x", [meeting]), null, "the interview was moved after the message");
    await (await send(guest, { key: "interview_reminder", subject_id: meeting }))("YES");
    assert.equal(await one("select crm.interview_response($1) x", [meeting]), "Confirmed");
    assert.equal(await status(guest), "Not Called");
    assert.deepEqual(await answers(guest), [null, "interview_reminder"]);

    // A YES to a message the recruiter typed says nothing about the interview.
    await db.query("delete from crm.interview_confirmations");
    await (await send(guest, { text: "Can you talk now?" }))("yes");
    assert.equal(await one("select crm.interview_response($1) x", [meeting]), null);

    // Joining: shown as confirmed; nothing else changes.
    const joiner = await lead("Synthetic Joiner");
    const chosen = await one(`insert into crm.recruitment_interviews(candidate_id,recruiter_uid,company,role_title,interview_at)
      values($1,'recruiter','Synthetic Co','Telesales',now()-interval '2 days') returning id x`, [joiner]);
    await db.query("insert into crm.joining_plans values($1,'Expected',current_date+5)", [chosen]);
    await (await send(joiner, { key: "joining_reminder", subject_id: chosen }))("Yes");
    assert.deepEqual(await answers(joiner), ["joining_reminder"]);

    // The button counts unread messages: looking at the page keeps them unread, opening the box reads them.
    const writer = await lead("Synthetic Writer");
    const write = await send(writer, { key: "job_opening", subject_id: job });
    const look = async (input, actor) => (await call("phase2_whatsapp", { id: writer, ...input }, actor)).unread;
    const listed = async () => (await call("phase2_whatsapp_inbox")).filter((row) => row.candidate_id === writer).map((row) => [row.body, row.unread]);
    const waiting = async () => (await call("phase2_whatsapp_inbox")).some((row) => row.candidate_id === writer);
    assert.equal(await look({ peek: true }), 0);
    await write("Hello");
    // The test database's clock has only milliseconds, so two quick messages can get the same time.
    await db.query("update crm.whatsapp_messages set created_at=created_at-interval '1 minute' where candidate_id=$1", [writer]);
    await write("Are you there?");
    assert.deepEqual([await look({ peek: true }), await look({ peek: true }), await waiting()], [2, 2, true]);
    assert.deepEqual(await listed(), [["Are you there?", 2]], "one line for each candidate, with the count");
    assert.deepEqual((await call("phase2_whatsapp_inbox", {}, "recruiter2")).filter((row) => row.candidate_id === writer), []);
    assert.equal(await look({}, "management"), 2, "Management reading it does not clear the recruiter's count");
    await assert.rejects(look({ peek: true }, "recruiter2"), { code: "42501" });
    assert.deepEqual([await look({ peek: false }), await look({ peek: true }), await waiting()], [0, 0, false]);
    await write("One more");
    assert.equal(await look({ peek: true }), 1);

    // Do Not Call is never undone.
    const closed = await lead("Synthetic Closed");
    const late = await send(closed, { key: "job_opening", subject_id: job });
    await db.query("update crm.candidates set contact_status='Do Not Call' where id=$1", [closed]);
    await late("YES");
    assert.equal(await status(closed), "Do Not Call");
    for (const name of ["whatsapp_yes_reply(text)", "whatsapp_yes_at(uuid)"]) assert.equal(await one("select has_function_privilege('authenticated','crm.'||$1,'execute') x", [name]), false);
  } finally {
    await db.close();
  }
});
