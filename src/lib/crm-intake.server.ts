import type { Json } from "@/integrations/supabase/types";

export function isolatedCrmEnabled() {
  if (process.env.NODE_ENV === "production" || process.env.CRM_LOCAL_ENABLED !== "true")
    return false;
  try {
    const backend = new URL(process.env.SUPABASE_URL ?? "");
    return ["localhost", "127.0.0.1", "[::1]"].includes(backend.hostname);
  } catch {
    return false;
  }
}

export async function captureWebIntake(input: {
  kind: "registration" | "resume";
  eventId: string;
  uid: string | null;
  profile: Json;
  path?: string;
}) {
  if (!isolatedCrmEnabled()) return;
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { error } = await supabaseAdmin.rpc("careersync_web_intake", {
    event_kind: input.kind,
    event_id: input.eventId,
    firebase_uid: input.uid,
    profile: input.profile,
    resume_path: input.path ?? null,
  });
  if (error) throw new Error("CareerSync intake is unavailable.");
}
