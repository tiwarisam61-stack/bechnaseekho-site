import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import type { crmRequest } from "@/lib/crm-api";
import { CrmLoader } from "@/components/crm/crm-loader";
import { istDay, percent, periods } from "@/components/crm/dialer-report";
import { downloadCsv } from "@/components/crm/management-insights";
import { OpeningMatches } from "@/components/crm/recruiter-work";
import { RefusalReport } from "@/components/crm/refusals";

// Requirements board, joining follow-ups and hiring funnel. The server decides each person's scope.

type Request = typeof crmRequest;
const selectStyle = "h-10 rounded-md border border-slate-300 bg-white px-3 text-sm";
const errorText = (reason: unknown) => (reason instanceof Error ? reason.message : "This operation failed.");
const shortDay = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });
const showDay = (day: string) => shortDay.format(new Date(day + "T12:00:00+05:30"));
const dateTime = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });

function useOperation<T>(request: Request, operation: string, input: object, refresh = 0, enabled = true) {
  const key = JSON.stringify(input);
  const [state, setState] = useState<{ data?: T; error?: string; pending: boolean }>({ pending: enabled });
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    setState((current) => ({ ...current, pending: true, error: undefined }));
    request<T>(operation, JSON.parse(key))
      .then((data) => active && setState({ data, pending: false }))
      .catch((reason) => active && setState({ error: errorText(reason), pending: false }));
    return () => { active = false; };
  }, [request, operation, key, refresh, enabled]);
  return state;
}

// ---------- Requirements ----------

export type Requirement = {
  id: string; company: string; role_title: string; city?: string; salary?: string; openings: number;
  status: "Open" | "On hold" | "Filled" | "Closed"; notes?: string; created_at: string;
  interview_address?: string | null; contact_person?: string | null; documents?: string | null;
  interviews: number; selected: number; joined: number; filled?: number; remaining: number;
};
type RequirementCandidate = {
  id: string; candidate_id: string; candidate_name: string; candidate_code?: string; recruiter: string;
  interview_at: string; outcome?: string; joined_on?: string;
};
const statusBadge: Record<Requirement["status"], string> = {
  Open: "bg-emerald-50 text-emerald-800 ring-emerald-200",
  "On hold": "bg-amber-50 text-amber-900 ring-amber-200",
  Filled: "bg-blue-50 text-blue-800 ring-blue-200",
  Closed: "bg-slate-100 text-slate-700 ring-slate-200",
};
const blank = { company: "", role_title: "", city: "", salary: "", openings: 1, status: "Open" as Requirement["status"], notes: "", interview_address: "", contact_person: "", documents: "" };

