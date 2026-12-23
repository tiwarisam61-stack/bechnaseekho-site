import assert from "node:assert/strict";
import { test } from "node:test";
import { createCallingFixture, today, QUEUE } from "./fixtures/calling.mjs";
import { operation } from "../scripts/crm-integration/database.mjs";

const fixture = createCallingFixture;

test("lead status follows dials and talk time, and lists filter and count by it", async () => {
  const { db, lead, talk, one } = await fixture();
  try {
    const stage = (id) => one("select crm.lead_stage($1) as x", [id]);
    const ids = {};
    for (const [seconds, expected] of [[0, "Valid"], [1, "Contacted"], [59, "Contacted"], [60, "Interested"], [180, "Interested"], [181, "Prospect"]]) {
      ids[seconds] = await lead("Stage " + seconds, { status: "Answered", seconds });
      assert.equal(await stage(ids[seconds]), expected, seconds + " seconds");
    }
    const fresh = await lead("Stage fresh");
    assert.equal(await stage(fresh), "Valid (Not called)");
    const ringing = await lead("Stage ringing", { status: "Not Answered", calls: ["now()-interval '2 days'"] });
    assert.equal(await stage(ringing), "Valid");
    await talk(ids[0], undefined);
    await talk(ids[0], 45);
    await talk(ids[0], 45);
    assert.equal(await stage(ids[0]), "Contacted", "short calls are not added together");
    const other = await lead("Stage other recruiter", { recruiter: "recruiter2" });
    await db.query("insert into crm.recruitment_interviews(candidate_id,recruiter_uid,interview_at) values($1,'recruiter',now()+interval '3 days')", [ids[181]]);

    const list = async (actor, input = {}) => (await operation(db, actor, "list", { q: "Stage", ...input })).map((row) => row.name).sort();
    const counts = (actor, input = {}) => operation(db, actor, "phase2_lead_counts", { q: "Stage", ...input });
    const all = await counts("management");
    assert.equal(all.total, 9);
    assert.deepEqual(all.lead_statuses, { "Valid (Not called)": 2, Valid: 1, Contacted: 3, Interested: 2, Prospect: 1 });
    assert.deepEqual(all.call_statuses, { Answered: 6, "Not Called": 2, "Not Answered": 1, "Interview Scheduled": 1 });
    // Every count equals the number of rows the same filter lists.
    for (const [key, group] of [["lead_status", all.lead_statuses], ["status", all.call_statuses]]) {
      for (const [value, count] of Object.entries(group)) {
        assert.equal((await list("management", { [key]: value })).length, count, value);
        assert.equal((await counts("management", { [key]: value })).total, count, value);
      }
    }
    assert.equal((await counts("management", { lead_status: "Contacted", status: "Not Called" })).total, 0);
    assert.equal((await counts("management", { recruiter: "recruiter2" })).total, 1);
    assert.equal((await counts("recruiter")).total, 8, "a recruiter counts only their own leads");
    assert.ok(!(await list("recruiter")).includes("Stage other recruiter"));
    const row = (await operation(db, "management", "list", { q: "Stage 60" }))[0];
    assert.equal(row.lead_status, "Interested");
    assert.equal((await operation(db, "management", "detail", { id: other })).lead_status, "Valid (Not called)");
    await assert.rejects(operation(db, "nobody", "phase2_lead_counts", {}), { code: "42501" });
    // More leads than one page: the count covers all of them.
    for (let index = 0; index < 27; index += 1) await lead("Paged " + index);
    assert.equal((await operation(db, "management", "list", { q: "Paged" })).length, 25);
    assert.equal((await operation(db, "management", "phase2_lead_counts", { q: "Paged" })).total, 27);
  } finally { await db.close(); }
});

