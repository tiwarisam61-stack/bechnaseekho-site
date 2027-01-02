import assert from "node:assert/strict";
import { test } from "node:test";
import { operation } from "../scripts/crm-integration/database.mjs";
import { createCallingFixture, migration, QUEUE } from "./fixtures/calling.mjs";

test("the listed Management account permanently deletes rejected leads, except protected ones", async () => {
  const { db, lead, one } = await createCallingFixture();
  try {
    // Tables of other CRM parts that the deletion reads; the real foreign keys without cascade are kept for the main ones.
    for (const table of ["joined_candidate_entries", "resume_references", "website_resume_sync", "intake_receipts", "history_reviews", "website_profiles",
      "whatsapp_messages", "resume_collection", "lead_archive"])
      await db.exec(`create table if not exists crm.${table}(candidate_id uuid references crm.candidates)`);
    await db.exec("create table if not exists crm.referrals(referrer_id uuid,friend_id uuid)");
    await db.exec(await migration("20261227011700_local_delete_rejected_leads.sql"));

    const run = (input, actor = "management") => operation(db, actor, "phase2_rejected_delete", input);
    const reject = async (name, reason = "Not interested", options) => {
      const id = await lead(name, options);
      await operation(db, "management", "candidate_reject", { id, reason });
      return id;
    };
    const exists = (id) => one("select exists(select 1 from crm.candidates where id=$1) x", [id]);
    const plain = await reject("Delete plain", "Not interested", { calls: ["now()-interval '2 days'"], seconds: 20 });
    const blocked = await reject("Delete blocked", "Do not call");
    const active = await lead("Delete active");
    const met = await reject("Delete met"), resume = await reject("Delete resume");
    await db.query("insert into crm.recruitment_interviews(candidate_id,recruiter_uid,interview_at) values($1,'recruiter',now()-interval '3 days')", [met]);
    await db.query("insert into crm.resume_references(candidate_id,object_path) values($1,'synthetic')", [resume]).catch(() =>
      db.query("insert into crm.resume_references(candidate_id) values($1)", [resume]));
    await db.query("insert into crm.candidate_comments(candidate_id,author_name,body) values($1,'R','note')", [plain]);
    await db.query("insert into crm.recruiter_queue_actions(actor_uid,candidate_id,queue_id,action) values('recruiter',$1,$2,'next')", [plain, QUEUE]);
    await db.query("insert into crm.conflicts(team,actor,candidate_ids,submitted) values('North','leader',$1,'{}'),('North','leader',$2,'{}')", [[plain], [plain, active]]);
    const number = await one("select value x from crm.contact_keys where candidate_id=$1", [blocked]);

    // The page asks first which leads can go; nothing is deleted by asking.
    const all = [plain, blocked, active, met, resume];
    const check = await run({ ids: all });
    assert.equal(check.allowed, true);
    assert.deepEqual(check.ids.sort(), [plain, blocked].sort());

    // Wrong confirmation, a protected or active lead in the selection, and other people: nothing goes.
    await assert.rejects(run({ ids: [plain], confirmation: "delete" }), { code: "22023" });
    for (const other of [active, met, resume])
      assert.deepEqual(await run({ ids: [plain, other], confirmation: "DELETE" }), { state: "changed", deleted: 0 });
    for (const actor of ["leader", "recruiter"]) await assert.rejects(run({ ids: [plain], confirmation: "DELETE" }, actor), { code: "42501" });
    await db.query("insert into crm.members(uid,role,team,label) values('manager2','management','North','Second')");
    assert.deepEqual(await run({ ids: [plain] }, "manager2"), { allowed: false, ids: [] });
    await assert.rejects(run({ ids: [plain], confirmation: "DELETE" }, "manager2"), { code: "42501" });
    for (const id of all) assert.equal(await exists(id), true);

    assert.deepEqual(await run({ ids: [plain, blocked, plain], confirmation: "DELETE" }), { state: "deleted", deleted: 2 });
    for (const id of [plain, blocked]) {
      assert.equal(await exists(id), false);
      for (const table of ["contact_keys", "assignments", "call_interactions", "candidate_comments", "recruiter_queue_actions", "lead_rejections"])
        assert.equal(await one(`select count(*)::int x from crm.${table} where candidate_id=$1`, [id]), 0, table);
    }
    for (const id of [active, met, resume]) assert.equal(await exists(id), true);
    assert.deepEqual((await db.query("select candidate_ids from crm.conflicts")).rows, [{ candidate_ids: [active] }]);
    assert.equal(await one("select count(*)::int x from crm.audit where action='permanently deleted rejected lead' and actor='management'"), 2);

    // The blocked number is still blocked when it comes back.
    assert.equal(await one("select exists(select 1 from crm.opt_out where kind='phone' and value=$1) x", [number]), true);
    await operation(db, "management", "create", { name: "Back Again", phone: number });
    assert.equal(await one("select c.restriction x from crm.candidates c join crm.contact_keys k on k.candidate_id=c.id where k.value=$1", [number]), "Do Not Call");
  } finally {
    await db.close();
  }
});
