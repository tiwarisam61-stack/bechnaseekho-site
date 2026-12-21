import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createIntegrationDatabase, operation } from "../scripts/crm-integration/database.mjs";

const migration = (name) => readFile(new URL("../supabase/migrations/" + name, import.meta.url), "utf8");

test("recruiter allocation shows leads, today's assignments, rejections and interviews", async () => {
  const db = await createIntegrationDatabase();
  try {
    // Stand-ins for the staging schema, with the columns these operations read.
    await db.exec(`
      create function crm.calling_enabled() returns boolean language sql as $$ select true $$;
      alter table crm.candidates add column candidate_number numeric;
      create function crm.candidate_code(number numeric) returns text language sql immutable set search_path='' as $$ select null::text $$;
      create table crm.dialer_commands(id uuid primary key default gen_random_uuid(), recruiter text, candidate_id uuid, sim_dialed_at timestamptz);
      create table crm.call_interactions(id uuid primary key default gen_random_uuid(), candidate_id uuid, recruiter_uid text, outcome text);
      create table crm.recruitment_interviews(id uuid primary key default gen_random_uuid(), candidate_id uuid, recruiter_uid text,
        company text, role_title text, interview_at timestamptz, joined_on date, joined_confirmed_by text);
      create table crm.interview_outcomes(interview_id uuid primary key, outcome text);
      create table crm.joined_candidate_entries(id uuid primary key default gen_random_uuid(), candidate_id uuid unique,
        joined_on date not null, recruiter_uid text, company text, removed_at timestamptz);
      create table crm.lead_rejections(candidate_id uuid primary key, rejected_by text, rejected_at timestamptz default now(), reason text);
      create function crm.active_lead(target uuid) returns boolean language sql stable set search_path='' as $$
        select not exists(select 1 from crm.lead_rejections r where r.candidate_id=target) $$;
      insert into crm.members(uid,role,team,label) values('south1','recruiter','South','Synthetic South Recruiter');
    `);
    await db.exec(await migration("20261221008100_local_requirements_followups_funnel.sql"));
    await db.exec(await migration("20261221008300_local_allocation_stats.sql"));

    const lead = async (name, phone, recruiter, started) => {
      await operation(db, "management", "create", { name, phone });
      const id = (await db.query("select id from crm.candidates where name=$1", [name])).rows[0].id;
      await db.query("update crm.assignments set ended_at=now(), ended_reason='test' where candidate_id=$1 and ended_at is null", [id]);
      await db.query(`insert into crm.assignments(candidate_id,recruiter,actor,reason,started_at) values($1,$2,'management','test',${started})`, [id, recruiter]);
      return id;
    };
    const today1 = await lead("Synthetic Alloc One", "9000003001", "recruiter", "now()");
    await lead("Synthetic Alloc Two", "9000003002", "recruiter", "now()");
    const old = await lead("Synthetic Alloc Old", "9000003003", "recruiter", "now()-interval '3 days'");
    const rejectedOld = await lead("Synthetic Alloc Rejected", "9000003004", "recruiter", "now()-interval '3 days'");
    await lead("Synthetic Alloc South", "9000003005", "south1", "now()");
    await db.query("insert into crm.lead_rejections(candidate_id,rejected_by,rejected_at,reason) values($1,'recruiter',now(),'Student')", [rejectedOld]);
    await db.query("insert into crm.lead_rejections(candidate_id,rejected_by,rejected_at,reason) values(gen_random_uuid(),'recruiter',now()-interval '5 days','Other')");
    await db.query(`insert into crm.recruitment_interviews(candidate_id,recruiter_uid,company,role_title,interview_at) values
      ($1,'recruiter','Synthetic Co','Sales',now()+interval '1 day'),($2,'recruiter','Synthetic Co','Sales',now()-interval '2 days')`, [today1, old]);

    const all = await operation(db, "management", "phase2_allocation_stats", {});
    const me = all.find((row) => row.uid === "recruiter");
    assert.deepEqual([me.total, me.assigned_today, me.rejected, me.rejected_today, me.interviews, me.interviews_upcoming], [3, 2, 2, 1, 2, 1]);
    assert.ok(all.some((row) => row.uid === "south1"), "Management sees every recruiter");
    const team = await operation(db, "leader", "phase2_allocation_stats", {});
    assert.ok(team.every((row) => row.team === "North") && team.some((row) => row.uid === "recruiter"), "a Team Leader sees their team");
    assert.deepEqual((await operation(db, "recruiter", "phase2_allocation_stats", {})).map((row) => row.uid), ["recruiter"], "a recruiter sees themselves");
    await assert.rejects(operation(db, "marketing", "phase2_allocation_stats", {}), { code: "42501" });
    assert.ok(Array.isArray(await operation(db, "management", "recruiters", {})), "other operations still work");
  } finally {
    await db.close();
  }
});
