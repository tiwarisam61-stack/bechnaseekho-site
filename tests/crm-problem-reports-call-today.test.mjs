import assert from "node:assert/strict";
import { test } from "node:test";
import { createCallingFixture, migration, QUEUE } from "./fixtures/calling.mjs";
import { operation } from "../scripts/crm-integration/database.mjs";

const DEVICE = "2d6f0d6e-8f55-4c8b-9a51-1f0e2a7d3c31";

test("recruiters report problems and call a chosen lead from the phone", async () => {
  const { db, lead, one } = await createCallingFixture();
  try {
    await db.exec(`
      create table if not exists crm.dialer_devices(recruiter text);
      alter table crm.dialer_devices add column if not exists device_key uuid, add column if not exists last_seen timestamptz;
      alter table crm.dialer_commands add column if not exists updated_at timestamptz default clock_timestamp(),
        add column if not exists claim_id uuid;
      alter table crm.call_claims add column if not exists id uuid default gen_random_uuid();
      create function crm.dialer_caller(actor_uid text,input jsonb) returns crm.members language plpgsql as $$
      begin
        if not exists(select 1 from crm.dialer_devices d where d.recruiter=$1 and d.device_key::text=input->>'device_key')
          then raise insufficient_privilege; end if;
        return crm.pilot_member($1);
      end; $$;
      create function crm.dialer_lead_card(uuid) returns jsonb language sql as $$ select '{"reason":"callback"}'::jsonb $$;
      create function crm.dialer_script(crm.members,uuid) returns jsonb language sql as $$ select '{"opening":"Hello"}'::jsonb $$;
      create table crm.refused(candidate_id uuid);
      alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_test_base;
      alter function public.careersync_crm_test_base(text,text,jsonb) set schema crm;
      create function public.careersync_crm(actor_uid text,operation text,input jsonb default '{}') returns jsonb
      language plpgsql security definer set search_path='' as $$
      declare claim uuid;
      begin
        if operation='phase2_call_start' then
          if not crm.within_dial_limit((input->>'id')::uuid,false) or exists(select 1 from crm.call_interactions i
            where i.candidate_id=(input->>'id')::uuid and i.created_at>now()-interval '30 minutes') then raise insufficient_privilege; end if;
          insert into crm.call_claims(candidate_id,actor_uid,expires_at) values((input->>'id')::uuid,$1,now()+interval '10 minutes') returning id into claim;
          return jsonb_build_object('claim_id',claim);
        elsif operation='phase3_android_queue' then
          if not exists(select 1 from crm.dialer_devices d where d.recruiter=$1 and d.last_seen>clock_timestamp()-interval '30 seconds')
            then return '{"state":"offline"}'; end if;
          if exists(select 1 from crm.refused r where r.candidate_id=(input->>'id')::uuid) then return '{"state":"test_number_required"}'; end if;
          insert into crm.dialer_commands(id,recruiter,candidate_id,claim_id,state,expires_at)
            values(gen_random_uuid(),$1,(input->>'id')::uuid,(input->>'claim_id')::uuid,'queued',clock_timestamp()+interval '30 seconds');
          return '{"state":"queued"}';
        end if;
        return crm.careersync_crm_test_base(actor_uid,operation,input);
      end; $$;
    `);
    await db.exec(await migration("20261225009000_local_problem_reports_call_from_today.sql"));
    await db.query("insert into crm.dialer_devices(recruiter,device_key) values('recruiter',$1)", [DEVICE]);
    const call = (op, input = {}, actor = "recruiter") => operation(db, actor, op, { device_key: DEVICE, ...input });

    // Calling a chosen lead
    const chosen = await lead("Synthetic Callback", { days: 1 });
    const other = await lead("Synthetic Other", { recruiter: "recruiter2" });
    const recent = await lead("Synthetic Recent", { calls: ["now()-interval '5 minutes'"] });
    const spent = await lead("Synthetic Spent", { days: 3, calls: ["greatest(date_trunc('day',now(),'Asia/Kolkata'),now()-interval '40 minutes')"] });
    const refused = await lead("Synthetic Refused");
    await db.query("insert into crm.refused values($1)", [refused]);
    const dial = (id, input = {}) => call("phase3_android_call_lead", { candidate_id: id, ...input });

    await assert.rejects(dial(other), { code: "42501" });
    await assert.rejects(dial("not an id"), { code: "42501" });
    await assert.rejects(dial(chosen, { device_key: QUEUE }), { code: "42501" });
    assert.deepEqual(await dial(recent), { state: "unavailable", reason: "called_recently" });
    assert.equal((await dial(spent)).state, "unavailable");
    assert.deepEqual(await dial(refused), { state: "unavailable", reason: "not_allowed" });
    assert.equal(await one("select count(*)::int as x from crm.call_claims"), 0, "a refused call leaves no reservation");

    const queued = await dial(chosen);
    assert.equal(queued.state, "queued");
    assert.equal(queued.candidate_name, "Synthetic Callback");
    assert.equal(queued.script.opening, "Hello");
    assert.equal(queued.lead.reason, "callback");
    assert.deepEqual(await dial(chosen), { state: "call_waiting" });
    await db.query("update crm.dialer_commands set state='dialer_opened',sim_dialed_at=now() where id=$1", [queued.id]);
    assert.deepEqual(await dial(chosen), { state: "call_in_progress" });
    await db.query("update crm.dialer_commands set sim_disconnected_at=now() where id=$1", [queued.id]);
    assert.deepEqual(await dial(chosen), { state: "outcome_needed" });

    // Problem reports
    const note = { message: "  The call screen stays blank  ", app_version: "0.30", phone_model: "Synthetic Phone, Android 14", default_phone_app: true };
    const report = (input = {}, actor) => call("phase3_android_report_problem", { ...note, ...input }, actor);
    assert.deepEqual(await report({ device_key: undefined }), { state: "sent" }, "an unpaired phone can report too");
    assert.deepEqual(await report(), { state: "sent" });
    await assert.rejects(report({}, "management"), { code: "42501" });
    for (const bad of [{ message: "help" }, { message: "x".repeat(501) }, { app_version: "" }, { phone_model: null }, { default_phone_app: "yes" }])
      await assert.rejects(report(bad), { code: "22023" }, JSON.stringify(bad).slice(0, 60));
    await assert.rejects(call("phase2_problem_reports"), { code: "42501" });
    await assert.rejects(call("phase2_problem_reports", {}, "leader"), { code: "42501" });
    const list = () => call("phase2_problem_reports", {}, "management");
    const { open, rows } = await list();
    assert.equal(open, 1, "the same note sent twice is kept once");
    assert.equal(rows[0].message, "The call screen stays blank");
    assert.equal(rows[0].recruiter, "Paras");
    await assert.rejects(call("phase2_problem_report_close", { id: rows[0].id }), { code: "42501" });
    await assert.rejects(call("phase2_problem_report_close", { id: QUEUE }, "management"), { code: "22023" });
    for (let i = 0; i < 2; i += 1) assert.equal(await call("phase2_problem_report_close", { id: rows[0].id }, "management"), "saved");
    assert.equal((await list()).open, 0);
    assert.ok((await list()).rows[0].closed_at);
    for (let i = 0; i < 19; i += 1) await report({ message: "Another problem " + i });
    assert.deepEqual(await report({ message: "One too many" }), { state: "limit" });
  } finally {
    await db.close();
  }
});
