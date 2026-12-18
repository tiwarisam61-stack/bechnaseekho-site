# Phase 1 pilot operator runbook

## Authorization checkpoint

The following steps are for review. This branch has no approval to deploy, link
a production CLI, run migrations against production, grant employee access,
or import live candidates. Keep intake disabled during the access-only pilot.

## Isolated authentication and UAT setup

1. Identify a previously authorized isolated Firebase project and isolated
   Supabase project or local stack. An ID-token emulator is unsuitable for the
   real certificate and revocation checks. Use synthetic accounts and private
   synthetic PDF objects. Use a Windows-terminal or CI secret store and avoid
   printing keys, subject IDs, tokens and signed URLs.
2. For a local Supabase stack, run the approved local Supabase installation
   with Docker and use its loopback API URL. Apply the CRM migrations in
   sequence to the fresh isolated database after verifying the legacy
   applications and user_roles contracts. Review the migration list using
   supabase migration list --local. Do not reset a database with existing data.
3. In development set CRM_LOCAL_ENABLED=true, SUPABASE_URL to the loopback
   endpoint, SUPABASE_SERVICE_ROLE_KEY, FIREBASE_PROJECT_ID, and
   FIREBASE_ACCOUNT_LOOKUP_API_KEY for the same isolated Firebase project.
   Set CRM_FIREBASE_CHECK_ACCOUNT=true to exercise disabled and revoked accounts.
   Set SUPABASE_RESUME_BUCKET to the approved private bucket name when it
   differs from careersync-resumes. Never place a service role key in a
   browser-prefixed variable.
4. For the real browser sign-in path set VITE_CRM_ISOLATED_AUTH=true and the
   six public Firebase browser settings VITE_FIREBASE_API_KEY,
   VITE_FIREBASE_AUTH_DOMAIN, VITE_FIREBASE_PROJECT_ID,
   VITE_FIREBASE_STORAGE_BUCKET, VITE_FIREBASE_MESSAGING_SENDER_ID,
   and VITE_FIREBASE_APP_ID for that isolated project. Set
   VITE_USE_LOCAL_DEMO=false, VITE_SUPABASE_URL and
   VITE_SUPABASE_PUBLISHABLE_KEY for the same isolated Supabase stack.
   Start npm run dev with the host limited to 127.0.0.1.
5. Set the isolated pilot mode through the reviewed controls below. Test valid
   Firebase tokens and correct membership, a wrong-project token, a token
   after its exp time, a synthetic account disabled in Firebase, and a token
   issued before revocation. Use the authorized Firebase Admin SDK to call
   revokeRefreshTokens for the isolated fixture account and retry the old
   token. Reauthenticate to test fresh-token recovery. Repeat revocation and
   disabled-account checks with approved company and employee fixtures.
   Cross-company jobs and unrelated candidate profiles must stay inaccessible.
6. For synthetic-only fixture preview and DB tests, follow the existing local
   preview instructions. Fixture identity never goes through the application
   production route. The actual pilot API requires Firebase lookup on every
   protected operation, has no cached role decision, and denies requests when
   account verification cannot be established.

## Employee and company onboarding

Management verifies the Firebase subject, employment or approved company
record, and legacy Supabase account ID from trusted sources. Two distinct
reviewers record the approval and an evidence reference. A separately
authorized database operator reviews crm.legacy_binding_reviews and applies
crm.apply_reviewed_binding(profile_id). A company receives its reviewed legacy
role and job ownership checks. Internal staff also need a reviewed CRM role,
team and active membership in crm.membership_reviews, applied with
crm.apply_reviewed_membership(profile_id). Project membership, email, and
a historical client role alone provide no access. Operators review
crm.legacy_binding_reviews, crm.membership_reviews and crm.audit together.
Management uses Settings & Audit to enable and disable existing non-management
members. Revoke pilot permission by removing the allowlist entry, disable
membership to revoke CRM permissions, and revoke Firebase sessions or the
legacy role separately where required. A role/team change requires renewed
review and an operator-recorded change to the existing membership while
disabled. The apply function will reject an implicit replacement.

## Candidate migration

Designate labeled source snapshots for backend candidate records, Excel and CSV
exports, and each recruiter sheet. Export Excel and Google Sheets to UTF-8 CSV
for offline reconciliation. Keep original files in restricted storage. Record
approved column maps and a reviewed recruiter roster. Compare normalized mobile
and email overlaps, verified backend accounts, missing contacts, unknown
historical calling statuses, job IDs and private resume paths. Overlap groups
are an estimate until ambiguous records are reviewed. Preserve the original
application IDs and the most restrictive opt-out. The no-write report exposes
row ordinals and counts, without candidate contacts.

Run the offline rehearsals from the feature checkout using the synthetic config.

    node scripts/crm-integration/reconcile.mjs scripts/crm-integration/reconciliation.example.json
    node scripts/crm-integration/backup-rehearsal.mjs ../

