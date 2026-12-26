import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createIntegrationDatabase, operation } from "../scripts/crm-integration/database.mjs";

const migration = (name) => readFile(new URL("../supabase/migrations/" + name, import.meta.url), "utf8");
const DEVICE = "2d6f0d6e-8f55-4c8b-9a51-1f0e2a7d3c31";

async function setup() {
  const db = await createIntegrationDatabase();
  // Stand-ins for the staging calling schema (20261204002600 onward) with the columns these features read.
  await db.exec(`
    alter table crm.candidates add column candidate_number bigint generated always as identity;
    create function crm.candidate_code(numeric) returns text language sql as $$ select 'CS-' || lpad($1::text,6,'0') $$;
    create function crm.calling_enabled() returns boolean language sql as $$ select true $$;
    create function crm.active_lead(uuid) returns boolean language sql as $$ select true $$;
    create table crm.dialer_devices(recruiter text primary key, device_key uuid unique, last_seen timestamptz);
    create table crm.call_claims(id uuid primary key default gen_random_uuid(), candidate_id uuid, actor_uid text, expires_at timestamptz);
    create table crm.call_interactions(id uuid primary key, candidate_id uuid, recruiter_uid text, outcome text,
      created_at timestamptz default now());
    create table crm.dialer_commands(id uuid primary key default gen_random_uuid(), recruiter text, candidate_id uuid,
      claim_id uuid unique, expires_at timestamptz, state text default 'dialer_opened', updated_at timestamptz default now(),
      sim_dialed_at timestamptz, sim_disconnected_at timestamptz);
    create table crm.dialer_call_telemetry(command_id uuid primary key, state text, segments jsonb);
    create table crm.candidate_callbacks(candidate_id uuid, scheduled_at timestamptz, replaced_at timestamptz);
    create table crm.dialer_message_requests(id uuid primary key default gen_random_uuid(), recruiter text, device_key uuid,
      candidate_id uuid, claim_id uuid, channel text, created_at timestamptz default clock_timestamp(), expires_at timestamptz,
      opened_at timestamptz, message_text text);
    create table crm.test_numbers(candidate_id uuid primary key);
    -- Stand-in for crm.prepare_test_dial: assigned, open reservation, approved test number.
    create function crm.prepare_test_dial(actor text, input jsonb) returns jsonb language plpgsql set search_path='' as $$
    begin
      if not exists(select 1 from crm.call_claims q where q.id=(input->>'claim_id')::uuid and q.actor_uid=actor
        and q.expires_at>clock_timestamp()) then raise insufficient_privilege; end if;
      if not exists(select 1 from crm.test_numbers t where t.candidate_id=(input->>'id')::uuid) then return 'null'; end if;
      return jsonb_build_object('uri','tel:+919000000001','expires_at',clock_timestamp()+interval '10 minutes');
    end;
    $$;
  `);
  await db.exec(await migration("20261212004500_local_recruiter_daily_calling.sql"));
  await db.exec(await migration("20261221007400_local_dialer_followup_and_my_day.sql"));
  return db;
}

// Runs My day at a fixed noon, so "20 minutes ago" is always the same day whatever time the test runs.
// The date is in the past: anything still reading the real clock would count nothing and fail the test.
async function fixClock(db) {
  await db.exec("create function crm.test_now() returns timestamptz language sql immutable as $$ select '2026-01-15 12:00+05:30'::timestamptz $$");
  for (const name of ["recruiter_my_day", "recruiter_daily_calling"]) {
    const { definition } = (await db.query("select pg_get_functiondef(('crm.'||$1||'(text)')::regprocedure) definition", [name])).rows[0];
    assert.match(definition, /\bnow\(\)|clock_timestamp\(\)/);
    await db.exec(definition.replace(/\bnow\(\)|clock_timestamp\(\)/g, "crm.test_now()"));
  }
}

test("WhatsApp follow-up is queued only for the recruiter's open, unanswered call", async () => {
  const db = await setup();
  try {
    const call = (actor, op, input) => operation(db, actor, op, input);
    await call("management", "create", { name: "Synthetic Followup", phone: "9000000931" });
    await call("management", "create", { name: "Synthetic Followup No Test", phone: "9000000932" });
    const ids = (await db.query("select id,name from crm.candidates where name like 'Synthetic Followup%' order by name")).rows;
    const [one, noTest] = ids.map((row) => row.id);
    await db.query("insert into crm.test_numbers values($1)", [one]);
    await db.query("insert into crm.dialer_devices(recruiter,device_key) values('recruiter',$1)", [DEVICE]);
    const command = async (candidate, actor = "recruiter") => {
      const claim = (await db.query("insert into crm.call_claims(candidate_id,actor_uid,expires_at) values($1,$2,now()+interval '15 minutes') returning id",
        [candidate, actor])).rows[0].id;
      return (await db.query("insert into crm.dialer_commands(recruiter,candidate_id,claim_id,sim_dialed_at) values($1,$2,$3,now()) returning id,claim_id",
        [actor, candidate, claim])).rows[0];
    };
    const text = "Hi, this is the CareerSync recruitment team. We tried reaching you about a job opportunity.";
    const first = await command(one);
    const followup = (input = {}) => call("recruiter", "phase3_android_followup_message",
      { device_key: DEVICE, command_id: first.id, message_text: text, ...input });

    await assert.rejects(followup({ device_key: "2d6f0d6e-8f55-4c8b-9a51-1f0e2a7d3c39" }), { code: "42501" });
    await assert.rejects(call("management", "phase3_android_followup_message", { device_key: DEVICE, command_id: first.id, message_text: text }), { code: "42501" });
    await assert.rejects(followup({ message_text: "" }), { code: "22023" });
    await assert.rejects(followup({ message_text: "x".repeat(501) }), { code: "22023" });

    const queued = await followup();
    assert.equal(queued.state, "queued");
    assert.equal((await followup()).id, queued.id, "a retry reuses the same draft");
    const [draft] = (await db.query("select * from crm.dialer_message_requests")).rows;
    assert.equal(draft.channel, "whatsapp");
    assert.equal(draft.message_text, text);
    assert.equal(draft.claim_id, first.claim_id);

    // No approved test number on staging: nothing queued.
    const other = await command(noTest);
    assert.deepEqual(await followup({ command_id: other.id }), { state: "unavailable" });
    // Once the outcome is saved the reservation is closed for follow-ups.
    await db.query("insert into crm.call_interactions(id,candidate_id,recruiter_uid,outcome) values($1,$2,'recruiter','Not Answered')",
      [first.claim_id, one]);
    await assert.rejects(followup(), { code: "42501" });
    assert.equal((await db.query("select count(*)::int as n from crm.dialer_message_requests")).rows[0].n, 1);
  } finally {
    await db.close();
  }
});

