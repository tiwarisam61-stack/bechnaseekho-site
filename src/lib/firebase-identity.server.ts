import { verify } from "node:crypto";

const certificatesUrl =
  "https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com";
const maxFutureClockSkewSeconds = 5;

let certificates: { values: Record<string, string>; expires: number } | undefined;

export class IdentityError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(
      status === 403
        ? "Access denied."
        : status === 503
          ? "Authentication unavailable."
          : "Sign-in required.",
    );
    this.name = "IdentityError";
    this.status = status;
  }
}

async function getCertificates() {
  if (certificates && certificates.expires > Date.now()) return certificates.values;
  const response = await fetch(certificatesUrl, { signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new IdentityError(503);
  const maxAge = Number(response.headers.get("cache-control")?.match(/max-age=(\d+)/)?.[1] ?? 0);
  const values = (await response.json()) as Record<string, string>;
  certificates = { values, expires: Date.now() + maxAge * 1000 };
  return values;
}

export async function firebaseIdentity(request: Request, checkAccount = false) {
  const header = request.headers.get("Authorization");
  const token = header?.match(/^Bearer ([A-Za-z0-9_.-]{1,8192})$/i)?.[1];
  if (!token) throw new IdentityError(401);
  const project = process.env.FIREBASE_PROJECT_ID;
  if (!project) throw new IdentityError(503);

  const parts = token.split(".");
  if (parts.length !== 3 || parts.some((part) => !part)) throw new IdentityError(401);
  let keyId: string;
  let claims: Record<string, unknown>;
  try {
    const header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
    if (header.alg !== "RS256" || typeof header.kid !== "string") throw new Error();
    keyId = header.kid;
    claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    if (!claims || typeof claims !== "object") throw new Error();
  } catch {
    throw new IdentityError(401);
  }

  const now = Math.floor(Date.now() / 1000);
  if (
    claims.aud !== project ||
    claims.iss !== `https://securetoken.google.com/${project}` ||
    typeof claims.sub !== "string" ||
    !claims.sub ||
    claims.sub.length > 128 ||
    typeof claims.exp !== "number" ||
    claims.exp <= now ||
    typeof claims.iat !== "number" ||
    claims.iat > now + maxFutureClockSkewSeconds ||
    typeof claims.auth_time !== "number" ||
    claims.auth_time > now + maxFutureClockSkewSeconds
  )
    throw new IdentityError(401);

  let keys;
  try {
    keys = await getCertificates();
  } catch {
    throw new IdentityError(503);
  }
  if (
    !Object.hasOwn(keys, keyId) ||
    !verify(
      "RSA-SHA256",
      Buffer.from(`${parts[0]}.${parts[1]}`),
      keys[keyId],
      Buffer.from(parts[2], "base64url"),
    )
  )
    throw new IdentityError(401);

  if (checkAccount) await verifyCurrentAccount(token, claims.sub, claims.auth_time);

  return {
    uid: claims.sub,
    email:
      typeof claims.email === "string" && claims.email_verified === true
        ? claims.email.trim().toLowerCase()
        : null,
  };
}

async function verifyCurrentAccount(token: string, uid: string, authTime: number) {
  const key = process.env.FIREBASE_ACCOUNT_LOOKUP_API_KEY?.trim();
  if (!key) throw new IdentityError(503);
  const url = new URL("https://identitytoolkit.googleapis.com/v1/accounts:lookup");
  url.searchParams.set("key", key);
  let response: Response;
  let data;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ idToken: token }),
      signal: AbortSignal.timeout(5000),
      redirect: "error",
    });
    data = await response.json();
  } catch {
    throw new IdentityError(503);
  }
  if (!response.ok) {
    const reason = data?.error?.message;
    if (["INVALID_ID_TOKEN", "TOKEN_EXPIRED", "USER_DISABLED", "USER_NOT_FOUND"].includes(reason)) {
      throw new IdentityError(401);
    }
    throw new IdentityError(503);
  }
  const account = data?.users?.length === 1 ? data.users[0] : null;
  if (!account || account.localId !== uid || account.disabled === true)
    throw new IdentityError(403);
  if (typeof account.validSince !== "string" || !/^\d+$/.test(account.validSince))
    throw new IdentityError(503);
  const validSince = Number(account.validSince);
  if (!Number.isSafeInteger(validSince)) throw new IdentityError(503);
  if (authTime < validSince) throw new IdentityError(401);
}
