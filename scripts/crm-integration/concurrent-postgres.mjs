import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, open, readFile, unlink, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";

const run = promisify(execFile);
const binary = process.env.CRM_PG_BIN;
const driver = process.env.CRM_PG_DRIVER;
if (!binary || !driver)
  throw new Error("Set CRM_PG_BIN and CRM_PG_DRIVER for a disposable local PostgreSQL test.");
const {
  default: { Client },
} = await import(driver);
const command = (name) => resolve(binary, name + (process.platform === "win32" ? ".exe" : ""));
const work = await mkdtemp(resolve(process.argv[2] ?? "../", "crm-concurrent-"));
const directory = resolve(work, "cluster");
const passwordFile = resolve(work, "init-password");
const password = randomBytes(24).toString("hex");
const socket = createServer();
await new Promise((ok, fail) => socket.listen(0, "127.0.0.1", ok).once("error", fail));
const port = socket.address().port;
await new Promise((ok) => socket.close(ok));
const client = () =>
  new Client({
    host: "127.0.0.1",
    port,
    user: "crm_fixture",
    password,
    database: "postgres",
    statement_timeout: 12000,
  });
const clients = [];
let postgres;
const call = async (db, actor, op, input = {}) =>
  (
    await db.query("select public.careersync_crm($1,$2,$3::jsonb) result", [
      actor,
      op,
      JSON.stringify(input),
    ])
  ).rows[0].result;
