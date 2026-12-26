import assert from "node:assert/strict";
import { test } from "node:test";
import { operation } from "../scripts/crm-integration/database.mjs";
import { createCallingFixture, migration } from "./fixtures/calling.mjs";

test("interview details, Not Interested reasons and weekly progress", async () => {
  const { db, lead, one } = await createCallingFixture();
  try {
    const followup = await migration("20261221007400_local_dialer_followup_and_my_day.sql");
    const report = await migration("20261221007500_local_calling_report.sql");
    // Stand-ins for the parts of the staging calling schema these features sit on.
    await db.exec(`
      create table if not exists crm.dialer_devices(recruiter text);
      alter table crm.dialer_devices add column if not exists device_key uuid;
      alter table crm.dialer_commands add column if not exists claim_id uuid;
      alter table crm.dialer_message_requests add column id uuid default gen_random_uuid(), add column recruiter text, add column device_key uuid,
        add column claim_id uuid, add column channel text, add column created_at timestamptz default now(), add column message_text text
        check (length(message_text) between 1 and 500);
      alter table crm.dialer_call_telemetry add column if not exists segments jsonb default '[]';
      alter table crm.recruitment_interviews add column if not exists role_title text, add column if not exists arranged_at timestamptz default now(),
        add column if not exists joined_confirmed_by text;
      alter table crm.interview_outcomes add column if not exists outcome text;
      create table if not exists crm.joined_candidate_entries(candidate_id uuid,joined_on date,recruiter_uid text,company text,removed_at timestamptz);
      alter table crm.team_handoffs add column if not exists id bigint generated always as identity,
        add column if not exists actor_uid text, add column if not exists reason text;
      create function crm.prepare_test_dial(actor_uid text,input jsonb) returns jsonb language sql as $$
        select jsonb_build_object('uri','tel:+919000000001','expires_at',now()+interval '1 minute') $$;
      ${followup.slice(followup.indexOf("create function crm.dialer_followup_message"), followup.indexOf("revoke all on function crm.dialer_followup_message"))}
      create function crm.dialer_good_call_message(actor_uid text,input jsonb) returns jsonb language sql as $$ select null::jsonb $$;
      ${report.slice(report.indexOf("create function crm.calling_report"), report.indexOf("revoke all on function crm.calling_report"))}
      alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_test_base;
      alter function public.careersync_crm_test_base(text,text,jsonb) set schema crm;
      create function public.careersync_crm(actor_uid text,operation text,input jsonb default '{}') returns jsonb
      language plpgsql security definer set search_path='' as $$
      declare saved uuid;
      begin
        if operation='phase3_android_queue_message' then return input;
        elsif operation in ('phase2_call_finish','phase3_android_save_outcome') then
          if input ? 'refusal_reason' or input ? 'requirement_id' then raise invalid_parameter_value; end if;
          select i.id into saved from crm.call_interactions i where i.id=(input->>'claim_id')::uuid;
          if saved is null then
            insert into crm.call_interactions(id,candidate_id,recruiter_uid,outcome,created_at) values((input->>'claim_id')::uuid,(input->>'id')::uuid,$1,input->>'outcome',now());
            update crm.candidates set contact_status=input->>'outcome' where id=(input->>'id')::uuid;
          end if;
          return jsonb_build_object('id',input->>'claim_id','outcome',input->>'outcome');
        end if;
        return crm.careersync_crm_test_base(actor_uid,operation,input);
      end; $$;
    `);
    await db.exec(await migration("20261221008100_local_requirements_followups_funnel.sql").then((sql) => sql.replace("create function crm.in_scope", "create or replace function crm.in_scope")));
    await db.exec(await migration("20261221008200_local_requirements_for_recruiters.sql"));
    const direct = await migration("20261204002000_local_management_direct_recruiter.sql");
    await db.exec(direct.slice(0, direct.indexOf("revoke all on function crm.management_direct_assignment")));
    await db.exec(await migration("20261226009200_local_lead_requests_pending_work_matches.sql"));
    await db.exec(await migration("20261226009400_local_interview_details_refusal_reasons_weekly_progress.sql"));

    const call = (actor, name, input = {}) => operation(db, actor, name, input);
    const opening = async (input) => (await call("management", "phase2_requirement_save", { openings: 5, ...input })).id;

    // ---------- Interview details ----------
    const address = "Plot 12, Sector 63, Noida ".repeat(7).trim();
    const noida = await opening({ company: "Synthetic Co", role_title: "Telesales", city: "Noida", salary: "₹15,000", interview_address: address,
      contact_person: "Synthetic HR", documents: "Aadhaar,  2 photos" });
    await assert.rejects(opening({ company: "X", role_title: "Y", interview_address: "x".repeat(201) }), { code: "22023" });
    assert.equal(await one("select count(*)::int x from crm.requirements"), 1);
    await assert.rejects(call("recruiter", "phase2_requirement_save", { company: "X", role_title: "Y", openings: 1, documents: "Z" }), { code: "42501" });
    const [shown] = await call("recruiter", "phase2_requirements");
    assert.deepEqual([shown.contact_person, shown.documents], ["Synthetic HR", "Aadhaar, 2 photos"]);
    // A page opened before this change does not send the new boxes, and must not empty them.
    await call("management", "phase2_requirement_save", { id: noida, company: "Synthetic Co", role_title: "Telesales", city: "Noida", salary: "₹15,000", openings: 6 });
    assert.equal(await one("select contact_person x from crm.requirements where id=$1", [noida]), "Synthetic HR");

    const caller = await lead("Synthetic Caller");
    const device = "2d6f0d6e-8f55-4c8b-9a51-1f0e2a7d3c31";
    await db.query("insert into crm.dialer_devices(recruiter,device_key) values('recruiter',$1)", [device]);
    const command = await one(`insert into crm.dialer_commands(id,candidate_id,recruiter,sim_dialed_at,claim_id)
      values(gen_random_uuid(),$1,'recruiter',now(),gen_random_uuid()) returning id x`, [caller]);
    const draft = async (input) => {
      const { id } = await one("select crm.dialer_good_call_message('recruiter',$1::jsonb) x", [JSON.stringify({ device_key: device, command_id: command, kind: "interview", ...input })]);
      return one("select message_text x from crm.dialer_message_requests where id=$1", [id]);
    };
    const text = await draft({ requirement_id: noida, interview_at: "2030-01-07T11:00" });
    assert.match(text, /Telesales at Synthetic Co, on Mon, 7 Jan 2030 at 11:00 AM\.\nAddress: Plot 12/);
    assert.match(text, /\nAsk for: Synthetic HR\nPlease bring: Aadhaar, 2 photos\nPlease reply YES to confirm/);
    assert.match(await draft({ company: "Other Co", role_title: "Sales", interview_at: "2030-01-07T11:00" }), /11:00 AM\. Please reply YES/);
    const meeting = await one(`insert into crm.recruitment_interviews(candidate_id,recruiter_uid,company,role_title,interview_at,requirement_id)
      values($1,'recruiter','Synthetic Co','Telesales','2030-01-08 14:30+05:30',$2) returning id x`, [caller, noida]);
    assert.match(await draft({ interview_id: meeting }), /8 Jan 2030 at 2:30 PM\.\nAddress/);
    assert.match(await draft({ interview_id: meeting, interview_at: "2030-01-09T10:00" }), /9 Jan 2030 at 10:00 AM/);
    await assert.rejects(draft({ interview_id: device }), { code: "42501" });
    assert.match((await call("recruiter", "phase3_android_queue_message", { id: caller, interview_id: meeting })).message_text, /Address: Plot 12/);
    const stranger = await lead("Synthetic Stranger", { recruiter: "recruiter2" });
    await assert.rejects(call("recruiter", "phase3_android_queue_message", { id: stranger, interview_id: meeting }), { code: "22023" });

    // ---------- Not Interested reasons ----------
    const refuse = (id, reason, requirement, claim = crypto.randomUUID(), name = "phase2_call_finish") => call("recruiter", name,
      { id, claim_id: claim, outcome: "Not Interested", refusal_reason: reason, requirement_id: requirement });
    const pay = await lead("Synthetic Pay"), far = await lead("Synthetic Far"), role = await lead("Synthetic Role");
    await db.query("update crm.candidates set fields='{\"city\":\"Gurgaon\",\"expected_salary\":\"20000\"}' where id=any($1)", [[pay, far, role]]);
    await assert.rejects(refuse(pay, "Because", noida), { code: "22023" });
    await assert.rejects(call("recruiter", "phase2_call_finish", { id: pay, claim_id: crypto.randomUUID(), outcome: "Interested", refusal_reason: "Other" }), { code: "22023" });
    assert.equal(await one("select count(*)::int x from crm.call_interactions"), 0, "a wrong reason saves nothing");
    const claim = crypto.randomUUID();
    await refuse(pay, "Salary too low", noida, claim, "phase3_android_save_outcome");
    await refuse(pay, "Other", undefined, claim, "phase3_android_save_outcome");
    assert.equal(await one("select reason x from crm.refusal_reasons"), "Salary too low", "a repeated save keeps the first reason");
    await refuse(far, "Too far", noida);
    await call("recruiter", "status", { id: role, status: "Not Interested", refusal_reason: "Not the right role", requirement_id: "" });
    await assert.rejects(call("recruiter", "status", { id: stranger, status: "Not Interested", refusal_reason: "Other" }), { code: "42501" });

    const totals = await call("management", "phase2_refusal_report");
    assert.equal(totals.total, 3);
    assert.deepEqual(totals.rows.map((row) => [row.company, row.reasons]),
      [["Synthetic Co", { "Too far": 1, "Salary too low": 1 }], [null, { "Not the right role": 1 }]]);
    await assert.rejects(call("recruiter", "phase2_refusal_report"), { code: "42501" });

    const names = async (id, actor = "recruiter") => (await call(actor, "phase2_refusal_matches", { id })).map((row) => row.candidate_name).sort();
    const gurgaon = await opening({ company: "Near Co", role_title: "Telesales", city: "Gurgaon", salary: "₹12,000" });
    const better = await opening({ company: "Rich Co", role_title: "Telesales", city: "Noida", salary: "₹22,000" });
    assert.deepEqual(await names(noida), [], "never the opening they refused");
    assert.deepEqual(await names(gurgaon), ["Synthetic Far"]);
    assert.deepEqual(await names(better), ["Synthetic Pay"]);
    assert.deepEqual(await names(better, "recruiter2"), []);
    await assert.rejects(call("recruiter", "phase2_refusal_reopen", { id: role, requirement_id: better }), { code: "42501" });
    await call("recruiter", "phase2_refusal_reopen", { id: pay, requirement_id: better });
    assert.equal(await one("select contact_status x from crm.candidates where id=$1", [pay]), "Answered");
    assert.deepEqual(await names(better), []);

    // ---------- Weekly progress ----------
    await db.query("insert into crm.call_interactions(candidate_id,recruiter_uid,outcome,created_at) values($1,'recruiter','Interested',now()-interval '7 days'),($1,'recruiter2','Interested',now())", [caller]);
    await db.query("insert into crm.joined_candidate_entries(candidate_id,joined_on,recruiter_uid,company) values($1,(now() at time zone 'Asia/Kolkata')::date,'recruiter','Synthetic Co')", [pay]);
    const week = await call("recruiter", "phase2_weekly_progress");
    assert.deepEqual(week.this_week, { connected: 2, interviews: 1, joined: 1 });
    assert.deepEqual([week.last_week_so_far.connected, week.last_week.connected, week.last_week.interviews], [1, 1, 0]);
    await assert.rejects(call("management", "phase2_weekly_progress"), { code: "42501" });
  } finally {
    await db.close();
  }
});
