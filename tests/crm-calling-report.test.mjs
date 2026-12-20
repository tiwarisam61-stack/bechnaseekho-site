import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createIntegrationDatabase, operation } from "../scripts/crm-integration/database.mjs";

const migration = (name) => readFile(new URL("../supabase/migrations/" + name, import.meta.url), "utf8");

test("calling report: totals, recruiter-wise and day-wise rows, scoped by role", async () => {
  const db = await createIntegrationDatabase();
  try {
    // Stand-ins for the staging calling schema, with the columns the report reads.
    await db.exec(`
      create function crm.calling_enabled() returns boolean language sql as $$ select true $$;
      create table crm.dialer_commands(id uuid primary key default gen_random_uuid(), recruiter text, candidate_id uuid,
        claim_id uuid unique default gen_random_uuid(), sim_dialed_at timestamptz, sim_disconnected_at timestamptz);
      create table crm.call_interactions(id uuid primary key, candidate_id uuid, recruiter_uid text, outcome text,
        created_at timestamptz default now());
      create table crm.dialer_call_telemetry(command_id uuid primary key, state text, observed_at timestamptz,
        active_since timestamptz, segments jsonb not null default '[]');
      create table crm.recruitment_interviews(id uuid primary key default gen_random_uuid(), recruiter_uid text, arranged_at timestamptz);
      insert into crm.members(uid,role,team,label) values('south1','recruiter','South','Synthetic South Recruiter');
    `);
    await db.exec(await migration("20261221007500_local_calling_report.sql"));
    const call = (actor, input = {}) => operation(db, actor, "phase2_calling_report", input);
    const { rows: [{ today, yesterday, start }] } = await db.query(`select (now() at time zone 'Asia/Kolkata')::date::text as today,
      ((now() at time zone 'Asia/Kolkata')::date-1)::text as yesterday,
      (now() at time zone 'Asia/Kolkata')::date::timestamp at time zone 'Asia/Kolkata' as start`);
    await call("management", {}); // empty day works
    await operation(db, "management", "create", { name: "Synthetic Report Lead", phone: "9000000951" });
    const candidate = (await db.query("select id from crm.candidates where name='Synthetic Report Lead'")).rows[0].id;
    const dial = async (recruiter, at, outcome, talk) => {
      const row = (await db.query("insert into crm.dialer_commands(recruiter,candidate_id,sim_dialed_at,sim_disconnected_at) values($1,$2,$3,$3::timestamptz+interval '3 minutes') returning id,claim_id",
        [recruiter, candidate, at])).rows[0];
      if (outcome) await db.query("insert into crm.call_interactions values($1,$2,$3,$4,$5)", [row.claim_id, candidate, recruiter, outcome, at]);
      if (talk) await db.query(`insert into crm.dialer_call_telemetry(command_id,state,observed_at,segments)
        values($1,'ended',$2::timestamptz+interval '3 minutes',jsonb_build_array(jsonb_build_array($2::timestamptz+interval '10 seconds',$2::timestamptz+interval '10 seconds'+make_interval(secs=>$3))))`,
        [row.id, at, talk]);
    };
    const at = (minutes) => new Date(new Date(start).getTime() + minutes * 60_000).toISOString();
    await dial("recruiter", at(60), "Answered", 95);
    await dial("recruiter", at(70), "Not Answered");
    await dial("recruiter", at(-120), "Busy"); // yesterday
    await dial("recruiter", at(-121), "Interested", 40); // yesterday
    // A saved outcome with no SIM dial (desktop call) counts once.
    await db.query("insert into crm.call_interactions values(gen_random_uuid(),$1,'recruiter2','Interested',$2)", [candidate, at(80)]);
    await dial("south1", at(90), "Answered", 30);
    await db.query("insert into crm.recruitment_interviews(recruiter_uid,arranged_at) values('recruiter',$1)", [at(65)]);

    const day = await call("management");
    assert.equal(day.from, today);
    assert.deepEqual(day.totals, { total_dials: 4, unique_dials: 3, connected_calls: 3, unique_connected: 3,
      unanswered: 1, busy: 0, talk_seconds: 125, interviews: 1, recruiters: 3 });
    const recruiter = day.rows.find((row) => row.uid === "recruiter");
    assert.deepEqual([recruiter.total_dials, recruiter.connected_calls, recruiter.talk_seconds, recruiter.unanswered], [2, 1, 95, 1]);
    assert.equal(day.rows.find((row) => row.uid === "recruiter2").connected_calls, 1);
    assert.ok(!day.rows.some((row) => row.uid === "disabled"), "inactive recruiters are not listed");

    const twoDays = await call("management", { from: yesterday, to: today, recruiter: "recruiter" });
    assert.equal(twoDays.rows.length, 1);
    assert.deepEqual([twoDays.totals.total_dials, twoDays.totals.connected_calls, twoDays.totals.busy, twoDays.totals.talk_seconds], [4, 2, 1, 135]);
    assert.deepEqual(twoDays.days.map((d) => [d.day, d.total_dials, d.connected_calls, d.talk_seconds]),
      [[today, 2, 1, 95], [yesterday, 2, 1, 40]]);

    // A recruiter only ever sees their own records, whatever they ask for.
    const own = await call("recruiter", { recruiter: "recruiter2", from: yesterday });
    assert.deepEqual(own.rows.map((row) => row.uid), ["recruiter"]);
    assert.equal(own.totals.total_dials, 4);
    // A Team Leader sees their own team only.
    const north = await call("leader");
    assert.deepEqual(north.rows.map((row) => row.uid).sort(), ["recruiter", "recruiter2"]);
    await assert.rejects(call("leader", { recruiter: "south1" }), { code: "42501" });
    assert.deepEqual((await call("other")).rows.map((row) => row.uid), ["south1"]);
    await assert.rejects(call("marketing"), { code: "42501" });

    for (const input of [{ from: "2026-13-01" }, { from: today, to: yesterday }, { to: "2999-01-01" },
      { from: "2020-01-01", to: today }, { from: "nonsense" }]) {
      await assert.rejects(call("management", input), { code: "22023" }, JSON.stringify(input));
    }
  } finally {
    await db.close();
  }
});
