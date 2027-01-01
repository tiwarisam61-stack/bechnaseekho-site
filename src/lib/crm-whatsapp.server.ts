import { createHmac, timingSafeEqual } from "node:crypto";
import { hostedCrmStagingEnabled } from "./crm-hosted-staging.server.ts";

// The shared WhatsApp Business number (Meta Cloud API). The database decides who may message whom, the text and the
// monthly limit; this file only talks to Meta. Tokens and phone numbers are never logged or returned to the browser.

type Rpc = (action: string, input: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { code?: string } | null }>;
type Result = { body: unknown; status?: number };
type Ready = { state: string; message_id: string; phone: string; text?: string | null; meta_name?: string; language?: string; params?: string[] };

function connection(env = process.env) {
  const phoneNumberId = env.CRM_WHATSAPP_PHONE_NUMBER_ID?.trim() ?? "";
  const token = env.CRM_WHATSAPP_ACCESS_TOKEN?.trim() ?? "";
  const appSecret = env.CRM_WHATSAPP_APP_SECRET?.trim() ?? "";
  const verifyToken = env.CRM_WHATSAPP_VERIFY_TOKEN?.trim() ?? "";
  const version = env.CRM_WHATSAPP_API_VERSION?.trim() || "v27.0";
  if (!hostedCrmStagingEnabled(env) || !/^\d{5,25}$/.test(phoneNumberId) || token.length < 20 ||
    appSecret.length < 16 || verifyToken.length < 16 || !/^v\d{1,3}\.\d$/.test(version)) return undefined;
  return { phoneNumberId, token, appSecret, verifyToken, version };
}

export const whatsAppConfigured = () => Boolean(connection());

export async function sendWhatsApp(actorUid: string, input: Record<string, unknown>, rpc: Rpc): Promise<Result> {
  const settings = connection();
  if (!settings) return { body: { state: "blocked", reason: "off" } };
  const { data, error } = await rpc("prepare", {
    actor_uid: actorUid, id: input.id, key: input.key, language: input.language, subject_id: input.subject_id,
    text: input.text, agreed: input.agreed === true,
  });
  if (error?.code === "42501") return { body: { error: "You do not have access to this operation." }, status: 403 };
  if (error?.code?.startsWith("22") || error?.code?.startsWith("23")) return { body: { error: "Review the submitted fields." }, status: 400 };
  if (error) return { body: { error: "The CRM service is unavailable." }, status: 503 };
  const message = data as Ready;
  if (message.state !== "ready") return { body: data };
  return { body: await deliver(settings, message, rpc) };
}

/** The reminders that are due, one after another. A run stops early so that it ends within Netlify's 30 seconds. */
export async function sendDueReminders(rpc: Rpc, clock = Date.now) {
  const settings = connection();
  const result = { state: "ok", sent: 0, failed: 0, unconfirmed: 0 };
  if (!settings) return { ...result, state: "not connected" };
  const started = clock();
  let failures = 0;
  // Two refusals in a row point to the connection or billing, not to the candidates.
  while (clock() - started < 10_000 && failures < 2) {
    const { data, error } = await rpc("reminder", {});
    if (error) return { ...result, state: "error" };
    const message = data as Ready | null;
    if (message?.state !== "ready") break;
    const { state } = await deliver(settings, message, rpc);
    result[state] += 1;
    failures = state === "failed" ? failures + 1 : 0;
  }
  return result;
}

