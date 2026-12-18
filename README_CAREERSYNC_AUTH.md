# CareerSync shared API development notes

This branch starts the authorization work that precedes CRM data access.

Use an isolated database and a Firebase development project or synthetic token
fixtures. Set the server-only FIREBASE_PROJECT_ID to the token issuer project.
The verifier checks the signature, issuer, audience, subject and timestamps.
The application rechecks the server-side role on each privileged request. Deleting
or deactivating a trusted binding removes that role immediately. Firebase token
revocation checks are outside the current verifier.

The migration adds the server-only careersync_actor operation and a resume
access table. A trusted operator must bind each existing authorized account by
setting careersync_firebase_uid and careersync_authorized_role in Supabase Auth
app metadata on the appropriate existing account, after verifying its Firebase
subject and actual role. The role must also exist in user_roles. Use synthetic
accounts to test this. Do not backfill from email, local dashboard state, or
careersync_external_user_id in user metadata. Older request handlers populated
that last field from an unverified caller input.

Careersync company access requires a verified Firebase email and a job whose
recruiter_email matches that email. Verify any legitimate shared company
ownership workflow and model explicit grants if needed. Existing resume
approvals need review against a trusted source. An approval embedded in
historical cover-letter text is insufficient to grant resume access.

Before staging approval, exercise registration, guest resume upload, application
submission and history, approved company disclosure and resume download, and
employee dashboards with synthetic records. Keep the existing application
release serving traffic until those checks and the account reconciliation pass.

## Reviewed account migration

The checked-in Firebase client stores selected roles in browser state. Work-domain
signup and company dashboard approval are product flows. The Supabase signup
trigger derives some roles from user metadata, and historical application creation
used a caller-provided external identifier. Those paths do not prove a privileged
Firebase UID belongs to the existing Supabase account. Checked-in staging
configuration supplies no independent identity roster. The checked staging/careersync-daily-reels branch is scoped to the reel workflow. Its Netlify file supplies no separate CRM authentication environment.

Use the operator-only migration 20261128000300_careersync_reviewed_bindings.sql
in an isolated environment first. It adds an employee role when absent and
stores a review record without changing existing users. Compare the Firebase UID
against trusted account records and a verified employee or company roster. Have
two different people review the identifier, role and ownership, and record an
internal evidence reference without credentials or personal data in logs.
An authorized database operator inserts the reviewed mapping and applies it
with crm.apply_reviewed_binding(profile_id). The function preserves existing
account IDs, rejects binding replacement and records whether it added a role.
The existing Firebase role and email hints are insufficient as approval evidence.

Verify company job ownership independently, including companies with several
recruiters. Preserve pre-existing verified resume grants through a reviewed
migration. Privileged role removal disables the corresponding API authorization.
The operator binding migration has not been applied to production.