export function RequirementsBoard({ request, management, recruiter = false }: { request: Request; management: boolean; recruiter?: boolean }) {
  const [refresh, setRefresh] = useState(0);
  const [show, setShow] = useState<"active" | "all">("active");
  const [editing, setEditing] = useState<Partial<Requirement> | null>(null);
  const [opened, setOpened] = useState<string>();
  const state = useOperation<Requirement[]>(request, "phase2_requirements", {}, refresh);
  const rows = (state.data ?? []).filter((row) => show === "all" || row.status === "Open" || row.status === "On hold");
  const open = (state.data ?? []).filter((row) => row.status === "Open");
  const totals = open.reduce((sum, row) => ({ openings: sum.openings + row.openings, joined: sum.joined + (row.filled ?? row.joined), remaining: sum.remaining + row.remaining }),
    { openings: 0, joined: 0, remaining: 0 });
  const mine = recruiter ? "Your " : "";

  return <>
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Requirements</h1>
        <p className="text-sm text-slate-600">{recruiter
          ? "Open client positions. When you book an interview from a candidate's page, choose the opening so it counts here."
          : "Client openings. Recruiters pick an opening when they book an interview, so each one shows its progress."}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        {state.data && <Button type="button" variant="outline" onClick={() => downloadCsv(`requirements-${istDay()}.csv`,
          ["Company", "Role", "City", "Salary", "Status", "Openings", `${mine}Interviews`, `${mine}Selected`, `${mine}Joined`, "Still open"],
          rows.map((row) => [row.company, row.role_title, row.city ?? "", row.salary ?? "", row.status, row.openings, row.interviews, row.selected, row.joined, row.remaining]))}>
          Export to Excel</Button>}
        {management && <Button type="button" onClick={() => setEditing({ ...blank })}>Add opening</Button>}
      </div>
    </div>
    {editing && <RequirementForm request={request} value={editing} onClose={() => setEditing(null)}
      onSaved={() => { setEditing(null); setRefresh((value) => value + 1); }} />}
    {state.pending && !state.data ? <CrmLoader label="Loading requirements…" /> : state.error ? <p role="alert" className="text-red-700">{state.error}</p> : <>
      <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Card className="p-4"><p className="text-sm text-slate-600">Open openings</p><p className="text-3xl font-bold">{open.length}</p></Card>
        <Card className="p-4"><p className="text-sm text-slate-600">Positions</p><p className="text-3xl font-bold">{totals.openings}</p></Card>
        <Card className="p-4"><p className="text-sm text-slate-600">Positions filled</p><p className="text-3xl font-bold text-emerald-700">{totals.joined}</p></Card>
        <Card className="p-4"><p className="text-sm text-slate-600">Still to fill</p><p className="text-3xl font-bold text-amber-700">{totals.remaining}</p></Card>
      </div>
      {!recruiter && <div className="mb-3 flex gap-2" role="group" aria-label="Show">
        <Button type="button" size="sm" variant={show === "active" ? "default" : "outline"} onClick={() => setShow("active")}>Open and on hold</Button>
        <Button type="button" size="sm" variant={show === "all" ? "default" : "outline"} onClick={() => setShow("all")}>All, including filled and closed</Button>
      </div>}
      {!rows.length ? <p className="text-sm">{management ? "No openings yet. Use Add opening to record a client requirement." : "No open openings right now."}</p> :
        <div className="grid gap-3">{rows.map((row) => {
          const filled = Math.min(100, Math.floor(((row.filled ?? row.joined) * 100) / row.openings));
          return <Card key={row.id} className="p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="text-lg font-semibold">{row.company} · {row.role_title}</p>
                <p className="text-sm text-slate-600">{[row.city, row.salary && `Salary ${row.salary}`, `Added ${showDay(row.created_at.slice(0, 10))}`].filter(Boolean).join(" · ")}</p>
                {row.notes && <p className="mt-1 text-sm text-slate-700">{row.notes}</p>}
                {(row.interview_address || row.contact_person || row.documents) ? <p className="mt-1 text-sm text-slate-700">{[
                  row.interview_address && `Interview at ${row.interview_address}`, row.contact_person && `Ask for ${row.contact_person}`,
                  row.documents && `Bring ${row.documents}`].filter(Boolean).join(" · ")}</p>
                  : management && row.status === "Open" && <p className="mt-1 text-sm text-amber-800">No interview address yet. Use Edit to add it.</p>}
              </div>
              <span className={`rounded-full px-2 py-1 text-xs font-medium ring-1 ${statusBadge[row.status]}`}>{row.status}</span>
            </div>
            <div className="mt-3 grid grid-cols-2 gap-2 text-sm sm:grid-cols-5">
              <p><span className="text-slate-600">Positions</span><br /><b>{row.openings}</b></p>
              <p><span className="text-slate-600">{mine}{mine ? "interviews" : "Interviews"}</span><br /><b>{row.interviews}</b></p>
              <p><span className="text-slate-600">{mine}{mine ? "selected" : "Selected"}</span><br /><b>{row.selected}</b></p>
              <p><span className="text-slate-600">{mine}{mine ? "joined" : "Joined"}</span><br /><b className="text-emerald-700">{row.joined}</b></p>
              <p><span className="text-slate-600">Still open</span><br /><b className="text-amber-700">{row.remaining}</b></p>
            </div>
            <div className="mt-2 h-2 rounded bg-slate-200"><div className="h-2 rounded bg-emerald-500" style={{ width: `${filled}%` }} /></div>
            {!recruiter && <div className="mt-3 flex flex-wrap gap-2">
              <Button type="button" size="sm" variant="outline" onClick={() => setOpened(opened === row.id ? undefined : row.id)}>
                {opened === row.id ? "Hide candidates" : "Candidates"}</Button>
              {management && <Button type="button" size="sm" variant="outline" onClick={() => setEditing(row)}>Edit</Button>}
              {management && row.status === "Open" && row.remaining === 0 && <Button type="button" size="sm" variant="outline" onClick={async () => {
                await request("phase2_requirement_save", { ...row, status: "Filled" });
                setRefresh((value) => value + 1);
              }}>Mark filled</Button>}
            </div>}
            {recruiter && row.status === "Open" && <Button type="button" size="sm" variant="outline" className="mt-3" aria-expanded={opened === row.id}
              onClick={() => setOpened(opened === row.id ? undefined : row.id)}>{opened === row.id ? "Hide matching candidates" : "Matching candidates"}</Button>}
            {opened === row.id && (recruiter ? <OpeningMatches request={request} id={row.id} /> : <RequirementCandidates request={request} id={row.id} />)}
          </Card>;
        })}</div>}
      {!recruiter && <RefusalReport request={request} />}
    </>}
  </>;
}

