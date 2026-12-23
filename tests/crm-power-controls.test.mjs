import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createIntegrationDatabase, operation } from "../scripts/crm-integration/database.mjs";

const migration = (name) => readFile(new URL("../supabase/migrations/" + name, import.meta.url), "utf8");
const DEVICE = "6f1d0d6e-8f55-4c8b-9a51-1f0e2a7d3c11";
const QUEUE = "0b7c1c0e-3d4f-4a54-8a43-5a2d1c9e7f20";

test("the phone sees who it will call, can skip or hand back a lead, book interviews and finish long calls", async () => {
  const db = await createIntegrationDatabase();
  try {
    // Stand-ins for the staging calling schema, keeping only what the power dialer depends on.
    await db.exec(`
      alter table crm.candidates add column candidate_number bigint generated always as identity;
      create function crm.candidate_code(numeric) returns text language sql as $$ select 'CS-' || lpad($1::text,6,'0') $$;
      create function crm.calling_enabled() returns boolean language sql as $$ select true $$;
      create function crm.lead_stage(uuid) returns text language sql as $$ select 'Valid (Not called)'::text $$;
      create table crm.dialer_devices(recruiter text primary key, device_key uuid unique, last_seen timestamptz);
      create table crm.call_claims(candidate_id uuid primary key, id uuid unique default gen_random_uuid(), actor_uid text, expires_at timestamptz);
      create table crm.call_interactions(id uuid primary key, candidate_id uuid, outcome text, created_at timestamptz default clock_timestamp());
      create table crm.candidate_callbacks(candidate_id uuid, scheduled_at timestamptz, replaced_at timestamptz);
      create table crm.candidate_comments(id uuid primary key default gen_random_uuid(), candidate_id uuid, body text, created_at timestamptz default clock_timestamp());
      create table crm.recruitment_interviews(id uuid primary key default gen_random_uuid(), candidate_id uuid, company text,
        role_title text, interview_at timestamptz, joined_on date);
      create table crm.dialer_commands(id uuid primary key default gen_random_uuid(), recruiter text, candidate_id uuid,
        claim_id uuid unique, expires_at timestamptz, state text default 'queued', updated_at timestamptz default clock_timestamp(),
        sim_dialed_at timestamptz, sim_disconnected_at timestamptz);
      create table crm.queue_actions(actor_uid text, candidate_id uuid, queue_id uuid, action text, request_id uuid);
      alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_base;
      alter function public.careersync_crm_base(text,text,jsonb) set schema crm;
      create function public.careersync_crm(actor_uid text, operation text, input jsonb default '{}')
      returns jsonb language plpgsql security definer set search_path='' as $$
      declare claim crm.call_claims; command crm.dialer_commands; target uuid := (input->>'id')::uuid;
      begin
        if operation='recruiter_queue' then
          return coalesce((select jsonb_build_object('id',c.id) from crm.assignments a join crm.candidates c on c.id=a.candidate_id
            where a.recruiter=$1 and a.ended_at is null
              and not exists(select 1 from crm.call_interactions i where i.candidate_id=c.id and i.created_at>now()-interval '1 hour')
              and not exists(select 1 from crm.queue_actions q where q.actor_uid=$1 and q.candidate_id=c.id
                and (q.action='skip' or q.queue_id=(input->>'queue_id')::uuid))
            order by c.candidate_number limit 1),'null'::jsonb);
        elsif operation='recruiter_queue_action' then
          insert into crm.queue_actions values($1,target,(input->>'queue_id')::uuid,input->>'action',(input->>'request_id')::uuid);
          return '"saved"';
        elsif operation='phase2_call_start' then
          select * into claim from crm.call_claims q where q.candidate_id=target;
          if claim.expires_at is null or claim.expires_at<=now() then
            insert into crm.call_claims(candidate_id,actor_uid,expires_at) values(target,$1,now()+interval '10 minutes')
              on conflict(candidate_id) do update set id=gen_random_uuid(),actor_uid=excluded.actor_uid,expires_at=excluded.expires_at
              returning * into claim;
          end if;
          return jsonb_build_object('claim_id',claim.id);
        elsif operation='phase3_android_queue' then
          if exists(select 1 from crm.dialer_commands q where q.claim_id=(input->>'claim_id')::uuid) then return '{"state":"already_requested"}'; end if;
          insert into crm.dialer_commands(recruiter,candidate_id,claim_id,expires_at)
            values($1,target,(input->>'claim_id')::uuid,clock_timestamp()+interval '30 seconds');
          return '{"state":"queued"}';
        elsif operation='phase3_android_save_outcome' then
          select * into strict command from crm.dialer_commands q where q.id=(input->>'command_id')::uuid;
          insert into crm.call_interactions(id,candidate_id,outcome) values(command.claim_id,command.candidate_id,input->>'outcome')
            on conflict do nothing;
          return jsonb_build_object('id',command.claim_id,'outcome',input->>'outcome');
        elsif operation='phase2_interview_schedule' then
          if coalesce(length(input->>'company'),0)=0 then raise invalid_parameter_value; end if;
          insert into crm.recruitment_interviews(candidate_id,company,role_title,interview_at)
            values(target,input->>'company',input->>'role_title',(input->>'interview_at')::timestamp at time zone 'Asia/Kolkata');
          return '"saved"';
        elsif operation='phase3_android_call_telemetry' then
          return '{"state":"recorded"}';
        end if;
        return crm.careersync_crm_base(actor_uid,operation,input);
      end;
      $$;
    `);
    await db.exec(await migration("20261221007200_local_dialer_power_dialing.sql"));
    await db.exec(await migration("20261223008600_local_dialer_power_controls.sql"));
    const call = (actor, op, input) => operation(db, actor, op, input);
    const next = () => call("recruiter", "phase3_android_next", { device_key: DEVICE, queue_id: QUEUE });
    const handBack = (id, action, extra = {}) => call("recruiter", "phase3_android_skip",
      { device_key: DEVICE, queue_id: QUEUE, command_id: id, action, ...extra });
    const row = async (sql, values) => (await db.query(sql, values)).rows[0];

    const ids = [];
    for (const [index, name] of ["Synthetic One", "Synthetic Two", "Synthetic Three"].entries()) {
      await call("management", "create", { name, phone: "900000091" + index });
      const { id } = await row("select id from crm.candidates where name=$1", [name]);
      await db.query("insert into crm.assignments(candidate_id,recruiter,actor,reason) values($1,'recruiter','management','Fixture')", [id]);
      ids.push(id);
    }
    const [one, two, three] = ids;
    await db.query("insert into crm.dialer_devices(recruiter,device_key) values('recruiter',$1)", [DEVICE]);
    await db.query(`update crm.candidates set fields=fields||'{"city":"Noida","experience":"2 years"}' where id=$1`, [one]);
    await db.query("insert into crm.candidate_comments(candidate_id,body,created_at) values($1,'Asked about salary',now()-interval '2 days'),($1,'Disposition: Busy',now()-interval '1 day')", [one]);
    await db.query("insert into crm.call_interactions values(gen_random_uuid(),$1,'Busy',now()-interval '1 day')", [one]);
    await db.query("insert into crm.candidate_callbacks values($1,now()-interval '5 minutes',null)", [one]);

    // Details and the reason come with the lead; the automatic "Disposition" entry isn't shown as a note.
    const first = await next();
    assert.equal(first.candidate_name, "Synthetic One");
    assert.equal(first.lead.reason, "callback");
    assert.equal(first.lead.city, "Noida");
    assert.equal(first.lead.experience, "2 years");
    assert.equal(first.lead.last_outcome, "Busy");
    assert.equal(first.lead.calls, 1);
    assert.equal(first.lead.last_note, "Asked about salary");
    assert.equal((await next()).lead.reason, "callback", "a waiting request keeps its details");

    // Only the paired phone may hand a lead back, and only its own.
    await assert.rejects(handBack(first.id, "skip", { device_key: QUEUE }), { code: "42501" });
    await assert.rejects(handBack(QUEUE, "skip"), { code: "42501" });
    await assert.rejects(handBack(first.id, "delete"), { code: "22023" });
    await assert.rejects(call("management", "phase3_android_skip", { device_key: DEVICE, command_id: first.id, action: "skip" }), { code: "42501" });

    // Pausing returns the lead: the reservation ends and the same lead comes back.
    assert.equal((await handBack(first.id, "release")).state, "released");
    assert.equal((await row("select expires_at<=clock_timestamp() as ended from crm.call_claims where candidate_id=$1", [one])).ended, true);
    const again = await next();
    assert.equal(again.candidate_name, "Synthetic One");
    assert.notEqual(again.id, first.id);

    // A request that ran out on the phone doesn't cost the recruiter the lead.
    await db.query("update crm.dialer_commands set expires_at=now()-interval '1 second' where id=$1", [again.id]);
    const retried = await next();
    assert.equal(retried.candidate_name, "Synthetic One");
    assert.equal(retried.skipped.length, 0);

    // Skip leaves it out and moves to the next lead.
    assert.equal((await handBack(retried.id, "skip")).state, "skipped");
    assert.equal((await handBack(retried.id, "skip")).state, "unavailable");
    const second = await next();
    assert.equal(second.candidate_name, "Synthetic Two");
    assert.equal(second.lead.reason, "new");

    // A call already handed to Android can't be skipped, and a long call keeps its reservation.
    await db.query("update crm.dialer_commands set state='dialer_opened',sim_dialed_at=now() where id=$1", [second.id]);
    assert.equal((await handBack(second.id, "skip")).state, "unavailable");
    const minutesLeft = async () => (await row("select extract(epoch from expires_at-clock_timestamp())/60 as m from crm.call_claims where candidate_id=$1", [two])).m;
    await db.query("update crm.call_claims set expires_at=clock_timestamp()+interval '1 minute' where candidate_id=$1", [two]);
    await call("recruiter2", "phase3_android_call_telemetry", { command_id: second.id });
    assert.ok(await minutesLeft() < 2, "another recruiter can't extend it");
    await call("recruiter", "phase3_android_call_telemetry", { command_id: second.id });
    assert.ok(await minutesLeft() > 9);
    await db.query("update crm.call_claims set expires_at=clock_timestamp()-interval '1 minute' where candidate_id=$1", [two]);
    await call("recruiter", "phase3_android_call_telemetry", { command_id: second.id });
    assert.ok(await minutesLeft() < 0, "a finished reservation stays finished");

    // Interview Scheduled records the call as Interested and books the interview: both, or neither.
    const book = (extra) => call("recruiter", "phase3_android_save_outcome",
      { device_key: DEVICE, command_id: second.id, outcome: "Interview Scheduled", role_title: "Sales", interview_at: "2099-01-05T11:00", ...extra });
    await assert.rejects(book({}), { code: "22023" });
    assert.equal((await row("select count(*)::int as n from crm.call_interactions where candidate_id=$1", [two])).n, 0);
    assert.equal((await book({ company: "Synthetic Co" })).outcome, "Interested");
    assert.deepEqual(await row("select company,role_title,(interview_at at time zone 'Asia/Kolkata')::text as at from crm.recruitment_interviews where candidate_id=$1", [two]),
      { company: "Synthetic Co", role_title: "Sales", at: "2099-01-05 11:00:00" });

    await db.query("insert into crm.recruitment_interviews(candidate_id,company,role_title,interview_at) values($1,'Synthetic Co','Support',now()+interval '3 hours')", [three]);
    const third = await next();
    assert.equal(third.candidate_name, "Synthetic Three");
    assert.equal(third.lead.reason, "interview");
    assert.equal(third.lead.interview_company, "Synthetic Co");
  } finally {
    await db.close();
  }
});
