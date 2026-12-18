import { readFile } from "node:fs/promises";
const { PGlite } = await import(process.env.CRM_PGLITE_MODULE || "@electric-sql/pglite");
const migration = await readFile(
  new URL("../../supabase/migrations/20261128000200_careersync_crm.sql", import.meta.url),
  "utf8",
);

export async function createSyntheticDatabase({ pilot = true } = {}) {
  const db = new PGlite();
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create table public.applications(id uuid primary key);
    insert into public.applications values ('10000000-0000-4000-8000-000000000001');
  `);
  await db.exec(migration);
  await db.exec(`
    insert into crm.members(uid,role,team,label,active) values
      ('management','management','North','Synthetic Management',true),
      ('leader','leader','North','Synthetic Team Leader',true),
      ('recruiter','recruiter','North','Synthetic Recruiter',true),
      ('recruiter2','recruiter','North','Synthetic Recruiter Two',true),
      ('marketing','marketing','North','Synthetic Marketing',true),
      ('disabled','recruiter','North','Disabled Employee',false),
      ('other','leader','South','Other Team Leader',true)
  `);
  if (pilot) {
    await db.exec(
      await readFile(
        new URL("../../supabase/migrations/20261129000700_careersync_pilot.sql", import.meta.url),
        "utf8",
      ),
    );
    await db.exec("update crm.pilot_control set mode='full'");
  }
  return db;
}

export async function operation(db, actor, op, input = {}) {
  const { rows } = await db.query("select public.careersync_crm($1,$2,$3::jsonb) as result", [
    actor,
    op,
    JSON.stringify(input),
  ]);
  return rows[0].result;
}