function RequirementForm({ request, value, onClose, onSaved }: {
  request: Request; value: Partial<Requirement>; onClose: () => void; onSaved: () => void;
}) {
  const [form, setForm] = useState({ ...blank, ...value, city: value.city ?? "", salary: value.salary ?? "", notes: value.notes ?? "",
    interview_address: value.interview_address ?? "", contact_person: value.contact_person ?? "", documents: value.documents ?? "" });
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  async function save(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      await request("phase2_requirement_save", { id: value.id, company: form.company, role_title: form.role_title, city: form.city,
        salary: form.salary, openings: form.openings, status: form.status, notes: form.notes,
        interview_address: form.interview_address, contact_person: form.contact_person, documents: form.documents });
      onSaved();
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setSaving(false);
    }
  }
  return <Card className="mb-4 p-4">
    <h2 className="mb-3 text-lg font-semibold">{value.id ? "Edit opening" : "Add opening"}</h2>
    <form className="grid gap-3 sm:grid-cols-3" onSubmit={save}>
      <label className="grid gap-1 text-sm">Company<Input required maxLength={120} value={form.company} onChange={(event) => setForm({ ...form, company: event.target.value })} /></label>
      <label className="grid gap-1 text-sm">Role<Input required maxLength={120} value={form.role_title} onChange={(event) => setForm({ ...form, role_title: event.target.value })} /></label>
      <label className="grid gap-1 text-sm">City<Input maxLength={80} value={form.city} onChange={(event) => setForm({ ...form, city: event.target.value })} /></label>
      <label className="grid gap-1 text-sm">Salary<Input maxLength={80} placeholder="e.g. 18,000–22,000 a month" value={form.salary} onChange={(event) => setForm({ ...form, salary: event.target.value })} /></label>
      <label className="grid gap-1 text-sm">Positions<Input type="number" min={1} max={1000} required value={form.openings} onChange={(event) => setForm({ ...form, openings: Number(event.target.value) })} /></label>
      <label className="grid gap-1 text-sm">Status
        <select className={selectStyle} value={form.status} onChange={(event) => setForm({ ...form, status: event.target.value as Requirement["status"] })}>
          {(["Open", "On hold", "Filled", "Closed"] as const).map((item) => <option key={item}>{item}</option>)}
        </select>
      </label>
      <label className="grid gap-1 text-sm sm:col-span-3">Notes<Input maxLength={500} placeholder="Qualification, shift…" value={form.notes} onChange={(event) => setForm({ ...form, notes: event.target.value })} /></label>
      <p className="text-sm text-slate-600 sm:col-span-3">Sent to the candidate in the interview message on WhatsApp:</p>
      <label className="grid gap-1 text-sm sm:col-span-3">Interview address<Input maxLength={200} value={form.interview_address} onChange={(event) => setForm({ ...form, interview_address: event.target.value })} /></label>
      <label className="grid gap-1 text-sm">Contact person<Input maxLength={100} placeholder="Name and number" value={form.contact_person} onChange={(event) => setForm({ ...form, contact_person: event.target.value })} /></label>
      <label className="grid gap-1 text-sm sm:col-span-2">Documents to bring<Input maxLength={200} placeholder="Aadhaar, PAN, 2 photos, résumé" value={form.documents} onChange={(event) => setForm({ ...form, documents: event.target.value })} /></label>
      <div className="flex gap-2 sm:col-span-3">
        <Button type="submit" disabled={saving}>{saving ? "Saving…" : "Save opening"}</Button>
        <Button type="button" variant="outline" disabled={saving} onClick={onClose}>Cancel</Button>
      </div>
      {error && <p role="alert" className="text-sm text-red-700 sm:col-span-3">{error}</p>}
    </form>
  </Card>;
}