test("daily dial limits depend on the assignment day, lead status and callback", async () => {
  const { db, lead, one } = await fixture();
  try {
    const limit = async (id, automatic) => {
      const x = await one("select crm.dial_allowance($1,$2) as x", [id, automatic]);
      return [x.used, x.limit, x.scope];
    };
    const both = async (options) => {
      const id = await lead("Limit", options);
      return [(await limit(id, true))[1], (await limit(id, false))[1]];
    };
    const old = ["now()-interval '30 days'"];
    assert.deepEqual(await both({ days: 0 }), [4, 4], "today, not called");
    assert.deepEqual(await both({ days: 0, status: "Not Answered", seconds: 0 }), [4, 4], "today, valid");
    assert.deepEqual(await both({ days: 0, status: "Answered", seconds: 30 }), [2, 4], "today, contacted");
    assert.deepEqual(await both({ days: 1, status: "Not Answered", seconds: 0 }), [2, 2], "previous day, valid");
    assert.deepEqual(await both({ days: 1, status: "Answered", seconds: 30 }), [2, 2], "previous day, contacted");
    assert.deepEqual(await both({ days: 2, status: "Answered", seconds: 30 }), [1, 1], "two days ago");
    assert.deepEqual(await both({ days: 7, status: "Not Answered", seconds: 0 }), [1, 1], "seven days ago");
    assert.deepEqual(await both({ days: 3, status: "Answered", seconds: 90 }), [1, 4], "interested by talk time");
    assert.deepEqual(await both({ days: 3, status: "Callback Requested", callback: "now()-interval '1 minute'" }), [4, 4], "callback due");
    assert.deepEqual(await both({ days: 3, status: "Callback Requested", callback: "now()+interval '3 hours'" }), [1, 4], "callback later");
    const spent = await lead("Spent", { days: 9, status: "Not Answered", calls: [...old, ...old, ...old, ...old] });
    assert.deepEqual(await limit(spent, false), [4, 4, "total"], "older than 7 days keeps 4 calls in total");
    const recent = await lead("Recent", { days: 3, status: "Not Answered", calls: [2, 2, 2, 1, 1].map((d) => `now()-interval '${d} days'`) });
    assert.deepEqual(await limit(recent, false), [0, 1, "day"], "within 7 days earlier calls do not use up today's");
    const callable = (id, manual) => one("select crm.callable_lead(c,$2) as x from crm.candidates c where c.id=$1", [id, manual]);
    assert.equal(await callable(spent, true), false);
    assert.equal(await callable(recent, true), true);

    // Today's calls, checked only when there is room before midnight IST for the 30-minute gap.
    const elapsed = await one(`select extract(epoch from now()-${today})::int as x`);
    if (elapsed > 3600) {
      await db.query("update crm.candidates set restriction='Temporarily Restricted'");
      const at = "now()-interval '40 minutes'";
      const next = () => one("select crm.phase2_queue(m,jsonb_build_object('queue_id',$1::text)) as x from crm.members m where uid='recruiter'", [QUEUE]);
      const contacted = await lead("Contacted twice", { status: "Answered", seconds: 20, calls: [at, at] });
      assert.equal(await next(), null, "not offered a third time");
      assert.equal(await callable(contacted, true), true, "but the recruiter can still press Call");
      const valid = await lead("Valid three", { status: "Not Answered", seconds: 0, calls: [at, at, at] });
      assert.equal((await next()).id, valid, "a fourth try today");
      await db.query(`insert into crm.call_interactions(candidate_id,recruiter_uid,outcome,created_at) values($1,'recruiter','Not Answered',${at})`, [valid]);
      assert.equal(await next(), null);
      assert.equal(await callable(valid, true), false);
      await db.query("insert into crm.call_claims(candidate_id,actor_uid,expires_at) values($1,'recruiter',now()+interval '5 minutes')", [valid]);
      assert.equal(await callable(valid, true), true, "a reserved call can still be finished");
      const status = await one("select crm.phase2_profile(m,'phase2_call_status',jsonb_build_object('id',$1::text)) as x from crm.members m where uid='recruiter'", [valid]);
      assert.deepEqual([status.attempts_used, status.attempt_limit, status.limit_scope], [4, 4, "day"]);
    }
    const blocked = await lead("Opted out", {});
    await db.query("insert into crm.opt_out select kind,value from crm.contact_keys where candidate_id=$1", [blocked]);
    assert.equal(await callable(blocked, true), false, "Do Not Call still applies");
  } finally { await db.close(); }
});

test("Management rejects selected leads and they leave the recruiter's CRM", async () => {
  const { db, lead } = await fixture();
  try {
    const ids = [await lead("Reject A"), await lead("Reject B", { status: "Wrong Number" })];
    const busy = await lead("Reject busy");
    await db.query("insert into crm.call_claims(candidate_id,actor_uid,expires_at) values($1,'recruiter',now()+interval '5 minutes')", [busy]);
    const input = { ids: [...ids, busy, "00000000-0000-4000-8000-000000000000"], reason: "Wrong number", note: "Checked" };
    for (const actor of ["recruiter", "leader"]) await assert.rejects(operation(db, actor, "phase2_bulk_reject", input), { code: "42501" });
    await assert.rejects(operation(db, "management", "phase2_bulk_reject", { ...input, reason: "" }), { code: "22023" });
    await assert.rejects(operation(db, "management", "phase2_bulk_reject", { ...input, ids: [] }), { code: "22023" });
    assert.equal((await operation(db, "recruiter", "list", { q: "Reject" })).length, 3);
    assert.deepEqual(await operation(db, "management", "phase2_bulk_reject", input), { rejected: 2, busy: 1, blocked: 1 });
    assert.deepEqual((await operation(db, "recruiter", "list", { q: "Reject" })).map((row) => row.name), ["Reject busy"]);
    assert.equal((await operation(db, "management", "rejected_leads", {})).length, 2);
    assert.deepEqual(await operation(db, "management", "phase2_list_total", { list: "rejected_leads" }), { total: 2 });
    await assert.rejects(operation(db, "recruiter", "phase2_list_total", { list: "rejected_leads" }), { code: "42501" });
    await assert.rejects(operation(db, "management", "phase2_list_total", { list: "members" }), { code: "22023" });
    for (let index = 0; index < 28; index += 1) {
      const id = await lead("Many " + index);
      await operation(db, "management", "candidate_reject", { id, reason: "Student" });
    }
    assert.deepEqual(await operation(db, "management", "phase2_list_total", { list: "rejected_leads" }), { total: 30 }, "counts past one page");
  } finally { await db.close(); }
});
