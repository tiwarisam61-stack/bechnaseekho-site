import { createFileRoute } from "@tanstack/react-router";
import type { Database } from "@/integrations/supabase/types";
import type { DemoApplicationRecord, DemoJobRecord } from "@/lib/careersync-demo";

type ApplicationRow = Database["public"]["Tables"]["applications"]["Row"];
type JobRow = Database["public"]["Tables"]["jobs"]["Row"];
type JobStatus = DemoJobRecord["status"];
type StorageFileInsight = {
  path: string;
  fileName: string;
  folder: string;
  downloadUrl: string | null;
  uploadedAt: string | null;
  size: number | null;
  originalFileName: string | null;
  candidateName: string | null;
  candidateEmail: string | null;
  candidatePhone: string | null;
  candidateCity: string | null;
  candidateExperience: string | null;
  candidateLastRole: string | null;
  source: string | null;
};

const JOB_STATUSES = new Set<JobStatus>(["approved", "pending", "rejected", "changes_requested"]);
const APPLICATION_STATUSES = new Set(["submitted", "under_review", "interview", "offer", "rejected", "withdrawn"]);
const DEFAULT_RESUME_BUCKET = "careersync-resumes";
const APPLICATION_NOTE_LIMIT = 6000;

export const Route = createFileRoute("/api/careersync-jobs")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const url = new URL(request.url);
          const resource = url.searchParams.get("resource");
          if (process.env.CRM_HOSTED_STAGING === "true" && resource === "resume-insights") {
            const { firebaseIdentity } = await import("@/lib/firebase-identity.server");
            const actor = await firebaseIdentity(request, true);
            const supabaseAdmin = await getSupabaseAdmin();
            const session = await supabaseAdmin.rpc("careersync_crm", {
              actor_uid: actor.uid, operation: "session", input: {},
            });
            if (session.error && session.error.code !== "42501") throw session.error;
            const staff = session.data as { role?: string } | null;
            if (staff?.role !== "management") return privateJson({ error: "CRM management access required." }, 403);
            const insights = await getResumeStorageInsights(supabaseAdmin, true, false);
            return privateJson({ resumeInsights: { storageCount: insights.storageCount,
              recruiterCandidateCount: insights.recruiterCandidateCount, checkedAt: insights.checkedAt } });
          }
          const publicJobs = !resource && url.searchParams.get("role") === "public";
          const actor = publicJobs || (!resource && !request.headers.has("Authorization"))
            ? null : await getActor(request);
          const role = actor?.role ?? "public";
          const email = actor?.email ?? "";
          const userId = actor?.uid ?? "";
          const supabaseAdmin = await getSupabaseAdmin();

          if (url.searchParams.get("resource") === "applications") {
            const applications = await listApplicationsForRole({ supabaseAdmin, role, email, userId, profileId: actor?.profileId ?? null });
            const access = role === "company" ? await approvedApplications(supabaseAdmin, applications) : new Set<string>();
            return privateJson({ applications: applications.map((row) => visibleApplication(row, role, access.has(row.id))) });
          }

          if (url.searchParams.get("resource") === "resume-download") {
            const path = requireStoragePath(url.searchParams.get("path"));
            if (!(await canDownloadResume(supabaseAdmin, actor, path))) {
              return Response.json({ error: "Resume access denied." }, { status: 403 });
            }
            const fileName = clean(url.searchParams.get("fileName"), 180) || path.split("/").pop() || "resume";
            const signed = await supabaseAdmin.storage
              .from(getResumeBucket())
              .createSignedUrl(path, 60 * 2, { download: fileName });

            if (signed.error) throw signed.error;
            return Response.json({ url: signed.data.signedUrl }, { headers: { "Cache-Control": "private, no-store" } });
          }

          if (url.searchParams.get("resource") === "resume-insights") {
            if (role !== "admin" && role !== "company") return Response.json({ error: "Admin or company access required." }, { status: 403 });
            const insights = await getResumeStorageInsights(supabaseAdmin, role === "admin");
            return privateJson({ resumeInsights: role === "company" ? sanitizeResumeInsightsForCompany(insights) : insights });
          }

          let query = supabaseAdmin
            .from("jobs")
            .select("*")
            .order("created_at", { ascending: false })
            .limit(200);

          if (role === "company") {
            if (!email) return Response.json({ jobs: [] });
          } else if (role !== "admin") {
            query = query
              .eq("status", "approved")
              .eq("is_active", true)
              .eq("is_verified", true);
          }

          const { data, error } = await query;
          if (error) throw error;

          const jobs = role === "company"
            ? (data ?? []).filter((job) => isCompanyJobMatch(job, email))
            : (data ?? []);

          return privateJson({
            jobs: jobs.map((job) => {
              const result = toDemoJob(job, role === "company" ? userId : null);
              return role === "admin" || role === "company" ? result : { ...result, recruiter_notes: null };
            }),
          });
        } catch (error) {
          return sharedJobError(error);
        }
      },
      POST: async ({ request }) => {
        try {
          const supabaseAdmin = await getSupabaseAdmin();
          const contentType = request.headers.get("content-type") ?? "";
          if (contentType.includes("multipart/form-data")) {
            const formData = await request.formData();
            const file = formData.get("file");
            if (!(file instanceof File)) throw new Error("Missing required field: file");
            const actor = request.headers.has("Authorization") ? await getActor(request) : null;
            const resume = await uploadResumeFile({
              supabaseAdmin,
              userId: actor?.uid ?? "guest-" + crypto.randomUUID(),
              file,
              candidateName: clean(formData.get("candidateName"), 160),
              candidateEmail: clean(formData.get("candidateEmail"), 255).toLowerCase(),
              candidatePhone: clean(formData.get("candidatePhone"), 30),
              candidateCity: clean(formData.get("candidateCity"), 120),
              candidateExperience: clean(formData.get("candidateExperience"), 120),
              candidateLastRole: clean(formData.get("candidateLastRole"), 160),
              source: clean(formData.get("source"), 80),
            });
            if (process.env.CRM_LOCAL_ENABLED === "true") {
              try {
                const { captureWebIntake } = await import("@/lib/crm-intake.server");
                await captureWebIntake({
                  kind: "resume",
                  eventId: resume.path,
                  uid: actor?.role === "candidate" ? actor.uid : null,
                  path: resume.path,
                  profile: {
                    name: clean(formData.get("candidateName"), 160),
                    phone: clean(formData.get("candidatePhone"), 30),
                    email: (actor?.role === "candidate" ? actor.email : null) ?? clean(formData.get("candidateEmail"), 255),
                    verified_email: actor?.role === "candidate" ? actor.email : null,
                    city: clean(formData.get("candidateCity"), 120),
                  },
                });
              } catch {
                // The stored object remains available for reconciliation.
                console.warn("CareerSync: resume intake needs reconciliation.");
              }
            }
            return privateJson({ resume });
          }

          const payload = await request.json();
          if (payload?.type === "portal_profile") {
            const { hostedCrmStagingEnabled } = await import("@/lib/crm-hosted-staging.server");
            if (!hostedCrmStagingEnabled()) return privateJson({ error: "Shared profiles are unavailable." }, 404);
            const actor = await getActor(request, "candidate");
            const { portalSelfRequest } = await import("@/lib/candidate-portal.server");
            const result = await portalSelfRequest(actor.uid, payload);
            return privateJson(result.body, result.status);
          }
          if (payload?.type === "registration") {
            if (process.env.CRM_LOCAL_ENABLED !== "true") return privateJson({ accepted: false });
            const { captureWebIntake, isolatedCrmEnabled } = await import("@/lib/crm-intake.server");
            if (!isolatedCrmEnabled()) return privateJson({ accepted: false });
            const actor = await getActor(request, "candidate");
            await captureWebIntake({
              kind: "registration",
              eventId: actor.uid + ":" + await resumeOwnerFolder(actor.email ?? "unverified"),
              uid: actor.uid,
              profile: { name: clean(payload.name, 160), email: actor.email, verified_email: actor.email },
            });
            return privateJson({ accepted: true });
          }
          if (payload?.type === "application") {
            const actor = await getActor(request, "candidate");
            const originalUserId = actor.uid;
            const jobId = requireUuid(payload.jobId, "jobId");
            const { data: job, error: jobError } = await supabaseAdmin.from("jobs").select("id")
              .eq("id", jobId).eq("status", "approved").eq("is_active", true).eq("is_verified", true).maybeSingle();
            if (jobError) throw jobError;
            if (!job) return Response.json({ error: "Job is unavailable." }, { status: 404 });
            const path = requireStoragePath(payload.resumePath);
            if (!path.startsWith(await resumeOwnerFolder(actor.uid) + "/")) {
              return Response.json({ error: "Resume access denied." }, { status: 403 });
            }
            const application = await applicationPayload(supabaseAdmin, {
              ...payload, userId: await resolveVerifiedCandidate(supabaseAdmin, actor), resumePath: path, resumeUrl: null,
            });
            const { data: existing, error: existingError } = await supabaseAdmin
              .from("applications")
              .select("*")
              .eq("job_id", application.job_id)
              .eq("user_id", application.user_id)
              .maybeSingle();

            if (existingError) throw existingError;
            if (existing) {
              const { data: refreshed, error: refreshError } = await supabaseAdmin
                .from("applications")
                .update({
                  full_name: application.full_name,
                  email: application.email,
                  phone: application.phone,
                  resume_path: application.resume_path,
                  resume_url: null,
                  cover_letter: application.cover_letter,
                  updated_at: new Date().toISOString(),
                })
                .eq("id", existing.id)
                .select("*")
                .single();
              if (refreshError) throw refreshError;
              return Response.json({ application: toDemoApplication(refreshed, originalUserId) });
            }

            const { data, error } = await supabaseAdmin
              .from("applications")
              .insert(application)
              .select("*")
              .single();

            if (error) throw error;
            return Response.json({ application: toDemoApplication(data, originalUserId) });
          }

          if (payload?.type === "repair-applications") {
            await getActor(request, "admin");
            const result = await repairApplications(supabaseAdmin, payload.applications);
            return Response.json(result);
          }

          const actor = await getActor(request, "company", "admin");
          const recruiterEmail = actor.email;

          const { data, error } = await supabaseAdmin
            .from("jobs")
            .insert({
              ...jobPayload(payload),
              status: "pending",
              is_active: true,
              is_verified: false,
              recruiter_email: recruiterEmail || null,
              posted_by: null,
            })
            .select("*")
            .single();

          if (error) throw error;
          return Response.json({ job: toDemoJob(data, actor.uid) });
        } catch (error) {
          return sharedJobError(error);
        }
      },
      PUT: async ({ request }) => {
        try {
          const payload = await request.json();
          const jobId = requireUuid(payload.jobId, "jobId");
          const supabaseAdmin = await getSupabaseAdmin();
          const actor = await getActor(request, "company", "admin");
          await requireJobAccess(supabaseAdmin, jobId, actor);
          const recruiterEmail = actor.email;

          const { data, error } = await supabaseAdmin
            .from("jobs")
            .update({
              ...jobPayload(payload),
              status: "pending",
              is_active: true,
              is_verified: false,
              recruiter_email: recruiterEmail || null,
            })
            .eq("id", jobId)
            .select("*")
            .single();

          if (error) throw error;
          return Response.json({ job: toDemoJob(data, actor.uid) });
        } catch (error) {
          return sharedJobError(error);
        }
      },
      PATCH: async ({ request }) => {
        try {
          const payload = await request.json();
          if (payload?.type === "application-unlock-request") {
            const actor = await getActor(request, "company");
            const applicationId = requireUuid(payload.applicationId, "applicationId");
            const supabaseAdmin = await getSupabaseAdmin();
            const { data: existing, error: existingError } = await supabaseAdmin
              .from("applications")
              .select("*")
              .eq("id", applicationId)
              .single();
            if (existingError) throw existingError;

            await requireJobAccess(supabaseAdmin, existing.job_id, actor);
            const nextCoverLetter = appendApplicationMeta(existing.cover_letter, [
              `Unlock Requested: true`,
              `Unlock Status: requested`,
              `Unlock Requested By: ${actor.uid}`,
              `Unlock Requested At: ${new Date().toISOString()}`,
              `Admin Log: ${new Date().toISOString()} | unlock_requested | ${clean(payload.note, 240) || "Recruiter requested full profile and resume access."}`,
            ]);

            const { data, error } = await supabaseAdmin
              .from("applications")
              .update({ cover_letter: nextCoverLetter, updated_at: new Date().toISOString() })
              .eq("id", applicationId)
              .select("*")
              .single();

            if (error) throw error;
            return privateJson({ application: visibleApplication(data, "company") });
          }

          if (payload?.type === "database-profile-unlock-request") {
            const actor = await getActor(request, "company");
            const supabaseAdmin = await getSupabaseAdmin();
            const resumePath = requireStoragePath(payload.resumePath);
            const jobId = requireUuid(payload.jobId, "jobId");
            await requireJobAccess(supabaseAdmin, jobId, actor);
            const application = await createDatabaseProfileUnlockRequest({
              supabaseAdmin,
              resumePath,
              jobId,
              requestedBy: actor.uid,
              requesterUserId: actor.uid,
              requesterEmail: actor.email ?? "",
              note: clean(payload.note, 240),
            });
            return privateJson({ application: visibleApplication(application, "company") });
          }

          if (payload?.type === "application-unlock-review") {
            const actor = await getActor(request, "admin");
            const applicationId = requireUuid(payload.applicationId, "applicationId");
            if (typeof payload.approved !== "boolean") {
              return Response.json({ error: "A review decision is required." }, { status: 400 });
            }
            const approved = payload.approved;
            const supabaseAdmin = await getSupabaseAdmin();
            const { data: existing, error: existingError } = await supabaseAdmin
              .from("applications")
              .select("*")
              .eq("id", applicationId)
              .single();
            if (existingError) throw existingError;

            const nextCoverLetter = appendApplicationMeta(existing.cover_letter, [
              `Unlock Status: ${approved ? "approved" : "rejected"}`,
              `Unlock Reviewed By: ${actor.uid}`,
              `Unlock Reviewed At: ${new Date().toISOString()}`,
              `Admin Log: ${new Date().toISOString()} | unlock_${approved ? "approved" : "rejected"} | ${clean(payload.note, 240) || (approved ? "Profile sharing approved for recruiter." : "Profile sharing request rejected.")}`,
            ]);

            const { data, error } = await supabaseAdmin.rpc("careersync_review_resume", {
              actor_uid: actor.uid,
              target_application: applicationId,
              next_approval: approved,
              review_note: nextCoverLetter,
            }).single();
            if (error) throw error;
            return Response.json({ application: toDemoApplication(data) });
          }

          if (payload?.type === "application-status") {
            await getActor(request, "admin");
            const applicationId = requireUuid(payload.applicationId, "applicationId");
            const status = normalizeApplicationStatus(payload.status);
            const supabaseAdmin = await getSupabaseAdmin();
            const { data: existing, error: existingError } = await supabaseAdmin
              .from("applications")
              .select("cover_letter")
              .eq("id", applicationId)
              .single();
            if (existingError) throw existingError;

            const { data, error } = await supabaseAdmin
              .from("applications")
              .update({
                status,
                cover_letter: appendApplicationMeta(existing.cover_letter, [
                  `Admin Log: ${new Date().toISOString()} | status_${status} | Application moved to ${status}.`,
                ]),
                updated_at: new Date().toISOString(),
              })
              .eq("id", applicationId)
              .select("*")
              .single();

            if (error) throw error;
            return Response.json({ application: toDemoApplication(data) });
          }

          const jobId = requireUuid(payload.jobId, "jobId");
          await getActor(request, "admin");
          const status = normalizeStatus(payload.status);
          const supabaseAdmin = await getSupabaseAdmin();

          const { data, error } = await supabaseAdmin
            .from("jobs")
            .update({
              status,
              is_verified: status === "approved",
              is_active: status !== "rejected",
            })
            .eq("id", jobId)
            .select("*")
            .single();

          if (error) throw error;
          return Response.json({ job: toDemoJob(data, null) });
        } catch (error) {
          return sharedJobError(error);
        }
      },
    },
  },
});

