import assert from "node:assert/strict";
import { test } from "node:test";
import { operation } from "../scripts/crm-integration/database.mjs";
import { createCallingFixture, migration, QUEUE } from "./fixtures/calling.mjs";

test("adding a joined candidate uses the record already in the CRM and never makes a lead to call", async () => {
  const { db, lead, one } = await createCallingFixture();
  try {
    await db.exec("alter table crm.recruitment_interviews add column if not exists joined_on date");
    for (const name of ["20261220006600_local_management_joined_candidate_entry", "20261220006700_local_joined_candidate_recruiter", "20261220006800_local_joined_candidate_removal"])
      await db.exec(await migration(name + ".sql"));
    const insights = await migration("20261221008000_local_management_insights.sql");
    await db.exec(insights.slice(insights.indexOf("create function crm.untouched_leads"), insights.indexOf("-- The calling report for a date range")));
    await db.exec(await migration("20261227011300_local_joined_not_new_lead.sql"));
    await db.exec(await migration("20261227011400_local_joined_for_chosen_recruiter.sql"));

    const day = await one("select ((now() at time zone 'Asia/Kolkata')::date-1)::text x");
    const add = (input) => operation(db, "management", "phase2_joined_candidate_create", { joined_on: day, recruiter_uid: "recruiter", company: "Synthetic Co", ...input });
    const count = (table) => one(`select count(*)::int x from crm.${table}`);
    const phone = (id) => one("select value x from crm.contact_keys where candidate_id=$1 and kind='phone'", [id]);
    const queue = async () => (await one("select crm.phase2_queue(m,$1::jsonb) x from crm.members m where uid='recruiter'", [JSON.stringify({ queue_id: QUEUE })]))?.id;
    const callable = (id, byHand) => one("select crm.callable_lead(c,$2) x from crm.candidates c where id=$1", [id, byHand]);

    const person = await lead("Synthetic Lead"), other = await lead("Synthetic Other", { recruiter: "recruiter2" });
    await db.query("insert into crm.contact_keys values('email','other@example.test',$1)", [other]);
    assert.equal(await queue(), person);
    const before = [await count("candidates"), await count("conflicts")];

    const used = await add({ name: "Typed Name", phone: await phone(person) });
    assert.deepEqual([used.outcome, used.candidate_id, used.candidate_name], ["existing", person, "Synthetic Lead"]);
    assert.deepEqual([await count("candidates"), await count("conflicts")], before);
    assert.equal(await one("select count(*)::int x from crm.joined_candidate_entries where candidate_id=$1 and company='Synthetic Co'", [person]), 1);
    assert.equal(await one("select crm.lead_stage($1) x", [person]), "Joined");
    // Out of the automatic queue, but a follow-up call by hand still works.
    assert.equal(await queue(), undefined);
    assert.deepEqual([await callable(person, false), await callable(person, true)], [false, true]);
    assert.equal((await add({ name: "Synthetic Lead", phone: await phone(person) })).outcome, "already_joined");
    assert.equal((await add({ name: "Mixed", phone: await phone(person), email: "other@example.test" })).outcome, "several");
    assert.equal(await count("joined_candidate_entries"), 1);

    // Someone new gets a record, already marked as joined.
    const fresh = await add({ name: "Synthetic New", phone: "9000000777" });
    assert.equal(fresh.outcome, "created");
    assert.equal(await one("select crm.lead_stage($1) x", [fresh.candidate_id]), "Joined");
    assert.equal(await callable(fresh.candidate_id, false), false);

    // The recruiter chosen on the form sees the joining at once; contact details and the profile need an assignment.
    const joined = async (actor) => (await one("select crm.management_joined_entries(m,'{}') x from crm.members m where uid=$1", [actor])).find((row) => row.candidate_id === fresh.candidate_id);
    const row = await joined("recruiter");
    assert.deepEqual([row.candidate_name, row.can_open, row.mobile, row.email], ["Synthetic New", false, null, null]);
    assert.equal(await joined("recruiter2"), undefined);
    assert.deepEqual([(await joined("management")).can_open, (await joined("management")).mobile], [true, "+919000000777"]);
    await db.query("insert into crm.assignments(candidate_id,recruiter,actor,reason) values($1,'recruiter','management','test')", [fresh.candidate_id]);
    assert.deepEqual([(await joined("recruiter")).can_open, (await joined("recruiter")).mobile], [true, "+919000000777"]);

    // Removing puts them back among the leads; they can be added again.
    await operation(db, "management", "phase2_joined_candidate_remove", { candidate_id: person });
    assert.equal(await one("select crm.lead_stage($1) x", [person]), "Valid (Not called)");
    assert.equal(await queue(), person);
    assert.equal((await add({ name: "Synthetic Lead", phone: await phone(person) })).outcome, "existing");
    assert.equal(await count("joined_candidate_removals"), 1);

    await assert.rejects(operation(db, "recruiter", "phase2_joined_candidate_create", { name: "X", phone: "9000000778", joined_on: day, recruiter_uid: "recruiter" }), { code: "42501" });
  } finally {
    await db.close();
  }
});
