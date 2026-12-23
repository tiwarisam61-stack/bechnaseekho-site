import assert from "node:assert/strict";
import { test } from "node:test";
import { createCallingFixture, migration, today, QUEUE } from "./fixtures/calling.mjs";
import { operation } from "../scripts/crm-integration/database.mjs";

const DEVICE = "2d6f0d6e-8f55-4c8b-9a51-1f0e2a7d3c31";

test("due callbacks come first, unanswered leads wait for another time, and the phone gets script and messages", async () => {
  const { db, lead, one } = await createCallingFixture();
  try {
    await db.exec(`
      alter table crm.candidate_callbacks add column if not exists id uuid default gen_random_uuid();
      create table if not exists crm.dialer_devices(recruiter text);
      alter table crm.dialer_devices add column if not exists device_key uuid;
      create table crm.requirements(id uuid primary key default gen_random_uuid(),company text,role_title text,city text,salary text,
        openings integer default 5,status text default 'Open',notes text,created_at timestamptz default clock_timestamp());
      alter table crm.recruitment_interviews add column if not exists requirement_id uuid;
      create function crm.dialer_lead_card(target uuid) returns jsonb language sql as $$ select '{"reason":"new"}'::jsonb $$;
      create function crm.dialer_followup_message(actor_uid text,input jsonb) returns jsonb language sql as $$
        select jsonb_build_object('state','queued','text',input->>'message_text') $$;
      alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_test_base;
      alter function public.careersync_crm_test_base(text,text,jsonb) set schema crm;
      create function public.careersync_crm(actor_uid text,operation text,input jsonb default '{}') returns jsonb
      language plpgsql security definer set search_path='' as $$
      begin
        if operation='phase3_android_next' then return coalesce((select jsonb_build_object('state','queued','id',d.id) from crm.dialer_commands d
          where d.recruiter=$1 and d.state='queued' limit 1),'{"state":"empty"}'::jsonb); end if;
        return crm.careersync_crm_test_base(actor_uid,operation,input);
      end; $$;
    `);
    await db.exec(await migration("20261224008700_local_callbacks_retry_script_whatsapp.sql"));
    await db.exec(await migration("20261225008900_local_call_script_languages.sql"));
    await db.query("insert into crm.dialer_devices(recruiter,device_key) values('recruiter',$1)", [DEVICE]);
    const call = (op, input = {}, actor = "recruiter") => operation(db, actor, op, { device_key: DEVICE, ...input });

    for (const [clock, slot] of [["09:30", 1], ["11:29", 1], ["11:30", 2], ["14:00", 3], ["16:29", 3], ["16:30", 4], ["23:00", 4]])
      assert.equal(await one(`select crm.call_slot(('2026-12-24 ${clock}')::timestamp at time zone 'Asia/Kolkata') as x`), slot, clock);

    // Fixed parts of the day so the result does not depend on when the test runs: a call at :10 seconds was in
    // the current part of the day, any other in a different one.
    await db.exec(`create or replace function crm.call_slot(at timestamptz) returns integer language sql stable as $$
      select case when at is null then null when at=now() or floor(extract(second from at))=10 then 1 else 2 end $$`);
    const next = async () => (await one("select crm.phase2_queue(m,jsonb_build_object('queue_id',$1::text)) as x from crm.members m where m.uid='recruiter'", [QUEUE]));
    const drain = async () => {
      const names = [];
      for (let item = await next(); item; item = await next()) {
        names.push(await one("select name as x from crm.candidates where id=$1", [item.id]));
        await db.query("insert into crm.recruiter_queue_actions(actor_uid,candidate_id,queue_id,action) values('recruiter',$1,$2,'next')", [item.id, QUEUE]);
        assert.ok(names.length < 20);
      }
      await db.query("delete from crm.recruiter_queue_actions");
      return names;
    };
    await lead("New", { days: 3 });
    const due = await lead("Callback due", { days: 3, status: "Callback Requested", callback: "now()-interval '5 minutes'" });
    await lead("Yesterday same time", { days: 1, status: "Not Answered", calls: [`${today}-interval '2 hours'+interval '10 seconds'`] });
    await lead("Older other time", { days: 5, status: "Not Answered", calls: [`${today}-interval '50 hours'+interval '20 seconds'`] });
    assert.deepEqual(await drain(), ["Callback due", "New", "Older other time", "Yesterday same time"]);
    assert.equal((await next()).priority, 2, "the CRM still names it a due callback");

    if (await one(`select extract(epoch from now()-${today})::int as x`) > 3600) {
      const at = (seconds) => [`date_trunc('minute',now()-interval '40 minutes')+interval '${seconds} seconds'`];
      await lead("Today same time", { status: "Not Answered", calls: at(10) });
      await lead("Today other time", { status: "Not Answered", calls: at(20) });
      await lead("Busy same time", { status: "Busy", calls: at(10) });
      const names = await drain();
      assert.ok(!names.includes("Today same time"), "waits for the next part of the day");
      assert.deepEqual(names.slice(-2).sort(), ["Busy same time", "Today other time"]);
      assert.equal((await call("phase3_android_next")).later, 1);
    }

    // Coming callbacks of this recruiter only, for the five-minute alert.
    await db.query("update crm.candidate_callbacks set scheduled_at=now()+interval '2 hours' where candidate_id=$1", [due]);
    await lead("Someone else's callback", { recruiter: "recruiter2", callback: "now()+interval '1 hour'" });
    const { rows } = await call("phase3_android_callbacks");
    assert.deepEqual(rows.map((row) => row.candidate_name), ["Callback due"]);
    for (const op of ["phase3_android_callbacks", "phase3_android_script"]) {
      await assert.rejects(call(op, { device_key: QUEUE }), { code: "42501" });
      await assert.rejects(call(op, {}, "management"), { code: "42501" });
    }

    // Script: full or closed openings are left out, and the candidate's own city comes first.
    await db.query("update crm.candidates set fields=fields||'{\"city\":\"Noida\"}' where id=$1", [due]);
    const job = await one(`insert into crm.requirements(company,role_title,city,salary) values('Synthetic Co','Sales Executive','Noida','3 LPA') returning id as x`);
    await db.exec(`insert into crm.requirements(company,role_title,city,status) values('Newer Co','Support','Pune','Open'),('Closed Co','Sales','Noida','Closed')`);
    await db.exec(`insert into crm.requirements(company,role_title,openings) values('Full Co','Sales',0)`);
    const command = await one(`insert into crm.dialer_commands(id,candidate_id,recruiter,state,expires_at)
      values(gen_random_uuid(),$1,'recruiter','queued',now()+interval '30 seconds') returning id as x`, [due]);
    const shown = await call("phase3_android_script", { command_id: command });
    assert.deepEqual(shown.script.jobs.map((item) => item.company), ["Synthetic Co", "Newer Co"]);
    assert.match(shown.script.opening, /^Hello Callback, this is .+ from the CareerSync recruitment team/);
    assert.equal((await call("phase3_android_next")).script.jobs.length, 2);
    const [english, hindi, hinglish] = shown.script.languages;
    assert.deepEqual([english.label, hindi.label, hinglish.label], ["English", "हिन्दी", "Hinglish"]);
    assert.equal(english.opening, shown.script.opening, "older dialers keep the English script");
    assert.match(hindi.opening, /^नमस्ते Callback जी, मैं Paras, CareerSync/);
    assert.match(hinglish.opening, /^Namaste Callback ji, main Paras, CareerSync/);
    for (const language of shown.script.languages) assert.ok(language.questions.length === 3 && language.closing);
    await assert.rejects(call("phase3_android_script", { command_id: QUEUE }), { code: "42501" });

    // WhatsApp texts are written by the server.
    const message = (input) => call("phase3_android_good_call", { command_id: command, ...input });
    const text = async (input) => (await message(input)).text;
    assert.match(await text({ kind: "job", requirement_id: job }), /Sales Executive at Synthetic Co, Noida\. Salary: 3 LPA\. Please share/);
    assert.match(await text({ kind: "job" }), /speaking with us about a job opportunity\. Please share/);
    assert.match(await text({ kind: "interview", company: "Synthetic\nCo", role_title: "Sales", interview_at: "2026-12-28T11:00" }),
      /Sales at Synthetic Co, on Mon, 28 Dec 2026 at 11:00 AM\./);
    await assert.rejects(message({ kind: "interview", company: "Synthetic Co", role_title: "Sales" }), { code: "22023" });
    await assert.rejects(message({ kind: "other" }), { code: "22023" });
    await assert.rejects(message({ kind: "job", requirement_id: QUEUE }), { code: "22023" });
  } finally {
    await db.close();
  }
});
