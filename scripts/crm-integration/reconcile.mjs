import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { parseCsv } from "../../src/lib/crm-spreadsheet.ts";

const historical = new Map([
  ["not answered", "Not Answered"],
  ["busy", "Busy"],
  ["callback requested", "Callback Requested"],
  ["interested", "Interested"],
  ["not interested", "Not Interested"],
  ["not looking for job", "Not Looking for Job"],
  ["wrong number", "Wrong Number"],
  ["do not call", "Do Not Call"],
]);

function phone(value) {
  const raw = String(value ?? "").trim();
  const digits = raw.replace(/\D/g, "");
  return /^\+?[0-9 ()-]+$/.test(raw) && /^(91|0)?[6-9][0-9]{9}$/.test(digits)
    ? "+91" + digits.slice(-10)
    : null;
}

function email(value) {
  const raw = String(value ?? "").trim();
  return raw.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw) ? raw.toLowerCase() : null;
}

export function reconcile(sources, ownership = {}) {
  const rows = [];
  const seen = new Map();
  const parents = [];
  const contactCounts = new Map();
  const invalid = [];
  const omissions = [];
  function root(index) {
    let current = index;
    while (parents[current] !== current) {
      parents[current] = parents[parents[current]];
      current = parents[current];
    }
    return current;
  }
  for (const source of sources) {
    if (!/^[a-zA-Z0-9_-]{1,40}$/.test(source.label))
      throw new Error("Use a short non-sensitive source label.");
    source.rows.forEach((row, index) => {
      const ref = { source: source.label, row: index + 1 };
      const contact = [phone(row.phone), phone(row.alternate_phone), email(row.email)];
      for (const key of new Set(contact.filter(Boolean))) {
        contactCounts.set(key, (contactCounts.get(key) ?? 0) + 1);
      }
      const trustedId = source.kind === "backend" ? String(row.account_id ?? "").trim() : "";
      const invalidFields = ["phone", "alternate_phone", "email"].filter(
        (field, i) => String(row[field] ?? "").trim() && !contact[i],
      );
      if (
        !String(row.name ?? "").trim() ||
        (!contact.some(Boolean) && !trustedId) ||
        invalidFields.length
      ) {
        invalid.push({
          ...ref,
          problems: invalidFields.length ? invalidFields : ["missing name or identity"],
        });
        return;
      }
      const owner = String(row.recruiter ?? "")
        .trim()
        .toLowerCase();
      if (owner && !Object.hasOwn(ownership, owner)) omissions.push(ref);
      const position = rows.length;
      const keys = [
        ...new Set(contact.filter(Boolean)),
        ...(trustedId ? ["account:" + trustedId] : []),
      ];
      rows.push({
        ref,
        trustedId,
        doNotCall:
          historical.get(
            String(row.contact_status ?? "")
              .trim()
              .toLowerCase(),
          ) === "Do Not Call",
        status:
          historical.get(
            String(row.contact_status ?? "")
              .trim()
              .toLowerCase(),
          ) ?? "Status Unknown",
        ownerMapped: !!owner && Object.hasOwn(ownership, owner),
        applications: Array.isArray(row.application_ids) ? row.application_ids.length : 0,
        resume: Boolean(row.resume_path),
      });
      parents.push(position);
      for (const key of keys) {
        if (seen.has(key)) parents[root(position)] = root(seen.get(key));
        else seen.set(key, position);
      }
    });
  }
  const groups = new Map();
  rows.forEach((row, index) => {
    const key = root(index);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  });
  const reviews = [];
  const ready = [];
  for (const group of groups.values()) {
    const accountCount = new Set(group.map((row) => row.trustedId).filter(Boolean)).size;
    if (group.length > 1) {
      reviews.push({
        rows: group.map((row) => row.ref),
        distinct_backend_accounts: accountCount,
        preserve_do_not_call: group.some((row) => row.doNotCall),
        application_references: group.reduce((total, row) => total + row.applications, 0),
        resume_references: group.filter((row) => row.resume).length,
      });
    } else {
      const [row] = group;
      ready.push({
        ...row.ref,
        status: row.status,
        ownership_mapped: row.ownerMapped,
        application_references: row.applications,
        resume_references: Number(row.resume),
      });
    }
  }
  return {
    estimated_unique_identity_groups: groups.size,
    unambiguous_unique_candidates: ready.length,
    duplicate_mobile_keys: [...contactCounts].filter(
      ([key, count]) => key.startsWith("+91") && count > 1,
    ).length,
    duplicate_email_keys: [...contactCounts].filter(
      ([key, count]) => key.includes("@") && count > 1,
    ).length,
    conflicting_backend_identity_groups: reviews.filter(
      (group) => group.distinct_backend_accounts > 1,
    ).length,
    invalid_contact_rows: invalid.filter((row) =>
      row.problems.some((field) => ["phone", "alternate_phone", "email"].includes(field)),
    ).length,
    unknown_calling_status_rows: rows.filter((row) => row.status === "Status Unknown").length,
    application_references: rows.reduce((count, row) => count + row.applications, 0),
    restricted_identity_groups: [...groups.values()].filter((group) =>
      group.some((row) => row.doNotCall),
    ).length,
    rows_requiring_manual_review: reviews.reduce((count, group) => count + group.rows.length, 0),
    source_rows: sources.reduce((total, source) => total + source.rows.length, 0),
    ready,
    invalid,
    manual_review: reviews,
    unmapped_ownership: omissions,
  };
}

async function readSource(source, base) {
  if (!source.file) return source;
  const content = await readFile(new URL(source.file, base), "utf8");
  if (source.file.endsWith(".json")) return { ...source, rows: JSON.parse(content) };
  const [headings, ...rows] = parseCsv(content);
  return {
    ...source,
    rows: rows.map((row) =>
      Object.fromEntries(
        Object.entries(source.columns).map(([key, heading]) => [
          key,
          row[headings.indexOf(heading)],
        ]),
      ),
    ),
  };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  if (!process.argv[2]) throw new Error("Pass a local reconciliation configuration file.");
  const config = pathToFileURL(resolve(process.argv[2]));
  const parsed = JSON.parse(await readFile(config, "utf8"));
  const sources = await Promise.all(parsed.sources.map((source) => readSource(source, config)));
  const digest = createHash("sha256")
    .update(JSON.stringify({ sources, ownership: parsed.ownership }))
    .digest("hex");
  console.log(
    JSON.stringify(
      {
        dry_run: true,
        dataset_fingerprint: digest.slice(0, 24),
        ...reconcile(sources, parsed.ownership),
      },
      null,
      2,
    ),
  );
}
