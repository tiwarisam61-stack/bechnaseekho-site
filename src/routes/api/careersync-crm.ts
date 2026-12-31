import { createFileRoute } from "@tanstack/react-router";
import { candidateMessageTemplates } from "@/lib/crm-message-templates";

export const Route = createFileRoute("/api/careersync-crm")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const headers = {
          "Cache-Control": "private, no-store",
          "X-Robots-Tag": "noindex, nofollow",
        };
        const reply = (data: unknown, status = 200) => Response.json(data, { status, headers });
        const { crmPilotTransportEnabled } = await import("@/lib/crm-pilot.server");
        if (!crmPilotTransportEnabled()) return reply({ error: "CRM is unavailable." }, 404);
        try {
          // The phone proves possession without a Firebase session. All other operations authenticate first.
          if (request.headers.get("X-CareerSync-Desktop-Sign-In") === "claim") {
            const { hostedCrmStagingEnabled } = await import("@/lib/crm-hosted-staging.server");
            if (!hostedCrmStagingEnabled()) return reply({ error: "Dialer sign-in is unavailable." }, 404);
            const reader = request.body?.getReader();
            if (!reader) return reply({ error: "Invalid sign-in request." }, 400);
            const decoder = new TextDecoder();
            let raw = "";
            let size = 0;
            for (;;) {
              const { done, value } = await reader.read();
              if (done) break;
              size += value.byteLength;
              if (size > 256) { await reader.cancel(); return reply({ error: "Invalid sign-in request." }, 400); }
              raw += decoder.decode(value, { stream: true });
            }
            const input = JSON.parse(raw + decoder.decode());
            if (!input || typeof input !== "object" || Array.isArray(input)) return reply({ error: "Invalid sign-in request." }, 400);
            const { dialerDesktopSignIn } = await import("@/lib/crm-dialer-desktop-sign-in.server");
            const result = await dialerDesktopSignIn(input);
            return reply(result.body, result.status);
          }
          const { firebaseIdentity, IdentityError } =
            await import("@/lib/firebase-identity.server");
          let actor;
          try {
            actor = await firebaseIdentity(
              request,
              process.env.NODE_ENV === "production" ||
                process.env.CRM_FIREBASE_CHECK_ACCOUNT === "true",
            );
          } catch (error) {
            if (error instanceof IdentityError)
              return reply({ error: error.message }, error.status);
            throw error;
          }
          if (request.headers.get("X-CareerSync-Recording") === "attach") {
            return reply({ error: "Recording attachments are unavailable." }, 404);
          }
          const resumeAction = request.headers.get("X-CareerSync-Resume");
          if (resumeAction === "upload" || resumeAction === "sync") {
            const { hostedCrmStagingEnabled } = await import("@/lib/crm-hosted-staging.server");
            if (!hostedCrmStagingEnabled()) return reply({ error: "Resume upload is unavailable." }, 404);
            const { recruiterResume } = await import("@/lib/crm-recruiter-resume.server");
            const result = await recruiterResume(actor.uid, request, resumeAction);
            return reply(result.body, result.status);
          }
          if (Number(request.headers.get("Content-Length")) > 400_000)
            return reply({ error: "Request too large." }, 413);
          const body = await request.text();
          if (body.length > 400_000) return reply({ error: "Request too large." }, 413);
          const { operation, input } = JSON.parse(body);
          if (
            typeof operation !== "string" ||
            operation.length > 40 ||
            !input ||
            typeof input !== "object" ||
            Array.isArray(input)
          ) {
            return reply({ error: "Invalid CRM request." }, 400);
          }
          if (operation === "access_provision_apply") return reply({ error: "Operation unavailable." }, 404);
          if (operation === "phase2_recording_authorize") return reply({ error: "Operation unavailable." }, 404);
          if (operation === "phase2_recording_play") {
            const { hostedCrmStagingEnabled } = await import("@/lib/crm-hosted-staging.server");
            if (!hostedCrmStagingEnabled()) return reply({ error: "Recording playback is unavailable." }, 404);
            const { crmRecordingRequest } = await import("@/lib/crm-call-recordings.server");
            const result = await crmRecordingRequest(actor.uid, input);
            return reply(result.body, result.status);
          }
          if (operation === "dialer_desktop_approve") {
            const { hostedCrmStagingEnabled } = await import("@/lib/crm-hosted-staging.server");
            const token = request.headers.get("Authorization")?.slice(7);
            if (!hostedCrmStagingEnabled() || !token) return reply({ error: "Dialer sign-in is unavailable." }, 404);
            const { dialerDesktopSignIn } = await import("@/lib/crm-dialer-desktop-sign-in.server");
            const result = await dialerDesktopSignIn(input, { uid: actor.uid, token });
            return reply(result.body, result.status);
          }
          const isCallingPilotOperation = operation.startsWith("phase2_") || operation.startsWith("phase3_") ||
            ["recruiter_queue", "recruiter_queue_action"].includes(operation);
          if (["candidate_rename", "candidate_reject", "rejected_leads", "rejected_lead_history",
            "rejected_lead_reopen_options", "rejected_lead_reopen"].includes(operation)) {
            const { hostedCrmStagingEnabled } = await import("@/lib/crm-hosted-staging.server");
            if (!hostedCrmStagingEnabled()) return reply({ error: "This lead operation is unavailable." }, 404);
          }
          if (operation.startsWith("hiring_groups_")) {
            const { hostedCrmStagingEnabled } = await import("@/lib/crm-hosted-staging.server");
            if (!hostedCrmStagingEnabled()) return reply({ error: "Hiring Groups is unavailable." }, 404);
          }
          if (operation.startsWith("phase4_portal_")) {
            const { hostedCrmStagingEnabled } = await import("@/lib/crm-hosted-staging.server");
            if (!hostedCrmStagingEnabled() || !["phase4_portal_lookup", "phase4_portal_edit"].includes(operation))
              return reply({ error: "Candidate Portal Integration is unavailable." }, 404);
          }
          const isCallbackOperation = operation === "candidate_callback" || operation === "candidate_callback_set";
          const isCommentOperation = operation === "candidate_comments" || operation === "add_candidate_comment";
          const isReadOnlyActivity = operation === "candidate_activity" || operation === "candidate_assignment_history";
          const isAssignmentOperation = ["team_handoff", "bulk_assign", "direct_recruiters",
            "assign_direct", "bulk_assign_direct", "team_leaders"].includes(operation);
          if (isCallingPilotOperation || ["incoming_leads", "founder_teams", "team_handoff", "bulk_assign", "direct_recruiters", "assign_direct", "bulk_assign_direct",
            "google_sheet_import", "team_leaders", "leader_recruiter_leads",
            "archived_leads", "archive_lead", "restore_lead", "archive_import", "restore_import", "delete_lead", "delete_import",
            "candidate_comments", "add_candidate_comment", "candidate_callback", "candidate_callback_set",
            "candidate_activity", "candidate_assignment_history",
            "create_numbered_lead"].includes(operation)) {
            const { isolatedCrmEnabled } = await import("@/lib/crm-intake.server");
            const { hostedCrmStagingEnabled } = await import("@/lib/crm-hosted-staging.server");
            if (!(process.env.CRM_STAGING_LOCAL === "true" && isolatedCrmEnabled()) &&
              !((isCallingPilotOperation || isAssignmentOperation || isCallbackOperation || isCommentOperation || isReadOnlyActivity || operation === "create_numbered_lead") && hostedCrmStagingEnabled()))
              return reply({ error: "This CRM operation is unavailable." }, 404);
          }
          if (["access_requests", "access_decide", "access_rename", "access_employee_options", "access_employee_create"].includes(operation)) {
            const { isolatedCrmEnabled } = await import("@/lib/crm-intake.server");
            const { hostedCrmStagingEnabled } = await import("@/lib/crm-hosted-staging.server");
            if (!(process.env.CRM_STAGING_LOCAL === "true" && isolatedCrmEnabled()) && !hostedCrmStagingEnabled())
              return reply({ error: "Access requests are unavailable." }, 404);
            if (operation === "access_employee_create") {
              const { createStagingEmployee } = await import("@/lib/crm-staging-employees.server");
              const result = await createStagingEmployee(actor.uid, input);
              return reply(result.body, result.status);
            }
          }
          if (operation === "resume_list" || operation === "resume_download" || operation === "resume_latest") {
            const { crmResumeRequest } = await import("@/lib/crm-resumes.server");
            const result = await crmResumeRequest(actor.uid, operation, input);
            return reply(result.body, result.status);
          }
          const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
          const { hostedCrmStagingEnabled } = await import("@/lib/crm-hosted-staging.server");
          const processManagers = new Set<string>();
          if (hostedCrmStagingEnabled() && ["team_leaders", "team_handoff", "bulk_assign"].includes(operation)) {
            const members = await supabaseAdmin.rpc("careersync_crm", { actor_uid: actor.uid, operation: "members", input: {} });
            if (members.error && members.error.code !== "42501") return reply({ error: "Assignment destinations are unavailable." }, 503);
            if (Array.isArray(members.data)) {
              for (const member of members.data) {
                if (member && typeof member === "object" && !Array.isArray(member) &&
                  member.designation === "manager" && typeof member.uid === "string") processManagers.add(member.uid);
              }
            }
            const destination = operation === "team_handoff" ? input.leader : input.destination;
            if (typeof destination === "string" && processManagers.has(destination))
              return reply({ error: "Select a Team Leader with assignment access." }, 403);
          }
          if (operation === "phase2_whatsapp_send") {
            const { sendWhatsApp } = await import("@/lib/crm-whatsapp.server");
            const result = await sendWhatsApp(actor.uid, input, (action, values) =>
              supabaseAdmin.rpc("careersync_whatsapp", { action, input: values as never }));
            return reply(result.body, result.status);
          }
          if (operation === "phase2_website_profile_create") {
            const { createWebsiteProfile } = await import("@/lib/crm-website-profile.server");
            const result = await createWebsiteProfile(actor.uid, input, (action, values) =>
              supabaseAdmin.rpc("careersync_website_profile" as never, { action, input: values } as never));
            return reply(result.body, result.status);
          }
          const queuesPhoneAction = operation === "phase3_android_queue" || operation === "phase3_android_queue_message";
          let phoneActionInput = input;
          if (operation === "phase3_android_queue_message") {
            const template = candidateMessageTemplates.find((item) => item.id === input.template_id);
            if (input.template_id !== undefined && !template) return reply({ error: "Choose a valid message template." }, 400);
            // Job and interview details are written by the database from the saved record, never by the browser.
            phoneActionInput = typeof input.requirement_id === "string"
              ? { id: input.id, channel: input.channel, requirement_id: input.requirement_id }
              : typeof input.interview_id === "string"
              ? { id: input.id, channel: input.channel, interview_id: input.interview_id }
              : { id: input.id, channel: input.channel, message_text: template?.text ?? null };
          }
          let rpcInput = input;
          if (operation === "phase3_android_followup_message") {
            // The phone picks an approved template; it never sends free text.
            const template = candidateMessageTemplates.find((item) => item.id === input.template_id);
            if (!template) return reply({ error: "Choose a valid message template." }, 400);
            rpcInput = { device_key: input.device_key, command_id: input.command_id, message_text: template.text };
          }
          const dialerPush = queuesPhoneAction || operation === "phase3_android_status"
            ? await import("@/lib/crm-dialer-push.server") : undefined;
          const { data, error } = await supabaseAdmin.rpc("careersync_crm", {
            actor_uid: actor.uid,
            operation,
            input: queuesPhoneAction
              ? { ...phoneActionInput, push_enabled: dialerPush?.stagingDialerPushConfigured() === true } : rpcInput,
          });
          if (error?.code === "42501")
            return reply({ error: "You do not have access to this operation." }, 403);
          if (operation === "phase3_android_bind" && (data as { pairing_rejected?: boolean } | null)?.pairing_rejected)
            return reply({ error: "The pairing code was not accepted." }, 403);
          if (error?.code?.startsWith("22") || error?.code?.startsWith("23")) {
            return reply({ error: "Review the submitted fields." }, 400);
          }
          if (error) return reply({ error: "The CRM service is unavailable." }, 503);
          if (operation === "phase4_portal_lookup" && data && typeof data === "object" &&
              !Array.isArray(data) && data.status === "Lookup Unavailable" && typeof input.id === "string") {
            const portal = await import("@/lib/crm-portal-firebase-lookup.server");
            if (portal.portalFirebaseLookupConfigured()) {
              const contacts = await supabaseAdmin.rpc("careersync_portal_lookup_contacts", {
                actor_uid: actor.uid, candidate_id: input.id,
              });
              if (contacts.error?.code === "42501") return reply({ error: "You do not have access to this operation." }, 403);
              const result = contacts.data;
              if (!contacts.error && result && typeof result === "object" && !Array.isArray(result)) {
                if (result.verdict) return reply(result.verdict);
                const status = await portal.lookupUnlinkedPortalAccount({ emails: result.emails, phones: result.phones });
                return reply({ ...data, status, ...(status === "Not Registered" ? { lookup_verified: true } : {}) });
              }
            }
          }
          if (operation === "team_leaders" && Array.isArray(data) && processManagers.size) {
            return reply(data.filter((member) => !member || typeof member !== "object" || Array.isArray(member) ||
              typeof member.uid !== "string" || !processManagers.has(member.uid)));
          }
          if (queuesPhoneAction) {
            const queue = data as { state?: string; push_token?: string; expires_at?: string } | null;
            const notification = queue?.push_token && queue.expires_at && dialerPush
              ? await dialerPush.sendStagingDialerWake(queue.push_token, queue.expires_at) : undefined;
            return reply({ state: queue?.state, notification });
          }
          if ((operation === "phase2_whatsapp" || operation === "phase2_whatsapp_settings") &&
              data && typeof data === "object" && !Array.isArray(data)) {
            const { whatsAppConfigured } = await import("@/lib/crm-whatsapp.server");
            return reply({ ...data, connected: whatsAppConfigured() });
          }
          if (operation === "phase3_android_status" && data && typeof data === "object" && !Array.isArray(data)) {
            return reply({ ...data, push_registered: data.push_registered === true && dialerPush?.stagingDialerPushConfigured() === true });
          }
          return reply(data);
        } catch (error) {
          if (error instanceof SyntaxError) return reply({ error: "Invalid CRM request." }, 400);
          return reply({ error: "The CRM service is unavailable." }, 503);
        }
      },
    },
  },
});
