import { createSign } from "node:crypto";
import { hostedCrmStagingEnabled } from "./crm-hosted-staging.server.ts";

const project = "careersync-crm-staging";
const tokenUrl = "https://oauth2.googleapis.com/token";
const lookupUrl = "https://identitytoolkit.googleapis.com/v1/accounts:lookup";
const secret = () => process.env.CRM_PORTAL_FIREBASE_LOOKUP_CREDENTIALS_B64?.trim();
let cached: { credential: string; token: string; expiresAt: number } | undefined;

export function portalFirebaseLookupConfigured() {
  return hostedCrmStagingEnabled() && Boolean(secret());
}

async function accessToken(credential: string) {
  if (cached?.credential === credential && cached.expiresAt > Date.now() + 60_000) return cached.token;
  const account = JSON.parse(Buffer.from(credential, "base64").toString("utf8"));
  if (account.type !== "service_account" || account.project_id !== project ||
      account.client_email !== "careersync-portal-lookup@" + project + ".iam.gserviceaccount.com" ||
      typeof account.private_key !== "string") throw new Error("Invalid staging portal credential");
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const jwt = encode({ alg: "RS256", typ: "JWT" }) + "." + encode({
    iss: account.client_email, scope: "https://www.googleapis.com/auth/identitytoolkit",
    aud: tokenUrl, iat: now, exp: now + 300,
  });
  const signature = createSign("RSA-SHA256").update(jwt).sign(account.private_key, "base64url");
  const response = await fetch(tokenUrl, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(4000),
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: jwt + "." + signature }),
  });
  if (!response.ok) throw new Error("Staging portal authentication failed");
  const { access_token: token, expires_in: lifetime } = await response.json();
  if (typeof token !== "string" || !token || typeof lifetime !== "number")
    throw new Error("Invalid staging portal access token");
  cached = { credential, token, expiresAt: Date.now() + lifetime * 1000 };
  return token;
}

export async function lookupUnlinkedPortalAccount(contacts: { emails: unknown; phones: unknown }) {
  const unavailable = "Lookup Unavailable";
  const credential = secret();
  const { emails, phones } = contacts;
  if (!portalFirebaseLookupConfigured() || !credential || !Array.isArray(emails) || !Array.isArray(phones) ||
      emails.length + phones.length === 0 || emails.length + phones.length > 100 ||
      !emails.every((email) => typeof email === "string" && email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) ||
      !phones.every((phone) => typeof phone === "string" && /^\+[1-9][0-9]{7,14}$/.test(phone))) return unavailable;
  try {
    const token = await accessToken(credential);
    const response = await fetch(lookupUrl, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(4000),
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify({ targetProjectId: project, email: emails, phoneNumber: phones }),
    });
    if (!response.ok) return unavailable;
    const result = await response.json();
    // The lookup API can omit the users array when no identifiers match.
    if (result.kind !== "identitytoolkit#GetAccountInfoResponse") return unavailable;
    const users = result.users === undefined ? [] : result.users;
    if (!Array.isArray(users) || !users.every((user) => user && typeof user.localId === "string" && user.localId))
      return unavailable;
    const count = new Set(users.map((user) => user.localId)).size;
    if (count > 1) return "Identity Conflict";
    if (count === 1) return "Verification Pending";
    return "Not Registered";
  } catch {
    return unavailable;
  }
}
