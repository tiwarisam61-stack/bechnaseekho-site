import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createIntegrationDatabase, operation } from "../scripts/crm-integration/database.mjs";

test("new recruiter resumes are queued for the website, sent once, and retried on failure", async () => {
  const db = await createIntegrationDatabase();
  try {
    // Stand-in for the staging candidate numbering layer.
    await db.exec(`
      alter table crm.candidates add column candidate_number numeric;
      create function crm.candidate_code(number numeric) returns text language sql immutable set search_path='' as $$
        select case when number is null then null else 'CS-' || number::text end $$;
    `);
    await operation(db, "management", "create", { name: "Synthetic Website Resume", phone: "9000000981", email: "synthetic.website@example.test" });
    const candidate = (await db.query("select id from crm.candidates where name='Synthetic Website Resume'")).rows[0].id;
    await db.query("update crm.candidates set candidate_number=1042, fields=fields||'{\"city\":\"Synthetic City\"}' where id=$1", [candidate]);
    await db.query("update crm.assignments set ended_at=now(), ended_reason='test' where candidate_id=$1 and ended_at is null", [candidate]);
    await db.query("insert into crm.assignments(candidate_id,recruiter,actor,reason) values($1,'recruiter','management','test')", [candidate]);

    // A resume that existed before the migration is not queued.
    await db.query("insert into crm.resume_references(object_path,candidate_id) values($1,$2)",
      [`crm-recruiter/${candidate}/00000000-0000-4000-8000-000000000001.pdf`, candidate]);
    await db.exec(await readFile(new URL("../supabase/migrations/20261221007800_local_website_resume_sync.sql", import.meta.url), "utf8"));

    const path = `crm-recruiter/${candidate}/0f8fad5b-d9cb-469f-a165-70867728950e.pdf`;
    await db.query("insert into crm.resume_references(object_path,candidate_id) values($1,$2)", [path, candidate]);
    // Other resume folders (candidate portal, intake) are not queued.
    await db.query("insert into crm.resume_references(object_path,candidate_id) values('portal/synthetic.pdf',$1)", [candidate]);
    const queued = (await db.query("select object_path,status,recruiter from crm.website_resume_sync")).rows;
    assert.deepEqual(queued, [{ object_path: path, status: "pending", recruiter: "recruiter" }]);

    const claim = async () => (await db.query("select public.careersync_website_resume_claim(5) as r")).rows[0].r;
    const result = async (delivered, code = null) =>
      (await db.query("select public.careersync_website_resume_result($1,$2,$3) as r", [path, delivered, code])).rows[0].r;

    const [item] = await claim();
    assert.equal(item.object_path, path);
    assert.equal(item.file_id, "0f8fad5b-d9cb-469f-a165-70867728950e");
    assert.equal(item.candidate_code, "CS-1042");
    assert.equal(item.name, "Synthetic Website Resume");
    assert.equal(item.email, "synthetic.website@example.test");
    assert.ok(item.phone.endsWith("9000000981"));
    assert.equal(item.city, "Synthetic City");
    assert.deepEqual(await claim(), [], "a claimed resume is leased, not handed out twice");

    // Website down: back to pending, due again later.
    assert.equal(await result(false, "website_503"), "pending");
    const waiting = (await db.query("select last_error, next_attempt_at > now() as later from crm.website_resume_sync")).rows[0];
    assert.deepEqual(waiting, { last_error: "website_503", later: true });
    assert.deepEqual(await claim(), [], "not retried before its time");

    await db.query("update crm.website_resume_sync set next_attempt_at=now()");
    assert.equal((await claim()).length, 1, "retried when due");
    assert.equal(await result(true), "sent");
    assert.equal(await result(true), null, "a sent resume is not changed again");
    assert.equal((await db.query("select count(*)::int as n from crm.audit where action='copied resume to BechNaSeekho website'")).rows[0].n, 1);

    // After 8 failed tries it stops and is marked failed.
    const second = `crm-recruiter/${candidate}/1f8fad5b-d9cb-469f-a165-70867728950e.pdf`;
    await db.query("insert into crm.resume_references(object_path,candidate_id) values($1,$2)", [second, candidate]);
    let last;
    for (let attempt = 1; attempt <= 8; attempt++) {
      await db.query("update crm.website_resume_sync set next_attempt_at=now() where object_path=$1", [second]);
      assert.equal((await claim()).length, 1);
      last = (await db.query("select public.careersync_website_resume_result($1,false,'website_unreachable') as r", [second])).rows[0].r;
    }
    assert.equal(last, "failed");

    // Browsers and signed-in users cannot reach the queue.
    for (const role of ["anon", "authenticated"]) {
      const allowed = (await db.query(`select has_function_privilege('${role}','public.careersync_website_resume_claim(integer)','execute') as a,
        has_function_privilege('${role}','public.careersync_website_resume_result(text,boolean,text)','execute') as b`)).rows[0];
      assert.deepEqual(allowed, { a: false, b: false }, role);
    }
  } finally {
    await db.close();
  }
});