function privateJson(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
}

async function resumeOwnerFolder(uid: string) {
  const { createHash } = await import("node:crypto");
  return createHash("sha256").update(uid).digest("hex");
}

async function approvedApplications(
  db: Awaited<ReturnType<typeof getSupabaseAdmin>>,
  applications: ApplicationRow[],
) {
  if (!applications.length) return new Set<string>();
  const { data, error } = await db.from("careersync_resume_access").select("application_id")
    .eq("approved", true).in("application_id", applications.map((row) => row.id));
  if (error) throw error;
  return new Set(data.map((row) => row.application_id));
}

function visibleApplication(application: ApplicationRow, role: string, approved = false) {
  const response = toDemoApplication(application);
  if (role !== "company" || approved) return response;
  const status = [...(application.cover_letter ?? "").matchAll(/^Unlock Status: (rejected|requested)$/gim)].at(-1)?.[1];
  return {
    ...response,
    email: "",
    phone: null,
    resume_path: null,
    cover_letter: status ? "Unlock Status: " + status.toLowerCase() : null,
  };
}

async function canDownloadResume(
  db: Awaited<ReturnType<typeof getSupabaseAdmin>>,
  actor: Awaited<ReturnType<typeof getActor>> | null,
  path: string,
) {
  if (!actor || !["admin", "candidate", "company"].includes(actor.role)) return false;
  if (actor.role === "admin") return true;
  if (actor.role === "candidate" && path.startsWith(await resumeOwnerFolder(actor.uid) + "/")) return true;
  const { data, error } = await db.from("applications").select("*").eq("resume_path", path);
  if (error) throw error;
  if (actor.role === "candidate") return Boolean(actor.profileId && data.some((row) => row.user_id === actor.profileId));
  if (actor.role !== "company" || !actor.email) return false;
  const access = await approvedApplications(db, data);
  const ids = data.filter((row) => access.has(row.id)).map((row) => row.job_id);
  if (!ids.length) return false;
  const { data: jobs, error: jobsError } = await db.from("jobs").select("company, recruiter_email").in("id", ids);
  if (jobsError) throw jobsError;
  return jobs.some((job) => isCompanyJobMatch(job, actor.email!));
}