After a separate migration approval, create fixed batch identities from the
approved source and its fingerprint. Run a small sample, verify counts and retry
idempotently, then use approved batches. Apply backend relationships through
crm.history_reviews and crm.apply_reviewed_history with verified ownership,
exact storage references, and review evidence. Preserve prior candidate IDs,
application states and opt-outs. Stop if reconciled counts diverge, a known
opt-out disappears, or any privacy or relationship check fails.

## Synthetic user acceptance checklist

Management
- [ ] Import a mixed CSV or XLSX with a valid lead, invalid lead, historical
      record, and a duplicate expressed with a different phone format.
- [ ] Review counts and import report, retry the same batch, resolve a conflict,
      and confirm that sources and audit history show the reviewed result.
- [ ] Approve a team-bound staff role, inspect its evidence, disable it, and
      confirm immediate denial on a new request.
- [ ] Review accurate dashboard totals, Recruiter Allocation and import history.

Team leader
- [ ] Find a candidate within the assigned team and prove another team is hidden.
- [ ] Allocate to an active recruiter, reassign with a reason, and verify owner
      visibility and previous assignment history.
- [ ] Restrict contact and retry the import to confirm Do Not Call persists.
- [ ] View the candidate's authorized resume and reject a mismatched path.

Recruiter
- [ ] Open My Candidates and confirm only assigned records appear.
- [ ] Update an authorized candidate status, attempt to clear Do Not Call, and
      confirm denial after reassignment or staff deactivation.
- [ ] Verify the approved resume download, expiry, and denial of a competitor's
      candidate, resume and export request.

Marketing
- [ ] Submit a synthetic lead, retry a duplicate, and verify the response does
      not disclose the matched record or contact keys.
- [ ] List own submissions, confirm another marketer's submissions are hidden,
      and verify import, assignment, restricted detail and resume are denied.

## Pilot stages and rollback

A. Management. Set pilot mode to management after the deployment and restore
   evidence are approved. Verify access for verified active management members
   and deny all other roles. Require UAT import, audit and disable checks.
B. Team leaders. Set selected mode and allowlist only the approved team leaders
   by UID and reviewed role. Require correct team isolation and reassignment
   history before promotion.
C. Two recruiters. Add exactly two reviewed recruiter subjects. Require
   assignment-only visibility, resume denial outside ownership, opt-out
   persistence and no duplicate allocation under concurrent requests.
D. Remaining recruiters. Explicitly expand the list to approved recruiters.
   Require acceptable monitored query latency, stable import and duplicate
   rates, timely offboarding and successful support escalation.
E. Authorized operations. Switch to full only after an explicit role review and
   Marketing UAT. Active reviewed memberships still control team and role access.

At each stage, require written acceptance from management and the operator.
Roll back on unexpected access, data leakage, broken public registration or job
application flow, inconsistent audit or counts, repeated import errors, or
latency that breaches the approved pilot threshold. Immediately commit
pilot mode disabled and intake off. Remove the transport enable flag through
the approved deployment configuration, revoke affected sessions if necessary,
and retain all CRM data. Previously issued resume URLs expire within 120 seconds.
Restore only after reviewing writes made after the backup.

## Commands for later production approval only

First capture a verified encrypted PostgreSQL backup and private resume-object
manifest with checksums. Rehearse recovery on the authorized isolated target.
Verify the Git SHA, Supabase project reference, Netlify site identity and the
applied migration ledger before executing any approval-controlled command.

    npm ci
    NITRO_PRESET=netlify npm run build
    node scripts/crm-integration/smoke-netlify.mjs .
    supabase link --project-ref <approved-project-ref>
    supabase migration list --linked
    supabase db push --dry-run
    supabase db push
    netlify deploy --build --prod --site <approved-site-id>

Use the package-matched Netlify CLI from the approved operator environment.
Keep CRM_PILOT_ENABLED unset during deployment, set the expected
FIREBASE_PROJECT_ID and FIREBASE_ACCOUNT_LOOKUP_API_KEY through the approved
secret store, and confirm the database default is disabled before any pilot.
Check public routes and the artifact smoke results. With explicit rollout
approval, set the transport flag through the approved Netlify configuration
and leave the database disabled until the reviewed Stage A transaction.

Review-only database controls:

    begin;
    update crm.pilot_control set mode='management' where singleton;
    commit;

    begin;
    update crm.pilot_control set mode='disabled' where singleton;
    update crm.intake_config set enabled=false where singleton;
    commit;

For selected mode, insert only approved UID and role pairs into
crm.pilot_allowlist with matching active membership. Recheck permissions
with signed fixtures after every promotion and rollback. The production
mirror script and Phase 2 are outside this runbook.
