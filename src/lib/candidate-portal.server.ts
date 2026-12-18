import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { Json } from "@/integrations/supabase/types";

export async function portalSelfRequest(uid: string, payload: Record<string, unknown>) {
  const { operation, revision, fields } = payload;
  if (operation !== "read" && operation !== "save")
    return { status: 400, body: { error: "Invalid profile request." } };
  if (operation === "save" && (!Number.isInteger(revision) || !fields ||
    typeof fields !== "object" || Array.isArray(fields) || JSON.stringify(fields).length > 24_000))
    return { status: 400, body: { error: "Invalid profile fields." } };
  const input = operation === "save" ? { revision, fields } as Json : {};
  const { data, error } = await supabaseAdmin.rpc("careersync_portal_self", {
    actor_uid: uid, operation, input,
  });
  if (error?.code === "42501") return { status: 403, body: { error: "A linked candidate account is required." } };
  if (error?.code?.startsWith("22")) return { status: 400, body: { error: "Invalid profile fields." } };
  if (error) return { status: 503, body: { error: "Shared profile is unavailable." } };
  if ((data as { state?: string } | null)?.state === "stale")
    return { status: 409, body: { error: "The profile changed. Reopen it before saving your changes." } };
  return { status: 200, body: data };
}