async function waitForLock(observer, pid) {
  for (let i = 0; i < 70; i++) {
    const row = (
      await observer.query("select wait_event_type from pg_stat_activity where pid=$1", [pid])
    ).rows[0];
    if (row?.wait_event_type === "Lock") return;
    await delay(40);
  }
  throw new Error("The competing PostgreSQL connection did not wait on a lock.");
}
try {
  await writeFile(passwordFile, password + "\n", { flag: "wx", mode: 0o600 });
  try {
    await run(command("initdb"), [
      "-D",
      directory,
      "-U",
      "crm_fixture",
      "--auth=scram-sha-256",
      "--pwfile=" + passwordFile,
      "--no-locale",
      "--encoding=UTF8",
    ]);
  } finally {
    await unlink(passwordFile);
  }
  const log = await open(resolve(work, "server.log"), "a");
  try {
    postgres = spawn(
      command("postgres"),
      ["-D", directory, "-h", "127.0.0.1", "-p", String(port)],
      {
        windowsHide: true,
        stdio: ["ignore", log.fd, log.fd],
      },
    );
    const launched = postgres;
    await new Promise((ok, fail) => launched.once("spawn", ok).once("error", fail));
  } finally {
    await log.close();
  }
  for (let i = 0; i < 150 && clients.length === 0; i++) {
    const connection = client();
    if (postgres.exitCode !== null)
      throw new Error("PostgreSQL exited during startup. See " + resolve(work, "server.log"));
    try {
      await connection.connect();
      clients.push(connection);
    } catch {
      await connection.end().catch(() => {});
      await delay(100);
    }
  }
  if (clients.length !== 1) throw new Error("Loopback PostgreSQL did not become ready.");
  for (let i = 0; i < 2; i++) {
    const connection = client();
    await connection.connect();
    clients.push(connection);
  }
  const [owner, a, b] = clients;
  await owner.query(
    "create role anon; create role authenticated; create role service_role; create table public.applications(id uuid primary key)",
  );
  for (const file of ["20261128000200_careersync_crm.sql", "20261129000700_careersync_pilot.sql"]) {
    await owner.query(
      await readFile(new URL("../../supabase/migrations/" + file, import.meta.url), "utf8"),
    );
  }
  await owner.query(`insert into crm.members(uid,role,team,label) values
    ('lead','leader','North','Lead'),('a','recruiter','North','Recruiter A'),('b','recruiter','North','Recruiter B');
    update crm.pilot_control set mode='full'`);
  await a.query("set role service_role");
  await b.query("set role service_role");
  const pid = (await b.query("select pg_backend_pid() pid")).rows[0].pid;
  assert.notEqual(pid, (await a.query("select pg_backend_pid() pid")).rows[0].pid);
  async function race(first, second) {
    await a.query("begin");
    const left = await first();
    const right = second().then(
      (value) => ({ value }),
      (error) => ({ error }),
    );
    try {
      await waitForLock(owner, pid);
    } finally {
      await a.query("commit");
    }
    return [left, await right];
  }
  const contact = { name: "Synthetic Candidate", phone: "9876543210" };
  {
    const [left, right] = await race(
      () => call(a, "lead", "create", contact),
      () => call(b, "lead", "create", { ...contact, phone: "+91 9876543210" }),
    );
    assert.equal(left, "created");
    assert.equal(right.value, "review");
    assert.equal((await owner.query("select count(*)::int n from crm.contact_keys")).rows[0].n, 1);
    assert.equal((await owner.query("select count(*)::int n from crm.candidates")).rows[0].n, 1);
    console.log(
      "PASS concurrent normalized creation, second connection blocked, single canonical contact",
    );
  }
  const [candidate] = await call(a, "lead", "list");
  const id = candidate.id;
  const params = { id, recruiter: "a", reason: "first allocation" };
  {
    const [left, right] = await race(
      () => call(a, "lead", "assign", params),
      () => call(b, "lead", "assign", { ...params, recruiter: "b" }),
    );
    assert.equal(left, "saved");
    assert.equal(right.value, "already assigned");
    assert.equal(
      await call(b, "lead", "assign", {
        ...params,
        recruiter: "b",
        reassign: true,
        reason: "reviewed handover",
      }),
      "saved",
    );
    const assignments = (await call(a, "lead", "detail", { id })).assignments;
    assert.equal(assignments.filter((row) => row.ended_at === null).length, 1);
    assert.equal(
      assignments.find((row) => row.recruiter === "a").ended_reason,
      "reviewed handover",
    );
    console.log("PASS concurrent allocation and reassignment history");
  }
  const batch = (values) => ({
    batch: randomUUID(),
    filename: "fixture.csv",
    offset: 0,
    total: 1,
    rows: [values],
  });
  {
    const one = batch({ name: "Synthetic Import", email: "RACE@example.invalid" });
    const two = batch({ name: "Second Import", email: "race@example.invalid" });
    const [left, right] = await race(
      () => call(a, "lead", "import", one),
      () => call(b, "lead", "import", two),
    );
    assert.deepEqual(left, ["created"]);
    assert.deepEqual(right.value, ["review"]);
    assert.deepEqual(await call(a, "lead", "import", one), ["created"]);
    assert.equal((await owner.query("select count(*)::int n from crm.candidates")).rows[0].n, 2);
    console.log("PASS simultaneous import canonical dedupe and idempotent retry");
  }
  {
    const [left, right] = await race(
      () => call(a, "lead", "status", { id, status: "Do Not Call" }),
      () => call(b, "lead", "status", { id, status: "Interested" }),
    );
    assert.equal(left, "saved");
    assert.equal(right.error.code, "42501");
    assert.equal((await call(b, "lead", "detail", { id })).restriction, "Do Not Call");
    console.log("PASS concurrent opt-out prevents later reactivation");
  }
  {
    const before = (
      await owner.query(
        "select (select count(*) from crm.candidates) candidates,(select count(*) from crm.import_rows) rows,(select count(*) from crm.sources) sources,(select count(*) from crm.audit) audit,(select count(*) from crm.contact_keys) contacts,(select count(*) from crm.imports) imports",
      )
    ).rows[0];
    await a.query("begin");
    assert.deepEqual(
      await call(
        a,
        "lead",
        "import",
        batch({ name: "Failure Fixture", email: "rollback@example.invalid" }),
      ),
      ["created"],
    );
    await assert.rejects(() => a.query("select 1/0"), { code: "22012" });
    await a.query("rollback");
    const after = (
      await owner.query(
        "select (select count(*) from crm.candidates) candidates,(select count(*) from crm.import_rows) rows,(select count(*) from crm.sources) sources,(select count(*) from crm.audit) audit,(select count(*) from crm.contact_keys) contacts,(select count(*) from crm.imports) imports",
      )
    ).rows[0];
    assert.deepEqual(after, before);
    console.log(
      "PASS failed transaction rolls back candidates, keys, sources, audit, and batch rows",
    );
  }
  console.log(
    (await owner.query("show server_version")).rows[0].server_version +
      " using independent loopback backend PIDs",
  );
} finally {
  await Promise.allSettled(clients.map((value) => value.end()));
  if (postgres && postgres.exitCode === null) {
    try {
      await run(command("pg_ctl"), ["-D", directory, "-m", "fast", "-w", "stop"]);
    } catch (error) {
      postgres.kill();
      throw error;
    }
  }
}
