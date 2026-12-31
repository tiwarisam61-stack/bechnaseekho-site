import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { unlock } from "./lock.mjs";

const quoted = (text) => {
  let tag = "$copy$";
  while (text.includes(tag)) tag = `$copy${Math.random().toString(36).slice(2, 8)}$`;
  return tag + text + tag;
};

/** The statements that build the CRM again in an empty Supabase project, in order. */
export function statements(copy) {
  const { schema } = copy;
  const fill = (table, columns, rows) => `insert into ${table} (${columns}) overriding system value select ${columns} from json_populate_recordset(null::${table},${quoted(rows)}::json)`;
  return [
    "set search_path=''", "set check_function_bodies=off", "set timezone='UTC'",
    "create schema if not exists extensions", "create extension if not exists pgcrypto with schema extensions",
    'create extension if not exists "uuid-ossp" with schema extensions',
    ...schema.spaces.map((name) => `create schema if not exists "${name}"`),
    ...schema.types, ...schema.sequences.map((item) => item.create), ...schema.tables, ...schema.functions,
    // Staff sign-in accounts come back without passwords.
    fill("auth.users", "id,email,raw_app_meta_data,raw_user_meta_data,created_at", copy.users) + " on conflict do nothing",
    fill("storage.buckets", "id,name,public,file_size_limit,allowed_mime_types", copy.buckets) + " on conflict do nothing",
    ...copy.tables.filter((table) => table.count > 0).map((table) => fill(`"${table.space}"."${table.name}"`, table.columns, table.rows)),
    ...schema.constraints, ...schema.indexes, ...schema.sequences.map((item) => item.set), ...schema.identities,
    ...schema.triggers, ...schema.permissions, ...schema.policies,
  ];
}

/** Compares every table with the count and checksum taken when the backup was made. Returns the tables that differ. */
export async function differences(query, copy) {
  await query("set timezone='UTC'");
  await query("set datestyle='ISO, MDY'");
  const wrong = [];
  for (const table of copy.tables) {
    const [row] = await query(`select count(*)::int as count,coalesce(md5(string_agg(md5(x::text),'' order by md5(x::text))),'') as hash from (select ${table.columns} from "${table.space}"."${table.name}") x`);
    if (row.count !== table.count || row.hash !== table.hash) wrong.push(`${table.space}.${table.name}`);
  }
  return wrong;
}

export const fileId = (file) => createHash("sha256").update(JSON.stringify([file.bucket, file.name, file.size, file.changed])).digest("hex");

// node scripts/crm-backup/restore.mjs <private key> <night.locked> <folder of locked files> <new folder>
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [keyFile, nightFile, filesFolder, outFolder] = process.argv.slice(2);
  if (!outFolder) throw new Error("Usage: restore.mjs <private key> <night.locked> <files folder> <new folder>");
  const key = await readFile(keyFile, "utf8");
  const copy = JSON.parse(unlock(await readFile(nightFile), key).toString("utf8"));
  const out = resolve(outFolder);
  await mkdir(out);
  await writeFile(resolve(out, "restore.sql"), `begin;\n${statements(copy).join(";\n")};\ncommit;\n`);
  for (const file of copy.files) {
    const target = resolve(out, "files", file.bucket, file.name);
    if (!target.startsWith(resolve(out, "files") + sep)) throw new Error("Unsafe file name in the backup.");
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, unlock(await readFile(resolve(filesFolder, fileId(file))), key));
  }
  console.log(`Made at ${copy.made_at}: ${copy.tables.length} tables, ${copy.files.length} files.`);
  if (copy.schema.not_included.length) console.log("Not in the backup:", copy.schema.not_included.join(", "));
}
