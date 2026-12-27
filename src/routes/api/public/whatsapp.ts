import { createFileRoute } from "@tanstack/react-router";

// Meta's webhook for the CRM's WhatsApp Business number. Public, but it only reads requests signed by Meta.
export const Route = createFileRoute("/api/public/whatsapp")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const { verifyWhatsAppWebhook } = await import("@/lib/crm-whatsapp.server");
        return verifyWhatsAppWebhook(new URL(request.url));
      },
      POST: async ({ request }) => {
        const { receiveWhatsAppWebhook } = await import("@/lib/crm-whatsapp.server");
        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        return receiveWhatsAppWebhook(request, (action, input) =>
          supabaseAdmin.rpc("careersync_whatsapp", { action, input: input as never }));
      },
    },
  },
});
