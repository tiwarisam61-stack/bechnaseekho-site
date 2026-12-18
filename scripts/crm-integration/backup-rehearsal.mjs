import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import JSZip from "jszip";
import { createIntegrationDatabase, operation } from "./database.mjs";

const { PGlite } = await import(
  process.env.CRM_PGLITE_MODULE ||
    new URL("../crm-preview/node_modules/@electric-sql/pglite/dist/index.js", import.meta.url)
);
const work = await mkdtemp(resolve(process.argv[2] ?? "../", "careersync-backup-"));
const fixtureId = "60000000-0000-4000-8000-000000000001";
const app = "60000000-0000-4000-8000-000000000002";
const object = "synthetic-backup/synthetic.pdf";
const file = Buffer.from("%PDF-1.4\n% Synthetic object integrity fixture\n");
const hash = (value) => createHash("sha256").update(value).digest("hex");
const snapshot = async (db) =>
  (
    await db.query(`
  select (select count(*)::int from crm.candidates) candidate_count,
    (select count(*)::int from public.applications) application_count,
    (select count(*)::int from crm.application_status c join public.applications a on a.id=c.application_id) application_links,
    (select count(*)::int from crm.resume_references) resume_links
`)
  ).rows[0];

const db = await createIntegrationDatabase();
try {
  await db.exec("update crm.intake_config set enabled=true,team='North'");
  await db.query(
    "insert into auth.users values($1,jsonb_build_object('careersync_firebase_uid','backup-fixture'))",
    [fixtureId],
  );
  await db.query(
    "select public.careersync_web_intake('resume',$1,'backup-fixture','{\"name\":\"Backup fixture\"}',$1)",
    [object],
  );
  await db.query(
    "insert into public.applications(id,user_id,full_name,email) values($1,$2,'Backup fixture','test@example.invalid')",
    [app, fixtureId],
  );
  const expected = await snapshot(db);
  const data = await db.dumpDataDir("gzip");
  const dataBytes = Buffer.from(await data.arrayBuffer());
  const archive = new JSZip();
  archive.file(object, file);
  const resumeBackup = await archive.generateAsync({ type: "nodebuffer" });
  const manifest = {
    ...expected,
    database_sha256: hash(dataBytes),
    resume_archive_sha256: hash(resumeBackup),
    objects: [{ key: object, bytes: file.length, sha256: hash(file) }],
  };
  await writeFile(resolve(work, "database.tar.gz"), dataBytes);
  await writeFile(resolve(work, "resumes.zip"), resumeBackup);
  await writeFile(resolve(work, "manifest.json"), JSON.stringify(manifest, null, 2));
  const restoredBytes = await readFile(resolve(work, "database.tar.gz"));
  assert.equal(hash(restoredBytes), manifest.database_sha256);
  const restored = new PGlite({ loadDataDir: new Blob([restoredBytes]) });
  try {
    assert.deepEqual(await snapshot(restored), expected);
    const zipBytes = await readFile(resolve(work, "resumes.zip"));
    assert.equal(hash(zipBytes), manifest.resume_archive_sha256);
    const copies = await JSZip.loadAsync(zipBytes);
    const restoredObject = await copies.file(object).async("nodebuffer");
    assert.equal(hash(restoredObject), manifest.objects[0].sha256);
    assert.equal(
      (await operation(restored, "management", "dashboard")).total,
      expected.candidate_count,
    );
    await restored.exec("update crm.intake_config set enabled=false");
    await restored.query(
      "insert into public.applications(id,user_id,full_name) values(gen_random_uuid(),$1,'After rollback')",
      [fixtureId],
    );
    assert.deepEqual(await snapshot(restored), {
      ...expected,
      application_count: expected.application_count + 1,
    });
    console.log(
      JSON.stringify({
        database: "restored",
        resume: "checksums matched",
        disable: "application still persisted",
        counts: expected,
      }),
    );
  } finally {
    await restored.close();
  }
} finally {
  await db.close();
}
