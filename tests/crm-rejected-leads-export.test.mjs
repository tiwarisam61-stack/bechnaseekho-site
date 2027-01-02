import assert from "node:assert/strict";
import { test } from "node:test";
import { operation } from "../scripts/crm-integration/database.mjs";
import { createCallingFixture, migration } from "./fixtures/calling.mjs";

test("Management exports the rejected leads matching the filters, with contact details, and it is recorded", async () => {
  const { db, lead, one } = await createCallingFixture();
  try {
    await db.exec(await migration("20261227011500_local_rejected_leads_export.sql"));
    const old = await lead("Synthetic Old"), recent = await lead("Synthetic Recent"), back = await lead("Synthetic Back");
    await lead("Synthetic Active");
    await db.query("update crm.assignments set started_at='2026-12-01'");
    await db.query("insert into crm.contact_keys values('email','recent@example.test',$1)", [recent]);
    await db.query(`insert into crm.lead_rejections(candidate_id,rejected_by,rejected_at,reason,note) values
      ($1,'management','2026-12-10 12:00+05:30','Student',null),($2,'management','2026-12-20 23:30+05:30','Not interested','Call later')`, [old, recent]);
    await db.query(`insert into crm.reopened_leads(candidate_id,rejected_at,rejected_by,reason,reopened_at,reopened_by,reassigned_to)
      values($1,'2026-12-15 12:00+05:30','management','Other','2026-12-16 12:00+05:30','management','recruiter2')`, [back]);

    const run = (input = {}, actor = "management") => operation(db, actor, "phase2_rejected_export", input);
    const names = async (input) => (await run(input)).rows.map((row) => row.name);
    const all = await run();
    assert.equal(all.total, 3);
    assert.deepEqual(all.rows.map((row) => row.name), ["Synthetic Recent", "Synthetic Back", "Synthetic Old"]);
    assert.equal(all.rows[0].mobile, await one("select value x from crm.contact_keys where candidate_id=$1 and kind='phone'", [recent]));
    assert.deepEqual([all.rows[0].email, all.rows[0].reason, all.rows[0].note], ["recent@example.test", "Not interested", "Call later"]);
    assert.equal(all.rows[0].recruiter, await one("select label x from crm.members where uid='recruiter'"));
    assert.equal(all.rows[1].reassigned_to, await one("select label x from crm.members where uid='recruiter2'"));

    // The same filters as the page; 11:30 PM on the last day still counts.
    assert.deepEqual(await names({ status: "rejected" }), ["Synthetic Recent", "Synthetic Old"]);
    assert.deepEqual(await names({ from: "2026-12-20", to: "2026-12-20" }), ["Synthetic Recent"]);
    assert.deepEqual(await names({ from: "2026-12-21", to: "" }), []);
    await assert.rejects(run({ from: "2026-12-20", to: "2026-12-10" }), { code: "22023" });

    for (const actor of ["leader", "recruiter"]) await assert.rejects(run({}, actor), { code: "42501" });
    assert.equal(await one("select count(*)::int x from crm.audit where action like 'exported rejected leads to Excel (%'"), 4);
    assert.equal(await one("select count(*)::int x from crm.audit where action='exported rejected leads to Excel (3 rows)' and actor='management'"), 1);
  } finally {
    await db.close();
  }
});
