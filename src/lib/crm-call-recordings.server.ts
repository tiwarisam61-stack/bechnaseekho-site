import { supabaseAdmin } from "@/integrations/supabase/client.server";

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export async function crmRecordingRequest(actorUid: string, input: Record<string, unknown>) {
  const fail = (status: number, error: string) => ({ status, body: { error } });
  const { id, call_id } = input;
  if (typeof id !== "string" || !uuid.test(id) || typeof call_id !== "string" || !uuid.test(call_id)) {
    return fail(400, "Invalid call record.");
  }
  const { data, error } = await supabaseAdmin.rpc("careersync_crm", {
    actor_uid: actorUid, operation: "phase2_recording_play", input: { id, call_id },
  });
  if (error?.code === "42501") return fail(403, "Recording access denied.");
  if (error) return fail(503, "Recording storage is unavailable.");
  const path = (data as { path?: string } | null)?.path;
  if (!path) return fail(404, "No recording is attached to this call.");
  const signed = await supabaseAdmin.storage.from("careersync-call-recordings").createSignedUrl(path, 120);
  if (signed.error) return fail(503, "The recording could not be opened.");
  return { status: 200, body: { url: signed.data.signedUrl } };
}
