import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { operation } from "../scripts/crm-integration/database.mjs";
import { lock, unlock } from "../scripts/crm-backup/lock.mjs";
import { runBackup } from "../scripts/crm-backup/nightly.mjs";
import { BACKUP_PUBLIC_KEY } from "../scripts/crm-backup/public-key.mjs";
import { differences, fileId, statements } from "../scripts/crm-backup/restore.mjs";
import { createCallingFixture, migration } from "./fixtures/calling.mjs";

const { PGlite } = await import("../scripts/crm-preview/node_modules/@electric-sql/pglite/dist/index.js");
const { pgcrypto } = await import("../scripts/crm-preview/node_modules/@electric-sql/pglite/dist/contrib/pgcrypto.js");
const { uuid_ossp } = await import("../scripts/crm-preview/node_modules/@electric-sql/pglite/dist/contrib/uuid_ossp.js");
const pair = () => generateKeyPairSync("rsa", { modulusLength: 4096, publicKeyEncoding: { type: "spki", format: "pem" }, privateKeyEncoding: { type: "pkcs8", format: "pem" } });
// The parts of an empty Supabase project that the CRM uses.
const supabase = `create schema if not exists auth; create schema if not exists storage;
  create table if not exists auth.users(id uuid primary key);
  alter table auth.users add column if not exists email text, add column if not exists raw_app_meta_data jsonb, add column if not exists raw_user_meta_data jsonb,
    add column if not exists created_at timestamptz, add column if not exists encrypted_password text;
  create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
  create table storage.objects(id uuid default gen_random_uuid(),bucket_id text,name text,metadata jsonb,created_at timestamptz default now(),updated_at timestamptz default now());`;

