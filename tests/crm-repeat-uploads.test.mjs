import assert from "node:assert/strict";
import { test } from "node:test";
import { operation } from "../scripts/crm-integration/database.mjs";
import { createCallingFixture, migration } from "./fixtures/calling.mjs";

test("a number uploaded again does not stop calls, unless it needs a review first", async () => {
  const { db, lead, one } = await createCallingFixture();
  try {
    await db.exec(`create or replace function crm.phase2_profile_before_call_limit(caller crm.members,operation text,input jsonb) returns jsonb language plpgsql as $$
      declare target uuid := (input->>'id')::uuid;
      begin return to_jsonb(exists(select 1 from crm.conflicts f where f.resolution is null and target=any(f.candidate_ids))); end; $$;`);
    const same = await lead("Synthetic  Same"), other = await lead("Synthetic Other"), several = await lead("Synthetic Several"), stopped = await lead("Synthetic Stopped");
    const website = await lead("Synthetic Website"), opted = await lead("Synthetic Opted");
    const add = (ids, submitted) => one("insert into crm.conflicts(team,actor,candidate_ids,submitted) values('North','leader',$1::uuid[],$2::jsonb) returning id x", [ids, JSON.stringify(submitted)]);
    const callable = (id) => one("select crm.callable_lead(c,false) x from crm.candidates c where id=$1", [id]);
    const resolution = (id) => one("select resolution x from crm.conflicts where id=$1", [id]);

    const first = await add([same], { name: "synthetic same." });
    const renamed = await add([other], { name: "Someone Else" });
    const two = await add([several, other], { name: "Synthetic Several" });
    const noCalls = await add([stopped], { name: "Synthetic Stopped", contact_status: "Do Not Call" });
    const account = await add([website], { name: "Synthetic Website", source_kind: "registration" });
    await add([opted], { name: "Synthetic Opted" });
    await db.query("insert into crm.opt_out select kind,value from crm.contact_keys where candidate_id=$1", [opted]);
    assert.equal(await callable(same), false, "before: stopped");
    const before = await one("select count(*)::int x from crm.candidates");

    await db.exec(await migration("20261227010400_local_repeat_uploads.sql"));
    assert.deepEqual([await resolution(first), await resolution(renamed), await resolution(two), await resolution(noCalls), await resolution(account)],
      ["same person", null, null, null, null]);
    assert.equal(await callable(same), true);
    assert.deepEqual([await callable(several), await callable(stopped), await callable(website), await callable(opted)], [false, false, false, false]);
    assert.equal(await callable(other), false, "it is also in the review with several leads");
    await db.query("update crm.conflicts set resolution='dismissed' where id=$1", [two]);
    assert.equal(await callable(other), true, "another name alone does not stop calls");
    assert.equal(await one("select count(*)::int x from crm.candidates"), before);

    // The next upload of the same person.
    const phone = await one("select value x from crm.contact_keys where candidate_id=$1", [same]);
    const ingest = (name) => one("select crm.ingest(m,$1::jsonb,'manual',gen_random_uuid()::text) x from crm.members m where uid='leader'", [JSON.stringify({ name, phone })]);
    assert.equal(await ingest("Synthetic Same"), "review");
    assert.equal(await one("select count(*)::int x from crm.conflicts where resolution is null and $1=any(candidate_ids)", [same]), 0);
    assert.equal(await ingest("Different Person"), "review");
    assert.equal(await callable(same), true);
    assert.equal(await one("select count(*)::int x from crm.candidates"), before, "no second lead");

    const reviews = await operation(db, "management", "conflicts");
    const open = reviews.find((review) => review.proposed_name === "Different Person");
    assert.deepEqual([open.resolution, open.names[same]], [null, "Synthetic  Same"]);
    assert.equal(reviews.findIndex((review) => review.resolution) > reviews.findLastIndex((review) => !review.resolution), true, "open ones first");
  } finally {
    await db.close();
  }
});
