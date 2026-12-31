import { createHash } from "node:crypto";
import { lock } from "./lock.mjs";
import { BACKUP_PUBLIC_KEY } from "./public-key.mjs";

// Nightly CRM backup, due from 2:00 AM IST. It looks every hour, so a failed night is tried again an hour later.
// Everything is locked with a public key before it is stored; only the owner's private key opens it.
// It is packaged for the CRM's own Netlify site only (see docs/crm-backup.md), not for the website.

export const config = { schedule: "35 * * * *" };
const KEEP = 14;
// Netlify stops the job after 30 seconds. Files not reached by then are copied an hour later.
const FILE_TIME = 14_000;
const FILES_AT_ONCE = 5;

export async function runBackup({ env, store, fetch: request = fetch, publicKey = BACKUP_PUBLIC_KEY, clock = Date.now }) {
  const base = env.SUPABASE_URL?.replace(/\/$/, ""), key = env.SUPABASE_SERVICE_ROLE_KEY, ref = env.CRM_HOSTED_STAGING_SUPABASE_REF;
  if (env.CRM_HOSTED_STAGING !== "true" || !base || !key || !ref || new URL(base).hostname !== `${ref}.supabase.co`) return { state: "not configured" };
  const headers = { apikey: key, ...(key.startsWith("sb_") ? {} : { Authorization: `Bearer ${key}` }) };
  const call = async (name, body) => {
    const response = await request(`${base}/rest/v1/rpc/${name}`, { method: "POST", headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify(body), signal: AbortSignal.timeout(12_000) });
    if (!response.ok) throw new Error(`Database answered ${response.status}`);
    return response;
  };
  const turn = await (await call("careersync_backup", { action: "begin" })).json();
  if (!turn.due) return { state: "not due" };
  const finish = (input) => call("careersync_backup", { action: "finish", input: { id: turn.id, ...input } });
  try {
    const started = clock();
    const text = await (await call("careersync_backup_copy", {})).text();
    const copy = JSON.parse(text);
    const candidates = copy.tables?.find((t) => t.space === "crm" && t.name === "candidates")?.count;
    if (copy.version !== 1 || !(candidates >= 0)) throw new Error("The copy was not complete");
    const files = copy.files.map((file) => ({ ...file,
      id: createHash("sha256").update(JSON.stringify([file.bucket, file.name, file.size, file.changed])).digest("hex") }));
    const locked = lock(Buffer.from(text), publicKey);
    await store.set(`nightly/${turn.day}.locked`, toArrayBuffer(locked));

    // A file is copied once and shared by the nights that contain it.
    const have = new Set((await store.list({ prefix: "files/" })).blobs.map((blob) => blob.key.slice(6)));
    const missing = files.filter((item) => !have.has(item.id));
    const copyFile = async (file) => {
      const path = [file.bucket, ...file.name.split("/")].map(encodeURIComponent).join("/");
      const response = await request(`${base}/storage/v1/object/${path}`, { headers, signal: AbortSignal.timeout(10_000) });
      if (!response.ok) throw new Error(`A file could not be read (${response.status})`);
      await store.set(`files/${file.id}`, toArrayBuffer(lock(Buffer.from(await response.arrayBuffer()), publicKey)));
    };
    while (missing.length && clock() - started < FILE_TIME) await Promise.all(missing.splice(0, FILES_AT_ONCE).map(copyFile));
    if (missing.length) throw new Error(`${missing.length} files are still to be copied; continuing in an hour`);
    // Which files this night needs, by number only: no names.
    await store.set(`nightly/${turn.day}.json`, JSON.stringify(files.map((file) => file.id)));

    // Old nights go only after a good one, and never by age alone.
    const nights = (await store.list({ prefix: "nightly/" })).blobs.map((blob) => blob.key);
    const complete = nights.filter((name) => name.endsWith(".json")).map((name) => name.slice(8, -5)).sort().reverse();
    const kept = complete.slice(0, KEEP);
    const needed = new Set();
    for (const day of kept) for (const id of JSON.parse(await store.get(`nightly/${day}.json`))) needed.add(id);
    for (const name of nights) if (name.slice(8, 18) < kept.at(-1)) await store.delete(name);
    for (const id of have) if (!needed.has(id)) await store.delete(`files/${id}`);

    await finish({ state: "done", bytes: locked.length, files: files.length, copies: kept.length, candidates });
    return { state: "done", bytes: locked.length, files: files.length, copies: kept.length };
  } catch (error) {
    const reason = String(error?.message ?? error).slice(0, 200);
    await finish({ state: "failed", error: reason }).catch(() => {});
    return { state: "failed", error: reason };
  }
}

function toArrayBuffer(buffer) {
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
}

export default async function crmNightlyBackup() {
  const { getStore } = await import("@netlify/blobs");
  const result = await runBackup({ env: process.env, store: getStore({ name: "crm-backups", consistency: "strong" }) });
  (result.state === "failed" ? console.error : console.log)("[crm-nightly-backup]", JSON.stringify(result));
  return new Response(result.state, { status: result.state === "failed" ? 500 : 200 });
}