async function getActor(request: Request, ...roles: string[]) {
  const { sharedActor } = await import("@/lib/shared-actor.server");
  return sharedActor(request, ...roles);
}

async function requireJobAccess(
  db: Awaited<ReturnType<typeof getSupabaseAdmin>>,
  id: string,
  actor: Awaited<ReturnType<typeof getActor>>,
) {
  if (actor.role === "admin") return;
  const { data, error } = await db.from("jobs").select("recruiter_email").eq("id", id).maybeSingle();
  if (error) throw error;
  if (!actor.email || data?.recruiter_email?.trim().toLowerCase() !== actor.email) {
    const { IdentityError } = await import("@/lib/firebase-identity.server");
    throw new IdentityError(403);
  }
}

async function resolveVerifiedCandidate(
  db: Awaited<ReturnType<typeof getSupabaseAdmin>>,
  actor: Awaited<ReturnType<typeof getActor>>,
) {
  if (actor.profileId) return actor.profileId;
  const { createHash } = await import("node:crypto");
  const accountKey = createHash("sha256").update(actor.uid).digest("hex").slice(0, 40);
  const result = await db.auth.admin.createUser({
    email: "firebase-" + accountKey + "@careersync.invalid",
    email_confirm: true,
    password: randomAuthPassword(),
    app_metadata: { careersync_firebase_uid: actor.uid },
  });
  if (result.data.user) return result.data.user.id;
  const retry = await db.rpc("careersync_actor", { firebase_uid: actor.uid });
  if (retry.data?.[0]?.profile_id) return retry.data[0].profile_id;
  throw new Error("Could not prepare application account.");
}

