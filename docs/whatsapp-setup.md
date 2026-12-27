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

## 3. Create the 8 templates

In WhatsApp Manager, open Message templates and create each one below. Copy the name and the text exactly: the CRM sends these
names and values. No header, footer or buttons. If Meta changes a category to Marketing, tell the developer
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

### careersync_interview_details (Hindi)

- Name: `careersync_interview_details`
- Category: Utility
- Language: Hindi (hi)
- Sample values: {{1}} = Rahul Kumar; {{2}} = Telesales Executive; {{3}} = ABC Services; {{4}} = 5 Jan 2027, 11:00 AM; {{5}} = Plot 12, Sector 63, Noida; {{6}} = HR team; {{7}} = Résumé and a photo ID

```text
नमस्ते {{1}}, आपका इंटरव्यू तय हो गया है।

पद: {{2}}
कंपनी: {{3}}
तारीख और समय: {{4}}
पता: {{5}}
संपर्क व्यक्ति: {{6}}
साथ लाएँ: {{7}}

पक्का करने के लिए YES लिखें, या दूसरा समय चाहिए तो बताएँ। मैसेज बंद करने के लिए STOP लिखें।
```

### careersync_interview_reminder (English)

- Name: `careersync_interview_reminder`
- Category: Utility
- Language: English (en), not English (US) or (UK)
- Sample values: {{1}} = Rahul Kumar; {{2}} = Telesales Executive; {{3}} = ABC Services; {{4}} = 5 Jan 2027, 11:00 AM; {{5}} = Plot 12, Sector 63, Noida

```text
Hello {{1}}, this is a reminder of your interview for {{2}} at {{3}} on {{4}}.
Address: {{5}}

Reply YES if you are coming, or tell us if you need another time. Reply STOP to stop these messages.
```

### careersync_interview_reminder (Hindi)

- Name: `careersync_interview_reminder`
- Category: Utility
- Language: Hindi (hi)
- Sample values: {{1}} = Rahul Kumar; {{2}} = Telesales Executive; {{3}} = ABC Services; {{4}} = 5 Jan 2027, 11:00 AM; {{5}} = Plot 12, Sector 63, Noida

```text
नमस्ते {{1}}, {{3}} में {{2}} के लिए आपका इंटरव्यू {{4}} को है।
पता: {{5}}

आ रहे हैं तो YES लिखें, या दूसरा समय चाहिए तो बताएँ। मैसेज बंद करने के लिए STOP लिखें।
```

### careersync_interview_missed (English)

- Name: `careersync_interview_missed`
- Category: Utility
- Language: English (en), not English (US) or (UK)
- Sample values: {{1}} = Rahul Kumar; {{2}} = Telesales Executive; {{3}} = ABC Services; {{4}} = 5 Jan 2027, 11:00 AM

```text
Hello {{1}}, you could not attend your interview for {{2}} at {{3}} on {{4}}. Reply with a day and time that suits you and we will try to arrange it again. Reply STOP to stop these messages.
```

### careersync_interview_missed (Hindi)

- Name: `careersync_interview_missed`
- Category: Utility
- Language: Hindi (hi)
- Sample values: {{1}} = Rahul Kumar; {{2}} = Telesales Executive; {{3}} = ABC Services; {{4}} = 5 Jan 2027, 11:00 AM

```text
नमस्ते {{1}}, आप {{4}} को {{3}} में {{2}} के इंटरव्यू में नहीं आ पाए। जो दिन और समय ठीक हो वह लिखें, हम दोबारा इंटरव्यू रखने की कोशिश करेंगे। मैसेज बंद करने के लिए STOP लिखें।
```

### careersync_joining_reminder (English)

- Name: `careersync_joining_reminder`
- Category: Utility
- Language: English (en), not English (US) or (UK)
- Sample values: {{1}} = Rahul Kumar; {{2}} = ABC Services; {{3}} = Telesales Executive; {{4}} = 10 Jan 2027

```text
Hello {{1}}, your joining at {{2}} as {{3}} is on {{4}}. Reply YES if you are joining, or tell us if anything has changed. Reply STOP to stop these messages.
```

### careersync_joining_reminder (Hindi)

- Name: `careersync_joining_reminder`
- Category: Utility
- Language: Hindi (hi)
- Sample values: {{1}} = Rahul Kumar; {{2}} = ABC Services; {{3}} = Telesales Executive; {{4}} = 10 Jan 2027

```text
नमस्ते {{1}}, {{2}} में {{3}} के पद पर आपकी जॉइनिंग {{4}} को है। जॉइन कर रहे हैं तो YES लिखें, या कुछ बदला हो तो बताएँ। मैसेज बंद करने के लिए STOP लिखें।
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
- Photos and files sent by candidates are not shown in the CRM.
