# CareerSync CRM integration operator guide

## Environment and separation

The application route renders the real React CRM. Its same-origin API verifies a
Firebase ID token and calls PostgreSQL through the server-only Supabase client.
Set FIREBASE_PROJECT_ID, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY and, if the
default differs, SUPABASE_RESUME_BUCKET. The local integration requires
CRM_LOCAL_ENABLED=true, Vite development mode, and a loopback Supabase endpoint.
Keep all server credentials out of browser-prefixed variables. Set the CRM intake
row enabled=true and select the intake team only in the disposable local DB.
New intake is disabled in the migration. Production-mode CRM defaults to closed. The pilot runbook documents the separate transport flag, Firebase account lookup, and database pilot controls.

The Vite preview reuses the real CRM components and migrations on in-memory
PostgreSQL WASM. Its loopback-only fixture endpoint selects synthetic roles.
It is unrelated to Firebase token verification and cannot be enabled through the
application's production environment. Real Storage signing is implemented in
the server route, exercised through a synthetic signer fixture, and still needs
an end-to-end test with an authorized private Supabase bucket.

## Reviewed accounts

1. From an authorized Firebase console, verify the subject and account status
   against the authoritative staff or approved company roster. Confirm the
   exact historical Supabase account and its role independently. Check the
   company's verified email and job ownership.
2. Have two different reviewers confirm the mapping. Record their identities
   and a reference to the approval evidence. Preserve the prior binding and
   entitlement snapshot in your restricted review record.
3. In isolation, the database owner enters the verified record in
   crm.legacy_binding_reviews and runs crm.apply_reviewed_binding(profile_id).
   Existing account IDs remain in place. An existing different binding requires
   reconciliation. Company accounts retain only their reviewed legacy
   permissions.
4. For staff, the operator enters a second reviewed record in
   crm.membership_reviews with the approved CRM role and team, then calls
   crm.apply_reviewed_membership(profile_id). It requires the same verified
   staff account and rejects a replacement of an active membership. Rehearse
   employee offboarding by disabling the membership and revoking the legacy
   role using the approved access procedure.
5. Retest the company, employee and candidate flows with synthetic accounts in
   isolation. Schedule production changes separately after approval.

## Candidate migration rehearsal

The estimated 850 backend records and 2,000 external records plus recruiter
sheets are source volumes. Use approved restricted snapshots only after a
separate authorization. The existing implementation has only used synthetic
sources. Export recruiter sheets as CSV and provide explicit column mappings,
or use a JSON array of rows. The sample configuration shows supported field
names. An optional ownership dictionary maps normalized historical labels to
reviewed recruiter identifiers.

Run the offline report:

    node scripts/crm-integration/reconcile.mjs scripts/crm-integration/reconciliation.example.json

The report emits row references, overlap groups, invalid fields, unresolved
ownership, historical statuses and relationship counts. It writes no database
records and emits no candidate contacts. Normalize contacts before any
review. Resolve overlaps by preserving canonical IDs, all application
relationships and existing private resume object references. Multiple
authoritative IDs and shared contact values require review. Keep unknown
historical status and the most restrictive applicable opt-out. Never infer that
an old lead is fresh.

Use the report fingerprint to version the approved plan. On an authorized
isolated database, use stable batch UUIDs per approved source and ordinal row
numbers for deterministic import retries. The import rejects changed rows under
the same identity and sends canonical-key collisions to review. Use a new plan
and fingerprint for corrected data. Existing backend account/application links and historical resume paths require
independent review. Record approved rows in crm.history_reviews, using the
plan fingerprint plus source label and ordinal as plan_row. Enter the candidate
UUID, reviewed legacy account, application IDs with CRM stage mappings, exact
private object paths, approved recruiter and known contact status. Run
crm.apply_reviewed_history(plan_row) as the database owner in isolation.
It is idempotent, validates application ownership and object existence, keeps
existing IDs, and preserves opt-outs. The offline reconciler never writes links.

New application rows from the shared PostgreSQL applications table use the
same identity capture trigger, including Android clients that use that table.
A separate Android API, if present, must be checked before rollout. Website
registration and resume handlers send events from the existing verified
session or generated upload object key. A resume event failure leaves the
stored object available for operator reconciliation. Registration capture
retries on a subsequent candidate sign-in.
 
## Backup, rollback and cutover rehearsal

Run the synthetic recovery test with a writable destination:

    node scripts/crm-integration/backup-rehearsal.mjs ../

For production preparation, rehearse pg_dump with a least-privileged
authorized backup account and an encrypted custom-format destination. Record
schema version, candidate count, canonical contact count, application counts,
application link count, and orphaned links. Export private storage objects
separately with access-controlled Storage credentials. Record object key,
byte count and SHA-256 hash in a private manifest. Back up configuration and
reviewed role records separately from credential material. Restrict access
and verify every archive reaches the approved retention location.

Restore the database into a separate isolated target. Verify checksums, counts,
orphan checks, canonical identity uniqueness, and sample public application
flows. Restore objects to a separate private bucket and verify against the
manifest before comparing application references. The local rehearsal uses
a PostgreSQL WASM data archive and a separate synthetic PDF object archive.

To disable feature writes, set crm.intake_config.enabled=false and remove
CRM_LOCAL_ENABLED from the isolated environment. Verify application rows still
write and CRM counts stop changing. Retain additive schemas and audit evidence.
If app rollback is needed, restore the previous approved release. Reverse only
the intended bindings using the stored review record and verify legitimate
legacy access again. Restore from backup only after accounting for writes that
occurred after the snapshot and receiving separate authorization.

## Approval checklist

- Build a clean Node 22 checkout using npm and verify Netlify artifacts and routing.
- Complete Firebase, Storage and Android compatibility checks with authorized
  isolated accounts. Confirm company approval, token revocation and offboarding.
- Verify concurrent writes across independent PostgreSQL sessions.
- Reconcile accounts and historical candidate sources with approved reports.
- Rehearse private-object and database recovery on an authorized staging copy.
- Accept benchmark results and set realistic dashboard/import latency targets.
- Review the production feature gate, database flag and monitoring. Obtain explicit
  approval before activation, external imports, production changes or deployment.

### Isolated browser sign-in

Set VITE_CRM_ISOLATED_AUTH=true in local development before using real Firebase
sign-in. Supply the existing authorized isolated project's public browser settings
in VITE_FIREBASE_API_KEY, VITE_FIREBASE_AUTH_DOMAIN, VITE_FIREBASE_PROJECT_ID,
VITE_FIREBASE_STORAGE_BUCKET, VITE_FIREBASE_MESSAGING_SENDER_ID and
VITE_FIREBASE_APP_ID. Use its project ID as the server FIREBASE_PROJECT_ID.
The isolated mode rejects the application's ordinary Firebase project and missing
settings. Production builds ignore this override. Set VITE_USE_LOCAL_DEMO=false
and the loopback VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY when testing
existing browser Supabase workflows. The fixture preview needs none of these.
