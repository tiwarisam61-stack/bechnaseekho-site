import assert from "node:assert/strict";
import { test } from "node:test";
import { operation } from "../scripts/crm-integration/database.mjs";
import { createCallingFixture, migration } from "./fixtures/calling.mjs";

test("a friend who fills in a candidate's referral form becomes a lead, and the form gives nothing away", async () => {
  const { db, lead, one } = await createCallingFixture();
  try {
    await db.exec("alter table crm.team_handoffs add column if not exists actor_uid text, add column if not exists reason text");
    await db.exec("create sequence crm.test_number start 9000; alter table crm.candidates alter column candidate_number set default nextval('crm.test_number')");
    await db.exec(`create table crm.test_placements(candidate_id uuid,joined_on date);
      drop function if exists crm.placements() cascade;
      create function crm.placements() returns setof crm.test_placements language sql stable as $$ select * from crm.test_placements $$;`);
    await db.exec(await migration("20261226009100_local_recruiter_add_candidate.sql"));
    await db.exec(await migration("20261227011100_local_refer_a_friend.sql"));

    const referral = (actor, input) => operation(db, actor, "phase2_referral", input);
    const list = (actor) => operation(db, actor, "phase2_referrals", {});
    const form = async (action, input) => (await one("select public.careersync_referral($1,$2::jsonb) x", [action, JSON.stringify(input)])).state;
    const friendOf = (phone) => one("select candidate_id x from crm.contact_keys where value=$1", ["+91" + phone]);
    const entry = { name: "Synthetic Friend", phone: "9000000801", city: "Pune", preferred_role: "Telesales", experience: "1 year" };

    // Only people who can see the candidate get the link, and there is none until someone asks for it.
    const asha = await lead("Synthetic Asha");
    assert.equal((await referral("recruiter", { id: asha })).code, null);
    for (const actor of ["recruiter2", "marketing"]) await assert.rejects(referral(actor, { id: asha, action: "start" }), { code: "42501" });
    const { code } = await referral("recruiter", { id: asha, action: "start" });
    assert.match(code, /^[0-9a-f]{16}$/);
    assert.equal((await referral("management", { id: asha, action: "start" })).code, code, "the link stays the same");

    assert.equal(await form("check", { code }), "open");
    assert.equal(await form("check", { code: "0".repeat(16) }), "closed");
    for (const bad of [{ name: "A" }, { phone: "12345" }, { phone: "" }]) assert.equal(await form("submit", { code, ...entry, ...bad }), "invalid");
    assert.equal(await one("select count(*)::int x from crm.referrals"), 0);

    // A new lead for the referring candidate's recruiter; anything else in the form is dropped.
    assert.equal(await form("submit", { code, ...entry, contact_status: "Interested", remarks: "x", source_resume_url: "https://example.com/x" }), "ok");
    const friend = await friendOf("9000000801");
    assert.deepEqual(await one(`select jsonb_build_array(c.contact_status,c.fields,a.recruiter,a.reason) x from crm.candidates c
      join crm.assignments a on a.candidate_id=c.id and a.ended_at is null where c.id=$1`, [friend]),
    ["Not Called", { city: "Pune", preferred_role: "Telesales", experience: "1 year" }, "recruiter", "Referred by a friend"]);
    assert.equal(await one("select kind x from crm.sources where candidate_id=$1 order by created_at,kind limit 1", [friend]), "referral");
    assert.equal(await one("select count(*)::int x from crm.conflicts"), 0);

    // The same answer for a known number and a Do Not Call number, and neither is changed or copied here.
    assert.equal(await form("submit", { code, ...entry, name: "Someone Else" }), "ok");
    assert.equal(await one("select name x from crm.candidates where id=$1", [friend]), "Synthetic Friend");
    await db.exec("insert into crm.opt_out values('phone','+919000000802')");
    assert.equal(await form("submit", { code, ...entry, phone: "9000000802" }), "ok");
    assert.equal(await one("select count(*)::int x from crm.contact_keys where value='+919000000802'"), 0);
    assert.deepEqual((await db.query("select outcome from crm.referrals order by created_at,outcome")).rows.map((row) => row.outcome).sort(), ["created", "do_not_call", "exists"]);

    // Who referred whom.
    const mine = await referral("recruiter", { id: friend });
    assert.deepEqual([mine.referred_by.name, mine.referred_by.id], ["Synthetic Asha", asha]);
    assert.equal((await referral("recruiter", { id: asha })).friends, 1);
    assert.equal((await list("recruiter")).length, 3);
    assert.equal((await list("recruiter")).find((row) => row.friend_id === friend).stage, "Not Called");
    assert.deepEqual(await list("recruiter2"), []);
    await assert.rejects(list("marketing"), { code: "42501" });
    // The friend moves to a colleague, who sees only the referrer's lead number.
    await db.query("update crm.assignments set ended_at=now() where candidate_id=$1", [friend]);
    await db.query("insert into crm.assignments(candidate_id,recruiter,actor,reason) values($1,'recruiter2','leader','test')", [friend]);
    const theirs = await referral("recruiter2", { id: friend });
    assert.deepEqual([theirs.referred_by.name, theirs.referred_by.id], [null, null]);
    assert.match(theirs.referred_by.code, /^CS-\d+$/);
    const row = (await list("recruiter2"))[0];
    assert.deepEqual([row.friend_name, row.referrer_name], ["Synthetic Friend", null]);
    await db.query("insert into crm.test_placements values($1,current_date)", [friend]);
    assert.equal((await referral("management", { id: asha })).joined, 1);

    // No recruiter for the referring candidate: the friend waits unassigned.
    await db.query("update crm.assignments set ended_at=now() where candidate_id=$1", [asha]);
    assert.equal(await form("submit", { code, ...entry, phone: "9000000803" }), "ok");
    assert.equal(await one("select count(*)::int x from crm.assignments where candidate_id=$1 and ended_at is null", [await friendOf("9000000803")]), 0);

    // Ten forms a day for each link, then it waits. A stopped link is closed.
    for (let n = 4; n < 10; n += 1) assert.equal(await form("submit", { code, ...entry, phone: "900000081" + n }), "ok");
    assert.equal(await form("submit", { code, ...entry, phone: "9000000829" }), "busy");
    assert.equal(await friendOf("9000000829").catch(() => null), null);
    assert.equal((await referral("management", { id: asha, action: "stop" })).code, null);
    assert.deepEqual([await form("check", { code }), await form("submit", { code, ...entry, phone: "9000000830" })], ["closed", "closed"]);

    for (const role of ["anon", "authenticated"])
      assert.equal(await one("select has_function_privilege($1,'public.careersync_referral(text,jsonb)','execute') x", [role]), false);
    assert.equal(await one("select has_function_privilege('service_role','public.careersync_referral(text,jsonb)','execute') x"), true);
    assert.equal(await one("select has_table_privilege('service_role','crm.referrals','select') x"), false);
  } finally {
    await db.close();
  }
});
