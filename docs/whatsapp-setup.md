# WhatsApp Business number: setup

The CRM side is built and stays off until these steps are done. Do steps 1 to 5 yourself: they need your business
details, payment method and secret keys. Never send a key or token in chat, email or WhatsApp.

## 1. Choose the number

- Use a separate number that can receive an SMS or a call for the code.
- A number connected directly to the API, as in this setup, stops working in the normal WhatsApp app. Do not use a recruiter's
  own number or one you still need in the app.

## 2. Create the Meta account

1. Open business.facebook.com and create a business portfolio with your real business name.
2. Open developers.facebook.com, create an app of type Business and add **WhatsApp** to it.
3. In WhatsApp Manager, add the number, set the display name and confirm the code.
4. Start business verification. New businesses can message only a limited number of people a day until Meta raises it.
5. Add your payment method, and set Meta's own spending controls if they are offered.

## 3. Create the 5 templates

In WhatsApp Manager, open Message templates and create each one below. Copy the name and the text exactly: the CRM sends these
names and values. Footer: `Team Bechnaseekho`. No header or buttons. English only.
Meta's form starts on Marketing: choose **Utility** first, because the category can't be changed later. Set the validity period to
12 hours; the default for Utility is 10 minutes, so a candidate whose phone is off would never get the message. If Meta changes a category to Marketing, tell the developer
before using it, because it costs more.

### careersync_interview_details (English)

- Name: `careersync_interview_details`
- Category: Utility
- Language: English (en), not English (US) or (UK)
- Sample values: {{1}} = Rahul Kumar; {{2}} = Telesales Executive; {{3}} = ABC Services; {{4}} = 5 Jan 2027, 11:00 AM; {{5}} = Plot 12, Sector 63, Noida; {{6}} = HR team; {{7}} = Résumé and a photo ID

```text
Hello {{1}}, your interview is booked.

Role: {{2}}
Company: {{3}}
Date and time: {{4}}
Address: {{5}}
Contact person: {{6}}
Please bring: {{7}}

Reply YES to confirm, or tell us if you need another time. Reply STOP to stop these messages.
```

### careersync_interview_reminder_v2 (English)

- Name: `careersync_interview_reminder_v2`
- Category: Utility
- Language: English (en), not English (US) or (UK)
- Sample values: {{1}} = Rahul Kumar; {{2}} = Telesales Executive; {{3}} = ABC Services; {{4}} = 5 Jan 2027, 11:00 AM; {{5}} = Plot 12, Sector 63, Noida

```text
Hello {{1}}, this is a reminder of your interview for {{2}} at {{3}} on {{4}}.
Address: {{5}}

Reply YES if you are coming, or tell us if you need another time. Reply STOP to stop these messages.
```

### careersync_interview_missed_v2 (English)

- Name: `careersync_interview_missed_v2`
- Category: Utility
- Language: English (en), not English (US) or (UK)
- Sample values: {{1}} = Rahul Kumar; {{2}} = Telesales Executive; {{3}} = ABC Services; {{4}} = 5 Jan 2027, 11:00 AM

```text
Hello {{1}}, you could not attend your interview for {{2}} at {{3}} on {{4}}. Reply with a day and time that suits you and we will try to arrange it again. Reply STOP to stop these messages.
```

### careersync_joining_reminder_v2 (English)

- Name: `careersync_joining_reminder_v2`
- Category: Utility
- Language: English (en), not English (US) or (UK)
- Sample values: {{1}} = Rahul Kumar; {{2}} = ABC Services; {{3}} = Telesales Executive; {{4}} = 10 Jan 2027

```text
Hello {{1}}, your joining at {{2}} as {{3}} is on {{4}}. Reply YES if you are joining, or tell us if anything has changed. Reply STOP to stop these messages.
```

### careersync_job_opening (English)

