import { readFile } from "node:fs/promises";
import { createSyntheticDatabase, operation } from "../crm-preview/database.mjs";

export { operation };

export async function createIntegrationDatabase() {
  const db = await createSyntheticDatabase();
  await db.exec(`
    create schema auth;
    create table auth.users (id uuid primary key, raw_app_meta_data jsonb not null default '{}');
    create table public.user_roles (user_id uuid not null, role text not null);
    alter table public.applications add column user_id uuid, add column full_name text,
      add column phone text, add column email text, add column resume_path text,
      add column status text, add column cover_letter text, add column updated_at timestamptz;
  `);
  for (const filename of [
    "20261128000100_careersync_actor.sql",
    "20261128000400_careersync_intake.sql",
    "20261129000800_careersync_pilot_resumes.sql",
  ]) {
    await db.exec(
      await readFile(new URL("../../supabase/migrations/" + filename, import.meta.url), "utf8"),
    );
  }
  return db;
}
