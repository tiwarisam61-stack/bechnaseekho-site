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
    await db.exec(await migration("20261227011800_local_delete_up_to_500_rejected_leads.sql"));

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

    // Selecting across pages gives the same leads, within the dates; other accounts get none.
    const matching = await run({ matching: true, from: "", to: "" });
    assert.equal(matching.total, 2);
    assert.deepEqual(matching.ids.sort(), [plain, blocked].sort());
    assert.deepEqual(await run({ matching: true, from: "2026-01-01", to: "2026-01-02" }), { allowed: true, ids: [], total: 0 });
    await assert.rejects(run({ matching: true }, "recruiter"), { code: "42501" });

    // Wrong confirmation, a protected or active lead in the selection, and other people: nothing goes.
    await assert.rejects(run({ ids: [plain], confirmation: "delete" }), { code: "22023" });
    for (const other of [active, met, resume])
      assert.deepEqual(await run({ ids: [plain, other], confirmation: "DELETE" }), { state: "changed", deleted: 0 });
    for (const actor of ["leader", "recruiter"]) await assert.rejects(run({ ids: [plain], confirmation: "DELETE" }, actor), { code: "42501" });
    await db.query("insert into crm.members(uid,role,team,label) values('manager2','management','North','Second')");
    assert.deepEqual(await run({ ids: [plain] }, "manager2"), { allowed: false, ids: [] });
    assert.deepEqual(await run({ matching: true }, "manager2"), { allowed: false, ids: [], total: 0 });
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

    // 500 at once is the most, and a larger list deletes nothing.
    await db.query(`with c as (insert into crm.candidates(name,team,submitted_by,candidate_number,contact_status,ownership)
      select 'Bulk '||n,'North','leader',90000+n,'Wrong Number','Released' from generate_series(1,501) n returning id)
      insert into crm.lead_rejections(candidate_id,rejected_by,reason) select id,'management','Wrong number' from c`);
    const many = await run({ matching: true });
    assert.deepEqual([many.total, many.ids.length], [501, 500]);
    const bulk = (await db.query("select candidate_id id from crm.lead_rejections r join crm.candidates c on c.id=r.candidate_id where c.name like 'Bulk %'")).rows.map((row) => row.id);
    await assert.rejects(run({ ids: bulk, confirmation: "DELETE" }), { code: "22023" });
    assert.deepEqual(await run({ ids: many.ids, confirmation: "DELETE" }), { state: "deleted", deleted: 500 });
    assert.equal((await run({ matching: true })).total, 1);

    // The blocked number is still blocked when it comes back.
    assert.equal(await one("select exists(select 1 from crm.opt_out where kind='phone' and value=$1) x", [number]), true);
    await operation(db, "management", "create", { name: "Back Again", phone: number });
    assert.equal(await one("select c.restriction x from crm.candidates c join crm.contact_keys k on k.candidate_id=c.id where k.value=$1", [number]), "Do Not Call");
  } finally {
    await db.close();
  }
});
