import "./lib/error-capture";

import { consumeLastCapturedError } from "./lib/error-capture";
import { renderErrorPage } from "./lib/error-page";
import { hostedCrmStagingEnabled } from "./lib/crm-hosted-staging.server";

type ServerEntry = {
  fetch: (request: Request, env: unknown, ctx: unknown) => Promise<Response> | Response;
};

let serverEntryPromise: Promise<ServerEntry> | undefined;

async function getServerEntry(): Promise<ServerEntry> {
  if (!serverEntryPromise) {
    serverEntryPromise = import("@tanstack/react-start/server-entry").then(
      (m) => (m.default ?? m) as ServerEntry,
    );
  }
  return serverEntryPromise;
}

// h3 swallows in-handler throws into a normal 500 Response with body
// {"unhandled":true,"message":"HTTPError"} — try/catch alone never fires for those.
async function normalizeCatastrophicSsrResponse(response: Response): Promise<Response> {
  if (response.status < 500) return response;
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) return response;

  const body = await response.clone().text();
  if (!isH3SwallowedErrorBody(body)) return response;

  console.error(consumeLastCapturedError() ?? new Error(`h3 swallowed SSR error: ${body}`));
  return new Response(renderErrorPage(), {
    status: 500,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

function isH3SwallowedErrorBody(body: string): boolean {
  try {
    const payload = JSON.parse(body) as { unhandled?: unknown; message?: unknown };
    return payload.unhandled === true && payload.message === "HTTPError";
  } catch {
    return false;
  }
}

export default {
  async fetch(request: Request, env: unknown, ctx: unknown) {
    try {
      if (process.env.CRM_HOSTED_STAGING === "true") {
        const url = new URL(request.url);
        const headers = { "X-Robots-Tag": "noindex, nofollow", "Cache-Control": "private, no-store" };
        if (!hostedCrmStagingEnabled()) return new Response("Staging is unavailable.", { status: 503, headers });
        if (url.pathname === "/") {
          return new Response(null, { status: 302, headers: { ...headers, Location: "/crm/login" } });
        }
        const adminResumeCount = request.method === "GET" && url.pathname === "/api/careersync-jobs" &&
          url.searchParams.toString() === "resource=resume-insights";
        if (!adminResumeCount && url.pathname !== "/crm" && !url.pathname.startsWith("/crm/") &&
          url.pathname !== "/api/careersync-crm" && url.pathname !== "/api/public/whatsapp" &&
          url.pathname !== "/api/public/refer" && !/^\/refer\/[0-9a-f]{16}$/.test(url.pathname) &&
          url.pathname !== "/api/public/confirm" && !/^\/confirm\/[0-9a-f]{32}$/.test(url.pathname)) {
          return new Response("Not found.", { status: 404, headers });
        }
      }
      const handler = await getServerEntry();
      const response = await handler.fetch(request, env, ctx);
      return await normalizeCatastrophicSsrResponse(response);
    } catch (error) {
      console.error(error);
      return new Response(renderErrorPage(), {
        status: 500,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    }
  },
};