function RequirementCandidates({ request, id }: { request: Request; id: string }) {
  const state = useOperation<RequirementCandidate[]>(request, "phase2_requirement_candidates", { id });
  if (state.pending) return <CrmLoader label="Loading candidates…" />;
  if (state.error) return <p role="alert" className="mt-2 text-sm text-red-700">{state.error}</p>;
  if (!state.data?.length) return <p className="mt-2 text-sm text-slate-600">No interviews booked for this opening yet.</p>;
  return <div className="mt-3 overflow-x-auto">
    <table className="w-full text-left text-sm">
      <thead className="border-b text-slate-600"><tr><th className="p-2">Candidate</th><th className="p-2">Recruiter</th><th className="p-2">Interview</th><th className="p-2">Result</th></tr></thead>
      <tbody className="divide-y">{state.data.map((row) => <tr key={row.id}>
        <td className="p-2"><a className="font-semibold text-blue-700" href={"/crm/candidates/" + row.candidate_id}>{row.candidate_name}</a>
          {row.candidate_code && <span className="ml-1 text-xs text-slate-500">{row.candidate_code}</span>}</td>
        <td className="p-2">{row.recruiter}</td>
        <td className="p-2">{dateTime.format(new Date(row.interview_at))}</td>
        <td className="p-2">{row.joined_on ? <span className="font-semibold text-emerald-700">Joined {showDay(row.joined_on)}</span> : row.outcome ?? "Awaiting outcome"}</td>
      </tr>)}</tbody>
    </table>
  </div>;
}

// Optional opening picker for the interview booking forms. Choosing one fills company and role on the server.
export function OpeningPicker({ request, value, onChange, disabled }: {
  request: Request; value: string; onChange: (opening: Requirement | undefined) => void; disabled?: boolean;
}) {
  const state = useOperation<Requirement[]>(request, "phase2_requirements", {});
  const open = (state.data ?? []).filter((row) => row.status === "Open");
  if (!state.pending && !open.length) return null;
  return <label className="grid gap-1 text-sm font-medium">
    Opening (optional)
    <select className={selectStyle} value={value} disabled={disabled || state.pending}
      onChange={(event) => onChange(open.find((row) => row.id === event.target.value))}>
      <option value="">{state.pending ? "Loading openings…" : "Not for a listed opening"}</option>
      {open.map((row) => <option key={row.id} value={row.id}>
        {row.company} · {row.role_title}{row.city ? ` · ${row.city}` : ""} ({row.remaining} open)</option>)}
    </select>
  </label>;
}

// ---------- Joining follow-ups ----------

