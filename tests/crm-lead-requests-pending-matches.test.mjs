import assert from "node:assert/strict";
import { test } from "node:test";
import { operation } from "../scripts/crm-integration/database.mjs";
import { createCallingFixture, migration } from "./fixtures/calling.mjs";

async function setup() {
  const fixture = await createCallingFixture();
  const { db } = fixture;
  await db.exec(`
    alter table crm.team_handoffs add column if not exists id bigint generated always as identity,
      add column if not exists actor_uid text, add column if not exists reason text;
    alter table crm.recruitment_interviews add column if not exists role_title text, add column if not exists requirement_id uuid;
    create table crm.requirements(id uuid primary key default gen_random_uuid(),company text,role_title text,city text,salary text,status text default 'Open');
  `);
  const direct = await migration("20261204002000_local_management_direct_recruiter.sql");
  await db.exec(direct.slice(0, direct.indexOf("revoke all on function crm.management_direct_assignment")));
  await db.exec(await migration("20261226009200_local_lead_requests_pending_work_matches.sql"));
  return { ...fixture, call: (actor, name, input = {}) => operation(db, actor, name, input) };
}

test("a recruiter requests a lead that is already in the CRM and Management decides", async () => {
  const { db, lead, one, call } = await setup();
  try {
    const held = await lead("Held Lead", { recruiter: "recruiter2" });
    const own = await lead("Own Lead");
    const phoneOf = (id) => one("select value x from crm.contact_keys where candidate_id=$1 and kind='phone'", [id]);
    const ask = { name: "Typed Name", phone: await phoneOf(held), reason: "Candidate called me back" };
    const holder = (id) => one("select max(recruiter) x from crm.assignments where candidate_id=$1 and ended_at is null", [id]);

    for (const actor of ["management", "leader", "marketing"]) await assert.rejects(call(actor, "phase2_lead_request", ask), { code: "42501" });
    await assert.rejects(call("recruiter", "phase2_lead_request", { ...ask, reason: "hi" }), { code: "22023" });
    assert.deepEqual(await call("recruiter", "phase2_lead_request", { ...ask, phone: "9000000999" }), { state: "not_found" });
    assert.deepEqual(await call("recruiter", "phase2_lead_request", { ...ask, phone: await phoneOf(own) }), { state: "yours", candidate_id: own });
    assert.deepEqual(await call("recruiter", "phase2_lead_request", ask), { state: "sent" });
    assert.deepEqual(await call("recruiter", "phase2_lead_request", ask), { state: "sent" });
    assert.equal(await one("select count(*)::int x from crm.lead_requests"), 1);

    // The recruiter sees what they typed, not the lead or its owner.
    const [mine] = await call("recruiter", "phase2_lead_requests");
    assert.deepEqual([mine.entered_name, mine.decision, mine.candidate_id], ["Typed Name", null, null]);
    assert.doesNotMatch(JSON.stringify(mine), /Held Lead|recruiter2/);
    assert.deepEqual(await call("recruiter2", "phase2_lead_requests"), []);
    await assert.rejects(call("leader", "phase2_lead_requests"), { code: "42501" });

    const list = await call("management", "phase2_lead_requests");
    assert.equal(list.open, 1);
    assert.deepEqual([list.rows[0].candidate_name, list.rows[0].blocked], ["Held Lead", null]);
    const id = list.rows[0].id;
    await assert.rejects(call("recruiter", "phase2_lead_request_decide", { id, decision: "approved" }), { code: "42501" });
    await assert.rejects(call("management", "phase2_lead_request_decide", { id, decision: "maybe" }), { code: "22023" });

    // Not while the current recruiter is on the call.
    await db.query("insert into crm.call_claims(candidate_id,expires_at) values($1,now()+interval '5 minutes')", [held]);
    assert.deepEqual(await call("management", "phase2_lead_request_decide", { id, decision: "approved" }), { state: "in_call" });
    assert.equal(await holder(held), "recruiter2");
    await db.exec("delete from crm.call_claims");
    assert.deepEqual(await call("management", "phase2_lead_request_decide", { id, decision: "approved" }), { state: "saved", decision: "approved" });
    assert.equal(await holder(held), "recruiter");
    assert.equal(await one("select count(*)::int x from crm.assignments where candidate_id=$1 and ended_at is null", [held]), 1);
    assert.equal((await call("recruiter", "phase2_lead_requests"))[0].candidate_id, held);
    assert.deepEqual(await call("management", "phase2_lead_request_decide", { id, decision: "refused" }), { state: "decided", decision: "approved" });

    // An unassigned lead can be refused, and a restricted one cannot be handed over.
    const free = await lead("Free Lead", { recruiter: null });
    await call("recruiter", "phase2_lead_request", { ...ask, phone: await phoneOf(free) });
    const next = (await call("management", "phase2_lead_requests")).rows[0].id;
    await db.query("update crm.candidates set restriction='Temporarily Restricted' where id=$1", [free]);
    assert.deepEqual(await call("management", "phase2_lead_request_decide", { id: next, decision: "approved" }), { state: "restricted" });
    assert.deepEqual(await call("management", "phase2_lead_request_decide", { id: next, decision: "refused" }), { state: "saved", decision: "refused" });
    assert.equal(await holder(free), null);
    assert.equal((await call("recruiter", "phase2_lead_requests"))[0].candidate_id, null);
    await db.query("insert into crm.opt_out select kind,value from crm.contact_keys where candidate_id=$1", [free]);
    assert.deepEqual(await call("recruiter", "phase2_lead_request", { ...ask, phone: await phoneOf(free) }), { state: "do_not_call" });
  } finally {
    await db.close();
  }
});

