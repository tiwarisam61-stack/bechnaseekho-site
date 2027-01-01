import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import type { crmRequest } from "@/lib/crm-api";
import { csvCell } from "@/lib/crm-spreadsheet";
import { CrmLoader } from "@/components/crm/crm-loader";
import { istDay, percent, periods, talkTime } from "@/components/crm/dialer-report";

// Management pages: untouched lead alerts, recruiter scorecard and lead source performance.
// Every figure comes from the server, which decides each person's scope.

type Request = typeof crmRequest;
const selectStyle = "h-10 rounded-md border border-slate-300 bg-white px-3 text-sm";
const errorText = (reason: unknown) => (reason instanceof Error ? reason.message : "This operation failed.");

function useOperation<T>(request: Request, operation: string, input: object, refresh = 0) {
  const key = JSON.stringify(input);
  const [state, setState] = useState<{ data?: T; error?: string; pending: boolean }>({ pending: true });
  useEffect(() => {
    let active = true;
    setState((current) => ({ ...current, pending: true, error: undefined }));
    request<T>(operation, JSON.parse(key))
      .then((data) => active && setState({ data, pending: false }))
      .catch((reason) => active && setState({ error: errorText(reason), pending: false }));
    return () => { active = false; };
  }, [request, operation, key, refresh]);
  return state;
}

export function downloadCsv(fileName: string, header: string[], lines: unknown[][]) {
  const csv = [header, ...lines].map((line) => line.map(csvCell).join(",")).join("\r\n");
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob(["\ufeff" + csv], { type: "text/csv;charset=utf-8" }));
  link.download = fileName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

const dateTime = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });
const waited = (hours: number) => (hours >= 48 ? `${Math.floor(hours / 24)} days` : `${hours} h`);

// ---------- Untouched leads ----------

type UntouchedRow = {
  id: string; name: string; city?: string; candidate_code?: string;
  recruiter: string; recruiter_label: string; assigned_at: string; hours_waiting: number;
};
type Untouched = { hours: number; total: number; recruiters: { uid: string; label: string; count: number }[]; rows: UntouchedRow[] };
type Person = { uid: string; label: string };

