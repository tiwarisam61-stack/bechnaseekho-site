import { createHmac } from "node:crypto";

// Copies recruiter-uploaded resumes to the BechNaSeekho website. Resumes are
// queued in the database when they are uploaded (crm.website_resume_sync);
// this sends the due ones, signed with a secret only the two servers hold.
// A failed send stays queued and is tried again on a later upload or resume view.

type QueuedResume = {
  object_path: string;
  file_id: string | null;
  candidate_code: string | null;
  name: string | null;
  email: string | null;
  phone: string | null;
  city: string | null;
  recruiter: string | null;
};

export type WebsiteResumeResults = Map<string, boolean>;

export function websiteResumeSyncConfigured() {
  const secret = process.env.CAREERSYNC_CRM_RESUME_SECRET;
  return Boolean(process.env.CAREERSYNC_WEBSITE_RESUME_URL && secret && secret.length >= 32);
}

export async function sendQueuedResumesToWebsite(maxItems = 3): Promise<WebsiteResumeResults> {
  const results: WebsiteResumeResults = new Map();
  if (!websiteResumeSyncConfigured()) return results;
  const bucket = process.env.SUPABASE_RESUME_BUCKET || "careersync-resumes";
  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const claim = await supabaseAdmin.rpc("careersync_website_resume_claim" as never, { max_items: maxItems } as never);
    if (claim.error || !Array.isArray(claim.data)) return results;
    for (const item of claim.data as QueuedResume[]) {
      const outcome = await sendOne(item, bucket);
      await supabaseAdmin.rpc("careersync_website_resume_result" as never, {
        target_path: item.object_path, delivered: outcome === "", error_code: outcome || null,
      } as never);
      results.set(item.object_path, outcome === "");
    }
  } catch {
    // Never let the website copy break a CRM upload; queued rows are retried later.
  }
  return results;
}

/** Sends one request to the website, signed with the secret only the two servers hold. */
export function postSignedToWebsite(body: string, timeout: number) {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = createHmac("sha256", process.env.CAREERSYNC_CRM_RESUME_SECRET as string).update(`${timestamp}.${body}`).digest("hex");
  return fetch(process.env.CAREERSYNC_WEBSITE_RESUME_URL as string, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-CareerSync-CRM-Timestamp": timestamp,
      "X-CareerSync-CRM-Signature": signature,
    },
    body,
    signal: AbortSignal.timeout(timeout),
  });
}

async function sendOne(item: QueuedResume, bucket: string) {
  if (!item.file_id) return "invalid_path";
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const file = await supabaseAdmin.storage.from(bucket).download(item.object_path);
  if (file.error || !file.data) return "crm_download_failed";
  const pdf = Buffer.from(await file.data.arrayBuffer());
  const body = JSON.stringify({
    type: "crm-resume",
    fileId: item.file_id,
    candidateCode: item.candidate_code ?? "",
    candidateName: item.name ?? "",
    candidateEmail: item.email ?? "",
    candidatePhone: item.phone ?? "",
    candidateCity: item.city ?? "",
    recruiter: item.recruiter ?? "",
    pdfBase64: pdf.toString("base64"),
  });
  try {
    const response = await postSignedToWebsite(body, 9000);
    return response.ok ? "" : `website_${response.status}`;
  } catch {
    return "website_unreachable";
  }
}
