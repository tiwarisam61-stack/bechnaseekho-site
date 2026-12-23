import assert from "node:assert/strict";
import { test } from "node:test";
import { createCallingFixture, migration, QUEUE } from "./fixtures/calling.mjs";
import { operation } from "../scripts/crm-integration/database.mjs";

const DEVICE = "2d6f0d6e-8f55-4c8b-9a51-1f0e2a7d3c31";

test("interview answers and quick call details are saved from the phone and shown in the CRM", async () => {
  const { db, lead, one } = await createCallingFixture();
  try {
    const power = await migration("20261223008600_local_dialer_power_controls.sql");
    // Stand-ins for the operations these features call: outcome saving, interview scheduling, poll and the lists.
    await db.exec(`
      create table if not exists crm.dialer_devices(recruiter text);
      alter table crm.dialer_devices add column if not exists device_key uuid;
      alter table crm.dialer_commands add column if not exists updated_at timestamptz;
      create unique index if not exists interviews_id on crm.recruitment_interviews(id);
      alter table crm.recruitment_interviews add column if not exists role_title text default 'Synthetic Role';
      create table crm.saved(command_id uuid primary key,outcome text);
      create or replace function crm.in_scope(caller crm.members,recruiter text) returns boolean language sql as $$
        select caller.role='management' or recruiter=caller.uid $$;
      create function crm.dialer_caller(actor_uid text,input jsonb) returns crm.members language plpgsql as $$
      begin
        if not exists(select 1 from crm.dialer_devices d where d.recruiter=$1 and d.device_key::text=input->>'device_key')
          then raise insufficient_privilege; end if;
        return crm.pilot_member($1);
      end; $$;
      ${power.slice(power.indexOf("create function crm.dialer_lead_card"), power.indexOf("create function crm.dialer_hand_back"))}
      alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_test_base;
      alter function public.careersync_crm_test_base(text,text,jsonb) set schema crm;
      create function public.careersync_crm(actor_uid text,operation text,input jsonb default '{}') returns jsonb
      language plpgsql security definer set search_path='' as $$
      begin
        if operation='phase3_android_save_outcome' then
          if input ? 'interview_id' or input->>'outcome' not in ('Interested','Answered') then raise invalid_parameter_value; end if;
          insert into crm.saved values((input->>'command_id')::uuid,input->>'outcome') on conflict do nothing;
          return jsonb_build_object('id',input->>'command_id');
        elsif operation='phase2_interview_schedule' then
          if (input->>'interview_at')::timestamp at time zone 'Asia/Kolkata'<=now() then raise invalid_parameter_value; end if;
          update crm.recruitment_interviews set interview_at=(input->>'interview_at')::timestamp at time zone 'Asia/Kolkata'
            where id=(input->>'interview_id')::uuid and candidate_id=(input->>'id')::uuid;
          return '"saved"';
        elsif operation='phase2_all_interviews' then
          return (select jsonb_agg(jsonb_build_object('id',i.id,'interview_status','Upcoming') order by i.interview_at) from crm.recruitment_interviews i);
        elsif operation='phase2_recruiter_today' then
          return jsonb_build_object('callbacks','[]'::jsonb,'interviews',(select jsonb_agg(jsonb_build_object('id',i.id)) from crm.recruitment_interviews i));
        elsif operation='phase3_android_poll' then
          return jsonb_build_object('outcome_request',(select jsonb_build_object('id',d.id,'candidate_code','CS-1') from crm.dialer_commands d
            where d.recruiter=$1 and not exists(select 1 from crm.saved s where s.command_id=d.id) limit 1));
        end if;
        return crm.careersync_crm_test_base(actor_uid,operation,input);
      end; $$;
    `);
    await db.exec(await migration("20261224008800_local_interview_confirm_call_details.sql"));
    await db.query("insert into crm.dialer_devices(recruiter,device_key) values('recruiter',$1)", [DEVICE]);
    const call = (op, input = {}, actor = "recruiter") => operation(db, actor, op, { device_key: DEVICE, ...input });
    const tomorrow = await one("select ((now() at time zone 'Asia/Kolkata')::date+1)::text as x");
    const next = () => one("select crm.phase2_queue(m,jsonb_build_object('queue_id',$1::text)) as x from crm.members m where m.uid='recruiter'", [QUEUE]);

    const candidate = await lead("Synthetic Interview", { days: 2, status: "Interested" });
    const meeting = await one(`insert into crm.recruitment_interviews(candidate_id,recruiter_uid,company,interview_at)
      values($1,'recruiter','Synthetic Co',$2::timestamp at time zone 'Asia/Kolkata') returning id as x`, [candidate, tomorrow + "T11:00"]);
    const command = () => one(`insert into crm.dialer_commands(id,candidate_id,recruiter,sim_dialed_at,state)
      values(gen_random_uuid(),$1,'recruiter',now(),'dialer_opened') returning id as x`, [candidate]);
    const card = () => one("select crm.dialer_lead_card($1) as x", [candidate]);
    assert.equal((await next()).priority, 0, "tomorrow's interview gets a reminder call");

    // The outcome screen learns about the interview from the poll.
    const first = await command();
    const request = (await call("phase3_android_poll")).outcome_request;
    assert.equal(request.id, first);
    assert.equal(request.interview.id, meeting);
    assert.deepEqual(request.details, {});

    const answer = (outcome, id, input = {}) => call("phase3_android_save_outcome", { command_id: id, outcome, interview_id: meeting, ...input });
    await assert.rejects(answer("Interview Confirmed", first, { interview_id: QUEUE }), { code: "42501" });
    assert.equal(await one("select count(*)::int as x from crm.saved"), 0, "nothing is saved for a wrong interview");
    await answer("Interview Confirmed", first);
    await answer("Interview Confirmed", first);
    assert.equal(await one("select outcome as x from crm.saved where command_id=$1", [first]), "Interested");
    assert.equal((await call("phase2_all_interviews", {}, "management"))[0].interview_status, "Confirmed");
    assert.equal((await call("phase2_recruiter_today")).interviews[0].confirmation, "Confirmed");
    assert.equal((await card()).interview_response, "Confirmed");
    assert.deepEqual((await call("phase2_interview_confirmations", {}, "management")).tomorrow, { total: 1, confirmed: 1, not_coming: 0 });
    assert.equal((await call("phase2_interview_confirmations", {}, "recruiter2")).tomorrow.total, 0, "a recruiter counts only their own");

    // Not coming: no more reminders for this interview.
    const second = await command();
    await answer("Interview Not Coming", second);
    assert.equal(await one("select outcome as x from crm.saved where command_id=$1", [second]), "Answered");
    assert.equal((await call("phase2_all_interviews", {}, "management"))[0].interview_status, "Not coming");
    assert.equal(await next(), null);

    // A new time clears the answer and brings the reminder back. A past time saves nothing.
    const third = await command();
    await assert.rejects(answer("Interview Rescheduled", third, { interview_at: "2020-01-01T11:00" }), { code: "22023" });
    assert.equal(await one("select count(*)::int as x from crm.saved where command_id=$1", [third]), 0, "both or neither");
    await answer("Interview Rescheduled", third, { interview_at: tomorrow + "T15:30" });
    assert.equal((await call("phase2_all_interviews", {}, "management"))[0].interview_status, "Upcoming");
    assert.equal((await next()).priority, 0);

    // Quick details
    const details = (values, input = {}) => call("phase3_android_call_details", { command_id: third, details: values, ...input });
    await db.query("update crm.candidates set fields='{\"city\":\"Noida\"}' where id=$1", [candidate]);
    assert.deepEqual(await details({ expected_salary: " ₹20,000 a month ", notice_period: "15 days" }), { state: "recorded" });
    await details({ expected_salary: "₹20,000 a month", notice_period: "15 days" });
    assert.deepEqual(await one("select fields as x from crm.candidates where id=$1", [candidate]),
      { city: "Noida", expected_salary: "₹20,000 a month", notice_period: "15 days" });
    assert.equal(await one("select count(*)::int as x from crm.audit where action='save candidate details from call'"), 1);
    assert.equal((await card()).notice_period, "15 days");
    for (const bad of [{ city: "Pune" }, { experience: "" }, { experience: "x".repeat(81) }, { experience: null }, {}, "text"])
      await assert.rejects(details(bad), { code: "22023" }, JSON.stringify(bad));
    await assert.rejects(details({ experience: "1 year" }, { command_id: QUEUE }), { code: "42501" });
    await assert.rejects(details({ experience: "1 year" }, { device_key: QUEUE }), { code: "42501" });
    await db.query("update crm.assignments set ended_at=now() where candidate_id=$1", [candidate]);
    assert.deepEqual(await details({ experience: "1 year" }), { state: "recorded" });
    assert.equal(await one("select fields->>'experience' as x from crm.candidates where id=$1", [candidate]), null, "a moved lead is left alone");
  } finally {
    await db.close();
  }
});
