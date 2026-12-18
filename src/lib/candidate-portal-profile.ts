export const portalEditableFields = [
  ["fullName", "Full name"], ["headline", "Headline"], ["city", "Current city"],
  ["qualification", "Education"], ["experience", "Experience"], ["currentlyWorking", "Employment status"],
  ["currentCompany", "Current company"], ["workingSince", "Working since"], ["previousCompany", "Previous company"],
  ["noticePeriod", "Notice period"], ["preferredCities", "Preferred cities"], ["languages", "Languages"], ["skills", "Skills"],
  ["currentSalary", "Current salary"], ["expectedSalary", "Expected salary"], ["preferredRole", "Preferred role"],
  ["workMode", "Work mode"], ["summary", "Professional summary"],
] as const;

export type PortalField = (typeof portalEditableFields)[number][0];
export type PortalProfile = Partial<Record<PortalField, string>>;
type CompletionInput = PortalProfile & Partial<Record<"email" | "phone" | "resumeUrl" | "resumePath", string>>;

export function isFresher(experience?: string) {
  return /^(?:fresher|no experience|0(?:\s*(?:years?|yrs?|months?|mos?))?)$/i.test(experience?.trim() ?? "");
}

const present = (value?: string) => Boolean(value?.trim());
const specified = (value?: string) => present(value) && value?.trim().toLowerCase() !== "not shared";

/** Preserve the website's existing strength weights and maximum. */
export function candidateProfileCompletion(profile: CompletionInput, hasStoredResume: boolean, applications: number) {
  const checks = [
    ["hasName", "Name", 10, (profile.fullName?.trim().length ?? 0) > 1],
    ["hasPhone", "Phone", 10, (profile.phone?.replace(/\D/g, "").length ?? 0) >= 8],
    ["hasEmail", "Email", 10, /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(profile.email?.trim() ?? "")],
    ["hasCity", "City", 10, specified(profile.city) && (profile.city?.trim().length ?? 0) > 1],
    ["hasExperience", "Experience", 15, specified(profile.experience)],
    ["hasResume", "Resume", 15, hasStoredResume || present(profile.resumeUrl) || present(profile.resumePath)],
    ["hasApplications", "Job application", 10, applications > 0],
    ["hasEmploymentStatus", "Employment status", 5, present(profile.currentlyWorking)],
    ["hasNoticePeriod", "Notice period", 5, present(profile.noticePeriod)],
    ["hasPreferredCities", "Preferred cities", 5, present(profile.preferredCities)],
    ["hasLanguages", "Languages", 5, present(profile.languages)],
    ["hasSkills", "Skills", 5, present(profile.skills)],
  ] as const;
  const flags = {
    hasName: checks[0][3], hasPhone: checks[1][3], hasEmail: checks[2][3], hasCity: checks[3][3],
    hasExperience: checks[4][3], hasResume: checks[5][3], hasEmploymentStatus: checks[7][3],
    hasNoticePeriod: checks[8][3], hasPreferredCities: checks[9][3], hasLanguages: checks[10][3], hasSkills: checks[11][3],
  };
  return {
    ...flags,
    profileCompletion: Math.min(100, checks.reduce((total, [, , weight, done]) => total + (done ? weight : 0), 0)),
    completed: checks.filter(([, , , done]) => done).map(([, label]) => label),
    pending: checks.filter(([, , , done]) => !done).map(([, label]) => label),
  };
}

export function portalProfilePatch(value: object): PortalProfile {
  return Object.fromEntries(portalEditableFields.flatMap(([key]) => {
    const field = (value as Record<string, unknown>)[key];
    return typeof field === "string" ? [[key, field.trim()]] : [];
  }));
}