async function getSupabaseAdmin() {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin;
}

function toDemoJob(job: JobRow, localOwnerId: string | null): DemoJobRecord {
  const status = normalizeStatus(job.status);
  return {
    id: job.id,
    external_id: job.external_id,
    role: job.role,
    company: job.company,
    logo: job.logo,
    location: job.location,
    experience: job.experience,
    salary: job.salary,
    employment_type: job.employment_type,
    description: job.description,
    tags: job.tags ?? [],
    created_at: job.created_at,
    updated_at: job.updated_at,
    is_verified: Boolean(job.is_verified),
    is_active: Boolean(job.is_active),
    status,
    industry: job.industry,
    shift: job.shift,
    open_positions: job.open_positions,
    responsibilities: job.responsibilities ?? [],
    required_skills: job.required_skills ?? [],
    preferred_skills: job.preferred_skills ?? [],
    benefits: job.benefits ?? [],
    office_address: job.office_address,
    company_overview: job.company_overview,
    company_website: job.company_website,
    recruiter_whatsapp: job.recruiter_whatsapp,
    recruiter_email: job.recruiter_email,
    recruiter_notes: job.recruiter_notes,
    application_deadline: job.application_deadline,
    posted_by: localOwnerId,
  };
}

function toDemoApplication(application: ApplicationRow, displayUserId = application.user_id): DemoApplicationRecord {
  return {
    id: application.id,
    job_id: application.job_id,
    user_id: displayUserId,
    full_name: application.full_name,
    email: application.email,
    phone: application.phone,
    resume_path: application.resume_path,
    resume_url: null,
    cover_letter: application.cover_letter,
    status: application.status,
    created_at: application.created_at,
    updated_at: application.updated_at,
  };
}

function clean(value: unknown, max = 500) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function requireText(value: unknown, label: string, max: number) {
  const text = clean(value, max);
  if (!text) throw new Error(`Missing required field: ${label}`);
  return text;
}

function requireStoragePath(value: unknown) {
  const path = clean(value, 1000);
  if (!path || path.startsWith("/") || path.includes("\\") || path.split("/").some((segment) => segment === "..")) {
    throw new Error("Invalid resume path.");
  }
  return path;
}

function jobPayload(payload: Record<string, unknown>) {
  return {
    role: requireText(payload.role, "role", 120),
    company: requireText(payload.company, "company", 120),
    location: requireText(payload.location, "location", 120),
    employment_type: requireText(payload.employmentType, "employmentType", 80),
    experience: requireText(payload.experience, "experience", 80),
    salary: requireText(payload.salary, "salary", 120),
    description: requireText(payload.description, "description", 5000),
    tags: toStringArray(payload.tags).slice(0, 12),
    industry: clean(payload.industry, 120) || null,
    open_positions: typeof payload.openPositions === "number" && Number.isFinite(payload.openPositions)
      ? Math.max(1, Math.round(payload.openPositions))
      : null,
    responsibilities: toStringArray(payload.responsibilities).slice(0, 12),
    required_skills: toStringArray(payload.requiredSkills).slice(0, 12),
    preferred_skills: toStringArray(payload.preferredSkills).slice(0, 12),
    application_deadline: clean(payload.applicationDeadline, 40) || null,
  };
}

async function applicationPayload(
  supabaseAdmin: Awaited<ReturnType<typeof getSupabaseAdmin>>,
  payload: Record<string, unknown>,
) {
  const email = requireText(payload.email, "email", 255).toLowerCase();
  const fullName = requireText(payload.fullName, "fullName", 100);
  const rawUserId = requireText(payload.userId, "userId", 160);

  return {
    job_id: requireUuid(payload.jobId, "jobId"),
    user_id: await resolveApplicationUserId({ supabaseAdmin, userId: rawUserId, email, fullName }),
    full_name: fullName,
    email,
    phone: clean(payload.phone, 30) || null,
    resume_path: clean(payload.resumePath, 500) || null,
    resume_url: clean(payload.resumeUrl, 1000) || null,
    cover_letter: clean(payload.coverLetter, APPLICATION_NOTE_LIMIT) || null,
    status: "submitted",
  };
}

function repairApplicationPayload(payload: Record<string, unknown>) {
  return {
    job_id: requireUuid(payload.job_id ?? payload.jobId, "jobId"),
    user_id: requireText(payload.user_id ?? payload.userId, "userId", 160),
    full_name: requireText(payload.full_name ?? payload.fullName, "fullName", 100),
    email: requireText(payload.email, "email", 255).toLowerCase(),
    phone: clean(payload.phone, 30) || null,
    resume_path: clean(payload.resume_path ?? payload.resumePath, 500) || null,
    resume_url: clean(payload.resume_url ?? payload.resumeUrl, 1000) || null,
    cover_letter: clean(payload.cover_letter ?? payload.coverLetter, APPLICATION_NOTE_LIMIT) || null,
    status: normalizeApplicationStatus(payload.status || "submitted"),
  };
}

