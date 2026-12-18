import { createSign } from "node:crypto";

const tab = "'JobRequirements'";
const tokenUrl = "https://oauth2.googleapis.com/token";

export type ResumeSheetResult = "updated" | "not configured" | "columns missing" |
  "candidate ID not found" | "duplicate candidate ID" | "unavailable";

function column(index: number): string {
  return index < 26 ? String.fromCharCode(65 + index) :
    column(Math.floor(index / 26) - 1) + column(index % 26);
}

export async function mirrorResume(candidateIds: readonly string[], receivedAt: string): Promise<ResumeSheetResult> {
  const credentials = process.env.CRM_RESUME_SHEETS_CREDENTIALS_B64;
  const sheetId = process.env.CRM_RESUME_SHEET_ID;
  if (!credentials || !sheetId) return "not configured";
  if (!/^[\w-]+$/.test(sheetId)) return "unavailable";
  const ids = new Set(candidateIds.filter((id) => /^CS-[A-Z0-9]{1,32}$/.test(id)));
  if (!ids.size) return "candidate ID not found";
  const normalize = (id: unknown) => typeof id === "string" ? id.trim().toUpperCase() : "";

  try {
    const account = JSON.parse(Buffer.from(credentials, "base64").toString("utf8"));
    if (account.type !== "service_account" || account.project_id !== "careersync-crm-staging" ||
      !/^careersync-resume-sheets@careersync-crm-staging\.iam\.gserviceaccount\.com$/.test(account.client_email))
      return "unavailable";
    const signal = AbortSignal.timeout(6500);
    const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const now = Math.floor(Date.now() / 1000);
    const jwt = encode({ alg: "RS256", typ: "JWT" }) + "." + encode({
      iss: account.client_email, scope: "https://www.googleapis.com/auth/spreadsheets",
      aud: tokenUrl, iat: now, exp: now + 300,
    });
    const signature = createSign("RSA-SHA256").update(jwt).sign(account.private_key, "base64url");
    const tokenResponse = await fetch(tokenUrl, {
      method: "POST", redirect: "error", signal,
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion: jwt + "." + signature,
      }),
    });
    if (!tokenResponse.ok) return "unavailable";
    const { access_token: accessToken } = await tokenResponse.json();
    if (typeof accessToken !== "string") return "unavailable";

    const base = `https://sheets.googleapis.com/v4/spreadsheets/${sheetId}/values/`;
    const headers = { Authorization: "Bearer " + accessToken };
    async function get(range: string): Promise<unknown[][]> {
      const response = await fetch(base + encodeURIComponent(tab + "!" + range), {
        headers, redirect: "error", signal,
      });
      if (!response.ok) throw new Error("Sheet read failed");
      return (await response.json()).values ?? [];
    }
    const [labels = []] = await get("1:1");
    const idIndex = labels.indexOf("Candidate ID");
    const statusIndex = labels.indexOf("CRM Resume Status");
    if (idIndex < 0 || statusIndex < 0 ||
      labels[statusIndex + 1] !== "CRM First Resume Received At (UTC)" ||
      ["Candidate ID", "CRM Resume Status", "CRM First Resume Received At (UTC)"]
        .some((label) => labels.filter((value) => value === label).length !== 1))
      return "columns missing";

    const idColumn = column(idIndex);
    const rows = await get(`${idColumn}2:${idColumn}`);
    const matches = rows.flatMap(([id], index) => ids.has(normalize(id)) ? [index + 2] : []);
    if (matches.length !== 1) return matches.length ? "duplicate candidate ID" : "candidate ID not found";
    const [row] = matches;
    const [[current] = []] = await get(`${idColumn}${row}`);
    if (normalize(current) !== normalize(rows[row - 2][0])) return "unavailable";

    const range = `${tab}!${column(statusIndex)}${row}:${column(statusIndex + 1)}${row}`;
    const updated = await fetch(base + encodeURIComponent(range) + "?valueInputOption=RAW", {
      method: "PUT", headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ values: [["Received", new Date(receivedAt).toISOString()]] }),
      redirect: "error", signal,
    });
    return updated.ok && (await updated.json()).updatedCells === 2 ? "updated" : "unavailable";
  } catch {
    return "unavailable";
  }
}