type Check = { checkpoint: number; result: string; note?: string; recorded_at: string; by?: string };
type Placement = {
  candidate_id: string; candidate_name: string; candidate_code?: string; recruiter: string; company?: string; role_title?: string;
  joined_on: string; days: number; next_checkpoint?: number; due_on?: string; left_at?: number; checks: Check[];
};
type Followups = { today: string; counts: { overdue: number; due_today: number; upcoming: number; left: number; placements: number }; rows: Placement[] };

export function JoiningFollowups({ request }: { request: Request }) {
  const [refresh, setRefresh] = useState(0);
  const [view, setView] = useState<"due" | "upcoming" | "all" | "left">("due");
  const state = useOperation<Followups>(request, "phase2_joining_followups", {}, refresh);
  const data = state.data;
  const rows = (data?.rows ?? []).filter((row) =>
    view === "due" ? Boolean(row.due_on && row.due_on <= data!.today)
      : view === "upcoming" ? Boolean(row.due_on && row.due_on > data!.today)
      : view === "left" ? row.left_at != null : true);
  return <>
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Joining follow-ups</h1>
        <p className="text-sm text-slate-600">Call each joined candidate 7, 30 and 90 days after joining and record whether they are still working.</p>
      </div>
      {data && <Button type="button" variant="outline" onClick={() => downloadCsv(`joining-follow-ups-${data.today}.csv`,
        ["Candidate ID", "Candidate", "Recruiter", "Company", "Role", "Joined on", "Days since joining", "Next check-in", "Due on", "Left at day", "Check-ins"],
        rows.map((row) => [row.candidate_code ?? "", row.candidate_name, row.recruiter, row.company ?? "", row.role_title ?? "", row.joined_on, row.days,
          row.next_checkpoint ? `Day ${row.next_checkpoint}` : "", row.due_on ?? "", row.left_at ?? "",
          row.checks.map((check) => `Day ${check.checkpoint}: ${check.result}`).join("; ")]))}>Export to Excel</Button>}
    </div>
    {state.pending && !data ? <CrmLoader label="Loading follow-ups…" /> : state.error ? <p role="alert" className="text-red-700">{state.error}</p> : data && <>
      <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <Card className="p-4"><p className="text-sm text-slate-600">Overdue</p><p className={`text-3xl font-bold ${data.counts.overdue ? "text-red-700" : ""}`}>{data.counts.overdue}</p></Card>
        <Card className="p-4"><p className="text-sm text-slate-600">Due today</p><p className="text-3xl font-bold text-amber-700">{data.counts.due_today}</p></Card>
        <Card className="p-4"><p className="text-sm text-slate-600">Due in 7 days</p><p className="text-3xl font-bold">{data.counts.upcoming}</p></Card>
        <Card className="p-4"><p className="text-sm text-slate-600">Left the job</p><p className="text-3xl font-bold">{data.counts.left}</p></Card>
        <Card className="p-4"><p className="text-sm text-slate-600">Placements</p><p className="text-3xl font-bold">{data.counts.placements}</p></Card>
      </div>
      <div className="mb-3 flex flex-wrap gap-2" role="group" aria-label="Show">
        {([["due", "Due now"], ["upcoming", "Upcoming"], ["left", "Left the job"], ["all", "All placements"]] as const).map(([key, label]) =>
          <Button key={key} type="button" size="sm" variant={view === key ? "default" : "outline"} onClick={() => setView(key)}>{label}</Button>)}
      </div>
      {!rows.length ? <p className="text-sm text-slate-600">{view === "due" ? "No check-ins due. All caught up." : "Nothing here."}</p> :
        <div className="grid gap-3">{rows.map((row) => <PlacementCard key={row.candidate_id + row.joined_on} request={request} row={row} today={data.today}
          onSaved={() => setRefresh((value) => value + 1)} />)}</div>}
    </>}
  </>;
}

