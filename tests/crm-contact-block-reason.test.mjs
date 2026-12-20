import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createIntegrationDatabase, operation } from "../scripts/crm-integration/database.mjs";

test("refused call or message requests say why, only for the recruiter's own leads", async () => {
  const db = await createIntegrationDatabase();
  try {
    // Stand-ins for the staging calling layer: the live switch, and a phone-app layer that
    // refuses every queue request with 'test_number_required'.
    await db.exec(`
      create table crm.dialer_voice_config(singleton boolean primary key, live_calls boolean not null default true);
      insert into crm.dialer_voice_config values (true,true);
      create function crm.live_voice_calls_enabled() returns boolean language sql stable set search_path='' as $$
        select coalesce((select live_calls from crm.dialer_voice_config where singleton),false) $$;
      alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_test_inner;
      create function public.careersync_crm(actor_uid text, operation text, input jsonb default '{}')
      returns jsonb language plpgsql security definer set search_path='' as $$
      begin
        if operation in ('phase3_android_queue','phase3_android_queue_message') then
          return '{"state":"test_number_required"}'::jsonb;
        end if;
        return public.careersync_crm_test_inner(actor_uid,operation,input);
      end $$;
    `);
    await db.exec(await readFile(new URL("../supabase/migrations/20261221007700_local_contact_block_reason.sql", import.meta.url), "utf8"));

    await operation(db, "management", "create", { name: "Synthetic Reason One", phone: "9000000971" });
    await operation(db, "management", "create", { name: "Synthetic Reason Two", phone: "9000000972" });
    await operation(db, "management", "create", { name: "Synthetic Reason None", email: "synthetic.reason.none@example.test" });
    await operation(db, "management", "create", { name: "Synthetic Reason Other", phone: "9000000974" });
    const id = async (name) => (await db.query("select id from crm.candidates where name=$1", [name])).rows[0].id;
    const [one, two, none, other] = await Promise.all(["One", "Two", "None", "Other"].map((n) => id("Synthetic Reason " + n)));
    await db.query("insert into crm.contact_keys(kind,value,candidate_id) values('phone','+919000000979',$1)", [two]);
    await db.query("update crm.assignments set ended_at=now(), ended_reason='test' where candidate_id = any($1) and ended_at is null", [[one, two, none, other]]);
    for (const [candidate, recruiter] of [[one, "recruiter"], [two, "recruiter"], [none, "recruiter"], [other, "recruiter2"]]) {
      await db.query("insert into crm.assignments(candidate_id,recruiter,actor,reason) values($1,$2,'management','test')", [candidate, recruiter]);
    }

    const queue = (target, channel) => operation(db, "recruiter",
      channel ? "phase3_android_queue_message" : "phase3_android_queue", channel ? { id: target, channel } : { id: target });

    assert.deepEqual(await queue(none, "whatsapp"), { state: "test_number_required", reason: "no_phone" });
    assert.deepEqual(await queue(two), { state: "test_number_required", reason: "multiple_phones" });
    assert.deepEqual(await queue(one, "email"), { state: "test_number_required", reason: "channel_not_allowed" });
    await db.query("update crm.dialer_voice_config set live_calls=false");
    assert.deepEqual(await queue(one, "sms"), { state: "test_number_required", reason: "live_off" });
    // Another recruiter's lead: plain refusal, nothing about its phone numbers.
    assert.deepEqual(await queue(other, "whatsapp"), { state: "test_number_required" });
    // Other operations pass through untouched.
    const listed = await operation(db, "recruiter", "list", {});
    assert.equal(listed?.reason, undefined, "other operations are not changed");
  } finally {
    await db.close();
  }
});
