import assert from "node:assert/strict";
import { test } from "node:test";
import { operation } from "../scripts/crm-integration/database.mjs";
import { createCallingFixture, migration } from "./fixtures/calling.mjs";

test("Management and leaders select many leads at once, within the list's own filters and access", async () => {
  const { db, lead } = await createCallingFixture();
  try {
    const archiving = await migration("20261203001500_local_lead_archiving.sql");
    const rule = archiving.indexOf("create or replace function crm.visible");
    await db.exec(archiving.slice(rule, archiving.indexOf("$$;", archiving.indexOf("$$", rule) + 2) + 3));
    await db.exec(await migration("20261227011600_local_status_counts_all_leads.sql"));
    await db.exec(await migration("20261227011900_local_select_many_leads.sql"));
    for (let n = 0; n < 30; n += 1) await lead(`Many ${n}`);
    const rejected = await lead("Many rejected"), held = await lead("Many held");
    await operation(db, "management", "candidate_reject", { id: rejected, reason: "Wrong number" });
    await db.query("update crm.candidates set restriction='Do Not Call' where id=$1", [held]);
    const select = (actor, input = {}) => operation(db, actor, "phase2_select_leads", { q: "Many", ...input });

    // More than one page, newest first, in the list's order.
    const first = await operation(db, "management", "list", { q: "Many" });
    assert.equal(first.length, 25);
    const all = await select("management");
    assert.deepEqual([all.total, all.ids.length], [31, 31]);
    assert.deepEqual(all.ids.slice(0, 25), first.map((row) => row.id));
    assert.deepEqual(await select("management", { count: "28" }), { total: 31, ids: all.ids.slice(0, 28) });
    assert.equal((await select("management", { count: 500 })).ids.length, 31);
    assert.ok(!all.ids.includes(rejected) && all.ids.includes(held));

    // Filters are followed, and a page position or the counts switch in the input changes nothing.
    assert.deepEqual((await select("management", { q: "Many held" })).ids, [held]);
    assert.equal((await select("management", { lead_status: "Rejected" })).total, 0);
    assert.equal((await select("management", { after: first[3].created_at, after_id: first[3].id, summary: "true" })).total, 31);

    // A leader gets only assignable leads they can already see; recruiters cannot use it, or enlarge their list.
    const leader = await select("leader");
    assert.ok(leader.ids.every((id) => all.ids.includes(id)) && !leader.ids.includes(held));
    await assert.rejects(select("recruiter"), { code: "42501" });
    assert.ok((await operation(db, "recruiter", "list", { q: "Many", selection: "true" })).length <= 25);
    await assert.rejects(select("management", { count: 0 }), { code: "22023" });
  } finally {
    await db.close();
  }
});