- Name: `careersync_job_opening`
- Category: **Marketing** (it offers something new, so Meta doesn't accept it as Utility)
- Language: English (en), not English (US) or (UK)
- Sample values: {{1}} = Rahul Kumar; {{2}} = Telesales Executive; {{3}} = ABC Services; {{4}} = Noida; {{5}} = 18,000 to 22,000 per month
- After approval, set `active=true` for key `job_opening` in `crm.whatsapp_templates`; until then the CRM shows it locked.

```text
Hello {{1}}, this is Team Bechnaseekho. We have a job opening that may suit you.

Role: {{2}}
Company: {{3}}
City: {{4}}
Salary: {{5}}

Reply YES if you are interested and our recruiter will call you. Reply STOP to stop these messages.
```

## 4. Create the permanent access token

1. In Business settings, open System users and add one with access to the app and the WhatsApp account.
2. Generate a token with only `whatsapp_business_messaging` and `whatsapp_business_management`.

## 5. Save the keys in Netlify

Open the Netlify project **careersync-crm-cloud-staging**, then Environment variables, and add these as secret values available to
Functions:

| Name | Where to find it |
|---|---|
| `CRM_WHATSAPP_PHONE_NUMBER_ID` | Meta app, WhatsApp, API setup (this is an ID, not the phone number) |
| `CRM_WHATSAPP_ACCESS_TOKEN` | The token from step 4 |
| `CRM_WHATSAPP_APP_SECRET` | Meta app, Settings, Basic, App secret |
| `CRM_WHATSAPP_VERIFY_TOKEN` | Make up a random text of at least 16 characters |

The site must be published once more after this.

## 6. Connect replies

In the Meta app, open WhatsApp, Configuration:

- Callback URL: `https://crm.bechnaseekho.com/api/public/whatsapp`
- Verify token: the same text as `CRM_WHATSAPP_VERIFY_TOKEN`
- Subscribe to the `messages` field.

## 7. Switch it on

1. In the CRM, open Settings & Audit, set the monthly message limit and choose **Switch on**.
2. Send one interview message to your own number saved on a test lead, reply YES, then reply STOP and check it is blocked.
3. Let one recruiter use it for a day before everyone starts.

## Rules the CRM applies

- Only candidates who agreed can be messaged; STOP blocks them until they send START.
- At most 4 templates to one candidate in 24 hours, and not the same message twice in 12 hours.
- Typed messages only within 24 hours of the candidate's last message.
- Sending stops at the monthly limit. There is no bulk sending.
- The interview reminder can go out by itself the evening before, if Management starts it in Settings & Audit (see below).
- Photos and files sent by candidates are not shown in the CRM.

## Automatic interview reminder

Off until Management chooses **Start reminders**. Between 6:00 and 8:30 PM IST it sends the "Interview reminder" template for tomorrow's
interviews, once for each interview time, with every rule above. It skips candidates who are not coming and those who got the same
time by hand in the last 12 hours. The recruiter's Today card shows who did not answer. Bundle the job into the CRM's Netlify package,
next to `crm-nightly-backup.mjs` (it also sends the joining reminder):

    esbuild scripts/crm-whatsapp/reminders.mjs --bundle --platform=node --format=esm --outfile=<package>/functions/crm-whatsapp-reminders.mjs

## Automatic joining reminder

It has its own **Start reminders** button and works the same way: the evening before the expected joining date, once for each date.
The Selected page and the recruiter's Today card show a YES or that nobody answered. A YES does not confirm the joining itself.

## When a candidate replies YES

The CRM acts on a plain YES (also "haan", "हाँ", "yes sir") when the last message sent to the candidate was a template:

- New job: the lead becomes Interested and is called next, after due callbacks. This lapses after a call or after 3 days.
- Interview details or reminder: the interview is Confirmed, if its time is still the one in the message.
- Joining reminder: the candidate's page shows "Joining confirmed on WhatsApp", if the date is unchanged. The joining itself is still confirmed by a Team Leader or Management.

Any other reply is only shown to the recruiter. Do Not Call and Wrong Number are never changed by a reply.
