import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { receiveWhatsAppWebhook, sendDueReminders, sendWhatsApp, verifyWhatsAppWebhook, whatsAppConfigured } from "../src/lib/crm-whatsapp.server.ts";

const env = {
  CRM_HOSTED_STAGING: "true", FIREBASE_PROJECT_ID: "careersync-crm-staging", CRM_FIREBASE_CHECK_ACCOUNT: "true",
  CRM_HOSTED_STAGING_SUPABASE_REF: "abcdefghijklmnopqrst", SUPABASE_URL: "https://abcdefghijklmnopqrst.supabase.co", FIREBASE_ACCOUNT_LOOKUP_API_KEY: "synthetic",
  CRM_WHATSAPP_PHONE_NUMBER_ID: "1234567890", CRM_WHATSAPP_ACCESS_TOKEN: "synthetic-access-token-value",
  CRM_WHATSAPP_APP_SECRET: "synthetic-app-secret", CRM_WHATSAPP_VERIFY_TOKEN: "synthetic-verify-token",
};

test("WhatsApp sends through Meta only when connected, and reads only signed notices", async (t) => {
  const previous = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  t.after(() => { for (const [key, value] of Object.entries(previous)) if (value === undefined) delete process.env[key]; else process.env[key] = value; });
  Object.assign(process.env, env);

  const calls = [], sent = [];
  let prepared = { state: "ready", message_id: "m1", phone: "+919000000001", meta_name: "careersync_joining_reminder", language: "hi", params: ["A", "B", "C", "D"] };
  const rpc = async (action, input) => { calls.push([action, input]); return { data: action === "prepare" ? prepared : true, error: null }; };
  let answer = () => Response.json({ messages: [{ id: "wamid.1" }] });
  t.mock.method(globalThis, "fetch", async (url, options) => { sent.push({ url, ...options, body: JSON.parse(options.body) }); return answer(); });

  delete process.env.CRM_WHATSAPP_ACCESS_TOKEN;
  assert.equal(whatsAppConfigured(), false);
  assert.deepEqual((await sendWhatsApp("r", { id: "c" }, rpc)).body, { state: "blocked", reason: "off" });
  assert.deepEqual([calls.length, sent.length], [0, 0], "nothing happens until Meta is connected");
  process.env.CRM_WHATSAPP_ACCESS_TOKEN = env.CRM_WHATSAPP_ACCESS_TOKEN;

  assert.deepEqual((await sendWhatsApp("r", { id: "c", key: "joining_reminder", actor_uid: "someone-else", agreed: "yes" }, rpc)).body, { state: "sent" });
  assert.deepEqual([calls[0][1].actor_uid, calls[0][1].agreed], ["r", false]);
  assert.equal(sent[0].url, "https://graph.facebook.com/v27.0/1234567890/messages");
  assert.equal(sent[0].body.to, "919000000001");
  assert.deepEqual(sent[0].body.template.components[0].parameters[3], { type: "text", text: "D" });
  assert.deepEqual(calls[1], ["status", { message_id: "m1", wa_id: "wamid.1", status: "sent" }]);

  answer = () => Response.json({ error: { code: 131026, message: "private detail" } }, { status: 400 });
  const refused = (await sendWhatsApp("r", { id: "c" }, rpc)).body;
  assert.deepEqual(refused, { state: "failed", error: "This number can't receive WhatsApp messages." });
  assert.equal(calls.at(-1)[1].status, "failed");
  // No answer from Meta: it may have been sent, so it is not reported as failed.
  answer = () => { throw new Error("timeout"); };
  const before = calls.length;
  assert.deepEqual((await sendWhatsApp("r", { id: "c" }, rpc)).body, { state: "unconfirmed" });
  assert.equal(calls.length, before + 1);
  prepared = { state: "blocked", reason: "limit" };
  const messages = sent.length;
  assert.deepEqual((await sendWhatsApp("r", { id: "c" }, rpc)).body, prepared);
  assert.equal(sent.length, messages);

  // Reminders go out one by one until none is due, time is up or Meta refuses two in a row.
  let due = 3;
  const queue = async (action, input) => { calls.push([action, input]);
    return { data: action !== "reminder" ? true : due-- > 0 ? { state: "ready", message_id: "a" + due, phone: "+919000000002", meta_name: "careersync_interview_reminder_v2", language: "en", params: ["A"] } : null, error: null }; };
  answer = () => Response.json({ messages: [{ id: "wamid.r" }] });
  assert.deepEqual(await sendDueReminders(queue), { state: "ok", sent: 3, failed: 0, unconfirmed: 0 });
  assert.equal(sent.at(-1).body.template.name, "careersync_interview_reminder_v2");
  answer = () => Response.json({ error: { code: 190 } }, { status: 401 });
  due = 9;
  assert.deepEqual(await sendDueReminders(queue), { state: "ok", sent: 0, failed: 2, unconfirmed: 0 });
  assert.equal(due, 7, "the rest wait for the next run");
  let now = 0;
  answer = () => Response.json({ messages: [{ id: "wamid.r" }] });
  assert.equal((await sendDueReminders(queue, () => (now += 4_000))).sent, 2);
  assert.equal((await sendDueReminders(async () => ({ data: null, error: { code: "500" } }))).state, "error");

  const address = (token) => new URL("https://crm.example/api/public/whatsapp?hub.mode=subscribe&hub.challenge=12345&hub.verify_token=" + token);
  assert.equal(await verifyWhatsAppWebhook(address(env.CRM_WHATSAPP_VERIFY_TOKEN)).text(), "12345");
  assert.equal(verifyWhatsAppWebhook(address("wrong")).status, 403);

  const notice = (id = env.CRM_WHATSAPP_PHONE_NUMBER_ID) => JSON.stringify({ entry: [{ changes: [{ value: { metadata: { phone_number_id: id },
    statuses: [{ id: "wamid.1", status: "read", biz_opaque_callback_data: "m1" }],
    contacts: [{ wa_id: "919000000001", profile: { name: "Synthetic Sender" } }],
    messages: [{ id: "wamid.2", from: "919000000001", timestamp: "1767225600", type: "text", text: { body: "हाँ" } }] } }] }] });
  const post = (body, secret = env.CRM_WHATSAPP_APP_SECRET) => receiveWhatsAppWebhook(new Request("https://crm.example/api/public/whatsapp", { method: "POST", body,
    headers: { "X-Hub-Signature-256": "sha256=" + createHmac("sha256", secret).update(body).digest("hex") } }), rpc);
  calls.length = 0;
  assert.equal((await post(notice(), "another-secret-value")).status, 403);
  assert.equal((await post(notice("999999"))).status, 200);
  assert.equal(calls.length, 0, "unsigned notices and other numbers are ignored");
  assert.equal((await post(notice())).status, 200);
  assert.deepEqual(calls, [["status", { wa_id: "wamid.1", message_id: "m1", status: "read" }],
    ["inbound", { wa_id: "wamid.2", phone: "+919000000001", text: "हाँ", name: "Synthetic Sender", at: "2026-01-01T00:00:00.000Z" }]]);
});

test("the hosted CRM's address filter lets Meta reach the webhook", () => {
  const source = (path) => readFileSync(new URL("../src/" + path, import.meta.url), "utf8");
  const path = source("routes/api/public/whatsapp.ts").match(/createFileRoute\("([^"]+)"\)/)[1];
  assert.ok(source("server.ts").includes(`url.pathname !== "${path}"`));
});
