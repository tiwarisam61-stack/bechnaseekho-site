import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createIntegrationDatabase, operation } from "../scripts/crm-integration/database.mjs";

const migration = (name) => readFile(new URL("../supabase/migrations/" + name, import.meta.url), "utf8");

test("requirements board, joining follow-ups and hiring funnel", async () => {
  const db = await createIntegrationDatabase();
  try {
    // Stand-ins for the staging schema, with the columns these operations read.
    await db.exec(`
      create function crm.calling_enabled() returns boolean language sql as $$ select true $$;
      alter table crm.candidates add column candidate_number numeric;
      create function crm.candidate_code(number numeric) returns text language sql immutable set search_path='' as $$
        select case when number is null then null else 'CS-' || number::text end $$;
      create table crm.dialer_commands(id uuid primary key default gen_random_uuid(), recruiter text, candidate_id uuid, sim_dialed_at timestamptz);
      create table crm.call_interactions(id uuid primary key default gen_random_uuid(), candidate_id uuid, recruiter_uid text,
        outcome text, created_at timestamptz default now());
      create table crm.recruitment_interviews(id uuid primary key default gen_random_uuid(), candidate_id uuid, recruiter_uid text,
        company text, role_title text, interview_at timestamptz, joined_on date, joined_confirmed_by text, arranged_at timestamptz default now());
      create table crm.interview_outcomes(interview_id uuid primary key, outcome text);
      create table crm.joined_candidate_entries(id uuid primary key default gen_random_uuid(), candidate_id uuid unique,
        joined_on date not null, recruiter_uid text, company text, removed_at timestamptz);
      insert into crm.members(uid,role,team,label) values('south1','recruiter','South','Synthetic South Recruiter');
      -- A minimal booking step in place of the real phase2_interview_schedule.
      alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_test_inner;
      create function public.careersync_crm(actor_uid text, operation text, input jsonb default '{}')
      returns jsonb language plpgsql security definer set search_path='' as $f$
      begin
        if operation='phase2_interview_schedule' then
          insert into crm.recruitment_interviews(candidate_id,recruiter_uid,company,role_title,interview_at)
            values((input->>'id')::uuid,'recruiter',input->>'company',input->>'role_title',
              (input->>'interview_at')::timestamp at time zone 'Asia/Kolkata');
          return '"saved"'::jsonb;
        end if;
        return public.careersync_crm_test_inner(actor_uid,operation,input);
      end $f$;
    `);
    await db.exec(await migration("20261221008100_local_requirements_followups_funnel.sql"));
    await db.exec(await migration("20261221008200_local_requirements_for_recruiters.sql"));
    const { rows: [{ today }] } = await db.query(`select (now() at time zone 'Asia/Kolkata')::date::text as today`);
    const daysAgo = async (n) => (await db.query(`select ((now() at time zone 'Asia/Kolkata')::date-$1::int)::text as d`, [n])).rows[0].d;

    const lead = async (name, phone, recruiter) => {
      await operation(db, "management", "create", { name, phone });
      const id = (await db.query("select id from crm.candidates where name=$1", [name])).rows[0].id;
      await db.query("update crm.assignments set ended_at=now(), ended_reason='test' where candidate_id=$1 and ended_at is null", [id]);
      if (recruiter) await db.query("insert into crm.assignments(candidate_id,recruiter,actor,reason,started_at) values($1,$2,'management','test',now()-interval '1 day')", [id, recruiter]);
      return id;
    };

    // ---------- Requirements ----------
    const save = (actor, input) => operation(db, actor, "phase2_requirement_save", input);
    const { id: opening } = await save("management", { company: "Synthetic Bank", role_title: "Telecaller", city: "Noida", salary: "18k", openings: 3 });
    await assert.rejects(save("management", { company: "synthetic bank", role_title: "TELECALLER", city: "noida", openings: 1 }), { code: "23505" });
    await assert.rejects(save("recruiter", { company: "X", role_title: "Y", openings: 1 }), { code: "42501" });
    for (const bad of [{ company: "", role_title: "Y", openings: 1 }, { company: "X", role_title: "Y", openings: 0 }, { company: "X", role_title: "Y", openings: "x" },
      { company: "X", role_title: "Y", openings: 1, status: "Gone" }])
      await assert.rejects(save("management", bad), { code: "22023" }, JSON.stringify(bad));
    const { id: closed } = await save("management", { company: "Synthetic Old Co", role_title: "Sales", openings: 1, status: "Closed" });

    const candidate = await lead("Synthetic Opening Lead", "9000002001", "recruiter");
    const when = (await db.query(`select to_char((now() at time zone 'Asia/Kolkata')+interval '2 days','YYYY-MM-DD"T"HH24:MI') as t`)).rows[0].t;
    await operation(db, "recruiter", "phase2_interview_schedule", { id: candidate, requirement_id: opening, company: "Ignored", role_title: "Ignored", interview_at: when });
    const booked = (await db.query("select * from crm.recruitment_interviews where candidate_id=$1", [candidate])).rows[0];
    assert.equal(booked.requirement_id, opening, "interview linked to the opening");
    assert.equal(booked.company, "Synthetic Bank", "company and role come from the opening");
    await assert.rejects(operation(db, "recruiter", "phase2_interview_schedule", { id: candidate, requirement_id: closed, interview_at: when }), { code: "22023" });
    await db.query("insert into crm.interview_outcomes values($1,'Selected')", [booked.id]);
    await db.query("update crm.recruitment_interviews set joined_on=$2 where id=$1", [booked.id, await daysAgo(35)]);

    const board = await operation(db, "management", "phase2_requirements", {});
    const row = board.find((item) => item.id === opening);
    assert.deepEqual([row.interviews, row.selected, row.joined, row.remaining], [1, 1, 1, 2]);
    assert.equal(board.at(-1).id, closed, "closed openings sort last");
    const recruiterBoard = await operation(db, "recruiter", "phase2_requirements", {});
    assert.deepEqual(recruiterBoard.map((item) => item.id), [opening], "recruiters see open ones only");
    const other = (await operation(db, "recruiter2", "phase2_requirements", {}))[0];
    assert.deepEqual([other.interviews, other.joined, other.filled, other.remaining], [0, 0, 1, 2],
      "another recruiter sees only their own counts but the real positions left");
    const people = await operation(db, "management", "phase2_requirement_candidates", { id: opening });
    assert.equal(people.length, 1);
    assert.equal(people[0].outcome, "Selected");
    assert.deepEqual(await operation(db, "other", "phase2_requirement_candidates", { id: opening }), [], "another team's leader sees none");
    await assert.rejects(operation(db, "recruiter", "phase2_requirement_candidates", { id: opening }), { code: "42501" });

    // ---------- Joining follow-ups ----------
    const fresh = await lead("Synthetic Fresh Joiner", "9000002002", "recruiter");
    await db.query("insert into crm.joined_candidate_entries(candidate_id,joined_on,recruiter_uid,company) values($1,$2,'recruiter','Synthetic Retail')", [fresh, await daysAgo(3)]);
    const southJoiner = await lead("Synthetic South Joiner", "9000002003", "south1");
    await db.query("insert into crm.joined_candidate_entries(candidate_id,joined_on,recruiter_uid,company) values($1,$2,'south1','Synthetic Retail')", [southJoiner, await daysAgo(8)]);
    const removed = await lead("Synthetic Removed Joiner", "9000002004", "recruiter");
    await db.query("insert into crm.joined_candidate_entries(candidate_id,joined_on,recruiter_uid,removed_at) values($1,$2,'recruiter',now())", [removed, await daysAgo(10)]);

    const follow = (actor) => operation(db, actor, "phase2_joining_followups", {});
    const all = await follow("management");
    assert.equal(all.counts.placements, 3, "removed joined entries are left out");
    const bank = all.rows.find((item) => item.candidate_id === candidate);
    assert.equal(bank.next_checkpoint, 7);
    assert.equal(bank.due_on, await daysAgo(28));
    assert.equal(all.counts.overdue, 2, "35-day and 8-day placements are overdue for day 7");
    const mine = await follow("recruiter");
    assert.deepEqual(mine.rows.map((item) => item.candidate_id).sort(), [candidate, fresh].sort(), "a recruiter sees their own placements");
    assert.equal((await follow("leader")).counts.placements, 2, "a Team Leader sees their team only");

    const check = (actor, input) => operation(db, actor, "phase2_joining_check", input);
    const joinedOn = await daysAgo(35);
    assert.equal(await check("recruiter", { candidate_id: candidate, joined_on: joinedOn, checkpoint: 7, result: "Still working" }), "saved");
    assert.equal(await check("recruiter", { candidate_id: candidate, joined_on: joinedOn, checkpoint: 30, result: "Not reachable" }), "saved");
    let after = (await follow("management")).rows.find((item) => item.candidate_id === candidate);
    assert.equal(after.next_checkpoint, 30, "not reachable keeps the check-in open");
    await check("recruiter", { candidate_id: candidate, joined_on: joinedOn, checkpoint: 30, result: "Still working", note: "Spoke to the candidate" });
    after = (await follow("management")).rows.find((item) => item.candidate_id === candidate);
    assert.equal(after.next_checkpoint, 90);
    assert.equal(after.due_on, await daysAgo(-55));
    assert.equal(after.checks.length, 2);
    await assert.rejects(check("recruiter", { candidate_id: candidate, joined_on: joinedOn, checkpoint: 90, result: "Still working" }), { code: "22023" }, "not due yet");
    await assert.rejects(check("recruiter", { candidate_id: fresh, joined_on: await daysAgo(3), checkpoint: 7, result: "Left" }), { code: "22023" }, "day 7 not reached");
    await assert.rejects(check("recruiter", { candidate_id: southJoiner, joined_on: await daysAgo(8), checkpoint: 7, result: "Left" }), { code: "42501" }, "not their placement");
    await assert.rejects(check("recruiter", { candidate_id: removed, joined_on: await daysAgo(10), checkpoint: 7, result: "Left" }), { code: "42501" });
    await assert.rejects(check("management", { candidate_id: candidate, joined_on: joinedOn, checkpoint: 7, result: "Maybe" }), { code: "22023" });
    assert.equal(await check("other", { candidate_id: southJoiner, joined_on: await daysAgo(8), checkpoint: 7, result: "Left", note: "Moved city" }), "saved");
    const gone = (await follow("management")).rows.find((item) => item.candidate_id === southJoiner);
    assert.equal(gone.left_at, 7);
    assert.equal(gone.due_on, null, "no further check-ins after leaving");
    assert.equal((await follow("management")).counts.left, 1);
    assert.equal((await db.query("select count(*)::int as n from crm.audit where action like 'joining follow-up:%'")).rows[0].n, 4);

    // ---------- Hiring funnel ----------
    const quiet = await lead("Synthetic Funnel Quiet", "9000002005", "recruiter");
    const talked = await lead("Synthetic Funnel Talked", "9000002006", "recruiter");
    await db.query("insert into crm.dialer_commands(recruiter,candidate_id,sim_dialed_at) values('recruiter',$1,now())", [quiet]);
    await db.query("insert into crm.call_interactions(candidate_id,recruiter_uid,outcome) values($1,'recruiter','Interested'),($2,'recruiter','Interested')", [talked, candidate]);
    await db.query("insert into crm.call_interactions(candidate_id,recruiter_uid,outcome) values($1,'recruiter2','Interested')", [quiet]);
    const funnel = await operation(db, "management", "phase2_hiring_funnel", { from: await daysAgo(7), to: today });
    const me = funnel.rows.find((item) => item.uid === "recruiter");
    // Leads assigned to "recruiter" in range: candidate, fresh, removed, quiet, talked.
    assert.deepEqual([me.leads, me.contacted, me.connected, me.interested, me.interviews, me.selected, me.joined], [5, 3, 2, 2, 1, 1, 2]); // "fresh" joined through a Management entry, without an interview
    assert.equal(funnel.totals.leads, funnel.rows.reduce((sum, item) => sum + item.leads, 0));
    const team = await operation(db, "leader", "phase2_hiring_funnel", {});
    assert.ok(team.rows.every((item) => item.team === "North"));
    await assert.rejects(operation(db, "recruiter", "phase2_hiring_funnel", {}), { code: "42501" });
    await assert.rejects(operation(db, "marketing", "phase2_requirements", {}), { code: "42501" });
    await assert.rejects(operation(db, "management", "phase2_hiring_funnel", { from: today, to: await daysAgo(1) }), { code: "22023" });
  } finally {
    await db.close();
  }
});
