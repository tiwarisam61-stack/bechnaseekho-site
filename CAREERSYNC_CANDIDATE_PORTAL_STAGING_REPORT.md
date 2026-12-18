# CareerSync Candidate Portal staging report

## Scope delivered

The linked-profile increment reuses the existing CareerSync Firebase account resolver, Supabase profile identifier, CRM lead and assignment, call history, and resume authorization. A private extension keyed by the existing profile UUID stores shared fields and their revision. An audit row records each changed field with its prior and new values, actor, lead when assisted, revision, and timestamp. This migration creates no new candidate identities and does no automatic linking.

- Candidate profile and the calling profile view show Candidate portal status. A Linked account returns Registered. A contact-only match needs verification. Multiple disagreeing matches or open conflicts return Identity Conflict. A lead without a contact or binding shows Not Registered. An unmatched contact shows Lookup Unavailable until Firebase can be checked authoritatively.
- A linked profile shows the candidate identifier, local account creation date, available registration provenance, profile update date, shared completion score, completed and missing items, and linked resume status. Current Firebase contact verification is explicitly unavailable in this view. Local account creation timestamps may postdate historical Firebase registrations.
- An assigned recruiter can edit allowlisted fields after confirming candidate authorization. Team leaders and Management use their existing candidate read scope. Recruiter notes, phone, email, password, verification and account ownership stay outside the editable payload. Editing uses a separate request from the calling controls.
- Existing private resumes use the existing CRM permission check and short-lived link. Candidate website code reads and saves shared profile text for linked accounts, with revision checks on both sides. The deployed CRM-only staging domain blocks the website route and its API by design, so candidate website synchronization is pending a candidate-facing staging host. Existing browser-local fields are not bulk migrated.

## Migration and API

Migration `20261213005100_local_candidate_portal_profiles.sql` adds `crm.portal_profile_details` and `crm.portal_profile_changes` with row-level security and no direct browser grants. It adds private helpers for lookup, authorized writes and audit, plus the service-only `public.careersync_portal_self` endpoint. The existing CRM RPC is wrapped to route the two portal operations and delegates all other operations through the preceding wrapper.

| Entry point | Operation | Authorization |
| --- | --- | --- |
| POST /api/careersync-crm | phase4_portal_lookup | Staging session, existing candidate access, Management, Team Leader, or assigned recruiter |
| POST /api/careersync-crm | phase4_portal_edit | Assigned recruiter, candidate consent confirmation, existing account binding, matching revision, allowed field names |
| POST /api/careersync-jobs | type portal_profile, operation read or save | Candidate's own Firebase-to-Supabase binding; save requires matching revision |
| POST /api/careersync-crm | resume_latest | Existing resume read and private Storage checks |

## Changed files

- `src/components/crm/candidate-portal.tsx` and `src/components/crm/workspace.tsx` add the CRM panel and assisted editor.
- `src/lib/candidate-portal-profile.ts` shares the existing candidate dashboard completion weights and profile field allowlist.
- `src/components/careersync/workspace-shell.tsx` and `src/lib/careersync-jobs-api.ts` read and save the linked candidate's stage profile.
- `src/lib/candidate-portal.server.ts`, `src/routes/api/careersync-jobs.ts`, `src/routes/api/careersync-crm.ts` and `src/integrations/supabase/types.ts` add the staging-gated API and RPC typing.
- `tests/candidate-portal-profile.test.mjs` covers scoring, missing fields, fresher recognition and field filtering.

## Verification

- The staged CRM release is `6b1ecbd414f42d08954a0a1a`. A visual check of the candidate profile showed the Candidate portal card and its Lookup Unavailable state, with calling controls still on the same page. A cropped screenshot of the card was captured during verification.
- The CRM and candidate website staging build passed.
- All 31 automated tests passed. Eight targeted tests covered profile completion, staging configuration, Dialer push, registration and resume intake, deduplication, role permissions, and reviewed intake.
- Isolated PostgreSQL fixtures passed for the five lookup outcomes, recruiter scope, consent, protected fields, candidate-side reads, stale-editor rejection, and audit before and after values.
- The hosted staging database confirmed the migration, private table grants, and one scoped lookup without returning candidate details. The published CRM login and Candidate portal bundle returned successfully, and anonymous CRM lookup returned 401. The attempted website API smoke test returned 404 at the existing CRM-only route allowlist, before reaching the candidate endpoint.
- Workspace TypeScript reported 144 diagnostics in this checkout. The focused scan flagged existing lucide-react declaration errors in the two workspace components and showed no diagnostic in the new portal modules.

## Pending before a production rollout

1. Add a dedicated, least-privilege Firebase Admin identity lookup for the staging project. The existing Dialer messaging credential is scoped to FCM. A successful authoritative lookup must precede a definitive unregistered classification for candidates with contact details.
2. Implement assisted registration, consent receipt, activation token lifecycle, test-only delivery and retry, verified candidate claim, and atomic reconciliation with normal registration. Exercise concurrent registration, missing email, conflicts and delivery failures in the isolated staging project before approving real invitations.
3. Wire profile completion predicates into server-side list pagination and build scoped, deduplicated recruiter, team, city and date reports from proven lifecycle events. Add recruiter-assisted resume writes through the existing private upload path.
4. Obtain the candidate-facing Android source or confirm it uses the website in a WebView. The Android source in this checkout is the recruiter Dialer. Native candidate Android synchronization and resume uploading have not been verified.
5. Provision or identify an isolated candidate-facing website staging host that uses the same approved staging Firebase and Supabase projects. Prove an authenticated synthetic registered-candidate edit and resume preview across that host and the staging CRM. Run the website's candidate registration, application submission and role access checks under their production-equivalent flags before seeking production approval.
6. For an approved production rollout, confirm the production Firebase and Supabase project identities, back up the database and private Storage, apply additive migrations first, and release behind a feature flag with verified synthetic accounts. Keep invitation delivery off until its separate approval.

No production deployment or real candidate invitation was made.
