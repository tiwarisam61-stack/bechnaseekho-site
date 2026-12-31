import { postSignedToWebsite, websiteResumeSyncConfigured } from "./crm-website-resume.server.ts";

// Creates a candidate's CareerSync and BechNaSeekho profile on the website. The database decides who may
// do this and supplies the phone number; the website creates the account and emails the candidate.

type Rpc = (action: "start" | "finish", input: Record<string, unknown>) =>
  PromiseLike<{ data: unknown; error: { code?: string } | null }>;

const words = (value: unknown, max: number) => (typeof value === "string" ? value : "").split(",")
  .map((item) => item.trim()).filter(Boolean).slice(0, max);

export async function createWebsiteProfile(actorUid: string, input: Record<string, unknown>, rpc: Rpc) {
  const reply = (body: object, status = 200) => ({ body, status });
  if (!websiteResumeSyncConfigured()) return reply({ state: "off" });
  const fullName = typeof input.fullName === "string" ? input.fullName.trim() : "";
  if (fullName.length < 2) return reply({ state: "invalid" });
  const start = await rpc("start", { actor_uid: actorUid, id: input.id, email: input.email, consent: input.consent === true });
  if (start.error?.code === "42501") return reply({ error: "You do not have access to this operation." }, 403);
  if (start.error?.code?.startsWith("22")) return reply({ state: "invalid" });
  const ready = start.data as { state: string; phone?: string; email?: string } | null;
  if (start.error || !ready) return reply({ error: "The CRM service is unavailable." }, 503);
  if (ready.state !== "ready") return reply(ready);

  let state = "failed";
  let passwordEmail: boolean | undefined;
  try {
    const response = await postSignedToWebsite(JSON.stringify({
      type: "crm-candidate-profile", consent: true, email: ready.email, phone: ready.phone, fullName,
      city: input.city, experienceLevel: input.experienceLevel, totalExperience: input.totalExperience,
      currentCompany: input.currentCompany, currentRole: input.currentRole, preferredRole: input.preferredRole,
      preferredCities: words(input.preferredCities, 3), expectedSalary: input.expectedSalary, skills: words(input.skills, 30),
    }), 20_000);
    const result = await response.json().catch(() => null);
    if (response.ok && ["created", "email_exists", "phone_exists"].includes(result?.status)) {
      state = result.status;
      if (state === "created") passwordEmail = result.passwordEmail === true;
    }
  } catch {
    // Reported as failed below; trying again is safe because the website never changes an existing account.
  }
  await rpc("finish", { id: input.id, state, password_email: passwordEmail ?? null });
  return reply({ state, password_email: passwordEmail });
}
