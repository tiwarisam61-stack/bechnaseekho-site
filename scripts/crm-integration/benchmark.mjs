import { readFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { randomUUID } from "node:crypto";
import { createSyntheticDatabase, operation } from "../crm-preview/database.mjs";

async function sample(action) {
  await action();
  const elapsed = [];
  for (let i = 0; i < 7; i++) {
    const from = performance.now();
    await action();
    elapsed.push(performance.now() - from);
  }
  elapsed.sort((a, b) => a - b);
  return { median_ms: +elapsed[3].toFixed(2), max_ms: +elapsed.at(-1).toFixed(2) };
}

const inspectPlans = process.argv.includes("--plans");
for (const size of inspectPlans ? [100_000] : [10_000, 50_000, 100_000]) {
  const db = await createSyntheticDatabase({ pilot: process.argv[2] !== "--baseline" });
  try {
    await db.query(
      `insert into crm.candidates(name,team,submitted_by,fields,contact_status,created_at)
      select 'Synthetic Candidate '||n,'North','leader',
        jsonb_build_object('city',case when n%5=0 then 'Pune' else 'Noida' end,'qualification','Synthetic degree'),
        case when n%3=0 then 'Status Unknown' else 'Not Called' end,
        now()+n*interval '1 second'
      from generate_series(1,$1::int) n`,
      [size],
    );
    await db.exec(`
      insert into crm.contact_keys
        select 'email',replace(lower(name),' ','-')||'@example.invalid',id from crm.candidates;
      insert into crm.sources(kind,source_id,candidate_id)
        select 'import',id::text,id from crm.candidates;
      insert into crm.assignments(candidate_id,recruiter,actor,reason)
        select id,'recruiter','leader','Synthetic benchmark' from crm.candidates where right(name,1) in ('0','4','8');
      analyze;
    `);
    if (inspectPlans) {
      const source = await readFile(
        new URL("../../supabase/migrations/20261129000700_careersync_pilot.sql", import.meta.url),
        "utf8",
      );
      const from = source.indexOf("with excluded as materialized (");
      const sql = source
        .slice(from)
        .split(String.fromCharCode(36).repeat(2) + ";")[0]
        .trim()
        .replace(/;$/, "");
      const result = [];
      for (const role of ["management", "leader", "recruiter"]) {
        const uid = role;
        const scoped = sql
          .replaceAll("caller.role", "'" + role + "'")
          .replaceAll("caller.team", "'North'")
          .replaceAll("caller.uid", "'" + uid + "'");
        const explain = (await db.query("explain (analyze,buffers,format json) " + scoped)).rows[0][
          "QUERY PLAN"
        ][0];
        const nodes = [];
        function visit(node) {
          nodes.push({
            node: node["Node Type"],
            relation: node["Relation Name"],
            index: node["Index Name"],
            rows: node["Actual Rows"],
            loops: node["Actual Loops"],
          });
          for (const child of node.Plans ?? []) visit(child);
        }
        visit(explain.Plan);
        result.push({
          role,
          candidates: size,
          timing: await sample(() => operation(db, uid, "dashboard")),
          execution_ms: explain["Execution Time"],
          nodes,
        });
      }
      console.log(JSON.stringify(result, null, 2));
      continue;
    }
    const call = (op, input = {}) => operation(db, "management", op, input);
    const one = (await call("list")).at(-1);
    const position = { after: one.created_at, after_id: one.id };
    const email = "synthetic-candidate-" + size + "@example.invalid";
    let attempt = 0;
    const row = {
      candidates: size,
      name_search: await sample(() => call("list", { q: "Candidate " + Math.floor(size / 2) })),
      dashboard: await sample(() => call("dashboard")),
      next_page: await sample(() => call("list", position)),
      duplicate_preview: await sample(() =>
        call("preview", { rows: [{ name: "Synthetic Duplicate", email }] }),
      ),
      import_50_records: await sample(() => {
        attempt++;
        return call("import", {
          batch: randomUUID(),
          filename: "synthetic.csv",
          offset: 0,
          total: 50,
          rows: Array.from({ length: 50 }, (_, i) => ({
            name: "Synthetic import " + i,
            email: "bench-" + attempt + "-" + i + "@example.invalid",
          })),
        });
      }),
    };
    row.storage = (
      await db.query(`select
        sum(pg_table_size(c.oid))::int tables_bytes,
        sum(pg_indexes_size(c.oid))::int indexes_bytes,
        pg_database_size(current_database())::int database_bytes
      from pg_class c join pg_namespace n on c.relnamespace=n.oid
      where n.nspname='crm' and c.relkind='r'`)
    ).rows[0];
    console.log(JSON.stringify(row));
  } finally {
    await db.close();
  }
}
