import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createIntegrationDatabase, operation } from "../scripts/crm-integration/database.mjs";

test("live switch allows calls, SMS and WhatsApp to a lead's single valid number; test numbers otherwise", async () => {
  const db = await createIntegrationDatabase();
  try {
    // Stand-ins for the staging calling schema the check reads.
    await db.exec(`
      create table crm.dialer_voice_config(singleton boolean primary key, live_calls boolean not null default false);
      insert into crm.dialer_voice_config values (true,false);
      create function crm.live_voice_calls_enabled() returns boolean language sql stable set search_path='' as $$
        select coalesce((select live_calls from crm.dialer_voice_config where singleton),false) $$;
      create table crm.dialer_test_destinations(candidate_id uuid primary key, phone text, channels text[]);
    `);
    await db.exec(await readFile(new URL("../supabase/migrations/20261221007600_local_live_messages.sql", import.meta.url), "utf8"));
    for (const [name, phone] of [["Synthetic Live One", "9000000961"], ["Synthetic Live Test", "9000000962"], ["Synthetic Live None", ""]]) {
      await operation(db, "management", "create", phone ? { name, phone } : { name, email: "synthetic.live.none@example.test" });
    }
    const id = async (name) => (await db.query("select id from crm.candidates where name=$1", [name])).rows[0].id;
    const [one, tested, none] = [await id("Synthetic Live One"), await id("Synthetic Live Test"), await id("Synthetic Live None")];
    await db.query("insert into crm.dialer_test_destinations select candidate_id, value, array['call','whatsapp'] from crm.contact_keys where candidate_id=$1 and kind='phone'", [tested]);
    const approved = async (target, channel) => (await db.query("select crm.test_channel_approved($1,$2) as ok", [target, channel])).rows[0].ok;
    const all = async () => Promise.all([one, tested, none].flatMap((target) => ["call", "sms", "whatsapp"].map((channel) => approved(target, channel))));

    // Live switch off: only the approved test number, and only for its approved channels.
    assert.deepEqual(await all(), [false, false, false, true, false, true, false, false, false]);
    // Live switch on: every channel for a lead with one valid number; still nothing for a lead without one.
    await db.query("update crm.dialer_voice_config set live_calls=true");
    assert.deepEqual(await all(), [true, true, true, true, true, true, false, false, false]);
    assert.equal(await approved(one, "email"), false, "other channels are never allowed");
    // A second number makes the target ambiguous, so it is refused again.
    await db.query("insert into crm.contact_keys(kind,value,candidate_id) values('phone','+919000000969',$1)", [one]);
    assert.equal(await approved(one, "whatsapp"), false);
  } finally {
    await db.close();
  }
});