test("My day adds talk time, callbacks and targets; Management sets targets", async () => {
  const db = await setup();
  try {
    await fixClock(db);
    const call = (actor, op, input) => operation(db, actor, op, input);
    await call("management", "create", { name: "Synthetic Day One", phone: "9000000941" });
    await call("management", "create", { name: "Synthetic Day Two", phone: "9000000942" });
    const [one, two] = (await db.query("select id from crm.candidates where name like 'Synthetic Day%' order by name")).rows.map((r) => r.id);
    for (const id of [one, two]) {
      await db.query("insert into crm.assignments(candidate_id,recruiter,actor,reason) values($1,'recruiter','management','Fixture')", [id]);
    }
    // Two dialled calls today: one answered with 95 s of talk in two segments, one unanswered.
    const answered = (await db.query(`insert into crm.dialer_commands(recruiter,candidate_id,claim_id,sim_dialed_at,sim_disconnected_at)
      values('recruiter',$1,gen_random_uuid(),crm.test_now()-interval '20 minutes',crm.test_now()-interval '17 minutes') returning id,claim_id`, [one])).rows[0];
    await db.query(`insert into crm.dialer_call_telemetry values($1,'ended',jsonb_build_array(
      jsonb_build_array(crm.test_now()-interval '19 minutes', crm.test_now()-interval '18 minutes'),
      jsonb_build_array(crm.test_now()-interval '18 minutes'+interval '10 seconds', crm.test_now()-interval '18 minutes'+interval '45 seconds')))`, [answered.id]);
    await db.query("insert into crm.call_interactions(id,candidate_id,recruiter_uid,outcome,created_at) values($1,$2,'recruiter','Answered',crm.test_now()-interval '16 minutes')",
      [answered.claim_id, one]);
    const missed = (await db.query(`insert into crm.dialer_commands(recruiter,candidate_id,claim_id,sim_dialed_at,sim_disconnected_at)
      values('recruiter',$1,gen_random_uuid(),crm.test_now()-interval '10 minutes',crm.test_now()-interval '9 minutes') returning claim_id`, [two])).rows[0];
    await db.query("insert into crm.call_interactions(id,candidate_id,recruiter_uid,outcome,created_at) values($1,$2,'recruiter','Not Answered',crm.test_now()-interval '8 minutes')",
      [missed.claim_id, two]);
    // Callbacks today: candidate one was due 25 minutes ago and has been called; candidate two is due later.
    await db.query("insert into crm.candidate_callbacks values($1, crm.test_now()-interval '25 minutes', crm.test_now()-interval '16 minutes')", [one]);
    await db.query("insert into crm.candidate_callbacks values($1, crm.test_now()+interval '1 hour', null)", [two]);

    const day = await call("recruiter", "phase2_my_day", {});
    assert.equal(day.total_dials, 2);
    assert.equal(day.connected_calls, 1);
    assert.equal(day.talk_seconds, 95);
    assert.equal(day.callbacks_done, 1);
    assert.equal(day.callbacks_pending, 1);
    assert.deepEqual([day.target_dials, day.target_connected, day.target_talk_minutes], [80, 25, 60]);
    await assert.rejects(call("management", "phase2_my_day", {}), { code: "42501" });

    // Targets: Management only; a recruiter override wins over the default; clearing restores it.
    await assert.rejects(call("recruiter", "phase2_calling_targets_set", { dials: 1, connected: 1, talk_minutes: 1 }), { code: "42501" });
    await assert.rejects(call("management", "phase2_calling_targets_set", { recruiter: "marketing", dials: 1, connected: 1, talk_minutes: 1 }), { code: "22023" });
    await assert.rejects(call("management", "phase2_calling_targets_set", { dials: -1, connected: 1, talk_minutes: 1 }), { code: "22023" });
    assert.equal(await call("management", "phase2_calling_targets_set", { recruiter: "recruiter", dials: 50, connected: 15, talk_minutes: 45 }), "saved");
    const updated = await call("recruiter", "phase2_my_day", {});
    assert.deepEqual([updated.target_dials, updated.target_connected, updated.target_talk_minutes], [50, 15, 45]);
    const targets = await call("management", "phase2_calling_targets", {});
    assert.equal(targets.length, 2);
    assert.equal(targets[0].recruiter, null);
    assert.equal(await call("management", "phase2_calling_targets_set", { recruiter: "recruiter", clear: "true" }), "saved");
    assert.equal((await call("recruiter", "phase2_my_day", {})).target_dials, 80);
    await assert.rejects(call("management", "phase2_calling_targets_set", { clear: "true" }), { code: "22023" });
  } finally {
    await db.close();
  }
});