export function UntouchedLeads({ request, management }: { request: Request; management: boolean }) {
  const [hours, setHours] = useState(24);
  const [recruiter, setRecruiter] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [selected, setSelected] = useState<string[]>([]);
  const [destination, setDestination] = useState("");
  const [moving, setMoving] = useState(false);
  const [feedback, setFeedback] = useState("");
  const state = useOperation<Untouched>(request, "phase2_untouched_leads", { hours }, refresh);
  const destinations = useOperation<Person[]>(request, management ? "direct_recruiters" : "recruiters", {});
  const rows = (state.data?.rows ?? []).filter((row) => !recruiter || row.recruiter === recruiter);
  const allSelected = rows.length > 0 && rows.every((row) => selected.includes(row.id));

  async function move(event: FormEvent) {
    event.preventDefault();
    if (!destination || !selected.length) return;
    setMoving(true);
    setFeedback("");
    const total = { assigned: 0, unchanged: 0, blocked: 0 };
    try {
      for (let index = 0; index < selected.length; index += 25) {
        const result = await request<typeof total>("bulk_assign_direct", {
          ids: selected.slice(index, index + 25), destination, reassign: true,
        });
        total.assigned += result.assigned;
        total.unchanged += result.unchanged;
        total.blocked += result.blocked;
      }
      setFeedback(`Moved: ${total.assigned} · Already with that recruiter: ${total.unchanged} · Could not move: ${total.blocked}`);
      setSelected([]);
      setRefresh((value) => value + 1);
    } catch (reason) {
      setFeedback(errorText(reason));
    } finally {
      setMoving(false);
    }
  }

  return <>
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Untouched leads</h1>
        <p className="text-sm text-slate-600">Assigned leads their recruiter has not dialled or logged a call for since they were assigned.</p>
      </div>
      {state.data && <Button type="button" variant="outline" onClick={() => downloadCsv(`untouched-leads-${istDay()}.csv`,
        ["Candidate ID", "Candidate", "City", "Recruiter", "Assigned at (IST)", "Hours waiting"],
        rows.map((row) => [row.candidate_code ?? "", row.name, row.city ?? "", row.recruiter_label, dateTime.format(new Date(row.assigned_at)), row.hours_waiting]))}>
        Export to Excel
      </Button>}
    </div>
    <div className="mb-4 flex flex-wrap items-end gap-3">
      <label className="grid gap-1 text-sm">Not touched for at least
        <select className={selectStyle} value={hours} onChange={(event) => { setHours(Number(event.target.value)); setSelected([]); }}>
          {[4, 8, 24, 48, 72, 168].map((value) => <option key={value} value={value}>{value < 48 ? `${value} hours` : `${value / 24} days`}</option>)}
        </select>
      </label>
      <label className="grid gap-1 text-sm">Recruiter
        <select className={selectStyle} value={recruiter} onChange={(event) => { setRecruiter(event.target.value); setSelected([]); }}>
          <option value="">All recruiters</option>
          {(state.data?.recruiters ?? []).map((person) => <option key={person.uid} value={person.uid}>{person.label} ({person.count})</option>)}
        </select>
      </label>
      <Button type="button" variant="outline" onClick={() => setRefresh((value) => value + 1)}>Refresh</Button>
    </div>
    {state.pending && !state.data ? <CrmLoader label="Loading untouched leads…" /> : state.error ? <p role="alert" className="text-red-700">{state.error}</p> : state.data && <>
      <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Card className="p-4"><p className="text-sm text-slate-600">Untouched leads</p>
          <p className={`text-3xl font-bold ${state.data.total ? "text-red-700" : "text-emerald-700"}`}>{state.data.total}</p></Card>
        {state.data.recruiters.slice(0, 3).map((person) => <Card key={person.uid} className="p-4">
          <p className="text-sm text-slate-600">{person.label}</p><p className="text-3xl font-bold text-slate-900">{person.count}</p></Card>)}
      </div>
      {feedback && <p role="status" className="mb-3 text-sm">{feedback}</p>}
      {management && rows.length > 0 && <form onSubmit={move} className="mb-3 flex flex-wrap items-end gap-2">
        <label className="grid gap-1 text-sm">Move selected leads to
          <select className={selectStyle} value={destination} onChange={(event) => setDestination(event.target.value)} required>
            <option value="">Choose recruiter</option>
            {(destinations.data ?? []).map((person) => <option key={person.uid} value={person.uid}>{person.label}</option>)}
          </select>
        </label>
        <Button type="submit" disabled={moving || !selected.length || !destination}>
          {moving ? "Moving…" : `Move ${selected.length || ""} lead${selected.length === 1 ? "" : "s"}`}
        </Button>
      </form>}
      {recruiter && <p role="status" className="mb-3 text-sm font-semibold">{rows.length} untouched lead{rows.length === 1 ? "" : "s"} for this recruiter</p>}
      {!rows.length ? <p className="text-sm text-emerald-700">No untouched leads. Every assigned lead has been worked on.</p> :
        <Card className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b bg-slate-100 text-slate-700"><tr>
              {management && <th className="p-3"><input type="checkbox" aria-label="Select all leads shown" checked={allSelected}
                onChange={(event) => setSelected(event.target.checked ? rows.map((row) => row.id) : [])} /></th>}
              <th className="p-3">Candidate ID</th><th className="p-3">Candidate</th><th className="p-3">City</th>
              <th className="p-3">Recruiter</th><th className="p-3">Assigned</th><th className="p-3">Waiting</th>
            </tr></thead>
            <tbody className="divide-y">{rows.map((row) => <tr key={row.id}>
              {management && <td className="p-3"><input type="checkbox" aria-label={`Select ${row.name}`} checked={selected.includes(row.id)}
                onChange={(event) => setSelected((current) => event.target.checked ? [...current, row.id] : current.filter((id) => id !== row.id))} /></td>}
              <td className="whitespace-nowrap p-3">{row.candidate_code ?? "—"}</td>
              <td className="p-3 font-semibold text-blue-700"><a href={"/crm/candidates/" + row.id}>{row.name}</a></td>
              <td className="p-3">{row.city || "—"}</td>
              <td className="p-3">{row.recruiter_label}</td>
              <td className="whitespace-nowrap p-3">{dateTime.format(new Date(row.assigned_at))}</td>
              <td className={`whitespace-nowrap p-3 font-semibold ${row.hours_waiting >= 48 ? "text-red-700" : "text-amber-700"}`}>{waited(row.hours_waiting)}</td>
            </tr>)}</tbody>
          </table>
          {state.data.total > state.data.rows.length && <p className="p-3 text-xs text-slate-500">Showing the oldest {state.data.rows.length} of {state.data.total}.</p>}
        </Card>}
    </>}
  </>;
}

