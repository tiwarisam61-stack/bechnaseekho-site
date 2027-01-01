import { createFileRoute } from "@tanstack/react-router";

// The public "Refer a friend" form. Works only with a candidate's own link code.
async function database() {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return (action: string, input: Record<string, unknown>) => supabaseAdmin.rpc("careersync_referral" as never, { action, input } as never);
}

export const Route = createFileRoute("/api/public/refer")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const { checkReferral } = await import("@/lib/crm-referral.server");
        return checkReferral(request, await database());
      },
      POST: async ({ request }) => {
        const { submitReferral } = await import("@/lib/crm-referral.server");
        return submitReferral(request, await database());
      },
    },
  },
});
