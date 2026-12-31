import assert from "node:assert/strict";
import { test } from "node:test";
import { operation } from "../scripts/crm-integration/database.mjs";
import { createCallingFixture, migration } from "./fixtures/calling.mjs";

test("WhatsApp messages from unknown numbers wait for Management and move to the lead once it exists", async () => {
  const { db, one } = await createCallingFixture();
  try {
    await db.exec(`
      alter table crm.team_handoffs add column if not exists actor_uid text, add column if not exists reason text;
      create sequence crm.test_number start 9000; alter table crm.candidates alter column candidate_number set default nextval('crm.test_number');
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
    for (const name of ["20261226009100_local_recruiter_add_candidate", "20261227009600_local_whatsapp_business_number", "20261227009700_local_whatsapp_english_only",
      "20261227009900_local_whatsapp_settings_save", "20261227010000_local_whatsapp_locked_templates", "20261227010100_local_whatsapp_job_opening",
      "20261227010200_local_whatsapp_yes_replies", "20261227010600_local_whatsapp_unread_count", "20261227010700_local_whatsapp_alert_count",
      "20261227010800_local_whatsapp_unknown_numbers"]) await db.exec(await migration(name + ".sql"));
    await db.exec("update crm.whatsapp_settings set enabled=true");
    const call = (actor, name, input = {}) => operation(db, actor, name, input);
    const list = () => call("management", "phase2_whatsapp_unknown");
    const decide = (input, actor = "management") => call(actor, "phase2_whatsapp_unknown_decide", input);
    let count = 0;
    const write = (phone, text, name, wa_id = "un." + (count += 1)) =>
      one("select public.careersync_whatsapp('inbound',$1::jsonb) x", [JSON.stringify({ phone, text, wa_id, name })]);
    const inbox = async (actor) => (await call(actor, "phase2_whatsapp_inbox")).map((row) => [row.candidate_name, row.body, row.unread]);
    const [first, second, third, fourth] = ["+919000000811", "+919000000812", "+919000000813", "+919000000814"];

    assert.equal(await write(first, "Hello", " Synthetic\n  Walker "), true);
    await write(first, "Any job in Noida?", undefined);
    await write(first, "Hello again", "x", "un.2");
    await write(second, "Wrong place", "Synthetic Shop");
    assert.deepEqual((await list()).map((row) => [row.phone, row.name, row.total, row.messages.map((m) => m.body)]),
      [[second, "Synthetic Shop", 1, ["Wrong place"]], [first, "Synthetic Walker", 2, ["Hello", "Any job in Noida?"]]], "Meta's repeat is not saved twice");

    // Only Management sees or decides.
    for (const actor of ["recruiter", "leader", "marketing", "disabled", "nobody"]) {
      await assert.rejects(call(actor, "phase2_whatsapp_unknown"), { code: "42501" });
      await assert.rejects(decide({ phone: first, action: "ignore" }, actor), { code: "42501" });
    }
    for (const input of [{ action: "delete" }, {}, { action: "add", recruiter_uid: "leader", name: "Synthetic Walker" }])
      await assert.rejects(decide({ phone: first, ...input }), { code: "22023" });
    await assert.rejects(decide({ phone: first, action: "add", recruiter_uid: "disabled", name: "Synthetic Walker" }), { code: "42501" });
    assert.deepEqual(await decide({ phone: "+919000000899", action: "ignore" }), { state: "gone" });
    assert.deepEqual(await decide({ phone: first, action: "add", recruiter_uid: "recruiter", name: " " }), { state: "invalid" });

    // Added: the recruiter gets the lead with its messages, still unread.
    const added = await decide({ phone: first, action: "add", recruiter_uid: "recruiter", name: "Synthetic Walker" });
    assert.equal(added.state, "created");
    assert.deepEqual(await inbox("recruiter"), [["Synthetic Walker", "Any job in Noida?", 2]]);
    assert.deepEqual(await inbox("recruiter2"), []);
    assert.deepEqual(await one("select jsonb_build_array(recruiter,actor,reason) x from crm.assignments where candidate_id=$1 and ended_at is null", [added.candidate_id]),
      ["recruiter", "management", "From a WhatsApp message"]);
    assert.equal((await call("recruiter", "phase2_whatsapp", { id: added.candidate_id })).window_open, true, "they wrote, so a typed reply is allowed");
    assert.deepEqual(await decide({ phone: first, action: "add", recruiter_uid: "recruiter", name: "Synthetic Walker" }), { state: "gone" });
    await write(first, "Thanks");
    assert.deepEqual((await list()).map((row) => row.phone), [second], "the next message goes to the lead");

    // Not a candidate: hidden until they write again.
    assert.deepEqual(await decide({ phone: second, action: "ignore" }), { state: "ignored" });
    assert.deepEqual(await list(), []);
    await write(second, "Is this the job office?");
    assert.equal((await list())[0].total, 2);

    // A recruiter who adds the number gets the messages too, and an earlier STOP is kept.
    await write(third, "Hi");
    await write(third, "Stop.");
    const own = await call("recruiter2", "phase2_recruiter_add_lead", { name: "Synthetic Third", phone: "9000000813" });
    assert.equal(own.outcome, "created");
    assert.equal(await one("select state x from crm.whatsapp_consents where candidate_id=$1", [own.candidate_id]), "stopped");
    assert.equal((await call("recruiter2", "phase2_whatsapp", { id: own.candidate_id })).blocked, "stopped");

    // Do Not Call stays closed, and one number cannot flood the list.
    await db.exec("insert into crm.opt_out values('phone','" + fourth + "')");
    for (let i = 0; i < 32; i += 1) await write(fourth, "Message " + i);
    assert.deepEqual((await list()).filter((row) => row.phone === fourth).map((row) => [row.total, row.messages.length]), [[30, 5]]);
    assert.deepEqual(await decide({ phone: fourth, action: "add", recruiter_uid: "recruiter", name: "Synthetic Fourth" }), { state: "do_not_call" });
    assert.equal(await one("select count(*)::int x from crm.contact_keys where value=$1", [fourth]), 0);

    for (const role of ["anon", "authenticated", "service_role"]) {
      assert.equal(await one("select has_table_privilege($1,'crm.whatsapp_unknown','select') x", [role]), false);
      assert.equal(await one("select has_function_privilege($1,'crm.whatsapp_unknown_list(crm.members)','execute') x", [role]), false);
    }
  } finally {
    await db.close();
  }
});