// ---------- Scorecard ----------

type Target = { dials: number; connected: number; talk_minutes: number };
type ScoreRow = {
  uid: string; label: string; team: string; total_dials: number; connected_calls: number; talk_seconds: number;
  interviews: number; joined: number; target: Target; custom_target: boolean;
};
type Scorecard = { from: string; to: string; days: number; rows: ScoreRow[] };
type TargetRow = Target & { recruiter: string | null; label: string | null };

function meter(actual: number, goal: number) {
  if (goal <= 0) return { tone: "text-slate-700", bar: "bg-slate-300", share: 0 };
  const share = Math.min(100, Math.floor((actual * 100) / goal));
  return share >= 100 ? { tone: "text-emerald-700", bar: "bg-emerald-500", share }
    : share >= 60 ? { tone: "text-amber-700", bar: "bg-amber-500", share }
    : { tone: "text-red-700", bar: "bg-red-500", share };
}
function Progress({ actual, goal, shown }: { actual: number; goal: number; shown: string }) {
  const level = meter(actual, goal);
  return <div className="min-w-28">
    <p className={`font-semibold ${level.tone}`}>{shown}</p>
    <div className="mt-1 h-1.5 rounded bg-slate-200"><div className={`h-1.5 rounded ${level.bar}`} style={{ width: `${level.share}%` }} /></div>
    <p className="mt-0.5 text-xs text-slate-500">{goal > 0 ? `${percent(actual, goal)} of target` : "No target"}</p>
  </div>;
}

export function RecruiterScorecard({ request, management }: { request: Request; management: boolean }) {
  const presets = periods();
  const [range, setRange] = useState(presets[0]);
  const [refresh, setRefresh] = useState(0);
  const state = useOperation<Scorecard>(request, "phase2_scorecard", { from: range.from, to: range.to }, refresh);
  const data = state.data;
  return <>
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Recruiter scorecard</h1>
        <p className="text-sm text-slate-600">Calls against target, interviews and joinings. Targets are daily and multiply by the days in the period.</p>
      </div>
      {data && <Button type="button" variant="outline" onClick={() => downloadCsv(`scorecard-${data.from}-to-${data.to}.csv`,
        ["Recruiter", "Team", "Dials", "Dial target", "Connected", "Connected target", "Talk time (min)", "Talk target (min)", "Interviews", "Joined"],
        data.rows.map((row) => [row.label, row.team, row.total_dials, row.target.dials, row.connected_calls, row.target.connected,
          Math.round(row.talk_seconds / 60), row.target.talk_minutes, row.interviews, row.joined]))}>Export to Excel</Button>}
    </div>
    <div className="mb-4 flex flex-wrap gap-2" role="group" aria-label="Period">
      {presets.map((preset) => <Button key={preset.label} type="button" size="sm"
        variant={range.label === preset.label ? "default" : "outline"} onClick={() => setRange(preset)}>{preset.label}</Button>)}
    </div>
    {state.pending && !data ? <CrmLoader label="Loading scorecard…" /> : state.error ? <p role="alert" className="text-red-700">{state.error}</p> : data && (
      !data.rows.length ? <p className="text-sm">No recruiters in your scope.</p> :
      <Card className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="border-b bg-slate-100 text-slate-700"><tr>
            <th className="p-3">Recruiter</th><th className="p-3">Dials</th><th className="p-3">Connected</th>
            <th className="p-3">Talk time</th><th className="p-3">Interviews</th><th className="p-3">Joined</th>
          </tr></thead>
          <tbody className="divide-y">{data.rows.map((row) => <tr key={row.uid}>
            <td className="p-3"><p className="font-semibold">{row.label}</p><p className="text-xs text-slate-500">{row.team}{row.custom_target ? " · own target" : ""}</p></td>
            <td className="p-3"><Progress actual={row.total_dials} goal={row.target.dials} shown={`${row.total_dials} / ${row.target.dials}`} /></td>
            <td className="p-3"><Progress actual={row.connected_calls} goal={row.target.connected} shown={`${row.connected_calls} / ${row.target.connected}`} /></td>
            <td className="p-3"><Progress actual={Math.floor(row.talk_seconds / 60)} goal={row.target.talk_minutes}
              shown={`${talkTime(row.talk_seconds)} / ${row.target.talk_minutes} min`} /></td>
            <td className="p-3 text-lg font-semibold">{row.interviews}</td>
            <td className="p-3 text-lg font-semibold text-emerald-700">{row.joined}</td>
          </tr>)}</tbody>
        </table>
      </Card>)}
    {management && <TargetEditor request={request} recruiters={data?.rows ?? []} onSaved={() => setRefresh((value) => value + 1)} />}
  </>;
}

