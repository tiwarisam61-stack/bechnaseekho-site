import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createIntegrationDatabase, operation } from "../scripts/crm-integration/database.mjs";

const migration = (name) => readFile(new URL("../supabase/migrations/" + name, import.meta.url), "utf8");

test("interview outcomes and the recruiter's Today panel", async () => {
  const db = await createIntegrationDatabase();
  try {
    await db.exec(`
      alter table crm.candidates add column candidate_number bigint generated always as identity;
      create function crm.candidate_code(numeric) returns text language sql as $$ select 'CS-' || lpad($1::text,6,'0') $$;
      create function crm.calling_enabled() returns boolean language sql as $$ select true $$;
      create function crm.active_lead(uuid) returns boolean language sql as $$ select true $$;
    `);
    await db.exec(await migration("20261204002300_local_candidate_callbacks.sql"));
    await db.exec(await migration("20261212004400_local_recruiter_interviews_and_joins.sql"));
    await db.exec(await migration("20261220007000_local_management_all_interviews.sql"));
    await db.exec(await migration("20261221007100_local_interview_outcomes_and_today.sql"));
    const call = (actor, op, input) => operation(db, actor, op, input);
    const idOf = async (name) => (await db.query("select id from crm.candidates where name=$1", [name])).rows[0].id;
    const today = (await db.query("select (now() at time zone 'Asia/Kolkata')::date::text as d")).rows[0].d;
    const tomorrow = (await db.query("select ((now() at time zone 'Asia/Kolkata')::date + 1)::text as d")).rows[0].d;

    const names = ["Synthetic Outcome Past", "Synthetic Outcome Today", "Synthetic Outcome Other"];
    for (const [index, name] of names.entries()) {
      await call("management", "create", { name, phone: "900000095" + index });
      await db.query("insert into crm.assignments(candidate_id,recruiter,actor,reason) values($1,$2,'management','Fixture')",
        [await idOf(name), index === 2 ? "recruiter2" : "recruiter"]);
    }
    const past = await idOf("Synthetic Outcome Past");
    const todayLead = await idOf("Synthetic Outcome Today");
    const other = await idOf("Synthetic Outcome Other");

    // Book interviews, then move one into the past (bookings must be in the future).
    for (const [id, who] of [[past, "recruiter"], [todayLead, "recruiter"], [other, "recruiter2"]]) {
      assert.equal(await call(who, "phase2_interview_schedule",
        { id, company: "Policymeta", role_title: "Synthetic Role", interview_at: tomorrow + "T11:00" }), "saved");
    }
    const interviewOf = async (id) => (await db.query("select id from crm.recruitment_interviews where candidate_id=$1", [id])).rows[0].id;
    const pastInterview = await interviewOf(past);
    await db.query("update crm.recruitment_interviews set interview_at=now() - interval '1 day' where candidate_id=$1", [past]);
    await db.query(`update crm.recruitment_interviews set interview_at=
      greatest(now() + interval '1 minute', ((now() at time zone 'Asia/Kolkata')::date + time '23:58') at time zone 'Asia/Kolkata')
      where candidate_id=$1`, [todayLead]);
    await db.query("insert into crm.candidate_callbacks(candidate_id,scheduled_at,booked_by,booked_by_name) values($1,$2,'recruiter','Synthetic Recruiter')",
      [todayLead, today + "T18:30:00+05:30"]);

    // Today panel: own callbacks, today's interviews and outcomes still due.
    let panel = await call("recruiter", "phase2_recruiter_today", {});
    assert.equal(panel.day, today);
    assert.deepEqual(panel.callbacks.map((row) => row.candidate_name), ["Synthetic Outcome Today"]);
    const todayIsOver = (await db.query("select (now() at time zone 'Asia/Kolkata')::time > time '23:57' as late")).rows[0].late;
    if (!todayIsOver) assert.deepEqual(panel.interviews.map((row) => row.candidate_name), ["Synthetic Outcome Today"]);
    assert.deepEqual(panel.outcomes_due.map((row) => row.id), [pastInterview]);
    assert.deepEqual((await call("recruiter2", "phase2_recruiter_today", {})).outcomes_due, []);
    for (const actor of ["management", "leader", "marketing", "disabled"]) {
      await assert.rejects(call(actor, "phase2_recruiter_today", {}), { code: "42501" }, actor);
    }

    // Recording an outcome: only for past interviews, by the assigned recruiter, a leader or Management.
    const upcomingInterview = await interviewOf(todayLead);
    await assert.rejects(call("recruiter", "phase2_interview_outcome", { interview_id: upcomingInterview, outcome: "Selected" }), { code: "22023" });
    await assert.rejects(call("recruiter", "phase2_interview_outcome", { interview_id: pastInterview, outcome: "Maybe" }), { code: "22023" });
    await assert.rejects(call("recruiter", "phase2_interview_outcome", { interview_id: pastInterview, outcome: "Rejected", note: "x".repeat(301) }), { code: "22023" });
    await assert.rejects(call("recruiter2", "phase2_interview_outcome", { interview_id: pastInterview, outcome: "Selected" }), { code: "42501" });
    await assert.rejects(call("marketing", "phase2_interview_outcome", { interview_id: pastInterview, outcome: "Selected" }), { code: "42501" });
    assert.equal(await call("recruiter", "phase2_interview_outcome", { interview_id: pastInterview, outcome: "No-show", note: "Did not attend" }), "saved");
    assert.deepEqual((await call("recruiter", "phase2_recruiter_today", {})).outcomes_due, []);

    // Shown on the profile and in Management's list; Management can correct it.
    let [row] = await call("recruiter", "phase2_candidate_interviews", { id: past });
    assert.deepEqual([row.outcome, row.outcome_note, row.outcome_by], ["No-show", "Did not attend", "Synthetic Recruiter"]);
    assert.equal(await call("management", "phase2_interview_outcome", { interview_id: pastInterview, outcome: "Selected" }), "saved");
    [row] = await call("management", "phase2_candidate_interviews", { id: past });
    assert.deepEqual([row.outcome, row.outcome_note], ["Selected", null]);
    const pastList = await call("management", "phase2_all_interviews", { scope: "past" });
    assert.deepEqual(pastList.map((entry) => entry.interview_status), ["Selected"]);
    const audits = (await db.query("select action from crm.audit where subject=$1 and action like 'record interview outcome%' order by created_at", [past])).rows;
    assert.deepEqual(audits.map((entry) => entry.action), ["record interview outcome: No-show", "record interview outcome: Selected"]);

    // Rescheduling makes the interview upcoming again and clears its outcome.
    assert.equal(await call("recruiter", "phase2_interview_schedule",
      { id: past, interview_id: pastInterview, company: "Policymeta", role_title: "Synthetic Role", interview_at: tomorrow + "T12:00" }), "saved");
    [row] = await call("recruiter", "phase2_candidate_interviews", { id: past });
    assert.equal(row.outcome, null);
    assert.equal((await db.query("select count(*)::int as n from crm.interview_outcomes")).rows[0].n, 0);

    // An interview past its time with no outcome shows as Awaiting outcome to Management.
    await db.query("update crm.recruitment_interviews set interview_at=now() - interval '2 hours' where candidate_id=$1", [other]);
    const awaiting = await call("management", "phase2_all_interviews", { scope: "past" });
    assert.deepEqual(awaiting.map((entry) => [entry.candidate_name, entry.interview_status]), [["Synthetic Outcome Other", "Awaiting outcome"]]);

    // Joined interviews cannot get an outcome.
    await db.query("update crm.recruitment_interviews set joined_on=(now() at time zone 'Asia/Kolkata')::date, joined_confirmed_by='management' where candidate_id=$1", [other]);
    await assert.rejects(call("management", "phase2_interview_outcome", { interview_id: await interviewOf(other), outcome: "Selected" }), { code: "22023" });
  } finally {
    await db.close();
  }
});
