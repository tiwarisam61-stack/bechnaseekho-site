import { randomUUID } from "node:crypto";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { mirrorResume } from "@/lib/crm-resume-sheet.server";
import { sendQueuedResumesToWebsite, websiteResumeSyncConfigured } from "@/lib/crm-website-resume.server";

const maxBytes = 3 * 1024 * 1024;
type ResumeReceipt = { sheet_ids: string[]; received_at: string | null };

export async function recruiterResume(actor: string, request: Request, operation: string) {
  const id = request.headers.get("X-CareerSync-Candidate");
  if (!id || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id))
    return { status: 400, body: { error: "Invalid candidate." } };
  const bucket = process.env.SUPABASE_RESUME_BUCKET || "careersync-resumes";
  const authorize = (path: string | null) => supabaseAdmin.rpc("careersync_recruiter_resume", {
    actor_uid: actor, target_candidate: id, upload_path: path, resume_bucket: bucket,
  });
  const check = await authorize(null);
  if (check.error) return check.error.code === "42501" ?
    { status: 403, body: { error: "Only the assigned recruiter can upload or sync this resume." } } :
    { status: 503, body: { error: "Resume upload is unavailable." } };

  let receipt = check.data as ResumeReceipt;
  let uploadedPath: string | null = null;
  if (operation === "upload") {
    if (request.headers.get("X-CareerSync-Resume-Consent") !== "confirmed" ||
      request.headers.get("Content-Type") !== "application/pdf")
      return { status: 400, body: { error: "A PDF and candidate consent are required." } };
    if (Number(request.headers.get("Content-Length")) > maxBytes)
      return { status: 413, body: { error: "Choose a PDF of 3 MB or smaller." } };
    const reader = request.body?.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    if (reader) {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxBytes) {
          await reader.cancel();
          return { status: 413, body: { error: "Choose a PDF of 3 MB or smaller." } };
        }
        chunks.push(value);
      }
    }
    const pdf = Buffer.concat(chunks);
    if (pdf.subarray(0, 5).toString("ascii") !== "%PDF-")
      return { status: 400, body: { error: "Choose a valid PDF resume." } };

    const path = `crm-recruiter/${id.toLowerCase()}/${randomUUID()}.pdf`;
    const storage = supabaseAdmin.storage.from(bucket);
    const { data: storageBucket, error: bucketError } = await supabaseAdmin.storage.getBucket(bucket);
    if (bucketError || storageBucket.public !== false)
      return { status: 503, body: { error: "Private resume storage is unavailable." } };
    const uploaded = await storage.upload(path, pdf, { contentType: "application/pdf", upsert: false });
    if (uploaded.error) return { status: 503, body: { error: "Private resume upload failed." } };
    const saved = await authorize(path);
    if (saved.error) {
      if (["42501", "22023"].includes(saved.error.code)) await storage.remove([path]);
      return saved.error.code === "42501" ?
        { status: 403, body: { error: "Your candidate assignment changed." } } :
        { status: 503, body: { error: "CRM could not confirm the save. Check the resume list before retrying." } };
    }
    receipt = saved.data as ResumeReceipt;
    uploadedPath = path;
  }
  // Copy new resumes to the BechNaSeekho website (also retries earlier ones that failed).
  const website = await sendQueuedResumesToWebsite(3);
  if (!receipt.received_at)
    return { status: 404, body: { error: "Upload a recruiter resume before syncing the sheet." } };
  return {
    status: 200,
    body: {
      sheet: await mirrorResume(receipt.sheet_ids, receipt.received_at),
      website: !uploadedPath ? undefined : !websiteResumeSyncConfigured() ? "off"
        : website.get(uploadedPath) ? "sent" : "pending",
    },
  };
}
