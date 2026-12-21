import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createIntegrationDatabase, operation } from "../scripts/crm-integration/database.mjs";

const migration = (name) => readFile(new URL("../supabase/migrations/" + name, import.meta.url), "utf8");

test("management insights: untouched leads, scorecard, source performance, export log, daily summary", async () => {
  const db = await createIntegrationDatabase();
  try {
    // Stand-ins for the staging calling schema, with the columns these reports read.
    await db.exec(`
      create function crm.calling_enabled() returns boolean language sql as $$ select true $$;
      alter table crm.candidates add column candidate_number numeric;
      create function crm.candidate_code(number numeric) returns text language sql immutable set search_path='' as $$
        select case when number is null then null else 'CS-' || number::text end $$;
      create table crm.lead_archive(candidate_id uuid, restored_at timestamptz);
      create function crm.active_lead(target uuid) returns boolean language sql stable set search_path='' as $$
        select not exists(select 1 from crm.lead_archive a where a.candidate_id=target and a.restored_at is null) $$;
      create table crm.dialer_commands(id uuid primary key default gen_random_uuid(), recruiter text, candidate_id uuid,
        claim_id uuid unique default gen_random_uuid(), sim_dialed_at timestamptz, sim_disconnected_at timestamptz);
      create table crm.call_interactions(id uuid primary key default gen_random_uuid(), candidate_id uuid, recruiter_uid text,
        outcome text, created_at timestamptz default now());
      create table crm.dialer_call_telemetry(command_id uuid primary key, state text, observed_at timestamptz,
        active_since timestamptz, segments jsonb not null default '[]');
      create table crm.recruitment_interviews(id uuid primary key default gen_random_uuid(), candidate_id uuid, recruiter_uid text,
        arranged_at timestamptz default now(), interview_at timestamptz, joined_on date);
      create table crm.joined_candidate_entries(candidate_id uuid unique, joined_on date not null);
      create table crm.calling_targets(scope text primary key, dials integer not null, connected integer not null,
        talk_minutes integer not null, updated_by text, updated_at timestamptz default now());
      insert into crm.members(uid,role,team,label) values('south1','recruiter','South','Synthetic South Recruiter');
      insert into crm.calling_targets(scope,dials,connected,talk_minutes) values('default',80,25,60),('recruiter2',50,20,40);
    `);
    await db.exec(await migration("20261221007500_local_calling_report.sql"));
    await db.exec(await migration("20261221008000_local_management_insights.sql"));

    const lead = async (name, phone, recruiter, hoursAgo) => {
      await operation(db, "management", "create", { name, phone });
      const id = (await db.query("select id from crm.candidates where name=$1", [name])).rows[0].id;
      await db.query("update crm.assignments set ended_at=now(), ended_reason='test' where candidate_id=$1 and ended_at is null", [id]);
      if (recruiter) await db.query(`insert into crm.assignments(candidate_id,recruiter,actor,reason,started_at)
        values($1,$2,'management','test',now()-make_interval(hours=>$3))`, [id, recruiter, hoursAgo]);
      return id;
    };
    const waiting = await lead("Synthetic Untouched Old", "9000001001", "recruiter", 30);
    const called = await lead("Synthetic Untouched Called", "9000001002", "recruiter", 30);
    const dialled = await lead("Synthetic Untouched Dialled", "9000001003", "recruiter", 30);
    const fresh = await lead("Synthetic Untouched Fresh", "9000001004", "recruiter", 2);
    const archived = await lead("Synthetic Untouched Archived", "9000001005", "recruiter", 30);
    const otherTeam = await lead("Synthetic Untouched South", "9000001006", "south1", 40);
    await db.query("insert into crm.call_interactions(candidate_id,recruiter_uid,outcome) values($1,'recruiter','Interested')", [called]);
    await db.query("insert into crm.dialer_commands(recruiter,candidate_id,sim_dialed_at) values('recruiter',$1,now())", [dialled]);
    await db.query("insert into crm.lead_archive values($1,null)", [archived]);

    const untouched = (actor, input = {}) => operation(db, actor, "phase2_untouched_leads", input);
    const ids = (result) => result.rows.map((row) => row.id).sort();
    const all = await untouched("management");
    assert.deepEqual(ids(all), [waiting, otherTeam].sort(), "called, dialled, fresh and archived leads are left out");
    assert.equal(all.total, 2);
    assert.equal(all.rows[0].id, otherTeam, "oldest first");
    assert.ok(all.rows[0].hours_waiting >= 39);
    assert.deepEqual(ids(await untouched("management", { hours: 1 })), [waiting, fresh, otherTeam].sort());
    const team = await operation(db, "leader", "phase2_untouched_leads", {});
    assert.deepEqual(ids(team), [waiting], "a Team Leader sees only their own team");
    await assert.rejects(untouched("recruiter"), { code: "42501" });
    await assert.rejects(untouched("marketing"), { code: "42501" });
    for (const hours of [0, 721, "x"]) await assert.rejects(untouched("management", { hours }), { code: "22023" });

    // Scorecard: calling report rows plus targets scaled to the range and joinings.
    const { rows: [{ today, yesterday }] } = await db.query(`select (now() at time zone 'Asia/Kolkata')::date::text as today,
      ((now() at time zone 'Asia/Kolkata')::date-1)::text as yesterday`);
    await db.query("update crm.recruitment_interviews set joined_on=null");
    await db.query("insert into crm.recruitment_interviews(candidate_id,recruiter_uid,interview_at,joined_on) values($1,'recruiter',now(),$2)", [called, today]);
    const card = await operation(db, "management", "phase2_scorecard", { from: yesterday, to: today });
    assert.equal(card.days, 2);
    const mine = card.rows.find((row) => row.uid === "recruiter");
    assert.deepEqual(mine.target, { dials: 160, connected: 50, talk_minutes: 120 }, "default daily target × 2 days");
    assert.equal(mine.custom_target, false);
    assert.equal(mine.joined, 1);
    assert.equal(mine.connected_calls, 1);
    const own = card.rows.find((row) => row.uid === "recruiter2");
    if (own) assert.deepEqual(own.target, { dials: 100, connected: 40, talk_minutes: 80 }, "a recruiter's own target wins");
    await assert.rejects(operation(db, "recruiter", "phase2_scorecard", {}), { code: "42501" });

    // Source performance: leads by first source and how far they got.
    await db.query("delete from crm.sources where candidate_id = any($1)", [[waiting, called, dialled, fresh, archived, otherTeam]]);
    await db.query(`insert into crm.sources(kind,source_id,candidate_id,created_at) values
      ('import','synthetic-1',$1,now()),('import','synthetic-2',$2,now()),('registration','synthetic-3',$3,now()),
      ('manual','synthetic-4',$4,now()-interval '1 minute'),('import','synthetic-5',$4,now())`, [waiting, called, dialled, fresh]);
    const sources = await operation(db, "management", "phase2_source_performance", {});
    const bySource = Object.fromEntries(sources.rows.map((row) => [row.source, row]));
    assert.equal(bySource.import.leads, 2);
    assert.equal(bySource.import.contacted, 1);
    assert.equal(bySource.import.connected, 1);
    assert.equal(bySource.import.interested, 1);
    assert.equal(bySource.import.joined, 1);
    assert.equal(bySource.registration.contacted, 1, "a SIM dial counts as contacted");
    assert.equal(bySource.registration.connected, 0);
    assert.equal(bySource.manual.leads, 1, "a lead counts under the source it came from first");
    await assert.rejects(operation(db, "leader", "phase2_source_performance", {}), { code: "42501" });
    await assert.rejects(operation(db, "management", "phase2_source_performance", { from: today, to: yesterday }), { code: "22023" });

    // Export log.
    assert.equal(await operation(db, "management", "phase2_export_log", { rows: 42 }), "logged");
    assert.equal((await db.query("select count(*)::int as n from crm.audit where actor='management' and action='exported candidate list to Excel (42 rows)'")).rows[0].n, 1);
    await assert.rejects(operation(db, "leader", "phase2_export_log", { rows: 1 }), { code: "42501" });
    await assert.rejects(operation(db, "management", "phase2_export_log", { rows: -1 }), { code: "22023" });

    // Daily summary for the scheduled email: service role only.
    const summary = (await db.query("select public.careersync_crm_daily_summary() as s")).rows[0].s;
    assert.equal(summary.day, today);
    assert.equal(summary.joined_today, 1);
    assert.equal(summary.untouched_total, 2);
    assert.ok(summary.totals && Array.isArray(summary.recruiters));
    for (const role of ["anon", "authenticated"]) {
      const allowed = (await db.query(`select has_function_privilege('${role}','public.careersync_crm_daily_summary()','execute') as a`)).rows[0].a;
      assert.equal(allowed, false, role);
    }
  } finally {
    await db.close();
  }
});