async function repairApplications(
  supabaseAdmin: Awaited<ReturnType<typeof getSupabaseAdmin>>,
  value: unknown,
) {
  if (!Array.isArray(value)) throw new Error("Missing required field: applications");
  const repaired: DemoApplicationRecord[] = [];
  let inserted = 0;
  let skipped = 0;

  for (const item of value.slice(0, 500)) {
    if (!item || typeof item !== "object") {
      skipped += 1;
      continue;
    }

    let application: ReturnType<typeof repairApplicationPayload>;
    try {
      application = repairApplicationPayload(item as Record<string, unknown>);
    } catch {
      skipped += 1;
      continue;
    }
    const { data: existing, error: existingError } = await supabaseAdmin
      .from("applications")
      .select("*")
      .eq("job_id", application.job_id)
      .eq("user_id", application.user_id)
      .maybeSingle();

    if (existingError) throw existingError;
    if (existing) {
      repaired.push(toDemoApplication(existing));
      skipped += 1;
      continue;
    }

    const { data, error } = await supabaseAdmin
      .from("applications")
      .insert(application)
      .select("*")
      .single();
    if (error) throw error;
    repaired.push(toDemoApplication(data));
    inserted += 1;
  }

  return { inserted, skipped, applications: repaired };
}

async function resolveApplicationUserId({
  supabaseAdmin,
  userId,
  email,
  fullName,
}: {
  supabaseAdmin: Awaited<ReturnType<typeof getSupabaseAdmin>>;
  userId: string;
  email: string;
  fullName: string;
}) {
  if (isUuid(userId)) return userId;

  const existing = await findApplicationUserId({ supabaseAdmin, userId, email });
  if (existing) return existing;

  const created = await supabaseAdmin.auth.admin.createUser({
    email,
    email_confirm: true,
    password: randomAuthPassword(),
    user_metadata: {
      full_name: fullName,
      careersync_external_user_id: userId,
    },
  });

  if (created.error) {
    const message = getErrorMessage(created.error);
    if (/already.*registered|already.*exists|duplicate|email_exists/i.test(message)) {
      const retry = await findApplicationUserId({ supabaseAdmin, userId, email });
      if (retry) return retry;
    }
    throw new Error(`Could not prepare candidate profile in Supabase Auth: ${message}`);
  }

  if (!created.data.user?.id) throw new Error("Supabase Auth did not return a candidate profile id.");
  return created.data.user.id;
}

async function findApplicationUserId({
  supabaseAdmin,
  userId,
  email,
}: {
  supabaseAdmin: Awaited<ReturnType<typeof getSupabaseAdmin>>;
  userId: string;
  email: string;
}) {
  if (isUuid(userId)) return userId;
  const normalizedEmail = clean(email, 255).toLowerCase();
  if (!normalizedEmail) return "";

  for (let page = 1; page <= 10; page += 1) {
    const users = await supabaseAdmin.auth.admin.listUsers({ page, perPage: 1000 });
    if (users.error) throw new Error(`Could not read Supabase Auth users: ${getErrorMessage(users.error)}`);
    const match = users.data.users.find((authUser) => authUser.email?.toLowerCase() === normalizedEmail);
    if (match) return match.id;
    if (users.data.users.length < 1000) break;
  }

  return "";
}

async function uploadResumeFile({
  supabaseAdmin,
  userId,
  file,
  candidateName,
  candidateEmail,
  candidatePhone,
  candidateCity,
  candidateExperience,
  candidateLastRole,
  source,
}: {
  supabaseAdmin: Awaited<ReturnType<typeof getSupabaseAdmin>>;
  userId: string;
  file: File;
  candidateName?: string;
  candidateEmail?: string;
  candidatePhone?: string;
  candidateCity?: string;
  candidateExperience?: string;
  candidateLastRole?: string;
  source?: string;
}) {
  if (file.size > 5 * 1024 * 1024) throw new Error("Resume must be under 5 MB.");
  const extension = getResumeExtension(file.name);
  const body = new Blob([await file.arrayBuffer()], { type: file.type || "application/octet-stream" });
  const nameSegment = safePathSegment(candidateName || file.name.replace(/\.(pdf|doc|docx)$/i, ""));
  const path = `${await resumeOwnerFolder(userId)}/${Date.now()}-${nameSegment}-${randomId()}${extension}`;
  const bucket = getResumeBucket();
  const metadata = {
    originalFileName: clean(file.name, 180) || `resume${extension}`,
    candidateName: clean(candidateName, 160),
    candidateEmail: clean(candidateEmail, 255).toLowerCase(),
    candidatePhone: clean(candidatePhone, 30),
    candidateCity: clean(candidateCity, 120),
    candidateExperience: clean(candidateExperience, 120),
    candidateLastRole: clean(candidateLastRole, 160),
    source: clean(source, 80) || "resume-upload",
  };
  let upload = await uploadResumeBlob({
    supabaseAdmin,
    bucket,
    path,
    body,
    contentType: file.type || "application/octet-stream",
    metadata,
  });

  if (upload.error && isMissingStorageBucket(upload.error)) {
    await ensureResumeBucket(supabaseAdmin, bucket);
    upload = await uploadResumeBlob({
      supabaseAdmin,
      bucket,
      path,
      body,
      contentType: file.type || "application/octet-stream",
      metadata,
    });
  }

  if (upload.error) {
    throw new Error(`Could not save resume in Supabase Storage bucket "${bucket}": ${getErrorMessage(upload.error)}`);
  }

  const signed = await supabaseAdmin.storage
    .from(bucket)
    .createSignedUrl(path, 60 * 5);

  if (signed.error) {
    throw new Error(`Resume was uploaded, but signed link could not be created from bucket "${bucket}": ${getErrorMessage(signed.error)}`);
  }
  return {
    path,
    url: signed.data.signedUrl,
    name: metadata.originalFileName,
  };
}

