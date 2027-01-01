import { hostedCrmStagingEnabled } from "./crm-hosted-staging.server.ts";
import { profileWording } from "./crm-profile-wording.ts";

// The public page (/confirm/<code>) where a candidate confirms the profile a recruiter created for them.
// Opening it only reads: WhatsApp and email programs open links by themselves, so only a pressed button counts.

type Rpc = (action: string, input: Record<string, unknown>) => PromiseLike<{ data: unknown; error: unknown }>;
const codePattern = /^[0-9a-f]{32}$/;
const answer = (body: object, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });

async function ask(rpc: Rpc, action: string, input: Record<string, unknown>) {
  const { data, error } = await rpc(action, input);
  return error || typeof (data as { state?: unknown } | null)?.state !== "string" ? answer({ state: "error" }, 502) : answer(data as object);
}

export async function checkProfile(request: Request, rpc: Rpc) {
  if (!hostedCrmStagingEnabled()) return answer({ state: "closed" }, 404);
  const code = new URL(request.url).searchParams.get("code") ?? "";
  return codePattern.test(code) ? ask(rpc, "check", { code }) : answer({ state: "closed" });
}

export async function answerProfile(request: Request, rpc: Rpc) {
  if (!hostedCrmStagingEnabled()) return answer({ state: "closed" }, 404);
  const site = request.headers.get("sec-fetch-site");
  if ((site && site !== "same-origin") || !request.headers.get("content-type")?.startsWith("application/json")) return answer({ state: "error" }, 403);
  const text = await request.text();
  if (text.length > 1024) return answer({ state: "invalid" }, 413);
  let form: Record<string, unknown>;
  try { form = JSON.parse(text); } catch { return answer({ state: "invalid" }, 400); }
  if (typeof form?.code !== "string" || !codePattern.test(form.code)) return answer({ state: "closed" });
  const wording = typeof form.button === "string" && Object.hasOwn(profileWording, form.button)
    ? profileWording[form.button as keyof typeof profileWording] : undefined;
  if (!wording) return answer({ state: "invalid" });
  // Each button means one thing; only "save" carries the two choices.
  const offers = (key: string) => form.button === "all" || (form.button === "save" && form[key] === true);
  return ask(rpc, "answer", { code: form.code, answer: form.button === "denied" ? "denied" : "confirmed",
    email_offers: offers("email_offers"), whatsapp_offers: offers("whatsapp_offers"), wording });
}
