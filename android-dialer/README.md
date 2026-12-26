# CareerSync Dialer one-phone pilot

The recruiter works from the existing desktop CRM. The standalone Android companion has pairing and test-call confirmation screens. It uses the system phone app and the handset's existing SIM. The candidate-facing app has its own application ID and source tree.

## Feasibility

| Capability | Pilot and expansion gate |
| --- | --- |
| Pairing and presence | Both sides use the same approved staging recruiter identity. A single-use six-digit desktop code expires after three minutes or five incorrect attempts and binds one in-memory device credential. Replacing or unpairing the phone invalidates its credential and queued requests. Presence means the companion checked in within 15 seconds. |
| Secure dispatch | The desktop opens the existing claim and requests one command per claim. The paired phone fetches an opaque command ID, then redeems it once after user confirmation. The server rechecks assignment, claim expiry, Do Not Call and the test-number allowlist. The dial destination is never included in the poll response. |
| FCM | Use FCM HTTP v1 from the trusted workstation backend with a staging-only sender identity. Send a short-lived opaque wake-up notification to the paired device registration token. Open the companion from a user tap, then fetch and redeem against the authenticated backend. FCM is no-cost on Spark. The USB pilot supports optional FCM alongside foreground polling. Keep ADB reverse active so notification taps can reach the loopback backend. For an off-USB pilot, choose a private network and authenticated TLS endpoint before enabling the sender. |
| Automatic SIM dialing | Evaluate `TelecomManager.placeCall` with runtime `CALL_PHONE` while the app is visibly open, a consenting operator has armed the session and the server has just redeemed the command. Test no-SIM, locked device and dual-SIM selection separately. The current pilot uses `ACTION_DIAL` and requires the operator to press Call on Android. Background activity and foreground service restrictions need a separate device test. A foreground service does not grant arbitrary background launch privileges. |
| Live call status | The pilot synchronizes queued, redeemed, expired and phone-app launch status. To observe managed SIM call states, evaluate a full default phone app with a dial pad and an `InCallService` that handles incoming and ongoing calls. Treat ringing/dialing, first active time, and disconnect cause as separate signals. Test voicemail, busy, no answer, rejected, and canceled calls on the actual handset and carrier before promising those classifications. |
| Talk time and timestamps | Record observed initiation, first active time and disconnect separately. Compare state-derived connected duration with the authorized system call log. Call-log duration is not evidence a human answered. Manual CRM dispositions remain available in the pilot. |
| Incoming, outgoing and offline logs | Request access only after a dedicated work device and distribution policy are approved. Prefer scoped records that match a CRM request or an authorized business contact. Never ingest the full personal call history. Queue events in private device storage with stable event IDs, retry through WorkManager, and deduplicate on the server. Offline retries should upload events and never replay dial commands. |
| Reports and audits | Use CRM actor, command and claim IDs to join dispatch, event and outcome history. Keep launch metrics separate from verified connections and talk time. The existing recruiter reports continue to use saved CRM outcomes. Gate new handset-derived reports on an end-to-end device test. |

