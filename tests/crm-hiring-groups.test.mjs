import assert from "node:assert/strict";
import { createHiringFixture } from "./fixtures/hiring-groups.mjs";
import { test } from "node:test";
import { operation } from "../scripts/crm-integration/database.mjs";

test("hiring groups preserve assignments and route staged intake by location, workload and scope", async () => {
  const db = await createHiringFixture();
  try {
    const call = (actor, op, input = {}) => operation(db, actor, op, input);
    const { groups } = await call("management", "hiring_groups_list");
    assert.equal(groups.length, 3);
    const group = (code) => groups.find((item) => item.code === code);
    const activate = (code, daily_limit) => {
      const item = group(code);
      return call("management", "hiring_groups_save", {
        ...item, group_id: item.id, status: "active", daily_limit, recruiters: item.recruiters.map((person) => person.uid),
      });
    };
    await activate("PUNJAB", 1);
    await activate("MUMBAI", 30);
    await activate("DELHI-NCR", 30);
    const add = async (name, fields, phone) => {
      await db.exec("begin");
      const { rows } = await db.query(
        "insert into crm.candidates(name,team,submitted_by,fields) values($1,'Recruitment','management',$2) returning id",
        [name, fields],
      );
      const id = rows[0].id;
      await db.query("insert into crm.contact_keys values('phone',$1,$2)", [phone, id]);
      await db.exec("commit");
      return id;
    };
    const decision = async (id) => (await db.query(`
      select g.code,l.review_reason,a.recruiter from crm.hiring_group_leads l
      left join crm.hiring_groups g on g.id=l.group_id
      left join crm.assignments a on a.candidate_id=l.candidate_id and a.ended_at is null
      where l.candidate_id=$1
    `, [id])).rows[0];
    const punjab = await add("Punjab One", { state: "Punjab state" }, "+919000000001");
    assert.equal((await decision(punjab)).recruiter, "recruiter");
    const second = await add("Punjab Two", { city: "Mohali" }, "+919000000002");
    assert.equal((await decision(second)).recruiter, "recruiter2");
    const capped = await add("Punjab Three", { city: "Ludhiana" }, "+919000000003");
    assert.equal((await decision(capped)).review_reason, "capacity_or_absence");
    const mumbai = await add("Mumbai One", { preferred_location: "Bombay", city: "Delhi" }, "+919000000004");
    assert.deepEqual(await decision(mumbai), { code: "MUMBAI", review_reason: "allocated", recruiter: "rishi" });
    await call("management", "create", { name: "Duplicate Mumbai import", phone: "+919000000004", city: "Mumbai" });
    const repeated = await db.query("select count(*)::int as assignments from crm.assignments where candidate_id=$1", [mumbai]);
    assert.equal(repeated.rows[0].assignments, 1);
    const ambiguous = await add("Ambiguous", { preferred_location: "Mumbai, Gurgaon" }, "+919000000005");
    assert.equal((await decision(ambiguous)).review_reason, "ambiguous");
    await call("leader", "hiring_groups_attendance", {
      group_id: group("DELHI-NCR").id, recruiter: "kumkum", available: false,
    });
    const delhi = await add("Delhi One", { preferred_location: "Gurgaon" }, "+919000000006");
    assert.deepEqual(await decision(delhi), { code: "DELHI-NCR", review_reason: "allocated", recruiter: "rani" });
    await assert.rejects(db.query(`
      insert into crm.assignments(candidate_id,recruiter,actor,reason)
        values($1,'rishi','management','Bypass')
    `, [capped]), { code: "42501" });
    await assert.rejects(call("recruiter", "hiring_groups_review"), { code: "42501" });
    assert.equal((await call("recruiter", "hiring_groups_list")).groups.length, 1);
    assert.equal((await call("other", "hiring_groups_list")).groups.length, 0);
    const report = await call("leader", "hiring_groups_report");
    assert.ok(report.some((row) => row.name === "Mumbai Hiring" && row.assigned === 1));
    await db.query("insert into crm.call_claims values($1,now()+interval '3 minutes')", [punjab]);
    const transfer = { id: punjab, group_id: group("PUNJAB").id, recruiter: "recruiter2", reason: "Cover assignment" };
    await assert.rejects(call("leader", "hiring_groups_transfer", transfer), { code: "42501" });
    await db.query("update crm.call_claims set expires_at=now() where candidate_id=$1", [punjab]);
    await db.query("insert into crm.candidate_callbacks values($1,null,now()+interval '1 day')", [punjab]);
    assert.equal((await call("leader", "hiring_groups_transfer", transfer)).state, "allocated");
    assert.equal((await decision(punjab)).recruiter, "recruiter2");
    const callbacks = await db.query("select count(*)::int as total from crm.candidate_callbacks where candidate_id=$1 and replaced_at is null", [punjab]);
    assert.equal(callbacks.rows[0].total, 1);
    await db.exec("insert into crm.opt_out values('phone','+919000000007')");
    const optedOut = await add("Opted out", { city: "Mumbai" }, "+919000000007");
    assert.equal((await decision(optedOut)).recruiter, null);
  } finally {
    await db.close();
  }
});
