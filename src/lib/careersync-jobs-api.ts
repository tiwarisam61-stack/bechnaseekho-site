import { getFirebaseSession } from "@/lib/firebase-auth";
import type { PortalProfile } from "@/lib/candidate-portal-profile";

async function careerSyncFetch(input: string, init?: RequestInit) {
  if (!input.startsWith("/api/careersync-jobs")) return fetch(input, init);
  const { data: { session } } = await getFirebaseSession();
  const headers = new Headers(init?.headers);
  if (session?.access_token) headers.set("Authorization", `Bearer ${session.access_token}`);
  return fetch(input, { ...init, headers });
}

export class CandidatePortalProfileError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

export async function candidatePortalProfile(update?: { revision: number; fields: PortalProfile }) {
  const response = await careerSyncFetch("/api/careersync-jobs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ type: "portal_profile", operation: update ? "save" : "read", ...update }),
  });
  const result = await response.json();
  if (!response.ok) throw new CandidatePortalProfileError(result.error ?? "Shared profile is unavailable.", response.status);
  return result as { fields: PortalProfile; revision: number; updated_at: string | null };
}

import type { DemoApplicationRecord, DemoJobRecord, DemoRole } from "@/lib/careersync-demo";

export type SharedJobInput = {
  role: string;
  company: string;
  location: string;
  employmentType: string;
  experience: string;
  salary: string;
  description: string;
  tags: string[];
  industry?: string | null;
  openPositions?: number | null;
  responsibilities?: string[] | null;
  requiredSkills?: string[] | null;
  preferredSkills?: string[] | null;
  applicationDeadline?: string | null;
  recruiterEmail?: string | null;
  localOwnerId?: string | null;
};

export type SharedApplicationInput = {
  jobId: string;
  userId: string;
  fullName: string;
  email: string;
  phone?: string | null;
  resumePath?: string | null;
  resumeUrl?: string | null;
  coverLetter?: string | null;
};

export type SharedResumeUpload = {
  path: string;
  url: string;
  name: string;
};

export type SharedResumeUploadDetails = {
  candidateName?: string | null;
  candidateEmail?: string | null;
  candidatePhone?: string | null;
  candidateCity?: string | null;
  candidateExperience?: string | null;
  candidateLastRole?: string | null;
  source?: string | null;
};

export type SharedResumeParseResult = {
  phone: string | null;
  email: string | null;
  name: string | null;
  city: string | null;
  totalExperience: string | null;
  lastRole: string | null;
  companies: string[];
  skills: string[];
  education: string[];
  noticePeriod: string | null;
  currentCtc: string | null;
  expectedCtc: string | null;
  languages: string[];
  summary?: string | null;
  jobGaps?: string[];
  roleFit?: string[];
  recruiterRecommendation?: string;
  confidence?: number;
  source?: "ai" | "fallback";
};

export async function fetchSharedCareerSyncJobs(input: {
  role: DemoRole;
  userId: string;
  email?: string | null;
}) {
  const params = new URLSearchParams({
    role: input.role,
    userId: input.userId,
  });
  if (input.email) params.set("email", input.email);

  const response = await careerSyncFetch(`/api/careersync-jobs?${params.toString()}`);
  const body = (await response.json().catch(() => null)) as { jobs?: DemoJobRecord[]; error?: string } | null;
  if (!response.ok) throw new Error(body?.error || "Could not load shared jobs.");
  return body?.jobs ?? [];
}

export async function fetchPublicCareerSyncJobs() {
  const response = await fetch("/api/careersync-jobs?role=public");
  const body = (await response.json().catch(() => null)) as { jobs?: DemoJobRecord[]; error?: string } | null;
  if (!response.ok) throw new Error(body?.error || "Could not load public jobs.");
  return (body?.jobs ?? []).filter((job) => job.status === "approved" && job.is_active && job.is_verified);
}