function TargetEditor({ request, recruiters, onSaved }: { request: Request; recruiters: ScoreRow[]; onSaved: () => void }) {
  const [refresh, setRefresh] = useState(0);
  const targets = useOperation<TargetRow[]>(request, "phase2_calling_targets", {}, refresh);
  const [scope, setScope] = useState("");
  const [form, setForm] = useState<Target>({ dials: 80, connected: 25, talk_minutes: 60 });
  const [feedback, setFeedback] = useState("");
  const [saving, setSaving] = useState(false);
  const current = (targets.data ?? []).find((row) => (row.recruiter ?? "") === scope);
  const fallback = (targets.data ?? []).find((row) => row.recruiter === null);
  useEffect(() => {
    const source = current ?? fallback;
    if (source) setForm({ dials: source.dials, connected: source.connected, talk_minutes: source.talk_minutes });
  }, [scope, targets.data]); // eslint-disable-line react-hooks/exhaustive-deps

  async function save(clear: boolean) {
    setSaving(true);
    setFeedback("");
    try {
      await request("phase2_calling_targets_set", clear ? { recruiter: scope, clear: true } : { ...(scope ? { recruiter: scope } : {}), ...form });
      setFeedback(clear ? "Own target removed; this recruiter now uses the default." : "Target saved.");
      setRefresh((value) => value + 1);
      onSaved();
    } catch (reason) {
      setFeedback(errorText(reason));
    } finally {
      setSaving(false);
    }
  }
  return <Card className="mt-6 p-4">
    <h2 className="text-lg font-semibold">Daily targets</h2>
    <p className="mb-3 text-sm text-slate-600">The default applies to every recruiter without their own target.</p>
    <form className="flex flex-wrap items-end gap-3" onSubmit={(event) => { event.preventDefault(); void save(false); }}>
      <label className="grid gap-1 text-sm">For
        <select className={selectStyle} value={scope} onChange={(event) => setScope(event.target.value)}>
          <option value="">Default (all recruiters)</option>
          {recruiters.map((row) => <option key={row.uid} value={row.uid}>{row.label}</option>)}
        </select>
      </label>
      {([["dials", "Dials"], ["connected", "Connected calls"], ["talk_minutes", "Talk time (min)"]] as const).map(([key, label]) =>
        <label key={key} className="grid gap-1 text-sm">{label}
          <Input className="w-28 bg-white" type="number" min={0} max={key === "talk_minutes" ? 1440 : 1000} required value={form[key]}
            onChange={(event) => setForm({ ...form, [key]: Number(event.target.value) })} />
        </label>)}
      <Button type="submit" disabled={saving}>Save target</Button>
      {scope && current && <Button type="button" variant="outline" disabled={saving} onClick={() => void save(true)}>Use default</Button>}
    </form>
    {feedback && <p role="status" className="mt-2 text-sm">{feedback}</p>}
  </Card>;
}

