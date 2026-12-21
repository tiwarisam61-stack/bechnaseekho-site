import { getFirebaseSession } from "@/lib/firebase-auth";

export class CrmRequestError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export function uploadCrmResume(id: string, pdf?: File) {
  return crmFetch<{ sheet: string; website?: "sent" | "pending" | "off" }>({
    headers: {
      "X-CareerSync-Resume": pdf ? "upload" : "sync",
      "X-CareerSync-Candidate": id,
      ...(pdf ? { "Content-Type": "application/pdf", "X-CareerSync-Resume-Consent": "confirmed" } : {}),
    },
    body: pdf,
  });
}

export function crmRequest<T>(operation: string, input = {}): Promise<T> {
  return crmFetch<T>({
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ operation, input }),
  });
}

async function crmFetch<T>(init: RequestInit): Promise<T> {
  const {
    data: { session },
    error,
  } = await getFirebaseSession();
  if (error) throw new CrmRequestError("Your sign-in could not be verified. Please try again.", 401);
  if (!session) throw new CrmRequestError("Sign in with your CRM employee account.", 401);
  const response = await fetch("/api/careersync-crm", {
    method: "POST",
    headers: { ...init.headers, Authorization: "Bearer " + session.access_token },
    body: init.body,
  });
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    throw new CrmRequestError(data?.error ?? "The CRM service is unavailable.", response.status);
  }
  return response.json() as Promise<T>;
}