test("the nightly backup is locked, keeps 14 nights, and builds the same CRM again", async () => {
  const { db, lead, one } = await createCallingFixture();
  let restored;
  try {
    await db.exec(supabase);
    // The CRM operation as it is after the WhatsApp migration, which this migration adds to.
    await db.exec(`alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_test_base;
      alter function public.careersync_crm_test_base(text,text,jsonb) set schema crm;
      create function public.careersync_crm(actor_uid text,operation text,input jsonb default '{}') returns jsonb
      language plpgsql security definer set search_path='' as $$
      begin
        if operation='phase2_whatsapp' then return null;
        elsif operation='phase2_whatsapp_inbox' then return null; end if;
        return crm.careersync_crm_test_base(actor_uid,operation,input);
      end; $$;`);
    await db.exec(await migration("20261227010300_local_nightly_backup.sql"));
    await db.exec(`create type public.sample_role as enum ('one','it''s');
      create table public.sample(id bigint generated always as identity primary key,role public.sample_role,tags text[],extra jsonb,"Odd name" numeric,
        doubled bigint generated always as (id*2) stored,check (id>0));
      insert into public.sample(role,tags,extra,"Odd name") values('it''s',array['a,b','"c"',null],'{"big":12345678901234567890,"x":"$copy$ \\\\ \\n हाँ"}',1.10),(null,null,null,null);
      grant select on public.sample to authenticated;
      alter table public.sample enable row level security;
      create policy "read own" on public.sample for select to authenticated using (id=1);
      insert into auth.users(id,email,raw_app_meta_data,encrypted_password) values(gen_random_uuid(),'staff@example.invalid','{}','synthetic-hash');
      insert into storage.buckets values('resumes','resumes',false,null,null);
      insert into storage.objects(bucket_id,name,metadata) values('resumes','folder/synthetic one.pdf','{"mimetype":"application/pdf","size":9}');`);
    const person = await lead("Synthetic 'Quoted' नाम", { calls: ["now()-interval '1 day'"] });

    const { publicKey, privateKey } = pair();
    const saved = new Map();
    const store = {
      set: async (key, value) => { saved.set(key, value); },
      get: async (key) => saved.get(key),
      delete: async (key) => { saved.delete(key); },
      list: async ({ prefix }) => ({ blobs: [...saved.keys()].filter((key) => key.startsWith(prefix)).map((key) => ({ key })) }),
    };
    const env = { CRM_HOSTED_STAGING: "true", SUPABASE_URL: "https://ref.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "sb_secret_synthetic", CRM_HOSTED_STAGING_SUPABASE_REF: "ref" };
    let broken = false;
    const request = async (url, options) => {
      assert.equal(options.headers.apikey, env.SUPABASE_SERVICE_ROLE_KEY);
      const { pathname } = new URL(url);
      if (pathname.startsWith("/storage/")) {
        assert.equal(pathname, "/storage/v1/object/resumes/folder/synthetic%20one.pdf");
        return broken ? new Response("", { status: 500 }) : new Response("%PDF-test");
      }
      const input = JSON.parse(options.body);
      const { rows } = pathname.endsWith("careersync_backup_copy") ? await db.query("select public.careersync_backup_copy()::text as x")
        : await db.query("select public.careersync_backup($1,$2::jsonb)::text as x", [input.action, JSON.stringify(input.input ?? {})]);
      return new Response(rows[0].x);
    };
    const run = () => runBackup({ env, store, fetch: request, publicKey });
    const status = (actor = "management") => operation(db, actor, "phase2_backup_status");

    assert.equal((await runBackup({ env: { ...env, CRM_HOSTED_STAGING_SUPABASE_REF: "other" }, store, fetch: request })).state, "not configured");
    assert.deepEqual([(await status()).late, (await status()).last_at], [true, null]);
    await assert.rejects(status("recruiter"));

    broken = true;
    assert.equal((await run()).state, "failed");
    assert.equal((await status()).error, "A file could not be read (500)");
    broken = false;
    // Out of time: the data is saved, and the files continue at the next try.
    let ticks = 0;
    const late = await runBackup({ env, store, fetch: request, publicKey, clock: () => (ticks += 20_000) });
    assert.deepEqual([late.state, late.error], ["failed", "1 files are still to be copied; continuing in an hour"]);
    assert.deepEqual([...saved.keys()].map((key) => key.slice(-7)), [".locked"]);
    // Fifteen older nights, and a file that only the oldest one still needs.
    for (let day = 1; day <= 15; day += 1) {
      const name = `nightly/2026-01-${String(day).padStart(2, "0")}`;
      saved.set(name + ".locked", new ArrayBuffer(1));
      saved.set(name + ".json", JSON.stringify(day === 1 ? ["old"] : ["shared"]));
    }
    saved.set("files/old", new ArrayBuffer(1)).set("files/shared", new ArrayBuffer(1));
    const result = await run();
    assert.deepEqual([result.state, result.files, result.copies], ["done", 1, 14]);
    const nights = [...saved.keys()].filter((key) => key.endsWith(".locked")).sort();
    assert.deepEqual([nights.length, nights[0]], [14, "nightly/2026-01-03.locked"]);
    assert.deepEqual([saved.has("files/old"), saved.has("files/shared")], [false, true]);
    assert.equal((await run()).state, "not due", "once a night");
    assert.deepEqual([(await status()).late, (await status()).error, (await status()).candidates], [false, null, await one("select count(*)::int x from crm.candidates")]);

    // Locked: nothing readable, and no other key opens it.
    const locked = Buffer.from(saved.get(nights.at(-1)));
    assert.equal(locked.includes("Synthetic"), false);
    assert.throws(() => unlock(locked, pair().privateKey));
    const changed = Buffer.from(locked);
    changed[changed.length - 1] ^= 1;
    assert.throws(() => unlock(changed, privateKey));
    const copy = JSON.parse(unlock(locked, privateKey).toString("utf8"));
    assert.equal(JSON.stringify(copy).includes("synthetic-hash"), false, "no sign-in passwords");
    assert.deepEqual(copy.schema.not_included, []);
    assert.equal(unlock(Buffer.from(saved.get("files/" + fileId(copy.files[0]))), privateKey).toString(), "%PDF-test");
    assert.equal(lock(Buffer.from("x"), BACKUP_PUBLIC_KEY).length > 547, true);

    // Build it again in an empty database, and compare everything.
    restored = new PGlite({ extensions: { pgcrypto, uuid_ossp } });
    await restored.exec("create role anon; create role authenticated; create role service_role;" + supabase);
    await restored.exec(`begin;\n${statements(copy).join(";\n")};\ncommit;`);
    const query = async (sql) => (await restored.query(sql)).rows;
    assert.deepEqual(await differences(query, copy), []);
    await restored.exec("set search_path=public");
    const again = JSON.parse((await restored.query("select public.careersync_backup_copy()::text as x")).rows[0].x);
    for (const part of ["types", "tables", "functions", "constraints", "indexes", "identities", "triggers", "policies", "permissions"])
      assert.deepEqual([...again.schema[part]].sort(), [...copy.schema[part]].sort(), part);
    assert.equal((await operation(restored, "management", "phase2_backup_status")).late, true, "the restored CRM answers");
    assert.equal((await restored.query("select name from crm.candidates where id=$1", [person])).rows[0].name, "Synthetic 'Quoted' नाम");
    await restored.query("delete from crm.call_interactions");
    assert.deepEqual(await differences(query, copy), ["crm.call_interactions"], "a missing row is noticed");

    for (const name of ["careersync_backup(text,jsonb)", "careersync_backup_copy()"])
      assert.equal(await one("select has_function_privilege('authenticated','public.'||$1,'execute') x", [name]), false);
    assert.equal((await readFile(new URL("../scripts/crm-backup/public-key.mjs", import.meta.url), "utf8")).includes("PRIVATE KEY"), false);
  } finally {
    await restored?.close();
    await db.close();
  }
});