// ---------- Lead source performance ----------

type SourceRow = { source: string; leads: number; contacted: number; connected: number; interested: number; interviews: number; joined: number };
const sourceNames: Record<string, string> = {
  registration: "Website registration", firebase: "Website account", import: "Spreadsheet import",
  manual: "Added manually", referral: "Referred by a friend", resume: "Resume upload", reviewed: "Merged duplicate", unknown: "Not recorded",
};
const sourceName = (source: string) => sourceNames[source] ?? source.replace(/_/g, " ");

export function SourcePerformance({ request }: { request: Request }) {
  const today = istDay();
  const [range, setRange] = useState({ from: periods()[2].from.slice(0, 8) + "01" < today ? periods()[3].from : today, to: today });
  const [draft, setDraft] = useState(range);
  const state = useOperation<{ from: string; to: string; rows: SourceRow[] }>(request, "phase2_source_performance", range);
  const data = state.data;
  const total = (data?.rows ?? []).reduce((sum, row) => ({
    leads: sum.leads + row.leads, contacted: sum.contacted + row.contacted, connected: sum.connected + row.connected,
    interested: sum.interested + row.interested, interviews: sum.interviews + row.interviews, joined: sum.joined + row.joined,
  }), { leads: 0, contacted: 0, connected: 0, interested: 0, interviews: 0, joined: 0 });
  return <>
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Lead source performance</h1>
        <p className="text-sm text-slate-600">Leads added in the period, by where they first came from, and how far they got.</p>
      </div>
      {data && <Button type="button" variant="outline" onClick={() => downloadCsv(`lead-sources-${data.from}-to-${data.to}.csv`,
        ["Source", "Leads", "Contacted", "Connected", "Interested", "Interviews", "Joined", "Joined %"],
        data.rows.map((row) => [sourceName(row.source), row.leads, row.contacted, row.connected, row.interested, row.interviews, row.joined, percent(row.joined, row.leads)]))}>
        Export to Excel</Button>}
    </div>
    <form className="mb-4 flex flex-wrap items-end gap-2" onSubmit={(event) => { event.preventDefault(); if (draft.from <= draft.to) setRange(draft); }}>
      <label className="grid gap-1 text-sm">Leads added from<Input className="w-40 bg-white" type="date" max={today} value={draft.from}
        onChange={(event) => setDraft({ ...draft, from: event.target.value })} /></label>
      <label className="grid gap-1 text-sm">through<Input className="w-40 bg-white" type="date" max={today} value={draft.to}
        onChange={(event) => setDraft({ ...draft, to: event.target.value })} /></label>
      <Button type="submit" variant="secondary" disabled={draft.from > draft.to}>Show</Button>
      {draft.from > draft.to && <p role="alert" className="text-sm text-red-700">End date must be on or after start date.</p>}
    </form>
    {state.pending && !data ? <CrmLoader label="Loading lead sources…" /> : state.error ? <p role="alert" className="text-red-700">{state.error}</p> : data && (
      !data.rows.length ? <p className="text-sm">No leads were added in this period.</p> :
      <Card className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="border-b bg-slate-100 text-slate-700"><tr>
            {["Source", "Leads", "Contacted", "Connected", "Interested", "Interviews", "Joined"].map((key) => <th key={key} className="p-3">{key}</th>)}
          </tr></thead>
          <tbody className="divide-y">
            {[...data.rows.map((row) => ({ ...row, name: sourceName(row.source) })), { ...total, source: "total", name: "All sources" }].map((row) =>
              <tr key={row.source} className={row.source === "total" ? "bg-slate-50 font-semibold" : undefined}>
                <td className="p-3">{row.name}</td>
                <td className="p-3 tabular-nums">{row.leads}</td>
                {(["contacted", "connected", "interested", "interviews", "joined"] as const).map((key) =>
                  <td key={key} className="p-3 tabular-nums">{row[key]} <span className="text-xs text-slate-500">({percent(row[key], row.leads)})</span></td>)}
              </tr>)}
          </tbody>
        </table>
      </Card>)}
  </>;
}
