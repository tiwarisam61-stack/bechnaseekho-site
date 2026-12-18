# CareerSync CRM Phase 1

## Synthetic local preview

Use Node 22. Install the repository dependencies and the isolated preview
dependency, then start the preview from the feature checkout.

```powershell
npm ci --prefix scripts/crm-preview
node scripts/crm-preview/server.mjs
```

The repository root needs its npm-locked application dependencies. See the build results in the integration readiness report for the verification status.

Open http://127.0.0.1:5193/crm. The fixture selector lets you exercise CRM roles and
denial cases. The preview is a separate loopback-only Vite process with its own
in-memory PostgreSQL WASM database. Restarting resets the database. It uses no
Firebase, Supabase or Netlify credentials. The app API never imports the preview
auth mechanism. Run the automated fixtures from the repository root with
`node --test tests/*.test.mjs`.

The native esbuild binary can fail with Windows directory traversal restrictions
in a managed sandbox. Preview QA in this workspace used the WASM esbuild API in
the disposable runtime. Ordinary local installations use the normal preview
command above.

## Data and access

- CRM records use stable UUIDs. The contact registry is authoritative for mobile
  and email. Profile attributes live separately, supported by source provenance.
- CRM membership controls role and team access. Management can disable or enable
  existing non-management memberships. Team leads scope to their team, recruiters
  scope to active assignments, and marketing sees only its own submissions with
  contact keys hidden.
- PostgreSQL transactions guard duplicate creation and assignments. Review records
  retain the proposed submission so it can be resolved without overwriting the
  candidate. Review can link a source or dismiss the conflict. Merging and approved
  shared-number exceptions need a separately controlled workflow.
- Imports stage in the browser, process in batches of 50, record row outcomes and
  reject changed rows submitted under an existing batch identity. XLSX imports
  read the first worksheet and ignore formulas. Results avoid embedding candidate
  contact values. Retry a failed operation from the current import screen.
- Candidate application states are scoped to existing application IDs. Assignment,
  contact and restriction states are independent. Historical imports default to
  Status Unknown and records with selected or joined applications are excluded
  from fresh counts.
- The CRM API returns 404 by default in production. Approved pilot access requires both the transport flag and database pilot controls described in the pilot runbook. Development API access requires an
  explicit local enable flag, a loopback Supabase URL, a valid Firebase token,
  and an active role in PostgreSQL. The browser never receives a service role key.

## Production readiness checklist

- [ ] Reconcile legacy Firebase, Supabase account and company ownership records
      under the reviewed binding procedure in README_CAREERSYNC_AUTH.md.
- [ ] Prove registration, login, application history and creation, company access,
      resume downloads and existing dashboards on an independently authorized
      Firebase and Supabase environment.
- [ ] Reconcile historic candidate identity and opt-outs before attaching live
      records. Generate a conflict report first. Reuse existing application and
      resume IDs, link candidate sources by verified identifiers and maintain
      unknown contact status when history is unclear.
- [ ] Wire and test the existing website registration, resume and application
      intake to the reviewed candidate links. The local CRM currently supports
      manual entry, import and explicit reviewed sources. The integration migration captures new application rows, and the isolated
      website handlers capture registration and upload events. Rehearse those flows
      with an authorized Firebase and Supabase Storage environment before rollout.
- [x] Align the root npm lockfile and verify the clean Node 22 Netlify build.
- [ ] Resolve remaining legacy lint and type diagnostics, test independent
      Supabase transactions, and validate live-sized resource estimates in isolation.
- [ ] Rehearse database and separate private resume-object backups in isolation.
      Record baseline totals and relationship counts. Capture and verify the
      encrypted object manifest and test recovery before any live cutover.
- [ ] Obtain explicit approval for production migrations, deployment or live import.

For rollback, leave production CRM disabled, stop CRM writes in the target
environment and revert the application release if necessary. Preserve additive
CRM tables for follow-up. Reverse reviewed bindings only when they still match
the values originally applied. Remove only a role inserted by this migration
after confirming it has no other valid authorization source. Verify account,
application and resume access against the baseline.

## Capacity planning assumptions

At 2–4 KB per candidate for profile data, contact keys and their indexes, budget
20–40 MB at 10,000 records, 100–200 MB at 50,000, and 200–400 MB at 100,000.
Track applications, assignment history, audit and import outcomes separately.
If 10% have a 500 KB resume, those objects occupy about 0.5 GB, 2.5 GB and 5 GB
respectively. Existing object references can be retained without copying files.

A candidate-results request returns at most 25 rows and each confirmed import
call processes at most 50. Filtered lists and exact contact lookups use indexes.
Dashboard counts and substring name search may still examine much of the
visible population. Measure their latency and scan rates at all three sizes
before enabling CRM. The preview does not use any paid infrastructure.
