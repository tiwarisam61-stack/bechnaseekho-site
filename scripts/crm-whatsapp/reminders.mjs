import { sendDueReminders } from "../../src/lib/crm-whatsapp.server.ts";

// Sends the WhatsApp interview and joining reminders that are due. The database decides who gets one and only answers between
// 6:00 and 8:30 PM IST; outside that time, or when Management has it off, a run does nothing.
// It is packaged for the CRM's own Netlify site only (see docs/whatsapp-setup.md), not for the website.

export const config = { schedule: "*/5 12-15 * * *" };

export default async function crmWhatsAppReminders() {
  const base = process.env.SUPABASE_URL?.replace(/\/$/, ""), key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!base || !key) return new Response("not configured", { status: 503 });
  const headers = { apikey: key, ...(key.startsWith("sb_") ? {} : { Authorization: `Bearer ${key}` }), "Content-Type": "application/json" };
  const rpc = async (action, input) => {
    const response = await fetch(`${base}/rest/v1/rpc/careersync_whatsapp`, { method: "POST", headers,
      body: JSON.stringify({ action, input }), signal: AbortSignal.timeout(8_000) });
    return response.ok ? { data: await response.json(), error: null } : { data: null, error: { code: String(response.status) } };
  };
  try {
    const result = await sendDueReminders(rpc);
    if (result.state !== "ok" || result.sent || result.failed) console.log("[crm-whatsapp-reminders]", JSON.stringify(result));
    return new Response(result.state, { status: result.state === "error" ? 502 : 200 });
  } catch (error) {
    console.error("[crm-whatsapp-reminders] Stopped:", error instanceof Error ? error.name : "unknown");
    return new Response("error", { status: 502 });
  }
}
