import assert from "node:assert/strict";
import { test } from "node:test";
import { operation } from "../scripts/crm-integration/database.mjs";
import { createCallingFixture, migration } from "./fixtures/calling.mjs";

const DEVICE = "2d6f0d6e-8f55-4c8b-9a51-1f0e2a7d3c31";

test("corrected numbers, pinned notes, job messages and city/role from the phone", async () => {
  const { db, lead, one } = await createCallingFixture();
  try {
    const power = await migration("20261223008600_local_dialer_power_controls.sql");
    const voice = await migration("20261218006200_local_live_voice_calls.sql");
    // Stand-ins for the parts of the staging calling schema these features sit on.
    await db.exec(`
      create table if not exists crm.dialer_devices(recruiter text);
      alter table crm.dialer_devices add column if not exists device_key uuid;
      create table if not exists crm.dialer_test_destinations(candidate_id uuid primary key,phone text,channels text[]);
      alter table crm.dialer_commands add column if not exists updated_at timestamptz;
      alter table crm.call_claims add column if not exists id uuid default gen_random_uuid();
      create unique index if not exists claims_candidate on crm.call_claims(candidate_id);
      create unique index if not exists interviews_id on crm.recruitment_interviews(id);
      alter table crm.recruitment_interviews add column if not exists role_title text;
      create table if not exists crm.requirements(id uuid primary key default gen_random_uuid(),company text,role_title text,city text,salary text,status text default 'Open');
      create or replace function crm.in_scope(caller crm.members,recruiter text) returns boolean language sql as $$ select true $$;
      create function crm.dialer_caller(actor_uid text,input jsonb) returns crm.members language sql as $$ select crm.pilot_member($1) $$;
      ${power.slice(power.indexOf("create function crm.dialer_lead_card"), power.indexOf("create function crm.dialer_hand_back"))}
      ${voice}
      update crm.dialer_voice_config set live_calls=true;
      alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_test_base;
      alter function public.careersync_crm_test_base(text,text,jsonb) set schema crm;
      create function public.careersync_crm(actor_uid text,operation text,input jsonb default '{}') returns jsonb
      language plpgsql security definer set search_path='' as $$
      begin
        if operation='phase3_android_queue_message' then return input;
        elsif operation='phase3_android_poll' then
          return jsonb_build_object('outcome_request',(select jsonb_build_object('id',d.id) from crm.dialer_commands d where d.recruiter=$1 limit 1));
        end if;
        return crm.careersync_crm_test_base(actor_uid,operation,input);
      end; $$;
    `);
    for (const name of ["20261221007600_local_live_messages.sql", "20261221007700_local_contact_block_reason.sql",
      "20261221007800_local_website_resume_sync.sql", "20261224008800_local_interview_confirm_call_details.sql",
      "20261226009300_local_lead_numbers_pinned_notes_job_message.sql"]) await db.exec(await migration(name));

    const call = (actor, name, input = {}) => operation(db, actor, name, input);
    const mine = await lead("Synthetic Mine", { status: "Wrong Number" });
    const other = await lead("Synthetic Other", { recruiter: "recruiter2" });
    const phoneOf = (id) => one("select min(value) x from crm.contact_keys where candidate_id=$1 and kind='phone'", [id]);
    const status = () => one("select contact_status x from crm.candidates where id=$1", [mine]);
    const number = (phone, actor = "recruiter", id = mine) => call(actor, "phase2_lead_number", { id, phone });
    const dial = async () => {
      const claim = await one(`insert into crm.call_claims(candidate_id,actor_uid,expires_at) values($1,'recruiter',now()+interval '5 minutes')
        on conflict(candidate_id) do update set expires_at=excluded.expires_at returning id x`, [mine]);
      return (await one("select crm.prepare_test_dial('recruiter',$1::jsonb) x", [JSON.stringify({ id: mine, claim_id: claim })]))?.uri;
    };
    const old = await phoneOf(mine);

    // ---------- Numbers ----------
    for (const actor of ["recruiter2", "marketing"]) await assert.rejects(number("9000000777", actor), { code: "42501" });
    assert.deepEqual(await number("12345"), { state: "invalid" });
    assert.deepEqual(await number(await phoneOf(other)), { state: "in_use" });
    await db.query("insert into crm.opt_out values('phone','+919000000778')");
    assert.deepEqual(await number("9000000778"), { state: "do_not_call" });
    assert.deepEqual(await number(old), { state: "saved" });
    assert.equal(await status(), "Wrong Number", "the same number again does not make the lead callable");
    assert.deepEqual(await number("90000 00777"), { state: "saved" });
    assert.equal(await status(), "Status Unknown");
    assert.equal(await dial(), "tel:+919000000777", "calls go to the new number");
    assert.equal((await call("recruiter", "detail", { id: mine })).call_number, "+919000000777");
    assert.equal(await one("select crm.test_channel_approved($1,'whatsapp') x", [mine]), true);
    await number(old);
    assert.equal(await dial(), "tel:" + old, "and back to the first one when it is chosen");
    // Without a choice, two numbers are still refused with the real reason.
    await db.query("delete from crm.call_numbers");
    assert.equal(await dial(), undefined);
    assert.equal(await one("select crm.contact_block_reason($1,'call') x", [mine]), "multiple_phones");
    await number("9000000777");
    assert.notEqual(await one("select crm.contact_block_reason($1,'call') x", [mine]), "multiple_phones");
    await number("9000000779"); await number("9000000780");
    assert.deepEqual(await number("9000000781"), { state: "limit" });
    await number("9000000777");

    // The website receives the number in use.
    await db.query("insert into crm.resume_references(object_path,candidate_id) values($1,$2)",
      [`crm-recruiter/${mine}/0f8fad5b-d9cb-469f-a165-70867728950e.pdf`, mine]);
    assert.equal((await one("select public.careersync_website_resume_claim(3) x"))[0].phone, "+919000000777");

    // ---------- Pinned note ----------
    await assert.rejects(call("recruiter2", "phase2_pinned_note", { id: mine, body: "x" }), { code: "42501" });
    await assert.rejects(call("recruiter", "phase2_pinned_note", { id: mine, body: "x".repeat(201) }), { code: "22023" });
    await call("recruiter", "phase2_pinned_note", { id: mine, body: " Only  night shift " });
    assert.equal((await call("management", "detail", { id: mine })).pinned_note.body, "Only night shift");
    assert.equal((await one("select crm.dialer_lead_card($1) x", [mine])).pinned_note, "Only night shift");
    await call("management", "phase2_pinned_note", { id: mine, body: "Call after 6 PM" });
    assert.equal(await one("select count(*)::int x from crm.pinned_notes"), 1);
    await call("recruiter", "phase2_pinned_note", { id: mine, body: "" });
    assert.equal((await call("recruiter", "detail", { id: mine })).pinned_note, null);

    // ---------- Job message ----------
    const job = await one("insert into crm.requirements(company,role_title,city,salary) values('Synthetic Co','Telesales','Noida','₹20,000') returning id x");
    const queued = await call("recruiter", "phase3_android_queue_message", { id: mine, channel: "whatsapp", requirement_id: job, message_text: "typed by browser" });
    assert.match(queued.message_text, /Telesales at Synthetic Co, Noida\. Salary: ₹20,000\./);
    assert.equal("requirement_id" in queued, false);
    assert.equal((await call("recruiter", "phase3_android_queue_message", { id: mine, message_text: "template" })).message_text, "template");
    await assert.rejects(call("management", "phase3_android_queue_message", { requirement_id: job }), { code: "42501" });
    await db.query("update crm.requirements set status='Closed'");
    await assert.rejects(call("recruiter", "phase3_android_queue_message", { requirement_id: job }), { code: "22023" });

    // ---------- City and job role from the phone ----------
    const command = await one(`insert into crm.dialer_commands(id,candidate_id,recruiter,sim_dialed_at,state)
      values(gen_random_uuid(),$1,'recruiter',now(),'dialer_opened') returning id x`, [mine]);
    await call("recruiter", "phase3_android_call_details", { device_key: DEVICE, command_id: command, details: { city: "Noida", preferred_role: "Telesales" } });
    await assert.rejects(call("recruiter", "phase3_android_call_details", { command_id: command, details: { remarks: "x" } }), { code: "22023" });
    assert.deepEqual((await call("recruiter", "phase3_android_poll")).outcome_request.details, { city: "Noida", preferred_role: "Telesales" });
    const card = await one("select crm.dialer_lead_card($1) x", [mine]);
    assert.deepEqual([card.city, card.preferred_role], ["Noida", "Telesales"]);
  } finally {
    await db.close();
  }
});