async function createDatabaseProfileUnlockRequest({
  supabaseAdmin,
  resumePath,
  jobId,
  requestedBy,
  requesterUserId,
  requesterEmail,
  note,
}: {
  supabaseAdmin: Awaited<ReturnType<typeof getSupabaseAdmin>>;
  resumePath: string;
  jobId: string;
  requestedBy: string;
  requesterUserId: string;
  requesterEmail: string;
  note: string;
}) {
  const bucket = getResumeBucket();
  const fileName = resumePath.split("/").pop() || "resume";
  const folder = resumePath.split("/")[0] || "";
  const file = await readStorageFileDetails({
    supabaseAdmin,
    bucket,
    file: {
      path: resumePath,
      fileName,
      folder,
      downloadUrl: null,
      uploadedAt: null,
      size: null,
      originalFileName: null,
      candidateName: null,
      candidateEmail: null,
      candidatePhone: null,
      candidateCity: null,
      candidateExperience: null,
      candidateLastRole: null,
      source: null,
    },
  });

  const candidateEmail = (file.candidateEmail || makeResumePlaceholderEmail(resumePath)).toLowerCase();
  const candidateName = file.candidateName || humanizeStoredResumeName(file.originalFileName || file.fileName) || "Database candidate";
  const resolvedUserId = await resolveApplicationUserId({
    supabaseAdmin,
    userId: `database-profile-${stableHash(resumePath)}`,
    email: candidateEmail,
    fullName: candidateName,
  });
  const requestNote = note || `${requestedBy} requested database profile unlock for ${candidateName}.`;

  const coverLines = [
    `Candidate City: ${file.candidateCity || "Not shared"}`,
    `Total Experience: ${file.candidateExperience || "Not shared"}`,
    `Resume Name: ${file.originalFileName || file.fileName}`,
    `Resume Email: ${file.candidateEmail || "Not shared"}`,
    `Resume Phone: ${file.candidatePhone || "Not shared"}`,
    `Resume City: ${file.candidateCity || "Not shared"}`,
    `Resume Last Role: ${file.candidateLastRole || "Not shared"}`,
    `Resume Parse Source: ${file.source || "database-profile"}`,
    `Resume File: ${file.originalFileName || file.fileName}`,
    `Resume Path: ${resumePath}`,
    `Unlock Requested: true`,
    `Unlock Status: requested`,
    `Unlock Requested By: ${requestedBy}`,
    `Unlock Requested At: ${new Date().toISOString()}`,
    `Admin Log: ${new Date().toISOString()} | database_unlock_requested | ${requestNote}`,
    requesterEmail ? `Admin Log: ${new Date().toISOString()} | requested_by_email | ${requesterEmail}` : "",
    requesterUserId ? `Admin Log: ${new Date().toISOString()} | requested_by_user | ${requesterUserId}` : "",
  ].filter(Boolean).join("\n");

  const { data: existing, error: existingError } = await supabaseAdmin
    .from("applications")
    .select("*")
    .eq("job_id", jobId)
    .eq("resume_path", resumePath)
    .maybeSingle();
  if (existingError) throw existingError;

  if (existing) {
    const nextCoverLetter = appendApplicationMeta(existing.cover_letter, [
      `Unlock Requested: true`,
      `Unlock Status: requested`,
      `Unlock Requested By: ${requestedBy}`,
      `Unlock Requested At: ${new Date().toISOString()}`,
      `Admin Log: ${new Date().toISOString()} | database_unlock_requested | ${requestNote}`,
    ]);
    const { data, error } = await supabaseAdmin
      .from("applications")
      .update({ cover_letter: nextCoverLetter, updated_at: new Date().toISOString() })
      .eq("id", existing.id)
      .select("*")
      .single();
    if (error) throw error;
    return data;
  }

  const { data, error } = await supabaseAdmin
    .from("applications")
    .insert({
      job_id: jobId,
      user_id: resolvedUserId,
      full_name: candidateName,
      email: candidateEmail,
      phone: file.candidatePhone || null,
      resume_path: resumePath,
      resume_url: null,
      cover_letter: coverLines.slice(0, APPLICATION_NOTE_LIMIT),
      status: "submitted",
    })
    .select("*")
    .single();
  if (error) throw error;
  return data;
}

function getResumeBucket() {
  return process.env.SUPABASE_RESUME_BUCKET || DEFAULT_RESUME_BUCKET;
}

async function uploadResumeBlob({
  supabaseAdmin,
  bucket,
  path,
  body,
  contentType,
  metadata,
}: {
  supabaseAdmin: Awaited<ReturnType<typeof getSupabaseAdmin>>;
  bucket: string;
  path: string;
  body: Blob;
  contentType: string;
  metadata?: Record<string, string>;
}) {
  return supabaseAdmin.storage
    .from(bucket)
    .upload(path, body, {
      contentType,
      upsert: false,
      metadata,
    });
}

async function ensureResumeBucket(supabaseAdmin: Awaited<ReturnType<typeof getSupabaseAdmin>>, bucket: string) {
  const create = await supabaseAdmin.storage.createBucket(bucket, { public: false });
  if (create.error && !/already exists|duplicate/i.test(getErrorMessage(create.error))) {
    throw new Error(`Could not create Supabase Storage bucket "${bucket}": ${getErrorMessage(create.error)}`);
  }
}

function isMissingStorageBucket(error: unknown) {
  return /bucket not found|not found/i.test(getErrorMessage(error));
}

