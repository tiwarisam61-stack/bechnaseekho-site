import assert from "node:assert/strict";
import { test } from "node:test";
import { createSyntheticDatabase, operation } from "../scripts/crm-preview/database.mjs";
test("CRM roles, duplicate routing, opt-outs, assignment and import idempotency", async () => {
  const db = await createSyntheticDatabase();
  try {
    const call = (...args) => operation(db, ...args);
    await db.exec("set role authenticated");
    await assert.rejects(() => call("management", "session"), { code: "42501" });
    await assert.rejects(() => db.query("select * from crm.candidates"), { code: "42501" });
    await db.exec("set role service_role");
    for (const uid of [
      "disabled",
      "approved-company",
      "unapproved-company",
      "candidate",
      "anonymous",
    ]) {
      await assert.rejects(() => call(uid, "session"), { code: "42501" });
    }
    for (const uid of ["management", "leader", "recruiter", "marketing"]) {
      assert.equal((await call(uid, "session")).role, uid);
    }
    assert.equal(
      await call("leader", "create", {
        name: "Synthetic One",
        phone: "09876543210",
        email: "ONE@EXAMPLE.INVALID",
      }),
      "created",
    );
    assert.equal(
      await call("management", "create", {
        name: "Synthetic Other",
        alternate_phone: "+91 98765 43210",
      }),
      "review",
    );
    assert.equal(
      await call("marketing", "create", { name: "Synthetic Other", phone: "919876543210" }),
      "submitted",
    );
    const [candidate] = await call("management", "list", { q: " one@example.invalid " });
    assert.ok(candidate.id);
    const conflict = (await call("management", "conflicts"))[0];
    assert.equal(
      await call("management", "resolve", {
        id: conflict.id,
        candidate: candidate.id,
        resolution: "source link",
      }),
      "saved",
    );
    assert.equal((await call("management", "detail", { id: candidate.id })).sources.length, 2);
    assert.deepEqual(await call("other", "list"), []);
    assert.deepEqual(await call("recruiter", "list"), []);
    const assignment = { id: candidate.id, recruiter: "recruiter", reason: "Synthetic allocation" };
    const results = await Promise.all([
      call("leader", "assign", assignment),
      call("management", "assign", { ...assignment, recruiter: "recruiter2" }),
    ]);
    assert.deepEqual(results.sort(), ["already assigned", "saved"]);
    const current = (await call("management", "list"))[0].recruiter;
    const owner = await call(current, "detail", { id: candidate.id });
    assert.deepEqual(owner.contacts.map((contact) => contact.value).sort(), [
      "+919876543210",
      "one@example.invalid",
    ]);
    await assert.rejects(
      () => call(current, "create", { name: "Synthetic", phone: "9876543210" }),
      { code: "42501" },
    );
    assert.equal(
      await call(current, "status", { id: candidate.id, status: "Do Not Call" }),
      "saved",
    );
    await assert.rejects(
      () => call("management", "status", { id: candidate.id, status: "Interested" }),
      { code: "42501" },
    );
    await assert.rejects(() => call("management", "assign", { ...assignment, reassign: true }), {
      code: "42501",
    });
    const rows = [
      { name: "Synthetic Import", email: "import@example.invalid" },
      { name: "Duplicate", email: "IMPORT@example.invalid" },
      { name: "Bad", email: "invalid" },
    ];
    assert.deepEqual(await call("leader", "preview", { rows }), ["valid", "valid", "invalid"]);
    const batch = {
      batch: "20000000-0000-4000-8000-000000000001",
      filename: "synthetic.csv",
      offset: 0,
      total: 3,
      rows,
    };
    assert.deepEqual(await call("leader", "import", batch), ["created", "review", "invalid"]);
    assert.deepEqual(await call("leader", "import", batch), ["created", "review", "invalid"]);
    assert.equal((await call("leader", "imports"))[0].outcomes.length, 3);
    assert.equal((await call("leader", "dashboard")).unknown, 1);
    assert.equal((await call("leader", "dashboard")).restricted, 1);
  } finally {
    await db.close();
  }
});

test("job-specific selected status excludes a candidate from fresh counts and pagination stays stable", async () => {
  const db = await createSyntheticDatabase();
  try {
    await operation(db, "leader", "create", {
      name: "Synthetic Selected",
      email: "selected@example.invalid",
    });
    const [candidate] = await operation(db, "management", "list");
    assert.equal((await operation(db, "management", "dashboard")).fresh, 1);
    await db.query(
      "insert into crm.application_status(candidate_id,application_id,status) values ($1,'10000000-0000-4000-8000-000000000001','Eligible')",
      [candidate.id],
    );
    await db.exec("set role service_role");
    await operation(db, "leader", "application_status", {
      id: candidate.id,
      application: "10000000-0000-4000-8000-000000000001",
      status: "Selected",
    });
    assert.equal((await operation(db, "management", "dashboard")).fresh, 0);
    const detail = await operation(db, "management", "detail", { id: candidate.id });
    assert.equal(detail.contact_status, "Not Called");
    assert.equal(detail.applications[0].status, "Selected");
    for (let i = 0; i < 25; i++) {
      await operation(db, "leader", "create", {
        name: "Synthetic Page " + i,
        email: "page-" + i + "@example.invalid",
      });
    }
    const first = await operation(db, "management", "list");
    assert.equal(first.length, 25);
    const last = first.at(-1);
    const next = await operation(db, "management", "list", {
      after: last.created_at,
      after_id: last.id,
    });
    assert.equal(next.length, 1);
    assert.equal(new Set([...first, ...next].map((row) => row.id)).size, 26);
  } finally {
    await db.close();
  }
});