test("pending work and matching openings use only the recruiter's own leads", async () => {
  const { db, lead, one, call } = await setup();
  try {
    const meet = async (id, at, outcome, extra = {}) => {
      const { rows } = await db.query(`insert into crm.recruitment_interviews(candidate_id,recruiter_uid,company,role_title,interview_at,joined_on,requirement_id)
        values($1,'recruiter','Client','Role',${at},$2,$3) returning id`, [id, extra.joined ?? null, extra.requirement ?? null]);
      if (outcome) await db.query("insert into crm.interview_outcomes values($1,$2)", [rows[0].id, outcome]);
    };
    const past = "now()-interval '2 days'", ahead = "now()+interval '2 days'";
    await lead("Interested Idle", { status: "Interested" });
    await meet(await lead("Interested Rejected", { status: "Interested" }), past, "Rejected");
    await meet(await lead("Interested Booked", { status: "Interested" }), ahead);
    await meet(await lead("Interested Waiting", { status: "Interested" }), past);
    await lead("Interested Later", { status: "Interested", callback: ahead });
    await lead("Interested Elsewhere", { status: "Interested", recruiter: "recruiter2" });
    await lead("Callback Untimed", { status: "Callback Requested" });
    await lead("Callback Timed", { status: "Callback Requested", callback: ahead });
    await meet(await lead("Missed", { status: "Interested" }), past, "No-show");
    const again = await lead("Missed Rebooked", { status: "Interested" });
    await meet(again, past, "No-show");
    await meet(again, ahead);
    await meet(await lead("Missed Refused", { status: "Not Interested" }), past, "No-show");
    await meet(await lead("Joined", { status: "Interested" }), past, "Selected", { joined: "2026-01-01" });

    const work = await call("recruiter", "phase2_pending_work");
    const names = (kind) => work[kind].rows.map((row) => row.candidate_name).sort();
    assert.deepEqual(names("interested"), ["Interested Idle", "Interested Rejected"]);
    assert.deepEqual(names("callback"), ["Callback Untimed"]);
    assert.deepEqual(names("missed"), ["Missed"]);
    assert.equal(work.interested.total, 2);
    for (const actor of ["management", "leader", "marketing"]) await assert.rejects(call(actor, "phase2_pending_work"), { code: "42501" });
    assert.equal((await call("recruiter2", "phase2_pending_work")).missed.total, 0);

    await db.exec("delete from crm.assignments");
    const person = async (name, fields, options) => {
      const id = await lead(name, options);
      await db.query("update crm.candidates set fields=$2 where id=$1", [id, fields]);
      return id;
    };
    const opening = (role, city, salary) => one("insert into crm.requirements(company,role_title,city,salary) values('Client',$1,$2,$3) returning id x", [role, city, salary]);
    const noida = await opening("Sales associate", "Noida sector 63", "14000 - 25000");
    await person("Noida Sales", { city: "Noida", preferred_role: "Sales", expected_salary: "20" });
    await person("Delhi Dear", { city: "New Delhi", expected_salary: "₹40,000 a month" });
    await person("Delhi Keen", { city: "Delhi" }, { status: "Interested" });
    await person("Mumbai Person", { city: "Mumbai", preferred_role: "Sales" });
    await person("No City", {});
    await person("No City Sales", { preferred_role: "sales" });
    await person("Refused", { city: "Noida" }, { status: "Not Interested" });
    await person("Not Mine", { city: "Noida" }, { recruiter: "recruiter2" });
    await meet(await person("Already Sent", { city: "Noida" }), past, "Rejected", { requirement: noida });

    const found = await call("recruiter", "phase2_requirement_matches", { id: noida });
    assert.deepEqual(found.rows.map((row) => [row.candidate_name, row.place, row.role_fits, row.salary_fits]), [
      ["Delhi Keen", "nearby", false, null],
      ["Noida Sales", "same", true, true],
      ["No City Sales", "unknown", true, null],
      ["Delhi Dear", "nearby", false, false],
    ]);
    assert.deepEqual([found.total, found.no_city], [4, 1]);
    const matches = async (id) => (await call("recruiter", "phase2_requirement_matches", { id })).rows.map((row) => row.candidate_name).sort();
    assert.deepEqual(await matches(await opening("Sales associate", "Thane & Andheri east", "20000-35000")), ["Mumbai Person", "No City Sales"]);
    assert.equal((await matches(await opening("BDM", "Remote", "15000-35000"))).length, 7);
    await db.query("update crm.requirements set status='Closed' where id=$1", [noida]);
    await assert.rejects(call("recruiter", "phase2_requirement_matches", { id: noida }), { code: "22023" });
    await assert.rejects(call("management", "phase2_requirement_matches", { id: noida }), { code: "42501" });

    for (const [text, amount] of [["15000-18000", 18000], ["25k", 25000], ["3 LPA", 25000], ["25,000 pay", 25000], ["NA", null], ["", null]])
      assert.equal(Number(await one("select crm.monthly_salary($1,true) x", [text])), Number(amount), text);
    assert.deepEqual(await one("select crm.place_areas(crm.place_names('Gurgaonn')) x"), ["delhi ncr"]);
    assert.equal(await one("select has_function_privilege('anon','public.careersync_crm(text,text,jsonb)','execute') x"), false);
  } finally {
    await db.close();
  }
});
