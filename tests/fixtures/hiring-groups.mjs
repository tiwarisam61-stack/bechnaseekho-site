import { readFile } from "node:fs/promises";
import { createIntegrationDatabase } from "../../scripts/crm-integration/database.mjs";

export async function createHiringFixture() {
  const db = await createIntegrationDatabase();
  try {
    await db.exec(`
      create table crm.team_handoffs(candidate_id uuid,leader_uid text,ended_at timestamptz);
      create table crm.call_claims(candidate_id uuid,expires_at timestamptz);
      create table crm.call_interactions(candidate_id uuid,recruiter_uid text,outcome text,created_at timestamptz);
      create table crm.candidate_callbacks(candidate_id uuid,replaced_at timestamptz,scheduled_at timestamptz);
      create table crm.recruiter_availability(recruiter text,status text,changed_at timestamptz);
      create table crm.recruitment_interviews(candidate_id uuid,recruiter_uid text,company text,interview_at timestamptz,joined_on date);
      create table crm.dialer_commands(id uuid,candidate_id uuid,recruiter text);
      create table crm.dialer_call_telemetry(command_id uuid,segments jsonb);
      create table crm.portal_profile_details(profile_id uuid,fields jsonb);
      create function crm.portal_linked_account(lead_key uuid) returns table(account_id uuid) language sql as $$
        select source_id::uuid from crm.sources where candidate_id=lead_key and kind='supabase-account'
      $$;
      create function crm.active_lead(uuid) returns boolean language sql as $$ select true $$;
      create function crm.calling_enabled() returns boolean language sql as $$ select true $$;
      alter table crm.candidates add column candidate_number numeric;
      create function crm.candidate_code(numeric) returns text language sql as $$ select 'CS-' || $1::text $$;
      create or replace function crm.visible(actor crm.members,c crm.candidates) returns boolean
        language sql as $$
          select actor.role='management' or (actor.role='leader' and c.team=actor.team)
            or exists(select 1 from crm.assignments a where a.candidate_id=c.id and a.recruiter=actor.uid and a.ended_at is null)
        $$;
      create function crm.callable_lead(c crm.candidates) returns boolean language sql as $$
        select c.restriction='Available' and exists(select 1 from crm.contact_keys k where k.candidate_id=c.id and k.kind='phone')
          and not exists(select 1 from crm.contact_keys k join crm.opt_out o using(kind,value) where k.candidate_id=c.id)
      $$;
      update crm.members set label='Nandini Pal' where uid='leader';
      update crm.members set label='Paras' where uid='recruiter';
      update crm.members set label='Rudra' where uid='recruiter2';
      insert into crm.members(uid,role,team,label) values
        ('rishi','recruiter','Recruitment','Rishi'),('rani','recruiter','Recruitment','Rani'),
        ('kumkum','recruiter','Recruitment','Kumkum');
    `);
    const migration = new URL("../../../careersync-real-staging/supabase/migrations/20261214005600_local_hiring_groups.sql", import.meta.url);
    await db.exec(await readFile(migration, "utf8"));
    return db;
  } catch (error) {
    await db.close();
    throw error;
  }
}
