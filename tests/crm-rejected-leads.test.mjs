import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createHiringFixture } from "./fixtures/hiring-groups.mjs";
import { operation } from "../scripts/crm-integration/database.mjs";

test("renames share the candidate record and rejection preserves history while ending allocation", async () => {
  const db = await createHiringFixture();
  try {
    await db.exec(`
      alter table crm.call_claims add column actor_uid text;
      alter table crm.dialer_commands add column state text, add column sim_disconnected_at timestamptz, add column expires_at timestamptz;
      alter table crm.dialer_call_telemetry add column state text, add column observed_at timestamptz;
      create table crm.dialer_message_requests(candidate_id uuid,opened_at timestamptz,expires_at timestamptz);
      create table crm.candidate_comments(id uuid default gen_random_uuid(),candidate_id uuid,
        author_name text,body text,created_at timestamptz default now());
      alter table crm.call_interactions add column id uuid default gen_random_uuid(),add column notes text;
      alter table crm.candidate_callbacks add column booked_by text,add column booked_by_name text;
      create function crm.fixture_claim_guard() returns trigger language plpgsql as $$
      begin
        if new.ended_at is not null and exists(select 1 from crm.call_claims q
          where q.candidate_id=old.candidate_id and q.expires_at>now()) then raise insufficient_privilege; end if;
        return new;
      end;
      $$;
      create trigger fixture_claim_guard before update of ended_at on crm.assignments
        for each row execute function crm.fixture_claim_guard();
    `);
    await db.exec(await readFile(new URL(
      "../../careersync-real-staging/supabase/migrations/20261214005800_local_rejected_leads.sql", import.meta.url,
    ), "utf8"));
    const call = (actor, op, input) => operation(db, actor, op, input);
    const { rows: [lead] } = await db.query(
      "insert into crm.candidates(name,team,submitted_by,candidate_number) values('Original','North','leader',42) returning id",
    );
    const { id } = lead;
    await db.query("insert into crm.assignments(candidate_id,recruiter,actor,reason) values($1,'recruiter','leader','Fixture')", [id]);
    await db.query("insert into crm.contact_keys values('phone','+919000000042',$1)", [id]);
    await db.query("insert into crm.candidate_comments(candidate_id,author_name,body) values($1,'Recruiter','Original comment')", [id]);
    await db.query("insert into crm.call_interactions(candidate_id,recruiter_uid,outcome,created_at,notes) values($1,'recruiter','Answered',now(),'Original outcome note')", [id]);
    await assert.rejects(call("recruiter2", "candidate_rename", { id, name: "Wrong user" }), { code: "42501" });
    assert.deepEqual(await call("recruiter", "candidate_rename", { id, name: " Updated Name " }), { name: "Updated Name" });
    assert.equal((await db.query("select name from crm.candidates where id=$1", [id])).rows[0].name, "Updated Name");
    await assert.rejects(call("recruiter", "candidate_reject", { id }), { code: "22023" });
    await db.query("insert into crm.call_claims(candidate_id,actor_uid,expires_at) values($1,'recruiter2',now()+interval '3 minutes')", [id]);
    assert.equal((await call("recruiter", "candidate_reject", { id, reason: "DND number" })).state, "busy");
    await db.query("update crm.call_claims set actor_uid='recruiter' where candidate_id=$1", [id]);
    assert.equal((await call("recruiter", "candidate_reject", { id, reason: "DND number", note: "Asked to stop" })).state, "rejected");
    assert.equal((await call("recruiter", "candidate_reject", { id, reason: "DND number" })).state, "rejected");
    assert.equal((await db.query("select crm.active_lead($1) as active", [id])).rows[0].active, false);
    assert.equal((await db.query("select count(*)::int as active from crm.assignments where candidate_id=$1 and ended_at is null", [id])).rows[0].active, 0);
    assert.equal((await db.query("select count(*)::int as blocked from crm.opt_out where value='+919000000042'")).rows[0].blocked, 1);
    await assert.rejects(call("recruiter", "rejected_leads", {}), { code: "42501" });
    const [rejected] = await call("management", "rejected_leads", {});
    assert.equal(rejected.name, "Updated Name");
    assert.equal(rejected.contact_status, "Do Not Call");
    assert.equal(rejected.note, "Asked to stop");
    assert.deepEqual(await call("management", "rejected_leads", { from: "2000-01-01", to: "2000-01-02" }), []);
    const history = await call("management", "rejected_lead_history", { id });
    assert.equal(history.comments[0].body, "Original comment");
    assert.equal(history.dispositions[0].notes, "Original outcome note");
    await db.exec(await readFile(new URL(
      "../../careersync-real-staging/supabase/migrations/20261214005900_local_reopen_rejected_leads.sql", import.meta.url,
    ), "utf8"));
    const nowRejected = (await call("management", "rejected_leads", {}))[0];
    await assert.rejects(call("management", "rejected_lead_reopen", {
      id, rejected_at: nowRejected.rejected_at, recruiter: "recruiter",
    }), { code: "42501" });
    await db.query("insert into crm.team_handoffs values($1,'leader',null)", [id]);
    assert.deepEqual(await call("other", "rejected_leads", {}), []);
    await assert.rejects(call("recruiter", "rejected_lead_reopen_options", { id }), { code: "42501" });
    assert.equal((await call("leader", "rejected_leads", {})).length, 1);
    assert.equal((await call("leader", "rejected_lead_reopen", { id, rejected_at: nowRejected.rejected_at })).state, "reopened");
    assert.equal((await db.query("select crm.active_lead($1) as active,restriction from crm.candidates where id=$1", [id])).rows[0].restriction, "Do Not Call");
    assert.equal((await call("management", "rejected_lead_history", { id })).comments[0].body, "Original comment");
    assert.ok((await call("management", "rejected_leads", {}))[0].reopened_at);
    assert.deepEqual(await call("management", "rejected_leads", { status: "rejected" }), []);

    const { rows: [future] } = await db.query("insert into crm.candidates(name,team,submitted_by) values('Future fixture','North','leader') returning id");
    await db.query("insert into crm.assignments(candidate_id,recruiter,actor,reason) values($1,'recruiter','leader','Fixture')", [future.id]);
    await call("recruiter", "candidate_reject", { id: future.id, reason: "Future prospect" });
    const options = await call("management", "rejected_lead_reopen_options", { id: future.id });
    assert.equal(options.recruiters.find((person) => person.previous).uid, "recruiter");
    const futureRow = (await call("management", "rejected_leads", { status: "rejected" }))[0];
    const callbackDate = (await db.query("select ((now() at time zone 'Asia/Kolkata')::date+1)::text as day")).rows[0].day;
    assert.equal((await call("management", "rejected_lead_reopen", {
      id: future.id, rejected_at: futureRow.rejected_at, recruiter: "recruiter2", callback_date: callbackDate, callback_time: "10:00",
    })).state, "reopened");
    assert.equal((await db.query("select recruiter from crm.assignments where candidate_id=$1 and ended_at is null", [future.id])).rows[0].recruiter, "recruiter2");
    assert.equal((await db.query("select count(*)::int as callbacks from crm.candidate_callbacks where candidate_id=$1", [future.id])).rows[0].callbacks, 1);
    assert.equal((await call("recruiter2", "candidate_reject", { id: future.id, reason: "Future prospect" })).state, "rejected");
    assert.equal((await call("management", "rejected_leads", {})).filter((row) => row.id === future.id).length, 2);
  } finally {
    await db.close();
  }
});