async function getResumeStorageInsights(
  supabaseAdmin: Awaited<ReturnType<typeof getSupabaseAdmin>>,
  includeRecruiterResumes: boolean,
  includeFiles = true,
) {
  const bucket = getResumeBucket();
  let root = await supabaseAdmin.storage.from(bucket).list("", { limit: 1000 });
  if (root.error && isMissingStorageBucket(root.error)) {
    await ensureResumeBucket(supabaseAdmin, bucket);
    root = await supabaseAdmin.storage.from(bucket).list("", { limit: 1000 });
  }
  if (root.error) throw new Error(`Could not read Supabase Storage bucket "${bucket}": ${getErrorMessage(root.error)}`);

  let storageCount = 0;
  let recruiterCandidateCount = 0;
  const fileTasks: Array<Promise<StorageFileInsight>> = [];

  for (const item of root.data ?? []) {
    if (!item.name) continue;
    if (item.name === "crm-recruiter" && !item.metadata) {
      if (!includeRecruiterResumes) continue;
      const storage = supabaseAdmin.storage.from(bucket);
      const pageSize = 100;
      for (let offset = 0; ; offset += pageSize) {
        const { data: folders, error } = await storage.list(item.name, {
          limit: pageSize, offset, sortBy: { column: "name", order: "asc" },
        });
        if (error) throw new Error("Could not read CRM resume folders.");
        const candidates = folders.filter((folder) =>
          !folder.metadata && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(folder.name));
        const latest = await Promise.all(candidates.map(async ({ name }) => {
          const folder = `${item.name}/${name}`;
          const result = await storage.list(folder, { limit: 1, sortBy: { column: "created_at", order: "desc" } });
          if (result.error) throw new Error("Could not read candidate resumes.");
          const file = result.data[0];
          return file?.metadata ? { folder, file } : null;
        }));
        for (const entry of latest) {
          if (!entry) continue;
          storageCount += 1;
          recruiterCandidateCount += 1;
          if (includeFiles) fileTasks.push(toStorageFileInsight({
            supabaseAdmin, bucket, path: `${entry.folder}/${entry.file.name}`, folder: entry.folder, item: entry.file,
          }));
        }
        if (folders.length < pageSize) break;
      }
      continue;
    }
    if (item.metadata) {
      storageCount += 1;
      if (includeFiles) fileTasks.push(toStorageFileInsight({ supabaseAdmin, bucket, path: item.name, folder: item.name, item }));
      continue;
    }

    const nested = await supabaseAdmin.storage.from(bucket).list(item.name, { limit: 1000 });
    if (nested.error) continue;
    for (const file of nested.data ?? []) {
      if (!file.name || !file.metadata) continue;
      storageCount += 1;
      const path = `${item.name}/${file.name}`;
      if (includeFiles) fileTasks.push(toStorageFileInsight({ supabaseAdmin, bucket, path, folder: item.name, item: file }));
    }
  }

  const files = await Promise.all(fileTasks);
  const sortedFiles = files.sort((a, b) => ((a.uploadedAt ?? "") < (b.uploadedAt ?? "") ? 1 : -1));
  const enrichedFiles = await enrichVisibleStorageFiles({ supabaseAdmin, bucket, files: sortedFiles.slice(0, 16) });
  const enrichedByPath = new Map(enrichedFiles.map((file) => [file.path, file]));
  const finalFiles = sortedFiles.map((file) => enrichedByPath.get(file.path) ?? file);

  return {
    bucket,
    storageCount,
    recruiterCandidateCount,
    samplePaths: finalFiles.map((file) => file.path).slice(0, 100),
    storageFiles: finalFiles.slice(0, 200),
    checkedAt: new Date().toISOString(),
  };
}

function sanitizeResumeInsightsForCompany(insights: Awaited<ReturnType<typeof getResumeStorageInsights>>) {
  return {
    ...insights,
    storageFiles: insights.storageFiles?.map((file) => ({
      ...file,
      candidateEmail: null,
      candidatePhone: null,
      downloadUrl: null,
    })),
  };
}

async function enrichVisibleStorageFiles({
  supabaseAdmin,
  bucket,
  files,
}: {
  supabaseAdmin: Awaited<ReturnType<typeof getSupabaseAdmin>>;
  bucket: string;
  files: StorageFileInsight[];
}) {
  return Promise.all(files.map((file) => withTimeout(readStorageFileDetails({ supabaseAdmin, bucket, file }), 2200, file)));
}

async function readStorageFileDetails({
  supabaseAdmin,
  bucket,
  file,
}: {
  supabaseAdmin: Awaited<ReturnType<typeof getSupabaseAdmin>>;
  bucket: string;
  file: StorageFileInsight;
}): Promise<StorageFileInsight> {
  const info = await supabaseAdmin.storage.from(bucket).info(file.path);
  if (info.error) return file;
  const detailed = info.data as unknown as Record<string, unknown>;
  const detailedMetadata = detailed.metadata && typeof detailed.metadata === "object" && !Array.isArray(detailed.metadata)
    ? (detailed.metadata as Record<string, unknown>)
    : null;
  if (!detailedMetadata) return file;

  const detailedSize = typeof detailed.size === "number" ? detailed.size : null;
  return {
    ...file,
    size: file.size ?? detailedSize,
    originalFileName: file.originalFileName ?? getStorageMetadataText(detailedMetadata, "originalFileName"),
    candidateName: file.candidateName ?? getStorageMetadataText(detailedMetadata, "candidateName"),
    candidateEmail: file.candidateEmail ?? getStorageMetadataText(detailedMetadata, "candidateEmail"),
    candidatePhone: file.candidatePhone ?? getStorageMetadataText(detailedMetadata, "candidatePhone"),
    candidateCity: file.candidateCity ?? getStorageMetadataText(detailedMetadata, "candidateCity"),
    candidateExperience: file.candidateExperience ?? getStorageMetadataText(detailedMetadata, "candidateExperience"),
    candidateLastRole: file.candidateLastRole ?? getStorageMetadataText(detailedMetadata, "candidateLastRole"),
    source: file.source ?? getStorageMetadataText(detailedMetadata, "source"),
  };
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(fallback), timeoutMs);
    promise
      .then((value) => resolve(value))
      .catch(() => resolve(fallback))
      .finally(() => clearTimeout(timer));
  });
}

async function toStorageFileInsight({
  supabaseAdmin,
  bucket,
  path,
  folder,
  item,
}: {
  supabaseAdmin: Awaited<ReturnType<typeof getSupabaseAdmin>>;
  bucket: string;
  path: string;
  folder: string;
  item: { name: string; updated_at?: string | null; created_at?: string | null; metadata?: Record<string, unknown> | null };
}): Promise<StorageFileInsight> {
  void supabaseAdmin;
  void bucket;
  const metadata = item.metadata ?? {};
  const itemSize = typeof item.metadata?.size === "number" ? item.metadata.size : null;

  return {
    path,
    fileName: item.name,
    folder,
    downloadUrl: null,
    uploadedAt: item.updated_at ?? item.created_at ?? null,
    size: itemSize,
    originalFileName: getStorageMetadataText(metadata, "originalFileName"),
    candidateName: getStorageMetadataText(metadata, "candidateName"),
    candidateEmail: getStorageMetadataText(metadata, "candidateEmail"),
    candidatePhone: getStorageMetadataText(metadata, "candidatePhone"),
    candidateCity: getStorageMetadataText(metadata, "candidateCity"),
    candidateExperience: getStorageMetadataText(metadata, "candidateExperience"),
    candidateLastRole: getStorageMetadataText(metadata, "candidateLastRole"),
    source: getStorageMetadataText(metadata, "source"),
  };
}

