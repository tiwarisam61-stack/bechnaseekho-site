import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createIntegrationDatabase, operation } from "../scripts/crm-integration/database.mjs";

const migration = (name) => readFile(new URL("../supabase/migrations/" + name, import.meta.url), "utf8");

test("management records joined candidates with dates and both roles see them only within scope", async () => {
  const db = await createIntegrationDatabase();
  try {
    await db.exec(`
      alter table crm.candidates add column candidate_number bigint generated always as identity;
      create function crm.candidate_code(numeric) returns text language sql as $$ select 'CS-' || lpad($1::text,6,'0') $$;
      create function crm.calling_enabled() returns boolean language sql as $$ select true $$;
      create function crm.active_lead(uuid) returns boolean language sql as $$ select true $$;
    `);
    await db.exec(await migration("20261212004400_local_recruiter_interviews_and_joins.sql"));
    await db.exec(await migration("20261220006600_local_management_joined_candidate_entry.sql"));
    await db.exec(await migration("20261220006700_local_joined_candidate_recruiter.sql"));
    const call = (actor, op, input) => operation(db, actor, op, input);
    const today = (await db.query("select (now() at time zone 'Asia/Kolkata')::date::text as day")).rows[0].day;
    const shift = async (days) => (await db.query("select ($1::date + $2::int)::text as day", [today, days])).rows[0].day;
    const entry = {
      name: "Synthetic Joined One", phone: "9000000601", email: "joined.one@example.com", city: "Synthetic City",
      current_salary: "25000", interview_date: await shift(-10), joined_on: await shift(-2), joining_date: await shift(-2),
      recruiter_uid: "recruiter",
    };

    for (const actor of ["recruiter", "leader", "marketing"]) {
      await assert.rejects(call(actor, "phase2_joined_candidate_create", entry), { code: "42501" });
    }
    await assert.rejects(call("disabled", "phase2_joined_candidate_create", entry), { code: "42501" });
    for (const bad of [
      { joined_on: "" }, { joined_on: "18-12-2026" }, { joined_on: "2026-02-30" }, { joined_on: await shift(1) },
      { interview_date: await shift(-1), joined_on: await shift(-2) },
      { recruiter_uid: "" }, { recruiter_uid: "leader" }, { recruiter_uid: "disabled" }, { recruiter_uid: "nobody" },
    ]) {
      await assert.rejects(call("management", "phase2_joined_candidate_create", { ...entry, ...bad }), { code: "22023" });
    }
    assert.equal((await db.query("select count(*)::int as n from crm.joined_candidate_entries")).rows[0].n, 0);

    const created = await call("management", "phase2_joined_candidate_create", entry);
    assert.equal(created.outcome, "created");
    assert.match(created.customer_id, /^CS-\d{6}$/);
    const { rows: [stored] } = await db.query(`
      select e.interview_date::text,e.joined_on::text,e.joining_date::text,e.created_by,e.recruiter_uid,c.fields
      from crm.joined_candidate_entries e join crm.candidates c on c.id=e.candidate_id where e.candidate_id=$1`, [created.candidate_id]);
    assert.deepEqual([stored.interview_date, stored.joined_on, stored.joining_date, stored.created_by],
      [entry.interview_date, entry.joined_on, entry.joining_date, "management"]);
    assert.equal(stored.recruiter_uid, "recruiter");
    assert.deepEqual(stored.fields, { city: "Synthetic City", current_salary: "25000", joining_status: "Joined" });
    assert.equal((await db.query("select count(*)::int as n from crm.audit where action='add joined candidate' and subject=$1",
      [created.candidate_id])).rows[0].n, 1);

    const duplicate = await call("management", "phase2_joined_candidate_create", { ...entry, name: "Same Number" });
    assert.deepEqual(duplicate, { outcome: "review" });
    assert.equal((await db.query("select count(*)::int as n from crm.joined_candidate_entries")).rows[0].n, 1);

    const [listed] = await call("management", "phase2_joined_candidates", {});
    assert.equal(listed.candidate_id, created.candidate_id);
    assert.equal(listed.candidate_name, "Synthetic Joined One");
    assert.equal(listed.mobile, "+919000000601");
    assert.equal(listed.email, "joined.one@example.com");
    assert.equal(listed.city, "Synthetic City");
    assert.equal(listed.salary, "25000");
    assert.equal(listed.joined_on, entry.joined_on);
    assert.equal(listed.interview_date, entry.interview_date);
    assert.equal(listed.joining_date, entry.joining_date);
    assert.equal(listed.credited, false);
    assert.equal(listed.management_entry, true);
    assert.equal(listed.recruiter, "Synthetic Recruiter");

    assert.deepEqual(await call("recruiter", "phase2_joined_candidates", {}), []);
    await db.query("insert into crm.assignments(candidate_id,recruiter,actor,reason) values($1,'recruiter','management','Fixture')",
      [created.candidate_id]);
    assert.equal((await call("recruiter", "phase2_joined_candidates", {}))[0].candidate_id, created.candidate_id);
    assert.deepEqual(await call("recruiter2", "phase2_joined_candidates", {}), []);
    await assert.rejects(call("leader", "phase2_joined_candidates", {}), { code: "42501" });

    const second = await call("management", "phase2_joined_candidate_create", {
      name: "Synthetic Joined Two", email: "joined.two@example.com", joined_on: await shift(-1), recruiter_uid: "recruiter2",
    });
    const firstPage = await call("management", "phase2_joined_candidates", {});
    assert.deepEqual(firstPage.map((row) => row.candidate_id), [second.candidate_id, created.candidate_id]);
    assert.equal(firstPage[0].recruiter, "Synthetic Recruiter Two");
    const nextPage = await call("management", "phase2_joined_candidates", {
      cursor_date: firstPage[0].sort_day, cursor_id: firstPage[0].id,
    });
    assert.deepEqual(nextPage.map((row) => row.candidate_id), [created.candidate_id]);
    assert.equal(await call("management", "session", {}).then((s) => s.role), "management");
  } finally {
    await db.close();
  }
});