export async function fetchSharedCareerSyncApplications(input: {
  role: DemoRole;
  userId: string;
  email?: string | null;
}) {
  const params = new URLSearchParams({
    resource: "applications",
    role: input.role,
    userId: input.userId,
  });
  if (input.email) params.set("email", input.email);

  const response = await careerSyncFetch(`/api/careersync-jobs?${params.toString()}`);
  const body = (await response.json().catch(() => null)) as { applications?: DemoApplicationRecord[]; error?: string } | null;
  if (!response.ok) throw new Error(body?.error || "Could not load shared applications.");
  return body?.applications ?? [];
}

export async function fetchSharedCareerSyncResumeInsights(input: {
  role: DemoRole;
  userId: string;
  email?: string | null;
}) {
  const params = new URLSearchParams({
    resource: "resume-insights",
    role: input.role,
    userId: input.userId,
  });
  if (input.email) params.set("email", input.email);

  const response = await careerSyncFetch(`/api/careersync-jobs?${params.toString()}`);
  const body = (await response.json().catch(() => null)) as {
    resumeInsights?: {
      bucket: string;
      storageCount: number;
      samplePaths: string[];
      storageFiles?: Array<{
        path: string;
        fileName: string;
        folder: string;
        downloadUrl: string | null;
        uploadedAt: string | null;
        size: number | null;
        originalFileName?: string | null;
        candidateName?: string | null;
        candidateEmail?: string | null;
        candidatePhone?: string | null;
        candidateCity?: string | null;
        candidateExperience?: string | null;
        candidateLastRole?: string | null;
        source?: string | null;
      }>;
      checkedAt: string;
    };
    error?: string;
  } | null;
  if (!response.ok) throw new Error(body?.error || "Could not load resume storage insights.");
  return body?.resumeInsights ?? null;
}

export async function persistSharedCareerSyncApplication(input: SharedApplicationInput) {
  const response = await careerSyncFetch("/api/careersync-jobs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ type: "application", ...input }),
  });
  const body = (await response.json().catch(() => null)) as { application?: DemoApplicationRecord; error?: string } | null;
  if (!response.ok) throw new Error(body?.error || "Could not submit application.");
  return body?.application ?? null;
}

export async function uploadSharedCareerSyncResume(input: { userId: string; file: File } & SharedResumeUploadDetails): Promise<SharedResumeUpload> {
  const formData = new FormData();
  formData.set("type", "resume");
  formData.set("userId", input.userId);
  formData.set("file", input.file);
  if (input.candidateName) formData.set("candidateName", input.candidateName);
  if (input.candidateEmail) formData.set("candidateEmail", input.candidateEmail);
  if (input.candidatePhone) formData.set("candidatePhone", input.candidatePhone);
  if (input.candidateCity) formData.set("candidateCity", input.candidateCity);
  if (input.candidateExperience) formData.set("candidateExperience", input.candidateExperience);
  if (input.candidateLastRole) formData.set("candidateLastRole", input.candidateLastRole);
  if (input.source) formData.set("source", input.source);

  const response = await careerSyncFetch("/api/careersync-jobs", {
    method: "POST",
    body: formData,
  });
  const body = (await response.json().catch(() => null)) as { resume?: SharedResumeUpload; error?: string } | null;
  if (!response.ok) throw new Error(body?.error || "Could not upload resume.");
  if (!body?.resume) throw new Error("Resume upload did not return a file link.");
  return body.resume;
}

export function getSharedResumeUploadUserId(source = "resume-upload") {
  const safeSource = source.replace(/[^a-z0-9_-]/gi, "-").slice(0, 40) || "resume-upload";
  if (typeof window === "undefined") return `${safeSource}-server`;

  const key = `careersync_${safeSource}_user_id`;
  const existing = window.localStorage.getItem(key);
  if (existing) return existing;

  const random =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  const userId = `${safeSource}-${random}`;
  window.localStorage.setItem(key, userId);
  return userId;
}

export async function parseSharedCareerSyncResume(input: { text: string; fileName?: string }): Promise<SharedResumeParseResult | null> {
  const response = await careerSyncFetch("/api/careersync-resume-parse", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  const body = (await response.json().catch(() => null)) as { resume?: SharedResumeParseResult; error?: string } | null;
  if (!response.ok) throw new Error(body?.error || "Could not parse resume.");
  return body?.resume ?? null;
}

export async function updateSharedCareerSyncApplicationStatus(input: {
  applicationId: string;
  status: string;
}) {
  const response = await careerSyncFetch("/api/careersync-jobs", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ type: "application-status", ...input }),
  });
  const body = (await response.json().catch(() => null)) as { application?: DemoApplicationRecord; error?: string } | null;
  if (!response.ok) throw new Error(body?.error || "Could not update application status.");
  return body?.application ?? null;
}

