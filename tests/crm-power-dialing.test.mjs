import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createIntegrationDatabase, operation } from "../scripts/crm-integration/database.mjs";

const migration = (name) => readFile(new URL("../supabase/migrations/" + name, import.meta.url), "utf8");
const DEVICE = "6f1d0d6e-8f55-4c8b-9a51-1f0e2a7d3c11";
const QUEUE = "0b7c1c0e-3d4f-4a54-8a43-5a2d1c9e7f20";

test("power dialing hands the phone one call at a time from the recruiter's queue", async () => {
  const db = await createIntegrationDatabase();
  try {
    // Stand-ins for the staging calling schema. The real queue, reservation and phone handoff
    // (20261204002600 onward) are exercised on staging; here they keep only the behaviour the
    // power dialer depends on: an ordered queue, a reservation, and a handoff that can refuse.
    await db.exec(`
      alter table crm.candidates add column candidate_number bigint generated always as identity;
      create function crm.candidate_code(numeric) returns text language sql as $$ select 'CS-' || lpad($1::text,6,'0') $$;
      create function crm.calling_enabled() returns boolean language sql as $$ select true $$;
      create table crm.dialer_devices(recruiter text primary key, device_key uuid unique, last_seen timestamptz);
      create table crm.call_claims(id uuid primary key default gen_random_uuid(), candidate_id uuid, actor_uid text,
        expires_at timestamptz);
      create table crm.call_interactions(id uuid primary key, candidate_id uuid);
      create table crm.dialer_commands(id uuid primary key default gen_random_uuid(), recruiter text, candidate_id uuid,
        claim_id uuid unique, expires_at timestamptz, state text default 'queued', updated_at timestamptz default clock_timestamp(),
        sim_dialed_at timestamptz, sim_disconnected_at timestamptz);
      create table crm.queue_next(actor_uid text, candidate_id uuid, queue_id uuid);
      create table crm.test_numbers(candidate_id uuid primary key);
      alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_base;
      alter function public.careersync_crm_base(text,text,jsonb) set schema crm;
      create function public.careersync_crm(actor_uid text, operation text, input jsonb default '{}')
      returns jsonb language plpgsql security definer set search_path='' as $$
      declare claim uuid; target uuid := (input->>'id')::uuid;
      begin
        if operation='recruiter_queue' then
          return coalesce((select jsonb_build_object('id',c.id) from crm.assignments a join crm.candidates c on c.id=a.candidate_id
            where a.recruiter=actor_uid and a.ended_at is null
              and not exists(select 1 from crm.call_interactions i where i.candidate_id=c.id)
              and not exists(select 1 from crm.queue_next q where q.actor_uid=$1 and q.candidate_id=c.id
                and q.queue_id=(input->>'queue_id')::uuid)
            order by c.candidate_number limit 1),'null'::jsonb);
        elsif operation='recruiter_queue_action' then
          insert into crm.queue_next values(actor_uid,target,(input->>'queue_id')::uuid);
          return '"saved"';
        elsif operation='phase2_call_start' then
          insert into crm.call_claims(candidate_id,actor_uid,expires_at) values(target,actor_uid,now()+interval '15 minutes')
            returning id into claim;
          return jsonb_build_object('claim_id',claim);
        elsif operation='phase3_android_queue' then
          if not exists(select 1 from crm.test_numbers t where t.candidate_id=target) then
            return '{"state":"test_number_required"}';
          end if;
          insert into crm.dialer_commands(recruiter,candidate_id,claim_id,expires_at)
            values(actor_uid,target,(input->>'claim_id')::uuid,clock_timestamp()+interval '30 seconds');
          return '{"state":"queued"}';
        end if;
        return crm.careersync_crm_base(actor_uid,operation,input);
      end;
      $$;
    `);
    await db.exec(await migration("20261221007200_local_dialer_power_dialing.sql"));
    const call = (actor, op, input) => operation(db, actor, op, input);
    const next = (actor = "recruiter", input = {}) =>
      call(actor, "phase3_android_next", { device_key: DEVICE, queue_id: QUEUE, ...input });
    const idOf = async (name) => (await db.query("select id from crm.candidates where name=$1", [name])).rows[0].id;
    const count = async (sql) => (await db.query(sql)).rows[0].n;

    for (const [index, name] of ["Synthetic Power One", "Synthetic Power Two", "Synthetic Power Three"].entries()) {
      await call("management", "create", { name, phone: "900000090" + index });
      await db.query("insert into crm.assignments(candidate_id,recruiter,actor,reason) values($1,'recruiter','management','Fixture')",
        [await idOf(name)]);
    }
    const [one, two, three] = await Promise.all(["One", "Two", "Three"].map((word) => idOf("Synthetic Power " + word)));
    await db.query("insert into crm.test_numbers values($1),($2)", [two, three]);

    // Only the paired phone of a recruiter can ask.
    await assert.rejects(next(), { code: "42501" });
    await db.query("insert into crm.dialer_devices(recruiter,device_key) values('recruiter',$1)", [DEVICE]);
    await assert.rejects(next("recruiter", { device_key: "6f1d0d6e-8f55-4c8b-9a51-1f0e2a7d3c12" }), { code: "42501" });
    await assert.rejects(next("management"), { code: "42501" });
    await assert.rejects(next("recruiter", { queue_id: "not-a-uuid" }), { code: "22023" });

    // The first lead has no approved test number: its reservation rolls back and the queue moves on.
    const first = await next();
    assert.equal(first.state, "queued");
    assert.equal(first.candidate_name, "Synthetic Power Two");
    assert.match(first.candidate_code, /^CS-\d{6}$/);
    assert.equal(first.skipped.length, 1);
    assert.equal(await count(`select count(*)::int as n from crm.call_claims where candidate_id='${one}'`), 0);
    assert.equal(await count(`select count(*)::int as n from crm.dialer_commands`), 1);
    assert.equal(await count(`select count(*)::int as n from crm.audit where action='power dial next lead'`), 1);

    // Asking again returns the same waiting request rather than a second call.
    assert.equal((await next()).id, first.id);
    assert.equal(await count(`select count(*)::int as n from crm.dialer_commands`), 1);

    // While the call is open, and until its outcome is saved, no new call is handed out.
    await db.query("update crm.dialer_commands set state='dialer_opened', sim_dialed_at=now() where id=$1", [first.id]);
    assert.equal((await next()).state, "call_in_progress");
    await db.query("update crm.dialer_commands set sim_disconnected_at=now() where id=$1", [first.id]);
    assert.equal((await next()).state, "outcome_needed");
    await db.query("insert into crm.call_interactions select claim_id,candidate_id from crm.dialer_commands where id=$1", [first.id]);

    const second = await next();
    assert.equal(second.state, "queued");
    assert.equal(second.candidate_name, "Synthetic Power Three");
    await db.query("update crm.dialer_commands set state='dialer_opened', sim_dialed_at=now(), sim_disconnected_at=now() where id=$1", [second.id]);
    await db.query("insert into crm.call_interactions select claim_id,candidate_id from crm.dialer_commands where id=$1", [second.id]);

    // Queue finished.
    assert.equal((await next()).state, "empty");
  } finally {
    await db.close();
  }
});
