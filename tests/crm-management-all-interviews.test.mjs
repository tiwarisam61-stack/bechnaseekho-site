import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createIntegrationDatabase, operation } from "../scripts/crm-integration/database.mjs";

const migration = (name) => readFile(new URL("../supabase/migrations/" + name, import.meta.url), "utf8");

test("Management sees every recruiter's interviews; other roles are refused", async () => {
  const db = await createIntegrationDatabase();
  try {
    await db.exec(`
      alter table crm.candidates add column candidate_number bigint generated always as identity;
      create function crm.candidate_code(numeric) returns text language sql as $$ select 'CS-' || lpad($1::text,6,'0') $$;
      create function crm.calling_enabled() returns boolean language sql as $$ select true $$;
      create function crm.active_lead(uuid) returns boolean language sql as $$ select true $$;
    `);
    await db.exec(await migration("20261212004400_local_recruiter_interviews_and_joins.sql"));
    await db.exec(await migration("20261220007000_local_management_all_interviews.sql"));
    const call = (actor, op, input) => operation(db, actor, op, input);
    const idOf = async (name) => (await db.query("select id from crm.candidates where name=$1", [name])).rows[0].id;
    const day = async (offset) =>
      (await db.query("select ((now() at time zone 'Asia/Kolkata')::date + $1::int)::text as d", [offset])).rows[0].d;

    const people = [["Synthetic All First", "recruiter", 2], ["Synthetic All Second", "recruiter2", 1], ["Synthetic All Third", "recruiter", 5]];
    for (const [name, recruiter, offset] of people) {
      await call("management", "create", { name, phone: "90000009" + String(people.findIndex((p) => p[0] === name)).padStart(2, "0") });
      const id = await idOf(name);
      await db.query("insert into crm.assignments(candidate_id,recruiter,actor,reason) values($1,$2,'management','Fixture')", [id, recruiter]);
      assert.equal(await call(recruiter, "phase2_interview_schedule",
        { id, company: "Policymeta", role_title: "Synthetic Role", interview_at: (await day(offset)) + "T11:00" }), "saved");
    }

    // Every recruiter's upcoming interviews, soonest first, with the recruiter named.
    const all = await call("management", "phase2_all_interviews", {});
    assert.deepEqual(all.map((row) => row.candidate_name), ["Synthetic All Second", "Synthetic All First", "Synthetic All Third"]);
    assert.deepEqual(all.map((row) => row.recruiter), ["Synthetic Recruiter Two", "Synthetic Recruiter", "Synthetic Recruiter"]);
    assert.ok(all.every((row) => row.interview_status === "Upcoming" && row.company === "Policymeta"));

    // Filters: by recruiter, and by date.
    const one = await call("management", "phase2_all_interviews", { recruiter_uid: "recruiter2" });
    assert.deepEqual(one.map((row) => row.candidate_name), ["Synthetic All Second"]);
    const ranged = await call("management", "phase2_all_interviews", { from: await day(2), to: await day(3) });
    assert.deepEqual(ranged.map((row) => row.candidate_name), ["Synthetic All First"]);
    await assert.rejects(call("management", "phase2_all_interviews", { from: await day(3), to: await day(2) }), { code: "22023" });

    // Past interviews move to the past view, latest first.
    await db.query("update crm.recruitment_interviews set interview_at=now() - interval '2 hours' where candidate_id=$1",
      [await idOf("Synthetic All Third")]);
    const upcoming = await call("management", "phase2_all_interviews", { scope: "upcoming" });
    assert.equal(upcoming.length, 2);
    const past = await call("management", "phase2_all_interviews", { scope: "past" });
    assert.deepEqual(past.map((row) => [row.candidate_name, row.interview_status]), [["Synthetic All Third", "Interview done"]]);

    // Management only, and read-only.
    for (const actor of ["leader", "recruiter", "marketing", "disabled"]) {
      await assert.rejects(call(actor, "phase2_all_interviews", {}), { code: "42501" }, actor);
    }
    assert.equal((await db.query("select count(*)::int as n from crm.recruitment_interviews")).rows[0].n, 3);
  } finally {
    await db.close();
  }
});
