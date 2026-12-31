import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { crmRequest } from "@/lib/crm-api";
import { candidateProfileCompletion, isFresher, portalEditableFields, portalProfilePatch, type PortalProfile } from "@/lib/candidate-portal-profile";

type Status = "Registered" | "Not Registered" | "Verification Pending" | "Identity Conflict" | "Lookup Unavailable";
type Lookup = {
  status: Status;
  lookup_verified?: boolean;
  candidate_code?: string;
  registered_at?: string;
  registration_source?: string;
  verification_status?: string;
  updated_at?: string;
  revision?: number;
  fields?: PortalProfile & { email?: string; phone?: string };
  can_edit?: boolean;
  has_resume?: boolean;
  applications?: number;
};
type Request = typeof crmRequest;

const dateTime = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });
const date = (value?: string) => value ? dateTime.format(new Date(value)) + " IST" : "Unavailable";
const statusDetails: Partial<Record<Status, string>> = {
  "Not Registered": "Add a candidate-authorized contact before checking for an existing account.",
  "Verification Pending": "An account or contact match needs verification before it can be edited.",
  "Identity Conflict": "Review the conflicting identities before linking a portal profile.",
  "Lookup Unavailable": "The portal could not confirm whether this candidate already has a Firebase account.",
};

export function CandidatePortalPanel({ id, request }: { id: string; request: Request }) {
  const [lookup, setLookup] = useState<Lookup>();
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");
  const [draft, setDraft] = useState<PortalProfile>();
  const [saving, setSaving] = useState(false);
  const [resume, setResume] = useState("");
  useEffect(() => {
    let active = true;
    setLookup(undefined);
    void request<Lookup>("phase4_portal_lookup", { id }).then(
      (result) => { if (active) setLookup(result); },
      () => { if (active) setLookup({ status: "Lookup Unavailable" }); },
    );
    return () => { active = false; };
  }, [attempt, id, request]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft || lookup?.revision === undefined || saving) return;
    const consent = new FormData(event.currentTarget).get("consent") === "on";
    if (!consent) return;
    setSaving(true);
    setError("");
    setFeedback("");
    try {
      const fields = Object.fromEntries(Object.entries(portalProfilePatch(draft))
        .filter(([key, value]) => lookup.fields?.[key as keyof PortalProfile] !== value));
      const result = await request<{ state?: string }>("phase4_portal_edit", { id, fields, revision: lookup.revision, consent });
      if (result.state === "stale") {
        setError("The candidate profile changed. Copy any unsaved values, reload the profile, and review the latest fields.");
        return;
      }
      setDraft(undefined);
      setFeedback("Portal profile saved.");
      setAttempt((count) => count + 1);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The profile could not be saved.");
    } finally { setSaving(false); }
  }

  async function preview() {
    setError("");
    try {
      const { url } = await request<{ url: string }>("resume_latest", { id });
      setResume(url);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The resume is unavailable.");
    }
  }

  const progress = lookup?.status === "Registered"
    ? candidateProfileCompletion(lookup.fields ?? {}, lookup.has_resume === true, lookup.applications ?? 0) : undefined;
  // Without an account inside the CRM there is nothing to show; WebsiteProfile covers the website.
  if (!lookup || lookup.status === "Lookup Unavailable" || lookup.status === "Not Registered") return null;
  return <Card className="mb-4 p-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="font-semibold">Candidate portal</h2>
      <span className="rounded-full bg-blue-50 px-3 py-1 text-sm text-blue-900">{lookup?.status ?? "Checking…"}</span>
    </div>
    {lookup && statusDetails[lookup.status] && <p className="mt-2 text-sm text-slate-600">
      {lookup.lookup_verified ? "No portal account matched the candidate’s saved contact details." : statusDetails[lookup.status]}
    </p>}
    {progress && lookup && <>
      <dl className="mt-3 grid gap-2 text-sm sm:grid-cols-2 lg:grid-cols-3">
        <div><dt className="text-slate-600">Candidate ID</dt><dd>{lookup.candidate_code ?? "Unavailable"}</dd></div>
        <div><dt className="text-slate-600">Registered</dt><dd>{date(lookup.registered_at)}</dd></div>
        <div><dt className="text-slate-600">Registration source</dt><dd>{lookup.registration_source}</dd></div>
        <div><dt className="text-slate-600">Verification</dt><dd>{lookup.verification_status}</dd></div>
        <div><dt className="text-slate-600">Last profile update</dt><dd>{date(lookup.updated_at)}</dd></div>
        <div><dt className="text-slate-600">Resume</dt><dd>{lookup.has_resume ? "Uploaded" : "No linked resume"}</dd></div>
      </dl>
      <label className="mt-4 grid gap-1 text-sm">
        Profile completion · {progress.profileCompletion}%
        <progress className="h-2 w-full accent-blue-600" max={100} value={progress.profileCompletion} />
      </label>
      <p className="mt-2 text-sm">Completed: {progress.completed.join(", ") || "None"}</p>
      <p className="text-sm">Pending: {progress.pending.join(", ") || "None"}</p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {lookup.can_edit && !draft && <Button type="button" variant="outline" onClick={() => setDraft(portalProfilePatch(lookup.fields ?? {}))}>Edit portal profile</Button>}
        {lookup.has_resume && <Button type="button" variant="outline" onClick={() => void preview()}>Prepare resume preview</Button>}
        {resume && <a className="text-sm text-blue-700 underline" href={resume} target="_blank" rel="noreferrer">Open resume preview</a>}
      </div>
    </>}
    {draft && <form className="mt-4 grid gap-3" onSubmit={(event) => void save(event)}>
      <fieldset disabled={saving} className="grid gap-3 sm:grid-cols-2">
        {portalEditableFields.filter(([key]) => !isFresher(draft.experience) || draft[key] ||
          !["currentCompany", "previousCompany", "workingSince", "currentSalary"].includes(key))
          .map(([key, label]) => <label key={key} className="grid gap-1 text-sm">
          {label}
          <Input maxLength={3000} value={draft[key] ?? ""} onChange={(event) =>
            setDraft({ ...draft, [key]: event.target.value })} />
        </label>)}
      </fieldset>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" name="consent" required disabled={saving} />
        The candidate authorized these changes to their portal profile.
      </label>
      <div className="flex gap-2">
        <Button type="submit" disabled={saving}>{saving ? "Saving…" : "Save portal profile"}</Button>
        <Button type="button" variant="outline" disabled={saving} onClick={() => { setDraft(undefined); setError(""); setAttempt((count) => count + 1); }}>Cancel and reload</Button>
      </div>
    </form>}
    {error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
    {feedback && <p role="status" className="mt-2 text-sm">{feedback}</p>}
  </Card>;
}
