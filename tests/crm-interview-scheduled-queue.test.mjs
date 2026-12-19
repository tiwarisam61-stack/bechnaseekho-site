import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createIntegrationDatabase, operation } from "../scripts/crm-integration/database.mjs";

const migration = (name) => readFile(new URL("../supabase/migrations/" + name, import.meta.url), "utf8");

test("a scheduled interview moves the candidate out of the queue and My Candidates until the interview time", async () => {
  const db = await createIntegrationDatabase();
  try {
    await db.exec(`
      alter table crm.candidates add column candidate_number bigint generated always as identity;
      create function crm.candidate_code(numeric) returns text language sql as $$ select 'CS-' || lpad($1::text,6,'0') $$;
      create function crm.calling_enabled() returns boolean language sql as $$ select true $$;
      create function crm.active_lead(uuid) returns boolean language sql as $$ select true $$;
      create function crm.callable_lead(c crm.candidates) returns boolean language sql as $$ select true $$;
      -- Stand-in for the staging recruiter queue. The real one (20261204002600 and later) needs the full calling
      -- schema; this keeps the exact line the migration patches: "a.ended_at is null and crm.callable_lead(c)".
      create function crm.phase2_queue(caller crm.members, input jsonb) returns jsonb language sql stable set search_path='' as $$
        select jsonb_build_object('id',c.id)
        from crm.assignments a join crm.candidates c on c.id=a.candidate_id
        where caller.role='recruiter' and a.recruiter=caller.uid and a.ended_at is null and crm.callable_lead(c)
        order by c.candidate_number limit 1;
      $$;
    `);
    await db.exec(await migration("20261212004400_local_recruiter_interviews_and_joins.sql"));
    await db.exec(await migration("20261220006900_local_interview_scheduled_leaves_queue.sql"));
    const call = (actor, op, input) => operation(db, actor, op, input);
    const idOf = async (name) => (await db.query("select id from crm.candidates where name=$1", [name])).rows[0].id;
    const queueNext = async (uid) =>
      (await db.query("select crm.phase2_queue(m,'{}'::jsonb)->>'id' as id from crm.members m where m.uid=$1", [uid])).rows[0].id;
    const mine = async (uid) => (await call(uid, "list", { mine: true })).map((row) => row.id).sort();

    await call("management", "create", { name: "Synthetic Interview First", phone: "9000000801" });
    await call("management", "create", { name: "Synthetic Interview Second", phone: "9000000802" });
    const first = await idOf("Synthetic Interview First");
    const second = await idOf("Synthetic Interview Second");
    for (const id of [first, second]) {
      await db.query("insert into crm.assignments(candidate_id,recruiter,actor,reason) values($1,'recruiter','management','Fixture')", [id]);
    }
    assert.deepEqual(await mine("recruiter"), [first, second].sort());
    assert.equal(await queueNext("recruiter"), first);

    const tomorrow = (await db.query("select ((now() at time zone 'Asia/Kolkata')::date + 1)::text as day")).rows[0].day;
    const booking = { id: first, company: "Policymeta", role_title: "Synthetic Role", interview_at: tomorrow + "T11:00" };
    await assert.rejects(call("recruiter2", "phase2_interview_schedule", booking), { code: "42501" });
    assert.equal(await call("recruiter", "phase2_interview_schedule", booking), "saved");

    // Shown in Interviews, gone from My Candidates and the calling queue.
    const [upcoming] = await call("recruiter", "phase2_interviews", {});
    assert.equal(upcoming.candidate_id, first);
    assert.equal(upcoming.company, "Policymeta");
    assert.deepEqual(await mine("recruiter"), [second]);
    assert.equal(await queueNext("recruiter"), second);

    // Management's master list and the candidate record are unchanged.
    assert.ok((await call("management", "list", {})).some((row) => row.id === first));
    assert.equal((await db.query("select count(*)::int as n from crm.assignments where candidate_id=$1 and ended_at is null", [first])).rows[0].n, 1);

    // Once the interview time has passed the candidate returns for follow-up.
    await db.query("update crm.recruitment_interviews set interview_at=now() - interval '1 hour' where candidate_id=$1", [first]);
    assert.deepEqual(await mine("recruiter"), [first, second].sort());
    assert.equal(await queueNext("recruiter"), first);
  } finally {
    await db.close();
  }
});