Primary references: [Android TelecomManager](https://developer.android.com/reference/android/telecom/TelecomManager), [InCallService and the default dialer role](https://developer.android.com/reference/android/telecom/InCallService), [background activity restrictions](https://developer.android.com/guide/components/activities/background-starts), [foreground service restrictions](https://developer.android.com/develop/background-work/services/fgs/restrictions-bg-start), [Google Play call-log policy](https://support.google.com/googleplay/android-developer/answer/10208820), [FCM HTTP v1](https://firebase.google.com/docs/cloud-messaging/send/v1-api), [Firebase Spark pricing](https://firebase.google.com/docs/projects/billing/firebase-pricing-plans).

## Staying signed in (0.21+)

After desktop approval the server also returns a ten-minute Firebase custom token for the approved recruiter (minted with the staging sender credential). The phone exchanges it for its own Firebase session and keeps only the refresh token, encrypted with a non-exportable Android Keystore key (backups stay disabled). On launch the app renews the ID token, rechecks the recruiter role with the CRM, and reuses the saved pairing, so restarts and reboots need no new codes. The ID token is renewed automatically before it expires and once more after any 401.

The saved sign-in ends when the recruiter taps **Sign out**, when Firebase refuses the refresh (account disabled, deleted or its tokens revoked), or when the CRM no longer accepts the account as a Recruiter. Unpairing from desktop still revokes the phone's device key immediately; the phone then asks only for a new pairing code. If the custom token is unavailable the app falls back to the previous one-hour desktop session.

## Power dialing (0.22+)

**Start power dialing** asks the server (`phase3_android_next`) for the recruiter's next lead from the same queue the desktop uses. The server reserves it with `phase2_call_start` and queues one request with `phase3_android_queue`, so assignment, Do Not Call, restrictions, callbacks, interviews, attempt limits and the staging test-number allowlist all still apply. A lead that cannot be handed off is rolled back and passed over for this power session (at most ten per request). The phone redeems the request and places the SIM call straight away. When the call ends, it opens the outcome form. After the outcome syncs, it moves to the next lead. The server hands out one call at a time: a waiting request is returned again, an open call reports `call_in_progress`, and an unsaved outcome reports `outcome_needed`. Power dialing only advances while the app is open; **Stop power dialing** pauses it at any point.

## Caller ID for candidates (0.23+)

While CareerSync Dialer is the default Phone app, each incoming call's number is sent to the CRM (`phase3_android_caller_id`) with the paired device key. The server names the caller only if they are a candidate actively assigned to that recruiter. The call screen and notification then show the name, CS ID, status and any booked callback. Any other number gets nothing back, and nothing more about it leaves the phone. When an identified call ends, the phone logs it (`phase3_android_incoming_log`: answered or missed, plus talk time), once per call. This adds a note to the candidate's comments and an audit entry. Caller ID uses the saved sign-in, so it works with the Dialer screen closed. It needs the recruiter to be signed in and paired.

## WhatsApp follow-up after a missed call (0.24+)

When the recruiter saves **No answer** or **Busy**, the outcome form offers **Save + WhatsApp**. The phone sends only the call's command ID and the template ID `missed-call` (`phase3_android_followup_message`). The API turns the ID into the approved "Missed call follow-up" text from `src/lib/crm-message-templates.ts`, so the phone can't send free text. The server queues the draft only while that call's reservation is still open and its outcome isn't saved. `crm.prepare_test_dial` re-checks assignment, Do Not Call and the staging test-number rules, as it does for desktop drafts. The phone then opens WhatsApp (or WhatsApp Business) with the draft, and the recruiter presses Send. The outcome is saved either way. The queue and the hand-off are both audited.

## Power dialing controls (0.26+)

- **Details first.** Each lead's name, city, experience, last call, last note and the reason it was picked are shown for six seconds before the call, and again on the call screen. `phase3_android_next` returns them as `lead`. **Call now** starts at once.
- **All outcomes.** The outcome form has one button for every CRM outcome, plus **Interview scheduled**. That one offers the open requirements (or a company and role) and a time. `phase3_android_save_outcome` then records the call as Interested and books the interview in one transaction.
- **Auto No answer.** When a power-dialed call ends without being picked up, **Not Answered** is saved after five seconds unless the recruiter taps **Change**. This needs the default Phone role, because only then does the phone know whether the call connected. A call the network never placed is not saved automatically.
- **Skip and Pause.** **Skip this lead today** uses the queue's existing skip. **Pause** hands the waiting lead back (`phase3_android_skip` with `action: "release"`) and sets the recruiter's break (`phase2_set_availability`), which the live team status shows. **Resume dialing** sets it back to Available.
- **Long calls.** While the phone reports a call, its reservation is extended, so the outcome of a call longer than ten minutes can still be saved.

## Callback alerts, calling script and WhatsApp after a good call (0.27+)

- **Callback alerts.** While the app is open it reads the recruiter's callbacks for the next 36 hours (`phase3_android_callbacks`) at most once a minute and sets an alarm five minutes before each. The alert also appears when the app is closed or the phone was restarted. A callback booked or moved from the desktop is picked up the next time the app is open. Signing out or unpairing removes all alerts.
- **Calling script.** `phase3_android_next` (and `phase3_android_script` for desktop requests) returns a `script`: opening line, questions, up to eight open requirements (the candidate's city first) and a closing line. The call screen shows it below the call buttons. This needs the default Phone role. The wording is in `crm.dialer_script`, so it can change without a new APK.
- **WhatsApp after a good call.** **Interested** offers the job details and **Interview scheduled** the interview details. The server writes the text (`phase3_android_good_call`) from the opening or the booking, and the same checks as the missed-call follow-up apply. The recruiter presses Send.

## Quick details, resume request and interview answers (0.28+)

- **Quick details.** The call screen and the outcome screen have four buttons: experience, current salary, expected salary and notice period. A tap offers common answers or typing. The value goes to the candidate's profile (`phase3_android_call_details`); without a connection it waits on the phone and is sent with the next sync, for up to 24 hours after the call.
- **Ask for resume on WhatsApp.** A button on the outcome screen opens the approved `resume-request` template. The outcome screen comes back afterwards, because the call still needs an outcome.
- **Interview answers.** When the candidate has a coming interview, the outcome screen starts with **Interview confirmed**, **Wants another time** and **Not coming**. The CRM's interview lists show the answer. A new time moves the interview and clears the answer. **Not coming** stops further reminder calls for that interview.

## Calling script languages (0.29+)

The script on the call screen has a button for each language the CRM sends: English, हिन्दी and Hinglish. The phone remembers the last choice. The wording is in `crm.dialer_script_languages`, so it can change without a new APK.

## Today's list, problem reports and update notice (0.30+)

- **Today's callbacks and interviews.** The list comes from `phase2_recruiter_today`. **Call** asks for that one lead (`phase3_android_call_lead`), with the same checks, script and details as power dialing. The button is hidden while power dialing is running.
- **Report a problem.** Sends a note with the app version, phone model and whether CareerSync is the default Phone app. Management sees it on the CRM's Dialer report page. A phone that is signed in but not paired can report too.
- **Update notice.** The app reads `/dialer/version.json` from the CRM address at most once an hour and offers a newer version. To publish one, put both files in the web package's `public/dialer` folder and deploy:
  - `CareerSync-Dialer-<version>.apk`, signed with the same key as before (Android refuses any other). On this workstation set `ANDROID_USER_HOME` to `work/android-build-tools/android-user/.android` before building, and check the SHA-256 with `apksigner verify --print-certs`: it must start with `ba9045f3`
  - `version.json`: `{"versionCode": 31, "versionName": "0.31", "file": "CareerSync-Dialer-0.31.apk"}`

  Later web packages must keep this folder. The files are public, so never put anything secret in the app.

## My day (0.24+)

A card on the paired screen shows today's calls made, connected calls, talk time and callbacks (done, and still due today) against daily targets. It refreshes at most once a minute and right after an outcome syncs. The numbers come from `phase2_my_day`. That combines the existing `phase2_today_calling` counts with SIM talk time from call telemetry and today's callbacks. Targets default to 80 calls, 25 connected and 60 minutes of talk time. Management can change the default or set one recruiter's targets with `phase2_calling_targets_set` (`{recruiter?, dials, connected, talk_minutes}` or `{recruiter, clear: "true"}`). `phase2_calling_targets` lists them.

## My records (0.25+)

**My records** shows the recruiter's own totals for Today, Yesterday, Last 7 days, This month or Last month. The totals are dials (and unique candidates), connected calls (and connected %), talk time, no answer, busy, and interviews arranged, plus a day-by-day list. The data comes from `phase2_calling_report`. It counts the same way as the Real Time Panel, and the server only ever returns the signed-in recruiter's own records.

## CareerSync Manager (separate app, `manager/`)

`com.careersync.manager.staging` is a separate, read-only app for Management, built from the same Gradle project (`gradle assembleDebug` builds both). It asks only for internet access. It has no calling, pairing or phone permissions, and doesn't use the Firebase SDK. It reuses the Dialer's staging `google-services.json` only for the staging project's web API key, and the build refuses any other Firebase project.

- **Sign in:** tap **Get sign-in code**. Then, on the desktop CRM signed in as Management, open **Dialer report → Approve CareerSync Manager app sign-in** and enter the code. This uses the same desktop sign-in transfer as the Dialer (`supabase/hosted-staging/manager-app-sign-in.sql` lets Management approve and claim). The app accepts only a `management` account, and keeps its refresh token in an Android Keystore-encrypted vault until **Sign out**.
- **Live tab (1.1+):** opens first. It shows each recruiter's status right now from the CRM's Real Time Panel data (`phase2_live_panel`), refreshed every 5 seconds: on call (with a running call timer), dialing, waiting for phone, idle, on a break (team, lunch, tea, bio, meeting, day end) or phone offline (no check-in from the Dialer for 15 seconds). Each card also shows today's dials, connected calls, talk time and interviews. A summary at the top counts how many recruiters are in each state, with team totals for today. Polling runs only while the app is open on the Live tab.
- **Records tab — shows:** team totals (dials, connected, talk time, no answer, busy, interviews) for Today, Yesterday, Last 7 days, This month or Last month. Below that is a recruiter-wise list; tapping a recruiter shows their day-by-day records. Today's view refreshes every minute.
- The same report is on the web at **CRM → Dialer report** for Management and Team Leaders. It adds a custom date range (up to 93 days) and a CSV download. Team Leaders see their own team only, and the server decides the scope every time.

## Recording

Keep recording out of this pilot. Android restricts direct capture of SIM call audio to privileged preinstalled apps with the required permission. A manufacturer-provided recording function may vary by device, region and software version. Treat that as a separate feasibility check on the exact handset. Obtain privacy and jurisdiction-specific legal review, define notice, affirmative consent, access controls and retention, and verify the user can decline before considering verification with consenting participants. See [Android audio input sharing](https://developer.android.com/media/platform/sharing-audio-input).

## Run one attended USB test

1. Install Android Studio with JDK 17, SDK 35 and Platform Tools. Import this directory as a standalone Gradle project. Use Gradle 8.9 if Android Studio requests a local Gradle distribution.
2. Use an Android 8+ phone with an active SIM. Enable USB debugging, connect it by USB, and approve the workstation fingerprint on the phone. In PowerShell run `adb devices`, then `adb reverse tcp:5194 tcp:5194`. If more than one device is listed, pass `-s DEVICE_SERIAL` to each ADB command. Keep CRM and Supabase bound to loopback.
3. Install the staging APK. Sign in on the desktop as an approved synthetic recruiter and open [Calling & Follow-ups](http://127.0.0.1:5194/crm/calling). In **CareerSync Dialer**, enter a device name such as Pixel 8 and select **Generate pairing code**. Enter the same staging recruiter email and password and the six-digit code on the handset before the countdown expires. The APK supplies its Firebase configuration automatically. Leave the companion open and check for **Online** on the desktop. The pilot holds the pairing credential and Firebase token in memory, so re-pair after a process restart or authentication expiry.
4. The operator must allowlist the exact consenting test number on that synthetic lead. On the isolated database only, insert the candidate UUID and matching canonical phone into `crm.dialer_test_destinations(candidate_id, phone)`. A matching `crm.contact_keys` row with kind `phone` is required. Test numbers start unapproved.
5. Click **Send to phone**, or reopen **Call** after the phone is online. Confirm the request on Android before it opens the system dialer. Check the destination and SIM with the participant ready. Press Call on Android only while the test is attended. Confirm desktop shows **Phone opened the SIM dialer** and save the outcome manually. A command expires in at most 30 seconds. To retry after expiry, release the claim and open a new reservation.
6. Test leaving the companion, replacing the pairing, duplicating the request, and adding Do Not Call before confirmation. After testing, unpair in the desktop and run `adb reverse --remove tcp:5194`.

## Enable background notifications for the one-phone pilot

1. In Firebase Console, select **careersync-crm-staging → Project settings → General → Your apps**. Register an Android app with package name `com.careersync.dialer.staging` if it does not already exist. Download its `google-services.json` into this project's `app/` folder. The file is ignored by Git. Keep Spark billing unchanged.
2. In Google Cloud Console, select only **careersync-crm-staging**. Under **APIs & Services → Library**, verify **Firebase Cloud Messaging API** is enabled. In **IAM & Admin → Service Accounts**, create a dedicated staging sender and assign **Firebase Cloud Messaging API Admin** (`roles/firebasecloudmessaging.admin`) on this project only. If organization policy allows JSON keys, use the sender's **Keys → Add key → Create new key → JSON**. Store it in a private local folder outside the repository. Keep it off the phone and out of chat. If key creation is blocked, stop at the credential checkpoint.
3. In the existing private `crm-staging.env`, set `CRM_DIALER_FCM_CREDENTIALS_FILE` to the absolute Windows path of the saved JSON file, using forward slashes. Restart the existing staging launcher. Keep port 5194 and Supabase bound to loopback.
4. Rebuild and install the staging APK on the Pixel. Pair again, tap **Enable desktop notifications**, and grant notification permission. Wait for **Notifications registered** on the Pixel and **Background notifications enabled** in the desktop dialer panel.
5. Keep the ADB reverse mapping in place. Press **Home** on the Pixel, then use the desktop to send a request on the approved synthetic lead with the consenting recipient ready. Tap the notification within 30 seconds. The companion must show the pending request and require confirmation. The system dialer still requires the user to press Call. Avoid force-stopping the app during this test. If Android ended the process, pair again before repeating the test.

FCM carries only a generic notification. The handset still authenticates and fetches the command via the loopback mapping. A submitted notification is not proof of delivery. Keep the pilot to one phone until this test and call telemetry verification pass.

## Build a shareable staging APK

With the staging `app/google-services.json` in place, select **Build → Generate App Bundles or APKs → Generate APKs** in Android Studio or run `gradlew.bat assembleDebug` with Gradle 8.9 and JDK 17. The APK is under `app/build/outputs/apk/debug/`. Share it over an approved private channel with staging testers. Anyone installing over the previous build needs an APK signed with the same key. Each phone still needs its own staging-approved recruiter pairing and the existing ADB reverse connection to the workstation.

## Hosted one-phone pilot

1. Provision a dedicated Supabase staging project and a separate Netlify staging site. Confirm their IDs differ from production before applying any configuration. Review the migration set for legacy seed data and apply only approved schema and synthetic data. Before the actor-binding migration, confirm the hosted project supports provisioning the required unique Firebase binding index on `auth.users` through an owner-authorized operation. Stop there if the owning role is unavailable.
2. Set `CRM_HOSTED_STAGING=true`, `CRM_FIREBASE_CHECK_ACCOUNT=true`, and `CRM_HOSTED_STAGING_SUPABASE_REF` to the new project reference in the separate Netlify runtime. Verify `SUPABASE_URL` is exactly `https://<staging-ref>.supabase.co`. Set the dedicated database service key, staging Firebase project and account lookup key, and `CRM_DIALER_FCM_CREDENTIALS_B64` as server-only secrets. The FCM value contains the base64-encoded JSON of the dedicated staging sender. Set the private staging resume bucket if testing resume access.
3. Set `VITE_CRM_HOSTED_STAGING=true` and the six staging `VITE_FIREBASE_*` web settings at build time. Use only the staging Supabase URL and publishable key for any client database wiring. Verify the deployed site's authorized domains, search-index settings, and exposed routes before using it. The hosted flag opens calling and pairing operations only. Local-only founder provisioning and intake helpers stay disabled.
4. Deploy from the dedicated staging connection. Verify anonymous requests are denied, reviewed staging members can sign in, and different recruiters cannot access each other's leads or dial requests. Enable calling only after checks pass. Seed one assigned synthetic candidate and allowlist a single consenting test number.
5. Apply the hosted-only desktop sign-in migration and deploy staging, then run `gradlew.bat assembleDebug -PcareerSyncStagingOrigin=https://<staging-site>.netlify.app`. The hosted app shows a sign-in code for the recruiter to approve from desktop Calling & Follow-ups. The app then requires a separate six-digit pairing code. Test over mobile data with ADB disconnected. Verify sign-in, pairing, notification, attended confirmation, and expiry before distributing the APK.
6. Measure Netlify requests, compute and bandwidth, and Supabase usage before expanding. The hosted APK checks for pending calls every ten seconds while in the foreground and immediately on resume. Record actual metering with one tester before selecting any higher plan.
