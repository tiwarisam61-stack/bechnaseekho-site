import assert from "node:assert/strict";
import { test } from "node:test";
import { operation } from "../scripts/crm-integration/database.mjs";
import { createCallingFixture, migration } from "./fixtures/calling.mjs";

test("a recruiter adds a candidate to their own leads without disturbing anyone else's", async () => {
  const { db, lead, one } = await createCallingFixture();
  try {
    await db.exec("alter table crm.team_handoffs add column if not exists actor_uid text, add column if not exists reason text");
    await db.exec("create sequence crm.test_number start 9000; alter table crm.candidates alter column candidate_number set default nextval('crm.test_number')");
    // An active group that matches the city would otherwise take the new lead.
    await db.exec(`update crm.hiring_groups set status='active' where code='MUMBAI';
      insert into crm.hiring_group_members select id,'rishi' from crm.hiring_groups where code='MUMBAI' on conflict do nothing`);
    await db.exec(await migration("20261226009100_local_recruiter_add_candidate.sql"));
    const add = (actor, input) => operation(db, actor, "phase2_recruiter_add_lead", input);
    const entry = { name: "Synthetic Friend", phone: "9000000701", email: "friend@example.com", city: "Mumbai", contact_status: "Interested" };

    for (const actor of ["management", "leader", "marketing", "disabled", "nobody"])
      await assert.rejects(add(actor, entry), { code: "42501" });
    for (const bad of [{ name: "A" }, { phone: "" }, { phone: "12345" }, { email: "wrong" }])
      assert.deepEqual(await add("recruiter", { ...entry, ...bad }), { outcome: "invalid" });
    assert.equal(await one("select count(*)::int x from crm.candidates where name='Synthetic Friend'"), 0);

    const created = await add("recruiter", entry);
    assert.equal(created.outcome, "created");
    assert.match(created.customer_id, /^CS-\d+$/);
    const id = [created.candidate_id];
    assert.deepEqual(await one(`select jsonb_build_array(c.contact_status,c.ownership,c.submitted_by,a.recruiter,a.actor,a.reason) x
      from crm.candidates c join crm.assignments a on a.candidate_id=c.id and a.ended_at is null where c.id=$1`, id),
    ["Not Called", "Assigned", "recruiter", "recruiter", "recruiter", "Added by recruiter"]);
    assert.equal(await one("select count(*)::int x from crm.hiring_group_leads where candidate_id=$1", id), 0);
    assert.equal(await one("select crm.callable_lead(c,true) x from crm.candidates c where id=$1", id), true);
    assert.equal(await one("select count(*)::int x from crm.audit where action='recruiter added lead' and subject=$1", id), 1);
    assert.equal(await one("select count(*)::int x from crm.team_handoffs where candidate_id=$1 and leader_uid='leader'", id), 1);

    // The recruiter's own lead is named. A colleague's lead is not, and it stays callable.
    assert.deepEqual(await add("recruiter", { name: "Same Person", phone: "+91 90000 00701" }), { outcome: "yours", candidate_id: id[0] });
    assert.deepEqual(await add("recruiter2", { name: "Same Person", phone: "9000000701" }), { outcome: "exists" });
    assert.deepEqual(await add("recruiter2", { name: "Same Person", phone: "9000000702", email: "FRIEND@example.com" }), { outcome: "exists" });
    assert.equal(await one("select count(*)::int x from crm.conflicts"), 0);
    assert.equal(await one("select crm.callable_lead(c,true) x from crm.candidates c where id=$1", id), true);
    const unassigned = await lead("Unassigned", { recruiter: null });
    const phone = await one("select value x from crm.contact_keys where candidate_id=$1", [unassigned]);
    assert.deepEqual(await add("recruiter", { name: "Unassigned Person", phone }), { outcome: "exists" });
    assert.equal(await one("select count(*)::int x from crm.assignments where candidate_id=$1", [unassigned]), 0);

    // A number that opted out is not added again.
    await db.exec("insert into crm.opt_out values('phone','+919000000799')");
    assert.deepEqual(await add("recruiter", { name: "Opted Out", phone: "9000000799" }), { outcome: "do_not_call" });
    assert.equal(await one("select count(*)::int x from crm.candidates where name in ('Same Person','Opted Out','Unassigned Person')"), 0);

    assert.equal(await one("select has_function_privilege('anon','public.careersync_crm(text,text,jsonb)','execute') x"), false);
  } finally {
    await db.close();
  }
});