async function deliver(settings: NonNullable<ReturnType<typeof connection>>, message: Ready, rpc: Rpc):
  Promise<{ state: "sent" | "failed" | "unconfirmed"; error?: string }> {
  let reply: { messages?: { id?: string }[]; error?: { code?: number } } | null = null;
  let failed = false;
  try {
    const response = await fetch(`https://graph.facebook.com/${settings.version}/${settings.phoneNumberId}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${settings.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        messaging_product: "whatsapp", recipient_type: "individual", to: message.phone.replace(/^\+/, ""),
        biz_opaque_callback_data: message.message_id,
        ...(message.text ? { type: "text", text: { body: message.text, preview_url: false } } : {
          type: "template",
          template: { name: message.meta_name, language: { code: message.language },
            components: [{ type: "body", parameters: message.params?.map((text) => ({ type: "text", text })) }] },
        }),
      }),
      signal: AbortSignal.timeout(15_000),
    });
    reply = await response.json().catch(() => null);
    // A 5xx may still have been accepted; Meta's own status notice settles it.
    failed = !response.ok && response.status < 500;
  } catch {
    reply = null;
  }
  const wa_id = reply?.messages?.[0]?.id;
  if (wa_id) {
    await rpc("status", { message_id: message.message_id, wa_id, status: "sent" });
    return { state: "sent" };
  }
  if (!failed) return { state: "unconfirmed" };
  const code = reply?.error?.code;
  console.warn("[crm-whatsapp] Meta refused a message, code", code ?? "unknown");
  await rpc("status", { message_id: message.message_id, status: "failed", error: metaError(code) });
  return { state: "failed", error: metaError(code) };
}

function metaError(code?: number) {
  if (code === 190 || code === 10 || (code !== undefined && code >= 200 && code < 300)) return "The CRM's connection to WhatsApp needs renewing. Tell Management.";
  if (code === 131042) return "WhatsApp billing needs attention. Tell Management.";
  if (code === 131026) return "This number can't receive WhatsApp messages.";
  if (code === 131047) return "More than 24 hours have passed since their last message. Send a template instead.";
  if (code === 131049 || code === 131050) return "WhatsApp isn't delivering this message to this person now.";
  if (code === 130429 || code === 131048 || code === 131056 || code === 80007) return "Too many messages right now. Try again later.";
  if (code !== undefined && code >= 132000 && code < 133000) return "This template isn't approved by WhatsApp yet. Tell Management.";
  return "WhatsApp did not accept this message.";
}

const same = (a: string, b: string) => {
  const left = Buffer.from(a), right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
};

/** Meta's one-time check of the webhook address. */
export function verifyWhatsAppWebhook(url: URL): Response {
  const settings = connection();
  const challenge = url.searchParams.get("hub.challenge") ?? "";
  if (!settings || url.searchParams.get("hub.mode") !== "subscribe" || !/^[\w-]{1,200}$/.test(challenge) ||
    !same(url.searchParams.get("hub.verify_token") ?? "", settings.verifyToken)) return new Response("Forbidden", { status: 403 });
  return new Response(challenge, { headers: { "Content-Type": "text/plain" } });
}

type Change = { value?: {
  metadata?: { phone_number_id?: string };
  statuses?: { id?: string; status?: string; biz_opaque_callback_data?: string; errors?: { code?: number }[] }[];
  contacts?: { wa_id?: string; profile?: { name?: string } }[];
  messages?: { id?: string; from?: string; timestamp?: string; type?: string; text?: { body?: string }; button?: { text?: string } }[];
} };

/** Delivery notices and replies. Only bodies signed with the app secret are read. */
export async function receiveWhatsAppWebhook(request: Request, rpc: Rpc): Promise<Response> {
  const settings = connection();
  if (!settings) return new Response("Not found", { status: 404 });
  if (Number(request.headers.get("Content-Length")) > 3_000_000) return new Response("Too large", { status: 413 });
  const raw = Buffer.from(await request.arrayBuffer());
  const expected = "sha256=" + createHmac("sha256", settings.appSecret).update(raw).digest("hex");
  if (!same(request.headers.get("X-Hub-Signature-256") ?? "", expected)) return new Response("Forbidden", { status: 403 });
  let changes: Change[];
  try {
    const event = JSON.parse(raw.toString("utf8")) as { entry?: { changes?: Change[] }[] };
    changes = (event.entry ?? []).flatMap((entry) => entry.changes ?? []);
  } catch {
    return new Response("Invalid", { status: 400 });
  }
  for (const { value } of changes) {
    if (value?.metadata?.phone_number_id !== settings.phoneNumberId) continue;
    const jobs: [string, Record<string, unknown>][] = [];
    for (const item of value.statuses ?? []) {
      if (!item.id || !["sent", "delivered", "read", "failed"].includes(item.status ?? "")) continue;
      jobs.push(["status", { wa_id: item.id, message_id: item.biz_opaque_callback_data, status: item.status,
        ...(item.status === "failed" ? { error: metaError(item.errors?.[0]?.code) } : {}) }]);
    }
    for (const item of value.messages ?? []) {
      if (!item.id || !/^\d{8,15}$/.test(item.from ?? "") || item.type === "reaction") continue;
      const seconds = Number(item.timestamp);
      const name = value.contacts?.find((contact) => contact.wa_id === item.from)?.profile?.name;
      jobs.push(["inbound", { wa_id: item.id, phone: "+" + item.from,
        text: item.text?.body ?? item.button?.text ?? `(sent a ${item.type ?? "message"}, which the CRM can't show)`,
        ...(name ? { name: String(name).slice(0, 200) } : {}),
        ...(seconds > 0 ? { at: new Date(seconds * 1000).toISOString() } : {}) }]);
    }
    for (const [action, input] of jobs) {
      const { error } = await rpc(action, input);
      // Meta sends the notice again after an error; repeats are harmless.
      if (error) return new Response("Try again", { status: 500 });
    }
  }
  return new Response("ok");
}
