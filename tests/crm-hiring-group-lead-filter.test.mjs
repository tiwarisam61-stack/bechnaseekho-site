import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createIntegrationDatabase, operation } from "../scripts/crm-integration/database.mjs";

test("Management can list leads by recruiter and by the recruiter's hiring group", async () => {
  const db = await createIntegrationDatabase();
  try {
    // Stand-in for the staging hiring group tables.
    await db.exec(`
      create table crm.hiring_group_members (group_id uuid, recruiter text references crm.members(uid), primary key(group_id,recruiter));
      insert into crm.hiring_group_members values ('11111111-1111-4111-8111-111111111111','recruiter');
    `);
    await db.exec(await readFile(new URL("../supabase/migrations/20261221007900_local_hiring_group_lead_filter.sql", import.meta.url), "utf8"));

    await operation(db, "management", "create", { name: "Synthetic Group Lead A", phone: "9000000991" });
    await operation(db, "management", "create", { name: "Synthetic Group Lead B", phone: "9000000992" });
    await operation(db, "management", "create", { name: "Synthetic Group Lead Free", phone: "9000000993" });
    const id = async (name) => (await db.query("select id from crm.candidates where name=$1", [name])).rows[0].id;
    const [a, b, free] = await Promise.all(["A", "B", "Free"].map((n) => id("Synthetic Group Lead " + n)));
    await db.query("update crm.assignments set ended_at=now(), ended_reason='test' where candidate_id = any($1) and ended_at is null", [[a, b, free]]);
    await db.query("insert into crm.assignments(candidate_id,recruiter,actor,reason) values($1,'recruiter','management','test'),($2,'recruiter2','management','test')", [a, b]);

    const names = async (input) => (await operation(db, "management", "list", { q: "Synthetic Group Lead", ...input }))
      .map((row) => row.name).sort();
    assert.deepEqual(await names({}), ["Synthetic Group Lead A", "Synthetic Group Lead B", "Synthetic Group Lead Free"]);
    assert.deepEqual(await names({ hiring_group: "11111111-1111-4111-8111-111111111111" }), ["Synthetic Group Lead A"]);
    assert.deepEqual(await names({ recruiter: "recruiter2" }), ["Synthetic Group Lead B"]);
    assert.deepEqual(await names({ hiring_group: "11111111-1111-4111-8111-111111111111", recruiter: "recruiter2" }), [],
      "a recruiter outside the chosen group has no leads in it");
    assert.deepEqual(await names({ hiring_group: "not-a-group" }), [], "an unknown group matches nothing");
    // A recruiter still sees only their own leads, whatever group is asked for.
    const own = (await operation(db, "recruiter", "list", { q: "Synthetic Group Lead", hiring_group: "11111111-1111-4111-8111-111111111111" }))
      .map((row) => row.name);
    assert.ok(own.every((name) => name === "Synthetic Group Lead A"));
  } finally {
    await db.close();
  }
});
