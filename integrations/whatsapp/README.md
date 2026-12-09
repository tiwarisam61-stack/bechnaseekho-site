# WhatsApp lead sync

This integration uses the Netlify webhook and a dedicated Google Apps Script writer. The script serializes its writes and uses the international mobile number as the contact key. Replays converge on the same row, with first and last dates tracking the earliest and latest WhatsApp timestamps in UTC. An existing name is preserved and a blank name can be filled. New contacts use source WhatsApp, blank recruiter, and status New. The webhook sends only the mobile, profile name, and timestamp to Google.

## Configure Google staging

1. Create a private staging spreadsheet with a tab named WhatsApp Leads. Put these headers in A1:G1 in order: Name, Mobile Number, First Message Date, Last Message Date, Lead Source, Assigned Recruiter, Status.
2. In Extensions > Apps Script, paste Code.gs into the script editor. Under Project Settings > Script Properties, set WHATSAPP_SPREADSHEET_ID to the ID between /d/ and /edit in the spreadsheet URL, WHATSAPP_SHEET_TAB to WhatsApp Leads, and WHATSAPP_SHEETS_SECRET to a random 32-byte hex secret. Use an independent script and secret for production.
3. Choose Deploy > New deployment > Web app. Execute as Me, give access to Anyone so Netlify can call it, and authorize with the account that owns the sheet. Copy the /exec URL. The script authenticates each write using the shared secret. If workspace policy blocks Anyone, stop and resolve access with the Google administrator.
4. Keep the destination tab as a single-writer intake tab. Team members can edit Assigned Recruiter and Status. Avoid sorting, inserting, or deleting rows while the webhook is writing. Existing international numbers may include a plus sign or formatting, but audit duplicates and convert local-only numbers before pointing at populated data. An existing duplicate blocks writes rather than selecting an arbitrary row.

## Configure Netlify staging

Enable a branch deploy for staging/whatsapp-leads or a Deploy Preview for its pull request. Verify the deployed function list includes whatsapp-webhook. Set these runtime environment variables for that deploy context using Netlify, and redeploy after saving them.

| Variable | Value |
| --- | --- |
| WHATSAPP_VERIFY_TOKEN | Independent random verify token |
| WHATSAPP_APP_SECRET | App Secret from the Meta staging app's Settings > Basic |
| WHATSAPP_PHONE_NUMBER_ID | Meta staging/test Phone Number ID |
| WHATSAPP_SHEETS_URL | Staging Apps Script /exec URL |
| WHATSAPP_SHEETS_SECRET | Same staging secret as in Apps Script |

Run `node integrations/whatsapp/test.mjs` to check the code locally. In staging, verify the exact challenge response, send a correctly signed synthetic delivery, inspect the private test sheet, and repeat with concurrent and out-of-order deliveries. Confirm one row and date bounds, CRM field preservation, rejection of a tampered delivery, and retry on a downstream failure. Smoke-test the website and CareerSync worker against staging infrastructure. Verify the deploy log and function logs with synthetic data only.

## Configure Meta and gate production

1. In a separate Meta test app or isolated test configuration, use WhatsApp > Configuration to set the staging callback to the staging Netlify origin plus /.netlify/functions/whatsapp-webhook. Enter the staging verify token and verify/save. Subscribe the WhatsApp Business Account object to messages and confirm the app is subscribed to the test WABA. Send a real inbound test message to the Meta test number and confirm it arrives in the staging sheet. Keep the existing app callback pointing at production.
2. In Meta Business settings / WhatsApp Manager, confirm that +91 9310665960 and Phone Number ID 774958585703642 actually belong to the intended WABA and that the existing Business mobile app can remain active. Confirm the app's live mode, permissions and any required business or app verification in the Meta dashboard. If the number requires onboarding, have the account admin verify eligibility in Meta's official WhatsApp Business App Coexistence Embedded Signup flow before attempting registration. Stop if eligibility or continued mobile access cannot be confirmed.
3. After staging passes and production readiness is confirmed, create the private production sheet and script, configure independent production-scoped Netlify values, and set WHATSAPP_PHONE_NUMBER_ID to 774958585703642 after verifying ownership. Promote the reviewed change using the repository's release process. Check that the function appears at https://bechnaseekho.com/.netlify/functions/whatsapp-webhook before verifying the existing URL in Meta with the production token. Retain the messages subscription and validate one authorized inbound message and continued mobile-app access.
4. For rollback, restore the previous Netlify deploy and keep the mobile app registration intact. Keep the sheet for reconciliation and avoid deleting rows on rollback.
