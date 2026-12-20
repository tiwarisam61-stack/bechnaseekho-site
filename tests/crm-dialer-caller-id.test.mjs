import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createIntegrationDatabase, operation } from "../scripts/crm-integration/database.mjs";

const migration = (name) => readFile(new URL("../supabase/migrations/" + name, import.meta.url), "utf8");
const DEVICE = "1d6f0d6e-8f55-4c8b-9a51-1f0e2a7d3c21";
const DEVICE2 = "1d6f0d6e-8f55-4c8b-9a51-1f0e2a7d3c22";

test("caller ID names only the recruiter's own assigned candidates and logs their calls", async () => {
  const db = await createIntegrationDatabase();
  try {
    await db.exec(`
      alter table crm.candidates add column candidate_number bigint generated always as identity;
      create function crm.candidate_code(numeric) returns text language sql as $$ select 'CS-' || lpad($1::text,6,'0') $$;
      create function crm.calling_enabled() returns boolean language sql as $$ select true $$;
      create table crm.dialer_devices(recruiter text primary key, device_key uuid unique, last_seen timestamptz);
      create table crm.candidate_callbacks(candidate_id uuid, scheduled_at timestamptz, replaced_at timestamptz);
      create table crm.candidate_comments(id uuid primary key default gen_random_uuid(), candidate_id uuid, author text,
        body text, request_id uuid unique);
      -- Stand-in for 20261204002200 (comments): same signature and visibility rule.
      create function crm.manage_candidate_comments(caller crm.members, operation text, input jsonb) returns jsonb
      language plpgsql set search_path='' as $$
      begin
        if not exists(select 1 from crm.candidates c where c.id=(input->>'id')::uuid and crm.visible(caller,c))
          then raise insufficient_privilege; end if;
        insert into crm.candidate_comments(candidate_id,author,body,request_id)
          values((input->>'id')::uuid,caller.uid,input->>'body',(input->>'request_id')::uuid);
        return '"saved"';
      end;
      $$;
    `);
    await db.exec(await migration("20261221007300_local_dialer_caller_id.sql"));
    const call = (actor, op, input) => operation(db, actor, op, input);
    const idOf = async (name) => (await db.query("select id from crm.candidates where name=$1", [name])).rows[0].id;
    const rows = async (sql, args = []) => (await db.query(sql, args)).rows;

    await call("management", "create", { name: "Synthetic Caller Mine", phone: "9000000911" });
    await call("management", "create", { name: "Synthetic Caller Theirs", phone: "9000000912" });
    const mine = await idOf("Synthetic Caller Mine");
    const theirs = await idOf("Synthetic Caller Theirs");
    await db.query("insert into crm.assignments(candidate_id,recruiter,actor,reason) values($1,'recruiter','management','Fixture')", [mine]);
    await db.query("insert into crm.assignments(candidate_id,recruiter,actor,reason) values($1,'recruiter2','management','Fixture')", [theirs]);
    await db.query("insert into crm.dialer_devices(recruiter,device_key) values('recruiter',$1),('recruiter2',$2)", [DEVICE, DEVICE2]);
    await db.query("insert into crm.candidate_callbacks values($1, now() + interval '1 day', null)", [mine]);

    // Only a paired recruiter phone can look up a number.
    await assert.rejects(call("recruiter", "phase3_android_caller_id", { phone: "9000000911" }), { code: "42501" });
    await assert.rejects(call("management", "phase3_android_caller_id", { device_key: DEVICE, phone: "9000000911" }), { code: "42501" });
    await assert.rejects(call("recruiter", "phase3_android_caller_id", { device_key: DEVICE2, phone: "9000000911" }), { code: "42501" });

    // Own candidate in any common number format; another recruiter's candidate or an unknown number: nothing.
    for (const phone of ["9000000911", "+919000000911", "09000000911", "+91 90000 00911"]) {
      const who = await call("recruiter", "phase3_android_caller_id", { device_key: DEVICE, phone });
      assert.equal(who.name, "Synthetic Caller Mine", phone);
      assert.match(who.candidate_code, /^CS-\d{6}$/);
      assert.ok(who.callback_at);
    }
    assert.equal(await call("recruiter", "phase3_android_caller_id", { device_key: DEVICE, phone: "9000000912" }), null);
    assert.equal(await call("recruiter", "phase3_android_caller_id", { device_key: DEVICE, phone: "9000000999" }), null);
    assert.equal((await call("recruiter2", "phase3_android_caller_id", { device_key: DEVICE2, phone: "9000000912" })).name,
      "Synthetic Caller Theirs");

    // Logging: answered call with talk time, idempotent per call_ref, comment added.
    const answered = { device_key: DEVICE, phone: "+919000000911", call_ref: "7a1b2c3d-0000-4000-8000-000000000001",
      rang_at: new Date(Date.now() - 300_000).toISOString(), answered: true, talk_seconds: 125 };
    assert.deepEqual(await call("recruiter", "phase3_android_incoming_log", answered), { state: "recorded" });
    assert.deepEqual(await call("recruiter", "phase3_android_incoming_log", answered), { state: "recorded" });
    const comments = await rows("select body from crm.candidate_comments where candidate_id=$1", [mine]);
    assert.equal(comments.length, 1);
    assert.match(comments[0].body, /^Incoming call from candidate, answered on CareerSync Dialer · talk time 2 min 05 s · .+ IST$/);

    const missed = { ...answered, call_ref: "7a1b2c3d-0000-4000-8000-000000000002", answered: false, talk_seconds: 0 };
    assert.deepEqual(await call("recruiter", "phase3_android_incoming_log", missed), { state: "recorded" });
    assert.match((await rows("select body from crm.candidate_comments where request_id=$1", [missed.call_ref]))[0].body,
      /^Missed incoming call from candidate/);
    assert.equal((await rows("select count(*)::int as n from crm.dialer_incoming_calls"))[0].n, 2);
    assert.equal((await rows("select count(*)::int as n from crm.audit where action like 'incoming candidate call %'"))[0].n, 2);

    // Unknown or other recruiters' numbers are not logged; bad input is refused.
    assert.deepEqual(await call("recruiter", "phase3_android_incoming_log",
      { ...answered, phone: "9000000912", call_ref: "7a1b2c3d-0000-4000-8000-000000000003" }), { state: "ignored" });
    for (const bad of [{ talk_seconds: -1 }, { answered: false, talk_seconds: 10 }, { call_ref: "x" },
      { rang_at: new Date(Date.now() + 3_600_000).toISOString() }]) {
      await assert.rejects(call("recruiter", "phase3_android_incoming_log",
        { ...answered, call_ref: "7a1b2c3d-0000-4000-8000-000000000004", ...bad }), { code: "22023" });
    }
    assert.equal((await rows("select count(*)::int as n from crm.candidate_comments where candidate_id=$1", [theirs]))[0].n, 0);
  } finally {
    await db.close();
  }
});
