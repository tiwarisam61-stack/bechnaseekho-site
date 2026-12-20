import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from "node:crypto";
import { supabaseAdmin } from "@/integrations/supabase/client.server";

const stageKey = () => createHmac("sha256", process.env.SUPABASE_SERVICE_ROLE_KEY ?? "")
  .update("careersync-dialer-desktop-sign-in-v1").digest();

export async function dialerDesktopSignIn(input: Record<string, unknown>, actor?: { uid: string; token: string }) {
  const reply = (status: number, body: object) => ({ status, body });
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) return reply(503, { error: "Dialer sign-in is unavailable." });
  if (actor) {
    const code = typeof input.code === "string" ? input.code.replace(/[-\s]/g, "").toLowerCase() : "";
    if (!/^[0-9a-f]{16}$/.test(code)) return reply(400, { error: "Enter the desktop sign-in code shown on your phone." });
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", stageKey(), iv);
    cipher.setAAD(Buffer.from(code));
    const encrypted = Buffer.concat([cipher.update(actor.token, "utf8"), cipher.final()]);
    const sealed = Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64url");
    const { error } = await supabaseAdmin.rpc("careersync_approve_dialer_sign_in", {
      actor_uid: actor.uid, transfer_code: code, encrypted_session: sealed,
    });
    if (error?.code === "42501") return reply(403, { error: "Only approved Recruiter or Management accounts can approve a phone sign-in." });
    if (error?.code === "22023") return reply(400, { error: "Generate a new sign-in code on your phone." });
    return error ? reply(503, { error: "Dialer sign-in is unavailable." }) : reply(200, { approved: true });
  }

  const proof = input.proof;
  if (typeof proof !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(proof)) return reply(400, { error: "Invalid sign-in request." });
  const code = createHash("sha256").update(proof, "ascii").digest("hex").slice(0, 16);
  const { data, error } = await supabaseAdmin.rpc("careersync_claim_dialer_sign_in", { transfer_code: code });
  if (error) return reply(503, { error: "Dialer sign-in is unavailable." });
  if (typeof data !== "string") return reply(200, { pending: true });
  const sealed = Buffer.from(data, "base64url");
  const decipher = createDecipheriv("aes-256-gcm", stageKey(), sealed.subarray(0, 12));
  decipher.setAAD(Buffer.from(code));
  decipher.setAuthTag(sealed.subarray(12, 28));
  const idToken = Buffer.concat([decipher.update(sealed.subarray(28)), decipher.final()]).toString("utf8");
  // The sealed token was verified when the recruiter approved this phone on desktop.
  const uid = (() => {
    try {
      const claims = JSON.parse(Buffer.from(idToken.split(".")[1] ?? "", "base64url").toString("utf8"));
      return typeof claims.sub === "string" && claims.aud === "careersync-crm-staging" ? claims.sub : undefined;
    } catch {
      return undefined;
    }
  })();
  const { mintStagingDialerCustomToken } = await import("@/lib/crm-dialer-push.server");
  const customToken = uid ? await mintStagingDialerCustomToken(uid) : undefined;
  return reply(200, customToken ? { idToken, customToken } : { idToken });
}
