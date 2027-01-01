import { hostedCrmStagingEnabled } from "./crm-hosted-staging.server.ts";

// The public "Refer a friend" form (/refer/<code>). The database decides what happens with it;
// the visitor only learns whether the form is open and whether it was accepted.

type Rpc = (action: string, input: Record<string, unknown>) => PromiseLike<{ data: unknown; error: unknown }>;
const codePattern = /^[0-9a-f]{16}$/;
const answer = (state: string, status = 200) => Response.json({ state }, { status, headers: { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });

async function ask(rpc: Rpc, action: string, input: Record<string, unknown>) {
  const { data, error } = await rpc(action, input);
  const state = (data as { state?: unknown } | null)?.state;
  return error || typeof state !== "string" ? answer("error", 502) : answer(state);
}

export async function checkReferral(request: Request, rpc: Rpc) {
  if (!hostedCrmStagingEnabled()) return answer("closed", 404);
  const code = new URL(request.url).searchParams.get("code") ?? "";
  return codePattern.test(code) ? ask(rpc, "check", { code }) : answer("closed");
}

export async function submitReferral(request: Request, rpc: Rpc) {
  if (!hostedCrmStagingEnabled()) return answer("closed", 404);
  // Only the form on this site may post, and only as JSON.
  const site = request.headers.get("sec-fetch-site");
  if ((site && site !== "same-origin") || !request.headers.get("content-type")?.startsWith("application/json")) return answer("error", 403);
  if (Number(request.headers.get("content-length") ?? 0) > 4096) return answer("invalid", 413);
  const text = await request.text();
  if (text.length > 4096) return answer("invalid", 413);
  let form: Record<string, unknown>;
  try { form = JSON.parse(text); } catch { return answer("invalid", 400); }
  if (!form || typeof form !== "object" || typeof form.code !== "string" || !codePattern.test(form.code)) return answer("closed");
  // People never see this field; a program that fills in every field is told the same as everyone else.
  if (form.leave_empty) return answer("ok");
  if (form.agreed !== true) return answer("invalid");
  const words = (key: string, longest: number) => (typeof form[key] === "string" ? (form[key] as string).replace(/\s+/g, " ").trim().slice(0, longest) : "");
  return ask(rpc, "submit", { code: form.code, name: words("name", 100), phone: words("phone", 20), city: words("city", 80),
    preferred_role: words("preferred_role", 100), experience: words("experience", 60) });
}
