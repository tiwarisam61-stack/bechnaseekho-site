import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createIntegrationDatabase, operation } from "../scripts/crm-integration/database.mjs";

const migration = (name) => readFile(new URL("../supabase/migrations/" + name, import.meta.url), "utf8");

test("management removes a joined entry without deleting the candidate, and the candidate can be booked again", async () => {
  const db = await createIntegrationDatabase();
  try {
    await db.exec(`
      alter table crm.candidates add column candidate_number bigint generated always as identity;
      create function crm.candidate_code(numeric) returns text language sql as $$ select 'CS-' || lpad($1::text,6,'0') $$;
      create function crm.calling_enabled() returns boolean language sql as $$ select true $$;
      create function crm.active_lead(uuid) returns boolean language sql as $$ select true $$;
      -- Same shape as the staging tables these features read; created here because their full migrations are not loaded.
      create table crm.team_handoffs (
        id bigint generated always as identity primary key,
        candidate_id uuid not null references crm.candidates(id),
        leader_uid text not null references crm.members(uid),
        actor_uid text not null references crm.members(uid),
        reason text not null,
        started_at timestamptz not null default now(),
        ended_at timestamptz
      );
      create table crm.call_interactions (
        id uuid primary key,
        candidate_id uuid not null references crm.candidates(id),
        recruiter_uid text not null references crm.members(uid),
        leader_uid text references crm.members(uid),
        team text not null,
        outcome text not null,
        notes text,
        created_at timestamptz not null default clock_timestamp()
      );
    `);
    for (const name of [
      "20261212004400_local_recruiter_interviews_and_joins.sql",
      "20261220006600_local_management_joined_candidate_entry.sql",
      "20261220006700_local_joined_candidate_recruiter.sql",
      "20261220006800_local_joined_candidate_removal.sql",
    ]) await db.exec(await migration(name));
    const call = (actor, op, input) => operation(db, actor, op, input);
    const count = async (sql, params = []) => (await db.query(sql, params)).rows[0].n;
    const today = (await db.query("select (now() at time zone 'Asia/Kolkata')::date::text as day")).rows[0].day;
    const shift = async (days) => (await db.query("select ($1::date + $2::int)::text as day", [today, days])).rows[0].day;

    const created = await call("management", "phase2_joined_candidate_create", {
      name: "Synthetic Removal One", phone: "9000000701", email: "removal.one@example.com", city: "Synthetic City",
      current_salary: "24000", interview_date: await shift(-5), joined_on: await shift(-1),
      recruiter_uid: "recruiter", company: "Synthetic Employer",
    });
    assert.equal(created.outcome, "created");
    const candidate = created.candidate_id;
    await assert.rejects(call("management", "phase2_joined_candidate_create", {
      name: "Too Long Company", email: "long.company@example.com", joined_on: await shift(-1),
      recruiter_uid: "recruiter", company: "x".repeat(121),
    }), { code: "22023" });

    // History that removal must leave alone.
    await db.query("insert into crm.assignments(candidate_id,recruiter,actor,reason) values($1,'recruiter','management','Fixture')", [candidate]);
    await db.query("insert into crm.team_handoffs(candidate_id,leader_uid,actor_uid,reason) values($1,'leader','management','Fixture')", [candidate]);
    await db.query(`insert into crm.call_interactions(id,candidate_id,recruiter_uid,leader_uid,team,outcome,notes)
      values(gen_random_uuid(),$1,'recruiter','leader','North','Answered','Synthetic call')`, [candidate]);
    const before = (await db.query("select name,team,fields,restriction from crm.candidates where id=$1", [candidate])).rows[0];

    const [listed] = await call("management", "phase2_joined_candidates", {});
    assert.equal(listed.candidate_id, candidate);
    assert.equal(listed.company, "Synthetic Employer");
    assert.equal((await call("recruiter", "phase2_joined_candidates", {}))[0].candidate_id, candidate);

    // Only active Management may remove, including through direct API calls.
    for (const actor of ["recruiter", "recruiter2", "leader", "marketing", "disabled", "other", "unknown-user"]) {
      await assert.rejects(call(actor, "phase2_joined_candidate_remove", { candidate_id: candidate }), { code: "42501" });
    }
    for (const bad of [{}, { candidate_id: "not-a-uuid" }, { candidate_id: "00000000-0000-4000-8000-000000000999" },
      { candidate_id: candidate, reason: "x".repeat(301) }]) {
      await assert.rejects(call("management", "phase2_joined_candidate_remove", bad), { code: "22023" });
    }
    assert.equal(await count("select count(*)::int as n from crm.joined_candidate_removals"), 0);

    const removed = await call("management", "phase2_joined_candidate_remove", { candidate_id: candidate, reason: "  Entered by mistake  " });
    assert.equal(removed.outcome, "removed");
    assert.deepEqual(await call("management", "phase2_joined_candidate_remove", { candidate_id: candidate }), { outcome: "not_joined" });

    // Gone from Joined Candidates for everyone.
    assert.deepEqual(await call("management", "phase2_joined_candidates", {}), []);
    assert.deepEqual(await call("recruiter", "phase2_joined_candidates", {}), []);

    // Candidate and its history are untouched; the entry is kept and only marked removed.
    assert.deepEqual((await db.query("select name,team,fields,restriction from crm.candidates where id=$1", [candidate])).rows[0], before);
    assert.equal(await count("select count(*)::int as n from crm.assignments where candidate_id=$1 and ended_at is null and recruiter='recruiter'", [candidate]), 1);
    assert.equal(await count("select count(*)::int as n from crm.team_handoffs where candidate_id=$1 and ended_at is null", [candidate]), 1);
    assert.equal(await count("select count(*)::int as n from crm.call_interactions where candidate_id=$1", [candidate]), 1);
    assert.equal(await count("select count(*)::int as n from crm.audit where action='add joined candidate' and subject=$1", [candidate]), 1);
    const entry = (await db.query("select removed_by,removed_at is not null as removed,joined_on::text from crm.joined_candidate_entries where candidate_id=$1", [candidate])).rows[0];
    assert.deepEqual(entry, { removed_by: "management", removed: true, joined_on: await shift(-1) });

    // Audit: crm.audit row plus the detailed removal record.
    assert.equal(await count("select count(*)::int as n from crm.audit where action='remove joined candidate' and subject=$1 and actor='management'", [candidate]), 1);
    const record = (await db.query(`select candidate_id,removed_by,removed_at is not null as stamped,previous_joined_status,company,
      recruiter_label,team_leader_label,reason,entry_snapshot->>'joined_on' as joined_on from crm.joined_candidate_removals where id=$1`,
      [removed.removal_id])).rows[0];
    assert.deepEqual(record, {
      candidate_id: candidate, removed_by: "management", stamped: true, previous_joined_status: "Joined",
      company: "Synthetic Employer", recruiter_label: "Synthetic Recruiter", team_leader_label: "Synthetic Team Leader",
      reason: "Entered by mistake", joined_on: await shift(-1),
    });

    // The candidate can be booked again.
    const tomorrow = await shift(1);
    assert.equal(await call("recruiter", "phase2_interview_schedule", {
      id: candidate, company: "Synthetic Employer", role_title: "Synthetic Role", interview_at: tomorrow + "T11:00",
    }), "saved");
    const interviews = await call("management", "phase2_candidate_interviews", { id: candidate });
    assert.equal(interviews.length, 1);
    assert.equal(interviews[0].company, "Synthetic Employer");
  } finally {
    await db.close();
  }
});
