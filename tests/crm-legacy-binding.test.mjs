import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createSyntheticDatabase } from "../scripts/crm-preview/database.mjs";

test("legacy binding requires manual approval, protects mappings, and keeps existing account IDs", async () => {
  const db = await createSyntheticDatabase();
  try {
    await db.exec(`
      create schema auth;
      create type public.app_role as enum ('candidate','company','admin');
      create table auth.users (id uuid primary key, raw_app_meta_data jsonb, raw_user_meta_data jsonb);
      create table public.user_roles (user_id uuid, role public.app_role, primary key(user_id,role));
      alter table public.applications add column status text, add column cover_letter text, add column updated_at timestamptz;
      insert into auth.users values
        ('40000000-0000-4000-8000-000000000001','{}','{"role":"admin"}'),
        ('40000000-0000-4000-8000-000000000002','{}','{"role":"company"}'),
        ('40000000-0000-4000-8000-000000000003','{}','{"careersync_external_user_id":"old-untrusted"}');
    `);
    for (const migration of [
      "20261128000100_careersync_actor.sql",
      "20261128000300_careersync_reviewed_bindings.sql",
    ]) {
      await db.exec(
        await readFile(new URL("../supabase/migrations/" + migration, import.meta.url), "utf8"),
      );
    }
    const companyId = "40000000-0000-4000-8000-000000000002";
    await db.exec("set role authenticated");
    await assert.rejects(() => db.query("select crm.apply_reviewed_binding($1)", [companyId]), {
      code: "42501",
    });
    await db.exec("reset role");
    await assert.rejects(() => db.query("select crm.apply_reviewed_binding($1)", [companyId]), {
      code: "P0002",
    });
    await assert.rejects(
      () =>
        db.query(
          `
      insert into crm.legacy_binding_reviews(profile_id,firebase_uid,approved_role,reviewer,approver,evidence_ref)
      values ($1,'reviewed-company','company','operator','OPERATOR','synthetic review')
    `,
          [companyId],
        ),
      { code: "23514" },
    );
    await db.query(
      `
      insert into crm.legacy_binding_reviews(profile_id,firebase_uid,approved_role,reviewer,approver,evidence_ref)
      values ($1,'reviewed-company','company','reviewer-one','reviewer-two','synthetic review')
    `,
      [companyId],
    );
    await db.query("select crm.apply_reviewed_binding($1)", [companyId]);
    await db.query("select crm.apply_reviewed_binding($1)", [companyId]);
    assert.deepEqual(
      (await db.query("select * from public.careersync_actor('reviewed-company')")).rows,
      [{ profile_id: companyId, actor_role: "company" }],
    );
    assert.deepEqual(
      (await db.query("select * from public.careersync_actor('old-untrusted')")).rows,
      [],
    );
    assert.equal(
      (await db.query("select count(*)::int as count from public.user_roles")).rows[0].count,
      1,
    );
  } finally {
    await db.close();
  }
});
