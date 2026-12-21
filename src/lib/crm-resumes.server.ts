import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { sendQueuedResumesToWebsite } from "@/lib/crm-website-resume.server";

export async function crmResumeRequest(
  actorUid: string,
  operation: string,
  input: Record<string, unknown>,
) {
  const candidate = input.id;
  if (
    typeof candidate !== "string" ||
    !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(candidate)
  ) {
    return { status: 400, body: { error: "Invalid candidate." } };
  }
  const { data, error } = await supabaseAdmin.rpc("careersync_crm_resumes", {
    actor_uid: actorUid,
    target_candidate: candidate,
  });
  if (error?.code === "42501") return { status: 403, body: { error: "Resume access denied." } };
  if (error) return { status: 503, body: { error: "Resume storage is unavailable." } };
  if (operation === "resume_list") {
    // Retry any resume copies to the website that failed earlier.
    await sendQueuedResumesToWebsite(2);
    return { status: 200, body: data };
  }
  const item = operation === "resume_latest" ? data[0] : data.find((entry) => entry.object_path === input.path);
  if (!item) return { status: 404, body: { error: "Resume is unavailable." } };
  const bucket = process.env.SUPABASE_RESUME_BUCKET || "careersync-resumes";
  const signed = await supabaseAdmin.storage.from(bucket).createSignedUrl(item.object_path, 120, {
    download: input.download === true ? true : undefined,
  });
  if (signed.error) return { status: 503, body: { error: "Resume storage is unavailable." } };
  return { status: 200, body: { url: signed.data.signedUrl } };
}
