import assert from "node:assert/strict";
import { test } from "node:test";
import { operation } from "../scripts/crm-integration/database.mjs";
import { createCallingFixture, migration } from "./fixtures/calling.mjs";

test("Selected candidates until they join, and no-show recovery", async () => {
  const { db, lead, one } = await createCallingFixture();
  try {
    // The parts of the staging schema this sits on; the real interview, outcome and pending-work code runs.
    const board = await migration("20261221008100_local_requirements_followups_funnel.sql");
    const outcomes = await migration("20261221007100_local_interview_outcomes_and_today.sql");
    const work = await migration("20261226009200_local_lead_requests_pending_work_matches.sql");
    await db.exec(`
      drop table if exists crm.interview_outcomes, crm.recruitment_interviews cascade;
      drop function if exists crm.placements() cascade;
      drop function if exists crm.in_scope(crm.members,text) cascade;
      drop function if exists crm.management_all_interviews(crm.members,jsonb) cascade;
      create table if not exists crm.joined_candidate_entries(candidate_id uuid,joined_on date,recruiter_uid text,company text,removed_at timestamptz);
      create table if not exists crm.candidate_callbacks(candidate_id uuid,scheduled_at timestamptz,replaced_at timestamptz);
      create table if not exists crm.application_status(candidate_id uuid,status text,application_id uuid);
    `);
    const pipeline = await migration("20261212004400_local_recruiter_interviews_and_joins.sql");
    await db.exec(pipeline.replace(/create function/g, "create or replace function"));
    await db.exec(outcomes.replace(/create function/g, "create or replace function"));
    await db.exec(board.slice(board.indexOf("create function crm.placements"), board.indexOf("create function crm.requirements_ops") > 0
      ? board.indexOf("create function crm.requirements_ops") : board.indexOf("create or replace function crm.requirements_ops")));
    await db.exec(work.slice(work.indexOf("create function crm.pending_work"), work.indexOf("-- Places in a free-text location")).replace("create function", "create or replace function"));
    await db.exec(`
      alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_test_base;
      alter function public.careersync_crm_test_base(text,text,jsonb) set schema crm;
      create function public.careersync_crm(actor_uid text,operation text,input jsonb default '{}') returns jsonb
      language plpgsql security definer set search_path='' as $$ begin
        if operation='phase2_pending_work' then return crm.pending_work(crm.pilot_member(actor_uid)); end if;
        return crm.careersync_crm_test_base(actor_uid,operation,input); end; $$;`);

    const call = (actor, name, input = {}) => operation(db, actor, name, input);
    const day = (offset) => one("select ((now() at time zone 'Asia/Kolkata')::date+$1::int)::text x", [offset]);
    const book = async (id, company = "Synthetic Co") => {
      await call("recruiter", "phase2_interview_schedule", { id, company, role_title: "Telesales", interview_at: (await day(2)) + "T11:00" });
      const meeting = await one("select id x from crm.recruitment_interviews where candidate_id=$1 and company=$2", [id, company]);
      await db.query("update crm.recruitment_interviews set interview_at=now()-interval '2 days' where id=$1", [meeting]);
      return meeting;
    };
    // An older no-show, recorded before this change, is counted too.
    const old = await lead("Synthetic Old");
    await call("recruiter", "phase2_interview_outcome", { interview_id: await book(old), outcome: "No-show" });
    await db.exec(await migration("20261227009500_local_selected_joining_no_show_recovery.sql"));
    assert.equal(await one("select count(*)::int x from crm.no_shows where candidate_id=$1", [old]), 1);

    // ---------- Selected, not joined yet ----------
    const chosen = await lead("Synthetic Chosen"), meeting = await book(chosen);
    const plan = (input, actor = "recruiter") => call(actor, "phase2_joining_plan", { interview_id: meeting, ...input });
    const row = async (actor = "recruiter") => (await call(actor, "phase2_selected")).rows.find((item) => item.candidate_id === chosen);
    await assert.rejects(plan({ action: "date", expected_on: await day(5) }), { code: "42501" }, "only once Selected");
    await call("recruiter", "phase2_interview_outcome", { interview_id: meeting, outcome: "Selected" });
    assert.deepEqual([(await row()).stage, (await row()).risks], ["no_date", []]);
    assert.equal((await call("recruiter", "phase2_recruiter_today")).joinings_due.length, 1);
    await assert.rejects(plan({ action: "confirmed" }), { code: "22023" });
    for (const expected_on of [await day(-1), await day(181), "2026-02-31", "soon", undefined]) {
      await assert.rejects(plan({ action: "date", expected_on }), { code: "22023" });
    }
    await assert.rejects(plan({ action: "date", expected_on: await day(5) }, "recruiter2"), { code: "42501" });
    await plan({ action: "date", expected_on: await day(5), salary: "₹18,000" });
    assert.deepEqual([(await row()).stage, (await row()).call_due, (await row()).salary], ["upcoming", await day(2), "₹18,000"]);
    assert.equal((await call("recruiter", "phase2_recruiter_today")).joinings_due.length, 0);

    // Each reminder comes up once: 3 days before, the day before, then the joining day.
    const at = async (expected, checked) => {
      await db.query("update crm.joining_plans set expected_on=$1,checked_on=$2 where interview_id=$3", [await day(expected), await day(checked), meeting]);
      const { stage, risks } = await row();
      return [stage, risks];
    };
    assert.deepEqual(await at(3, -1), ["due", []]);
    await plan({ action: "confirmed" });
    assert.deepEqual([(await row()).stage, (await row()).call_due], ["upcoming", await day(2)]);
    assert.deepEqual(await at(1, -3), ["due", ["Reminder call missed"]]);
    assert.deepEqual(await at(1, -1), ["due", []]);
    assert.deepEqual(await at(0, -1), ["due", []]);
    assert.deepEqual(await at(-2, -3), ["due", ["Reminder call missed"]]);
    await plan({ action: "confirmed" });
    assert.equal((await row()).stage, "waiting");
    assert.deepEqual(await at(-5, -1), ["waiting", ["Joining not confirmed"]]);
    await plan({ action: "date", expected_on: await day(0) });
    assert.equal((await row()).stage, "due", "joining today still needs today's call");
    await plan({ action: "date", expected_on: await day(4) });
    assert.deepEqual((await row("management")).risks, ["Date changed 2 times"]);
    assert.equal(await row("recruiter2"), undefined);

    await assert.rejects(plan({ action: "backed_out" }), { code: "22023" });
    await plan({ action: "backed_out", reason: "Got another job" });
    assert.deepEqual([(await row("management")).stage, (await row("management")).reason], ["backed_out", "Got another job"]);
    await plan({ action: "date", expected_on: await day(6) });
    assert.deepEqual([(await row()).stage, (await row()).reason], ["upcoming", null]);
    const shown = await call("recruiter", "phase2_candidate_interviews", { id: chosen });
    assert.deepEqual([shown[0].joining.expected_on, shown[0].no_shows], [await day(6), 0]);
    await call("management", "phase2_interview_joined", { id: chosen, interview_id: meeting, joined_on: await day(0) });
    assert.equal(await row("management"), undefined, "joined candidates leave the list");
    await assert.rejects(plan({ action: "confirmed" }), { code: "42501" });

    // ---------- No-shows ----------
    const absent = await lead("Synthetic Absent"), missed = await book(absent);
    const outcome = (value) => call("recruiter", "phase2_interview_outcome", { interview_id: missed, outcome: value });
    const count = () => one("select crm.no_show_count($1) x", [absent]);
    await outcome("No-show");
    await outcome("No-show");
    assert.equal(await count(), 1, "saving twice counts once");
    await outcome("Selected");
    await plan({ interview_id: missed, action: "date", expected_on: await day(5) });
    await outcome("No-show");
    assert.deepEqual([await count(), await one("select count(*)::int x from crm.joining_plans where interview_id=$1", [missed])], [1, 0]);
    let [pending] = (await call("recruiter", "phase2_pending_work")).missed.rows.filter((item) => item.candidate_id === absent);
    assert.deepEqual([pending.interview_id, pending.no_shows], [missed, 1]);
    const today = async () => (await call("recruiter", "phase2_recruiter_today")).no_shows_due.map((item) => item.candidate_id);
    assert.ok((await today()).includes(absent));
    await db.query("insert into crm.call_interactions(id,candidate_id,recruiter_uid,outcome,created_at) values(gen_random_uuid(),$1,'recruiter','Not Answered',clock_timestamp())", [absent]);
    assert.ok(!(await today()).includes(absent), "called back");
    // Rebooking clears the outcome but keeps the history.
    await call("recruiter", "phase2_interview_schedule", { id: absent, interview_id: missed, company: "Synthetic Co", role_title: "Telesales", interview_at: (await day(3)) + "T11:00" });
    assert.equal(await count(), 1);
    assert.equal((await call("recruiter", "phase2_pending_work")).missed.rows.some((item) => item.candidate_id === absent), false);
    await db.query("update crm.recruitment_interviews set interview_at=now()-interval '1 hour' where id=$1", [missed]);
    await outcome("No-show");
    [pending] = (await call("recruiter", "phase2_pending_work")).missed.rows.filter((item) => item.candidate_id === absent);
    assert.equal(pending.no_shows, 2);
    assert.equal(await one("select has_function_privilege('anon','public.careersync_crm(text,text,jsonb)','execute') x"), false);
  } finally {
    await db.close();
  }
});
