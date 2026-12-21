import { createHmac } from "node:crypto";

// End-of-day CRM summary, every day at 8:00 PM IST (14:30 UTC).
// Reads team-level counts from the CRM database (no candidate details) and sends them,
// signed with the secret the CRM already shares with the BechNaSeekho website, to the
// website, which emails them to the CareerSync admin notification address.

export const config = { schedule: "30 14 * * *" };

export default async function crmDailySummary() {
  const supabaseUrl = process.env.SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const websiteUrl = process.env.CAREERSYNC_WEBSITE_RESUME_URL;
  const secret = process.env.CAREERSYNC_CRM_RESUME_SECRET;
  if (process.env.CRM_DAILY_SUMMARY_ENABLED === "false") return new Response("off");
  if (!supabaseUrl || !serviceKey || !websiteUrl || !secret || secret.length < 32) {
    console.warn("[crm-daily-summary] Not configured; skipped.");
    return new Response("not configured", { status: 503 });
  }
  const read = await fetch(`${supabaseUrl.replace(/\/$/, "")}/rest/v1/rpc/careersync_crm_daily_summary`, {
    method: "POST",
    headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, "Content-Type": "application/json" },
    body: "{}",
    signal: AbortSignal.timeout(15_000),
  });
  if (!read.ok) {
    console.error("[crm-daily-summary] Could not read the summary:", read.status);
    return new Response("summary failed", { status: 502 });
  }
  const body = JSON.stringify({ type: "crm-daily-summary", summary: await read.json() });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
  const sent = await fetch(websiteUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-CareerSync-CRM-Timestamp": timestamp,
      "X-CareerSync-CRM-Signature": signature,
    },
    body,
    signal: AbortSignal.timeout(15_000),
  });
  console.log("[crm-daily-summary] Website answered", sent.status);
  return new Response(sent.ok ? "sent" : "website " + sent.status, { status: sent.ok ? 200 : 502 });
}
