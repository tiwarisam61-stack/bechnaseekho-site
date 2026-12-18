import assert from "node:assert/strict";
import { test } from "node:test";
import { createIntegrationDatabase, operation } from "../scripts/crm-integration/database.mjs";

test("rollout mode gates session, mutations and resume permissions on every DB call", async () => {
  const db = await createIntegrationDatabase();
  try {
    const call = (uid, op, input) => operation(db, uid, op, input);
    await call("management", "create", { name: "Synthetic Pilot", email: "pilot@example.invalid" });
    const [candidate] = await call("management", "list");
    await call("leader", "assign", { id: candidate.id, recruiter: "recruiter", reason: "Pilot" });
    await db.query(
      "insert into crm.resume_references(object_path,candidate_id) values('fixture/resume.pdf',$1)",
      [candidate.id],
    );
    await db.exec("update crm.pilot_control set mode='disabled'; set role service_role");
    const denied = async (uid) => assert.rejects(() => call(uid, "session"), { code: "42501" });
    const resume = (uid) =>
      db.query("select * from public.careersync_crm_resumes($1,$2)", [uid, candidate.id]);
    await denied("management");
    await assert.rejects(
      () => call("management", "create", { name: "Stopped", email: "stopped@example.invalid" }),
      { code: "42501" },
    );
    await assert.rejects(() => resume("management"), { code: "42501" });
    await assert.rejects(() => db.query("select crm.careersync_crm('management','session','{}')"), {
      code: "42501",
    });
    await db.exec(
      "reset role; update crm.pilot_control set mode='management'; set role service_role",
    );
    assert.equal((await call("management", "session")).role, "management");
    await denied("leader");
    await denied("recruiter");
    await db.exec(
      "reset role; insert into crm.pilot_allowlist values('leader','leader'),('recruiter','recruiter'),('disabled','recruiter'); update crm.pilot_control set mode='selected'; set role service_role",
    );
    for (const uid of ["leader", "recruiter"]) assert.equal((await call(uid, "session")).role, uid);
    for (const uid of ["recruiter2", "other", "disabled", "marketing"]) await denied(uid);
    assert.equal((await resume("recruiter")).rows.length, 1);
    await db.exec("reset role; update crm.pilot_control set mode='full'; set role service_role");
    assert.equal((await call("marketing", "session")).role, "marketing");
    await denied("disabled");
    await denied("candidate");
    assert.equal((await call("management", "dashboard")).total, 1);
  } finally {
    await db.close();
  }
});

test("optimized dashboard preserves legacy metrics across mixed teams and roles", async () => {
  const db = await createIntegrationDatabase();
  try {
    const call = (uid, op, input) => operation(db, uid, op, input);
    await call("leader", "create", { name: "Synthetic North", email: "north@example.invalid" });
    await call("other", "create", { name: "Synthetic South", email: "south@example.invalid" });
    await call("marketing", "create", {
      name: "Synthetic Marketing",
      email: "marketing@example.invalid",
    });
    const rows = await call("management", "list");
    const north = rows.find((row) => row.name === "Synthetic North");
    await call("leader", "assign", { id: north.id, recruiter: "recruiter", reason: "Pilot" });
    await db.query(
      "insert into crm.application_status(candidate_id,application_id,status) values($1,'10000000-0000-4000-8000-000000000001','Selected')",
      [north.id],
    );
    for (const uid of ["management", "leader", "other", "recruiter", "recruiter2", "marketing"]) {
      const old = (await db.query("select crm.careersync_crm($1,'dashboard','{}') result", [uid]))
        .rows[0].result;
      assert.deepEqual(await call(uid, "dashboard"), old);
    }
  } finally {
    await db.close();
  }
});
