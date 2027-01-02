import assert from "node:assert/strict";
import { test } from "node:test";
import { operation } from "../scripts/crm-integration/database.mjs";
import { createCallingFixture, migration } from "./fixtures/calling.mjs";

test("status counts cover rejected leads for Management, and every count equals its list", async () => {
  const { db, lead } = await createCallingFixture();
  try {
    // The rule the CRM uses for who sees a lead, which hides rejected ones.
    const archiving = await migration("20261203001500_local_lead_archiving.sql");
    const rule = archiving.indexOf("create or replace function crm.visible");
    await db.exec(archiving.slice(rule, archiving.indexOf("$$;", archiving.indexOf("$$", rule) + 2) + 3));
    await db.exec(await migration("20261227011600_local_status_counts_all_leads.sql"));
    await lead("All fresh");
    await lead("All talked", { status: "Answered", seconds: 90 });
    const wrong = await lead("All wrong"), quiet = await lead("All quiet");
    const reject = (id, reason) => operation(db, "management", "candidate_reject", { id, reason });
    await reject(wrong, "Wrong number");
    await reject(quiet, "Not interested");
    const counts = (actor, input = {}) => operation(db, actor, "phase2_lead_counts", { q: "All", ...input });
    const list = async (actor, input = {}) => await operation(db, actor, "list", { q: "All", ...input });

    const all = await counts("management");
    assert.deepEqual([all.total, all.active, all.rejected], [2, 2, 2]);
    assert.deepEqual(all.lead_statuses, { "Valid (Not called)": 1, Interested: 1, Rejected: 2 });
    assert.deepEqual(all.call_statuses, { "Not Called": 1, Answered: 1, "Wrong Number": 1, "Not Interested": 1 });
    for (const [key, group] of [["lead_status", all.lead_statuses], ["status", all.call_statuses]]) for (const [value, count] of Object.entries(group)) {
      assert.equal((await list("management", { [key]: value })).length, count, value);
      const picked = await counts("management", { [key]: value });
      assert.equal(picked.total, count, value);
      // The other buttons keep their numbers, because choosing one replaces this choice.
      assert.deepEqual([picked.lead_statuses, picked.call_statuses, picked.active], [all.lead_statuses, all.call_statuses, 2], value);
    }
    // Without a status filter rejected leads stay out, so they cannot be picked for assignment by mistake.
    assert.deepEqual((await list("management")).map((row) => row.name).sort(), ["All fresh", "All talked"]);
    assert.equal((await list("management", { status: "Wrong Number" }))[0].lead_status, "Rejected");
    assert.equal((await list("management", { lead_status: "Valid (Not called)" })).length, 1);
    await assert.rejects(operation(db, "management", "detail", { id: wrong }), { code: "42501" });

    // Recruiters and leaders never see rejected leads.
    for (const actor of ["recruiter", "leader"]) {
      assert.equal((await counts(actor)).rejected, 0, actor);
      assert.equal((await list(actor, { status: "Wrong Number" })).length, 0, actor);
      assert.equal((await list(actor, { lead_status: "Rejected" })).length, 0, actor);
    }
  } finally {
    await db.close();
  }
});