export async function requestSharedCareerSyncProfileUnlock(input: {
  applicationId: string;
  requestedBy?: string | null;
  note?: string | null;
}) {
  const response = await careerSyncFetch("/api/careersync-jobs", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ type: "application-unlock-request", ...input }),
  });
  const body = (await response.json().catch(() => null)) as { application?: DemoApplicationRecord; error?: string } | null;
  if (!response.ok) throw new Error(body?.error || "Could not request profile unlock.");
  return body?.application ?? null;
}

export async function requestSharedCareerSyncDatabaseProfileUnlock(input: {
  resumePath: string;
  jobId: string;
  requestedBy?: string | null;
  requesterUserId?: string | null;
  requesterEmail?: string | null;
  note?: string | null;
}) {
  const response = await careerSyncFetch("/api/careersync-jobs", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ type: "database-profile-unlock-request", ...input }),
  });
  const body = (await response.json().catch(() => null)) as { application?: DemoApplicationRecord; error?: string } | null;
  if (!response.ok) throw new Error(body?.error || "Could not request database profile unlock.");
  return body?.application ?? null;
}

export async function reviewSharedCareerSyncProfileUnlock(input: {
  applicationId: string;
  approved: boolean;
  reviewedBy?: string | null;
  note?: string | null;
}) {
  const response = await careerSyncFetch("/api/careersync-jobs", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ type: "application-unlock-review", ...input }),
  });
  const body = (await response.json().catch(() => null)) as { application?: DemoApplicationRecord; error?: string } | null;
  if (!response.ok) throw new Error(body?.error || "Could not review profile unlock.");
  return body?.application ?? null;
}

export async function repairSharedCareerSyncApplications(applications: DemoApplicationRecord[]) {
  const response = await careerSyncFetch("/api/careersync-jobs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ type: "repair-applications", applications }),
  });
  const body = (await response.json().catch(() => null)) as {
    inserted?: number;
    skipped?: number;
    applications?: DemoApplicationRecord[];
    error?: string;
  } | null;
  if (!response.ok) throw new Error(body?.error || "Could not repair applications.");
  return {
    inserted: body?.inserted ?? 0,
    skipped: body?.skipped ?? 0,
    applications: body?.applications ?? [],
  };
}

export async function persistSharedCareerSyncJob(input: SharedJobInput) {
  const response = await careerSyncFetch("/api/careersync-jobs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  const body = (await response.json().catch(() => null)) as { job?: DemoJobRecord; error?: string } | null;
  if (!response.ok) throw new Error(body?.error || "Could not save shared job.");
  return body?.job ?? null;
}

export async function updateSharedCareerSyncJob(input: SharedJobInput & { jobId: string }) {
  const response = await careerSyncFetch("/api/careersync-jobs", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  const body = (await response.json().catch(() => null)) as { job?: DemoJobRecord; error?: string } | null;
  if (!response.ok) throw new Error(body?.error || "Could not update shared job.");
  return body?.job ?? null;
}

export async function reviewSharedCareerSyncJob(input: {
  jobId: string;
  status: DemoJobRecord["status"];
  reviewedBy?: string | null;
}) {
  const response = await careerSyncFetch("/api/careersync-jobs", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  const body = (await response.json().catch(() => null)) as { job?: DemoJobRecord; error?: string } | null;
  if (!response.ok) throw new Error(body?.error || "Could not update shared job.");
  return body?.job ?? null;
}

export async function fetchCareerSyncResumeDownload(path: string) {
  const params = new URLSearchParams({ resource: "resume-download", path });
  const response = await careerSyncFetch("/api/careersync-jobs?" + params);
  if (!response.ok) throw new Error("Resume download is unavailable.");
  const data = await response.json();
  return data.url as string;
}
