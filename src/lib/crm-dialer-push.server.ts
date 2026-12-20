import { createSign } from "node:crypto";
import { readFile } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { hostedCrmStagingEnabled } from "./crm-hosted-staging.server.ts";

const project = "careersync-crm-staging";
const tokenUrl = "https://oauth2.googleapis.com/token";
const messagingScope = "https://www.googleapis.com/auth/firebase.messaging";
let cached: { source: string; token: string; expiresAt: number } | undefined;

function credentialSource() {
  if (hostedCrmStagingEnabled()) {
    const secret = process.env.CRM_DIALER_FCM_CREDENTIALS_B64?.trim();
    return secret ? { kind: "hosted", value: secret } : undefined;
  }
  const path = process.env.CRM_DIALER_FCM_CREDENTIALS_FILE;
  if (process.env.CRM_STAGING_LOCAL === "true" && process.env.FIREBASE_PROJECT_ID === project &&
    path && isAbsolute(path)) return { kind: "file", value: path };
}

export function stagingDialerPushConfigured() {
  return Boolean(credentialSource());
}

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

async function stagingServiceAccount(source: NonNullable<ReturnType<typeof credentialSource>>) {
  const raw = source.kind === "hosted" ? Buffer.from(source.value, "base64").toString("utf8")
    : await readFile(source.value, "utf8");
  const account = JSON.parse(raw) as {
    type?: string; project_id?: string; client_email?: string; private_key?: string;
  };
  if (account.type !== "service_account" || account.project_id !== project ||
    !account.client_email?.endsWith("@" + project + ".iam.gserviceaccount.com") || !account.private_key) {
    throw new Error("Invalid staging FCM sender credential");
  }
  return account as { client_email: string; private_key: string };
}

/**
 * Mints a one-hour Firebase custom token for an already-verified staging recruiter, so the
 * Dialer can exchange it for its own Firebase session (with a refresh token) and stay signed
 * in. Every CRM request still carries a Firebase ID token that the API verifies as before.
 */
export async function mintStagingDialerCustomToken(uid: string) {
  const source = credentialSource();
  if (!source || !/^[A-Za-z0-9_-]{1,128}$/.test(uid)) return undefined;
  try {
    const account = await stagingServiceAccount(source);
    const issued = Math.floor(Date.now() / 1000);
    const jwt = encode({ alg: "RS256", typ: "JWT" }) + "." + encode({
      iss: account.client_email, sub: account.client_email,
      aud: "https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit",
      iat: issued, exp: issued + 600, uid,
    });
    return jwt + "." + createSign("RSA-SHA256").update(jwt).sign(account.private_key, "base64url");
  } catch {
    return undefined;
  }
}

async function accessToken(source: NonNullable<ReturnType<typeof credentialSource>>) {
  if (cached?.source === source.value && cached.expiresAt > Date.now() + 60_000) return cached.token;
  const account = await stagingServiceAccount(source);
  const issued = Math.floor(Date.now() / 1000);
  const jwt = encode({ alg: "RS256", typ: "JWT" }) + "." + encode({
    iss: account.client_email, scope: messagingScope, aud: tokenUrl, iat: issued, exp: issued + 300,
  });
  const signature = createSign("RSA-SHA256").update(jwt).sign(account.private_key, "base64url");
  const response = await fetch(tokenUrl, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(4000),
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: jwt + "." + signature }),
  });
  if (!response.ok) throw new Error("Staging FCM authentication failed");
  const { access_token: token, expires_in: lifetime } = await response.json();
  if (typeof token !== "string" || typeof lifetime !== "number") throw new Error("Invalid staging FCM access token");
  cached = { source: source.value, token, expiresAt: Date.now() + lifetime * 1000 };
  return token;
}

export async function sendStagingDialerWake(registration: string, expiresAt: string) {
  const source = credentialSource();
  if (!source) return "unavailable";
  try {
    const token = await accessToken(source);
    const ttl = Math.min(30, Math.floor((Date.parse(expiresAt) - Date.now()) / 1000));
    if (!(ttl > 0)) return "unavailable";
    const response = await fetch(`https://fcm.googleapis.com/v1/projects/${project}/messages:send`, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(4000),
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify({ message: {
        token: registration,
        notification: { title: "CareerSync Dialer", body: "Open to review a staging dial request." },
        android: {
          priority: "HIGH", ttl: ttl + "s", collapse_key: "staging_dialer",
          restricted_package_name: "com.careersync.dialer.staging",
          notification: { channel_id: "staging_dial_requests", tag: "staging_dial_request", visibility: "PRIVATE" },
        },
      } }),
    });
    return response.ok ? "sent" : "unavailable";
  } catch {
    return "unavailable";
  }
}
