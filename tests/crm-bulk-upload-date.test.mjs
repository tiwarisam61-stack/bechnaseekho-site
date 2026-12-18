import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { test } from "node:test";
import { createIntegrationDatabase, operation } from "../scripts/crm-integration/database.mjs";

test("management can allocate a full upload date across pages without replacing newer assignments", async () => {
  const db = await createIntegrationDatabase();
  try {
    const migrations = new URL("../supabase/migrations/", import.meta.url);
    const versions = new Set([
      "20261203001300", "20261203001400", "20261203001500", "20261203001700",
      "20261203001800", "20261204001900", "20261204002000", "20261204002100",
      "20261218006300", "20261218006400",
    ]);
    for (const file of (await readdir(migrations)).sort()) {
      if (versions.has(file.split("_")[0])) await db.exec(await readFile(new URL(file, migrations), "utf8"));
    }
    const call = (op, input) => operation(db, "management", op, input);
    await db.exec(`
      insert into crm.candidates(name, team, submitted_by, created_at)
      select 'Synthetic bulk lead ' || n, 'North', 'management', '2026-12-17 18:30:00+00'
      from generate_series(1, 27) as n;
      insert into crm.candidates(name, team, submitted_by, created_at) values
        ('Previous upload', 'North', 'management', '2026-12-17 18:29:59+00'),
        ('Next upload', 'North', 'management', '2026-12-18 18:30:00+00');
    `);
    const filter = { assignment: "unassigned", added_from: "2026-12-18", added_through: "2026-12-18" };
    const first = await call("list", filter);
    assert.equal(first.length, 25);
    const last = first.at(-1);
    const second = await call("list", { ...filter, after: last.created_at, after_id: last.id });
    assert.equal(second.length, 2);
    assert.equal(new Set([...first, ...second].map(({ id }) => id)).size, 27);

    const input = { destination: "leader", unassigned_only: true, reassign: false };
    assert.deepEqual(await call("bulk_assign", { ...input, ids: first.map(({ id }) => id) }),
      { assigned: 25, unchanged: 0, blocked: 0 });
    assert.deepEqual(await call("bulk_assign_direct", {
      ...input, destination: "recruiter", ids: [first[0].id, second[0].id],
    }), { assigned: 1, unchanged: 1, blocked: 0 });
    assert.deepEqual(await call("bulk_assign", {
      ...input, destination: "other", ids: [second[0].id, second[1].id],
    }), { assigned: 1, unchanged: 1, blocked: 0 });
    assert.deepEqual(await call("list", filter), []);
    assert.equal((await call("list", { assignment: "unassigned" })).length, 2);
    await assert.rejects(() => operation(db, "recruiter", "bulk_assign", {
      ...input, ids: [first[0].id],
    }), { code: "42501" });
  } finally {
    await db.close();
  }
});
