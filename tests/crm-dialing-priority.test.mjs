import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createIntegrationDatabase, operation } from "../scripts/crm-integration/database.mjs";

const migration = (name) => readFile(new URL("../supabase/migrations/" + name, import.meta.url), "utf8");
const QUEUE = "0b7c1c0e-3d4f-4a54-8a43-5a2d1c9e7f21";

test("the dialing queue follows P0 interview, P1 new, P2 callback, P3 interested, P4 not answered", async () => {
  const db = await createIntegrationDatabase();
  try {
    // Stand-ins for the staging calling schema, with the columns the queue reads.
    await db.exec(`
      create function crm.active_lead(uuid) returns boolean language sql as $$ select true $$;
      create table crm.candidate_callbacks(candidate_id uuid, scheduled_at timestamptz, replaced_at timestamptz);
      create table crm.call_claims(candidate_id uuid primary key, actor_uid text, expires_at timestamptz);
      create table crm.call_interactions(candidate_id uuid, outcome text, created_at timestamptz);
      create table crm.recruiter_queue_actions(actor_uid text, candidate_id uuid, queue_id uuid, action text, created_at timestamptz default now());
      create table crm.recruitment_interviews(id uuid primary key default gen_random_uuid(), candidate_id uuid, interview_at timestamptz, joined_on date);
      create table crm.interview_outcomes(interview_id uuid primary key, outcome text);
      create function crm.call_attempts_used(target uuid) returns integer language sql stable as $$
        select count(*)::int from crm.call_interactions where candidate_id=target $$;
      create function crm.callable_lead(c crm.candidates, early boolean) returns boolean language sql as $$ select false $$;
      -- As installed by 20261213005000.
      create function crm.callable_lead(c crm.candidates) returns boolean language sql stable set search_path='' as $$ select crm.callable_lead(c,false) $$;
    `);
    // The functions name their arguments differently from the stand-in, so replace it cleanly.
    await db.exec("drop function crm.callable_lead(crm.candidates); drop function crm.callable_lead(crm.candidates,boolean)");
    const sql = await migration("20261222008400_local_dialing_priority.sql");
    const split = sql.indexOf("create or replace function crm.phase2_queue");
    await db.exec(sql.slice(0, split));
    await db.exec("create function crm.callable_lead(c crm.candidates) returns boolean language sql stable set search_path='' as $$ select crm.callable_lead(c,false) $$");
    await db.exec(sql.slice(split));

    let phone = 9000004000;
    const today = "date_trunc('day',now(),'Asia/Kolkata')";
    const lead = async (name, { status = "Not Called", assigned = "now()-interval '5 days'", calls = [], callback, interview, outcome } = {}) => {
      await operation(db, "management", "create", { name, phone: String(phone++) });
      const id = (await db.query("select id from crm.candidates where name=$1", [name])).rows[0].id;
      await db.query("update crm.candidates set contact_status=$2 where id=$1", [id, status]);
      await db.query(`insert into crm.assignments(candidate_id,recruiter,actor,reason,started_at) values($1,'recruiter','management','test',${assigned})`, [id]);
      for (const at of calls) await db.query(`insert into crm.call_interactions values($1,'x',${at})`, [id]);
      if (callback) await db.query(`insert into crm.candidate_callbacks values($1,${callback},null)`, [id]);
      if (interview) {
        const { rows } = await db.query(`insert into crm.recruitment_interviews(candidate_id,interview_at) values($1,${interview}) returning id`, [id]);
        if (outcome) await db.query("insert into crm.interview_outcomes values($1,$2)", [rows[0].id, outcome]);
      }
      return id;
    };
    const next = async (uid = "recruiter", queue = QUEUE) => (await db.query(
      "select crm.phase2_queue(m,jsonb_build_object('queue_id',$2::text)) as q from crm.members m where m.uid=$1", [uid, queue])).rows[0].q;
    const press = (id, action, at = "now()") => db.query(
      `insert into crm.recruiter_queue_actions(actor_uid,candidate_id,queue_id,action,created_at) values('recruiter',$1,$2,$3,${at})`, [id, QUEUE, action]);

    // Added in reverse, so the order can only come from the priorities.
    await lead("Older unanswered", { status: "Busy", calls: [`${today}-interval '3 days'`] });
    await lead("Yesterday unanswered", { status: "Not Answered", calls: [`${today}-interval '2 hours'`] });
    await lead("Interested", { status: "Interested", calls: [`${today}-interval '1 day'`] });
    const callback = await lead("Callback due", { status: "Callback Requested", calls: [`${today}-interval '1 day'`], callback: "now()-interval '5 minutes'" });
    await lead("New second", { assigned: "now()-interval '1 day'" });
    await lead("New first", { assigned: "now()-interval '2 days'" });
    await lead("Interview tomorrow", { status: "Interested", calls: [`${today}-interval '1 day'`], interview: `${today}+interval '35 hours'` });

    // None of these may be dialed.
    await lead("Interview next week", { status: "Interested", interview: "now()+interval '6 days'" });
    await lead("Callback later", { status: "Callback Requested", callback: "now()+interval '3 hours'" });
    await lead("Selected already", { status: "Interested", interview: "now()-interval '2 days'", outcome: "Selected" });
    await lead("Not interested", { status: "Not Interested" });
    await lead("Four calls used", { status: "Not Answered", calls: [2, 3, 4, 5].map((day) => `now()-interval '${day} days'`) });
    await lead("Called minutes ago", { status: "Not Answered", calls: ["now()-interval '5 minutes'"] });
    const optedOut = await lead("Opted out", { status: "Interested" });
    await db.query("insert into crm.opt_out select kind,value from crm.contact_keys where candidate_id=$1", [optedOut]);

    const order = [];
    for (let item = await next(); item; item = await next()) {
      order.push([item.priority, (await db.query("select name from crm.candidates where id=$1", [item.id])).rows[0].name]);
      await press(item.id, "next");
      assert.ok(order.length < 20, "the queue ends");
    }
    assert.deepEqual(order, [[0, "Interview tomorrow"], [1, "New first"], [1, "New second"], [2, "Callback due"],
      [3, "Interested"], [4, "Yesterday unanswered"], [4, "Older unanswered"]]);
    assert.equal(await next("recruiter2"), null, "another recruiter's queue is separate");

    // A callback that falls due after "Next" was pressed comes back in the same session; a skip lasts the day.
    await db.query("update crm.recruiter_queue_actions set created_at=now()-interval '1 hour' where candidate_id=$1", [callback]);
    assert.equal((await next()).id, callback);
    await press(callback, "skip");
    assert.equal(await next(), null);

    // Interested and interview leads are called once a day; today's unanswered calls go last.
    const elapsed = (await db.query(`select extract(epoch from now()-${today})::int as s`)).rows[0].s;
    if (elapsed > 3600) {
      await db.query("delete from crm.recruiter_queue_actions");
      await db.query("update crm.candidates set restriction='Temporarily Restricted'");
      await lead("Interested today", { status: "Interested", calls: ["now()-interval '40 minutes'"] });
      await lead("Interview reminded today", { status: "Interested", calls: ["now()-interval '40 minutes'"], interview: `${today}+interval '35 hours'` });
      const again = await lead("Unanswered today", { status: "Not Answered", calls: ["now()-interval '40 minutes'"] });
      const older = await lead("Unanswered before", { status: "Not Answered", calls: ["now()-interval '9 days'"] });
      assert.equal((await next()).id, older);
      await press(older, "next");
      assert.equal((await next()).id, again);
      await press(again, "next");
      assert.equal(await next(), null);
    }
  } finally {
    await db.close();
  }
});
