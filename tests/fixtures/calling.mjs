import { readFile } from "node:fs/promises";
import { createHiringFixture } from "./hiring-groups.mjs";

export const migration = (name) => readFile(new URL("../../supabase/migrations/" + name, import.meta.url), "utf8");
export const today = "date_trunc('day',now(),'Asia/Kolkata')";
export const QUEUE = "0b7c1c0e-3d4f-4a54-8a43-5a2d1c9e7f21";

export async function createCallingFixture() {
  const db = await createHiringFixture();
  // Columns and functions of the staging calling schema that these migrations read.
  await db.exec(`
    alter table crm.candidates drop constraint candidates_contact_status_check;
    alter table crm.call_claims add column actor_uid text;
    alter table crm.dialer_commands add column state text, add column sim_dialed_at timestamptz,
      add column sim_disconnected_at timestamptz, add column expires_at timestamptz;
    alter table crm.dialer_call_telemetry add column state text, add column observed_at timestamptz, add column active_since timestamptz;
    create table crm.dialer_message_requests(candidate_id uuid,opened_at timestamptz,expires_at timestamptz);
    create table crm.candidate_comments(id uuid default gen_random_uuid(),candidate_id uuid,author_name text,body text,created_at timestamptz default now());
    alter table crm.call_interactions add column id uuid default gen_random_uuid(), add column notes text;
    alter table crm.recruitment_interviews add column id uuid default gen_random_uuid();
    create table crm.interview_outcomes(interview_id uuid,outcome text);
    create table crm.recruiter_queue_actions(actor_uid text,candidate_id uuid,queue_id uuid,action text,created_at timestamptz default now());
    create function crm.interview_upcoming(target uuid) returns boolean language sql stable set search_path='' as $$
      select exists(select 1 from crm.recruitment_interviews i where i.candidate_id=target and i.joined_on is null and i.interview_at>now()) $$;
    create function crm.call_attempts_used(target uuid) returns integer language sql stable as $$
      select count(*)::int from crm.call_interactions where candidate_id=target $$;
    create function crm.phase2_profile_before_call_limit(caller crm.members,operation text,input jsonb) returns jsonb language sql as $$ select '{}'::jsonb $$;
    create function crm.phase2_profile(caller crm.members,operation text,input jsonb) returns jsonb language sql as $$ select '{}'::jsonb $$;
  `);
  await db.exec(await migration("20261214005800_local_rejected_leads.sql"));
  await db.exec(await migration("20261214005900_local_reopen_rejected_leads.sql"));
  const priority = await migration("20261222008400_local_dialing_priority.sql");
  const split = priority.indexOf("create or replace function crm.phase2_queue");
  await db.exec(priority.slice(0, split));
  await db.exec(`create or replace function crm.callable_lead(c crm.candidates) returns boolean
    language sql stable set search_path='' as $$ select crm.callable_lead(c,false) $$`);
  await db.exec(priority.slice(split));
  await db.exec(await migration("20261223008500_local_lead_status_dial_limits.sql"));

  let number = 500;
  const talk = async (id, seconds, at = "now()-interval '1 day'") => {
    const { rows } = await db.query(`insert into crm.dialer_commands(id,candidate_id,recruiter,sim_dialed_at)
      values(gen_random_uuid(),$1,'recruiter',${at}) returning id`, [id]);
    if (seconds !== undefined) await db.query(`insert into crm.dialer_call_telemetry(command_id,state,observed_at,segments)
      select $1,'ended',now(),case when $2::int=0 then '[]'::jsonb else jsonb_build_array(jsonb_build_array(now()-make_interval(secs=>$2::int),now())) end`, [rows[0].id, seconds]);
  };
  // days: how many IST days ago the lead was assigned. calls: SQL times of recorded calls.
  const lead = async (name, { days = 0, status = "Not Called", calls = [], seconds, callback, recruiter = "recruiter" } = {}) => {
    number += 1;
    const { rows: [{ id }] } = await db.query(`insert into crm.candidates(name,team,submitted_by,candidate_number,contact_status,ownership)
      values($1,'North','leader',$2,$3,'Assigned') returning id`, [name, number, status]);
    await db.query("insert into crm.contact_keys values('phone',$1,$2)", ["+919000000" + number, id]);
    if (recruiter) await db.query(`insert into crm.assignments(candidate_id,recruiter,actor,reason,started_at)
      values($1,$2,'leader','test',${days ? `${today}-interval '${days} days'+interval '12 hours'` : "now()"})`, [id, recruiter]);
    for (const at of calls) await db.query(`insert into crm.call_interactions(candidate_id,recruiter_uid,outcome,created_at) values($1,'recruiter','Answered',${at})`, [id]);
    if (seconds !== undefined) await talk(id, seconds);
    if (callback) await db.query(`insert into crm.candidate_callbacks(candidate_id,scheduled_at) values($1,${callback})`, [id]);
    return id;
  };
  const one = async (sql, args) => (await db.query(sql, args)).rows[0].x;
  return { db, lead, talk, one };
}