function PlacementCard({ request, row, today, onSaved }: { request: Request; row: Placement; today: string; onSaved: () => void }) {
  const [result, setResult] = useState("");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const due = row.due_on && row.due_on <= today;
  const overdue = row.due_on && row.due_on < today;
  async function save(event: FormEvent) {
    event.preventDefault();
    if (!result || !row.next_checkpoint) return;
    setSaving(true);
    setError("");
    try {
      await request("phase2_joining_check", { candidate_id: row.candidate_id, joined_on: row.joined_on, checkpoint: row.next_checkpoint, result, note });
      setResult("");
      setNote("");
      onSaved();
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setSaving(false);
    }
  }
  return <Card className="p-4">
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div>
        <a className="text-lg font-semibold text-blue-700" href={"/crm/candidates/" + row.candidate_id}>{row.candidate_name}</a>
        {row.candidate_code && <span className="ml-2 text-xs text-slate-500">{row.candidate_code}</span>}
        <p className="text-sm text-slate-600">{[row.company, row.role_title].filter(Boolean).join(" · ") || "Company not recorded"} · Joined {showDay(row.joined_on)} ({row.days} days) · {row.recruiter}</p>
      </div>
      {row.left_at != null ? <span className="rounded-full bg-red-50 px-2 py-1 text-xs font-medium text-red-800 ring-1 ring-red-200">Left by day {row.left_at}</span>
        : row.next_checkpoint ? <span className={`rounded-full px-2 py-1 text-xs font-medium ring-1 ${overdue ? "bg-red-50 text-red-800 ring-red-200" : due ? "bg-amber-50 text-amber-900 ring-amber-200" : "bg-slate-100 text-slate-700 ring-slate-200"}`}>
          Day {row.next_checkpoint} check-in {overdue ? "overdue since" : due ? "due" : "on"} {showDay(row.due_on!)}</span>
        : <span className="rounded-full bg-emerald-50 px-2 py-1 text-xs font-medium text-emerald-800 ring-1 ring-emerald-200">Completed 90 days</span>}
    </div>
    {row.checks.length > 0 && <ul className="mt-2 grid gap-1 text-sm">{row.checks.map((check) =>
      <li key={check.checkpoint}><b>Day {check.checkpoint}:</b> {check.result}{check.note ? ` — ${check.note}` : ""}
        <span className="text-xs text-slate-500"> · {check.by ?? "—"}, {dateTime.format(new Date(check.recorded_at))}</span></li>)}</ul>}
    {due && row.left_at == null && row.next_checkpoint && <form className="mt-3 flex flex-wrap items-end gap-2" onSubmit={save}>
      <label className="grid gap-1 text-sm">Day {row.next_checkpoint} result
        <select className={selectStyle} required value={result} onChange={(event) => setResult(event.target.value)}>
          <option value="">Choose</option><option>Still working</option><option>Left</option><option>Not reachable</option>
        </select>
      </label>
      <label className="grid min-w-56 flex-1 gap-1 text-sm">Note (optional)
        <Input maxLength={300} value={note} placeholder={result === "Left" ? "Why did they leave?" : "Anything to remember"} onChange={(event) => setNote(event.target.value)} /></label>
      <Button type="submit" disabled={!result || saving}>{saving ? "Saving…" : "Save"}</Button>
      {result === "Not reachable" && <p className="w-full text-xs text-slate-600">The check-in stays open so you can try again.</p>}
    </form>}
    {error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
  </Card>;
}

// ---------- Hiring funnel ----------

type Stages = { leads: number; contacted: number; connected: number; interested: number; interviews: number; selected: number; joined: number };
type FunnelRow = Stages & { uid: string; label: string; team: string };
type Funnel = { from: string; to: string; totals: Stages; rows: FunnelRow[] };
const stages: [keyof Stages, string][] = [
  ["leads", "Leads assigned"], ["contacted", "Contacted"], ["connected", "Connected"], ["interested", "Interested"],
  ["interviews", "Interview"], ["selected", "Selected"], ["joined", "Joined"],
];

export function HiringFunnel({ request }: { request: Request }) {
  const presets = periods().filter((item) => item.label !== "Today" && item.label !== "Yesterday");
  const today = istDay();
  const [range, setRange] = useState<{ label: string; from: string; to: string }>(presets[1] ?? presets[0]);
  const state = useOperation<Funnel>(request, "phase2_hiring_funnel", { from: range.from, to: range.to });
  const data = state.data;
  const maxLeads = Math.max(1, data?.totals.leads ?? 1);
  return <>
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Hiring funnel</h1>
        <p className="text-sm text-slate-600">Leads assigned to each recruiter in the period, and how far that recruiter took them.</p>
      </div>
      {data && <Button type="button" variant="outline" onClick={() => downloadCsv(`hiring-funnel-${data.from}-to-${data.to}.csv`,
        ["Recruiter", "Team", ...stages.map(([, label]) => label), "Lead to joined %"],
        data.rows.map((row) => [row.label, row.team, ...stages.map(([key]) => row[key]), percent(row.joined, row.leads)]))}>Export to Excel</Button>}
    </div>
    <div className="mb-4 flex flex-wrap gap-2" role="group" aria-label="Period">
      {presets.map((preset) => <Button key={preset.label} type="button" size="sm" variant={range.label === preset.label ? "default" : "outline"}
        onClick={() => setRange(preset)}>{preset.label}</Button>)}
      <Button type="button" size="sm" variant={range.label === "Last 90 days" ? "default" : "outline"}
        onClick={() => { const from = new Date(Date.now() - 89 * 86_400_000); setRange({ label: "Last 90 days", from: istDay(from), to: today }); }}>Last 90 days</Button>
    </div>
    {state.pending && !data ? <CrmLoader label="Loading funnel…" /> : state.error ? <p role="alert" className="text-red-700">{state.error}</p> : data && <>
      <Card className="mb-4 p-4">
        <h2 className="mb-3 font-semibold">Whole team</h2>
        <div className="grid gap-2">{stages.map(([key, label], index) => {
          const value = data.totals[key];
          const before = index ? data.totals[stages[index - 1][0]] : value;
          return <div key={key} className="grid grid-cols-[8rem_1fr_6rem] items-center gap-2 text-sm">
            <span>{label}</span>
            <div className="h-6 rounded bg-slate-100"><div className="flex h-6 items-center rounded bg-blue-600 px-2 text-xs font-semibold text-white"
              style={{ width: `${Math.max(value ? 4 : 0, (value * 100) / maxLeads)}%` }}>{value}</div></div>
            <span className="text-right text-slate-600">{index ? `${percent(value, before)} of previous` : ""}</span>
          </div>;
        })}</div>
      </Card>
      {!data.rows.length ? <p className="text-sm">No recruiters in your scope.</p> : <Card className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="border-b bg-slate-100 text-slate-700"><tr>
            <th className="p-3">Recruiter</th>{stages.map(([key, label]) => <th key={key} className="p-3">{label}</th>)}<th className="p-3">Lead → joined</th>
          </tr></thead>
          <tbody className="divide-y">{data.rows.map((row) => <tr key={row.uid}>
            <td className="p-3"><p className="font-semibold">{row.label}</p><p className="text-xs text-slate-500">{row.team}</p></td>
            {stages.map(([key], index) => <td key={key} className="p-3 tabular-nums">{row[key]}
              {index > 0 && <span className="block text-xs text-slate-500">{percent(row[key], row[stages[index - 1][0]])}</span>}</td>)}
            <td className="p-3 font-semibold">{percent(row.joined, row.leads)}</td>
          </tr>)}</tbody>
        </table>
      </Card>}
      <p className="mt-2 text-xs text-slate-500">Each percentage compares a stage with the stage before it. A joining entered by Management counts as joined even without an interview.</p>
    </>}
  </>;
}
