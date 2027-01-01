import { createFileRoute } from "@tanstack/react-router";

// The public page where a candidate confirms their website profile. Works only with their own link code.
async function database() {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return (action: string, input: Record<string, unknown>) => supabaseAdmin.rpc("careersync_profile_answer" as never, { action, input } as never);
}

export const Route = createFileRoute("/api/public/confirm")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const { checkProfile } = await import("@/lib/crm-profile-answer.server");
        return checkProfile(request, await database());
      },
      POST: async ({ request }) => {
        const { answerProfile } = await import("@/lib/crm-profile-answer.server");
        return answerProfile(request, await database());
      },
    },
  },
});