function getStorageMetadataText(metadata: Record<string, unknown> | null | undefined, key: string) {
  if (!metadata) return null;
  const direct = metadata[key];
  if (typeof direct === "string" && direct.trim()) return direct.trim();
  const nested = metadata.metadata;
  if (nested && typeof nested === "object" && !Array.isArray(nested)) {
    const value = (nested as Record<string, unknown>)[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}

function humanizeStoredResumeName(fileName: string) {
  const raw = fileName
    .replace(/\.(pdf|doc|docx)$/i, "")
    .replace(/^\d{10,}[-_]+/i, "")
    .replace(/[-_]+[0-9a-f]{8,}(?:-[0-9a-f]{4,}){2,}$/i, "")
    .trim();
  if (!raw || /^\d{10,}-[0-9a-f-]+$/i.test(raw) || /^[0-9a-f-]{20,}$/i.test(raw)) return "";
  return raw
    .replace(/[-_]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase())
    .trim();
}

function stableHash(value: string) {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = (hash * 31 + value.charCodeAt(index)) >>> 0;
  }
  return hash.toString(36);
}

function makeResumePlaceholderEmail(path: string) {
  return `resume-${stableHash(path)}@bechnaseekho.com`;
}

async function listApplicationsForRole({
  supabaseAdmin,
  role,
  email,
  userId,
  profileId,
}: {
  supabaseAdmin: Awaited<ReturnType<typeof getSupabaseAdmin>>;
  role: string | null;
  email: string;
  userId: string;
  profileId: string | null;
}) {
  let jobQuery = supabaseAdmin.from("jobs").select("id, company, recruiter_email").limit(200);
  if (role === "company") {
    if (!email) return [];
  } else if (role !== "admin") {
    if (!userId && !email) return [];
    const resolvedUserId = profileId;
    if (!resolvedUserId) return [];
    const applicationQuery = supabaseAdmin
      .from("applications")
      .select("*")
      .eq("user_id", resolvedUserId)
      .order("created_at", { ascending: false })
      .limit(200);
    const { data, error } = await applicationQuery;
    if (error) throw error;
    return (data ?? []).map((application) => ({
      ...application,
      user_id: userId || application.user_id,
    }));
  }

  const { data: jobs, error: jobsError } = await jobQuery;
  if (jobsError) throw jobsError;
  const companyJobs = role === "company"
    ? (jobs ?? []).filter((job) => isCompanyJobMatch(job as Pick<JobRow, "company" | "recruiter_email">, email))
    : (jobs ?? []);
  const jobIds = companyJobs.map((job) => job.id).filter(Boolean);
  if (!jobIds.length) return [];

  const { data, error } = await supabaseAdmin
    .from("applications")
    .select("*")
    .in("job_id", jobIds)
    .order("created_at", { ascending: false })
    .limit(500);
  if (error) throw error;
  return data ?? [];
}

function isCompanyJobMatch(job: Pick<JobRow, "company" | "recruiter_email">, email: string) {
  const normalizedEmail = email.trim().toLowerCase();
  return Boolean(normalizedEmail) && job.recruiter_email?.trim().toLowerCase() === normalizedEmail;
}

function toStringArray(value: unknown) {
  if (!Array.isArray(value)) return [];
  return value.map((item) => clean(item, 80)).filter(Boolean);
}

function normalizeStatus(value: unknown): JobStatus {
  const status = clean(value, 40) as JobStatus;
  if (!JOB_STATUSES.has(status)) throw new Error("Invalid job status.");
  return status;
}

function normalizeApplicationStatus(value: unknown) {
  const status = clean(value, 40).toLowerCase().replace(/[\s-]+/g, "_");
  if (!APPLICATION_STATUSES.has(status)) throw new Error("Invalid application status.");
  return status;
}

function appendApplicationMeta(current: string | null, lines: string[]) {
  const visibleText = (current ?? "").trim();
  const replaceLabels = new Set(
    lines
      .map((line) => line.split(":")[0]?.trim().toLowerCase())
      .filter((label) => label && label !== "admin log"),
  );
  const withoutOldMeta = visibleText
    .split("\n")
    .filter((line) => {
      const label = line.split(":")[0]?.trim().toLowerCase() ?? "";
      return !replaceLabels.has(label);
    })
    .join("\n")
    .trim();
  return [withoutOldMeta, ...lines].filter(Boolean).join("\n").slice(0, APPLICATION_NOTE_LIMIT);
}

function getResumeExtension(name: string) {
  const match = clean(name, 220).toLowerCase().match(/\.(pdf|doc|docx)$/);
  if (!match) throw new Error("Only PDF or Word resumes are allowed.");
  return `.${match[1]}`;
}

function randomId() {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return Math.random().toString(36).slice(2, 12);
}

function randomAuthPassword() {
  return `CareerSync-${randomId()}-${Date.now()}!`;
}

function safePathSegment(value: string) {
  return value.replace(/[^a-z0-9_-]/gi, "-").slice(0, 120) || "candidate";
}

function isUuid(value: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function requireUuid(value: unknown, label: string) {
  const text = clean(value, 80);
  if (!isUuid(text)) {
    throw new Error(`Invalid ${label}.`);
  }
  return text;
}

function sharedJobError(error: unknown) {
  if (error instanceof Error && error.name === "IdentityError" && "status" in error) {
    return Response.json({ error: error.message }, { status: Number(error.status) });
  }
  const message = getErrorMessage(error);
  const status = /missing supabase/i.test(message) ? 503 : /missing|required|invalid/i.test(message) ? 400 : 500;
  return Response.json({ error: status === 400 ? "Invalid CareerSync request." : "CareerSync request failed." }, { status });
}

function getErrorMessage(error: unknown) {
  if (error instanceof Error) return error.message;
  if (error && typeof error === "object") {
    const record = error as { message?: unknown; details?: unknown; hint?: unknown; code?: unknown };
    const parts = [record.message, record.details, record.hint, record.code]
      .filter((value): value is string => typeof value === "string" && value.trim().length > 0);
    if (parts.length) return parts.join(" ");
  }
  return "CareerSync jobs API failed.";
}
