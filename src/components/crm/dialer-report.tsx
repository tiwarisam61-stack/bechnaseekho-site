import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import type { crmRequest } from "@/lib/crm-api";
import { csvCell } from "@/lib/crm-spreadsheet";
import { CrmLoader } from "@/components/crm/crm-loader";

type Request = typeof crmRequest;
type Counts = {
  total_dials: number; connected_calls: number; talk_seconds: number; interviews: number;
  unique_dials?: number; unique_connected?: number; unanswered?: number; busy?: number;
};
type RecruiterRow = Counts & { uid: string; label: string; team: string };
type Report = {
  from: string; to: string; totals: Counts & { recruiters: number };
  rows: RecruiterRow[]; days: (Counts & { day: string })[];
};

// IST calendar dates as YYYY-MM-DD.
export const istDay = (date = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(date);
const shift = (day: string, days: number) => {
  const value = new Date(day + "T12:00:00+05:30");
  value.setUTCDate(value.getUTCDate() + days);
  return istDay(value);
};
export function periods() {
  const today = istDay();
  const monthStart = today.slice(0, 8) + "01";
  const lastMonthEnd = shift(monthStart, -1);
  return [
    { label: "Today", from: today, to: today },
    { label: "Yesterday", from: shift(today, -1), to: shift(today, -1) },
    { label: "Last 7 days", from: shift(today, -6), to: today },
    { label: "This month", from: monthStart, to: today },
    { label: "Last month", from: lastMonthEnd.slice(0, 8) + "01", to: lastMonthEnd },
  ];
}
const dayLabel = new Intl.DateTimeFormat("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "Asia/Kolkata" });
const showDay = (day: string) => dayLabel.format(new Date(day + "T12:00:00+05:30"));
export function talkTime(seconds: number) {
  if (seconds >= 3600) return `${Math.floor(seconds / 3600)} h ${String(Math.floor(seconds / 60) % 60).padStart(2, "0")} min`;
  if (seconds >= 60) return `${Math.floor(seconds / 60)} min ${String(seconds % 60).padStart(2, "0")} s`;
  return `${seconds} s`;
}
export const percent = (part: number, whole: number) => (whole > 0 ? `${Math.floor((part * 100) / whole)}%` : "0%");

function useReport(request: Request, from: string, to: string, recruiter?: string, refreshMs = 0) {
  const [state, setState] = useState<{ data?: Report; error?: string; pending: boolean }>({ pending: true });
  useEffect(() => {
    let active = true;
    let timer: number | undefined;
    async function load(initial: boolean) {
      if (initial) setState((current) => ({ ...current, pending: true, error: undefined }));
      try {
        if (initial || document.visibilityState === "visible") {
          const data = await request<Report>("phase2_calling_report", { from, to, ...(recruiter ? { recruiter } : {}) });
          if (active) setState({ data, pending: false });
        }
      } catch (reason) {
        if (active && initial) setState({ pending: false, error: reason instanceof Error ? reason.message : "Could not load calling records." });
      } finally {
        if (active && refreshMs) timer = window.setTimeout(() => void load(false), refreshMs);
      }
    }
    void load(true);
    return () => { active = false; window.clearTimeout(timer); };
  }, [request, from, to, recruiter, refreshMs]);
  return state;
}

/**
 * Dialer report: total dials, connected calls and talk time for any period up to 93 days, for the
 * whole team and recruiter-wise, with day-by-day records. The server decides the scope
 * (Management: every active recruiter; Team Leader: their team).
 */
export function DialerReport({ request, canApproveApp }: { request: Request; canApproveApp: boolean }) {
  const presets = periods();
  const [range, setRange] = useState(presets[0]);
  const [custom, setCustom] = useState({ from: presets[2].from, to: presets[0].to });
  const [selected, setSelected] = useState<RecruiterRow>();
  const live = range.to === istDay();
  const team = useReport(request, range.from, range.to, undefined, live ? 30_000 : 0);
  const person = useReport(request, range.from, range.to, selected?.uid);
  const data = team.data;

  function download() {
    if (!data) return;
    const header = ["Recruiter", "Team", "Total dials", "Unique dials", "Connected", "Unique connected", "Connected %", "No answer", "Busy", "Talk time (min)", "Interviews"];
    const lines = data.rows.map((row) => [row.label, row.team, row.total_dials, row.unique_dials, row.connected_calls, row.unique_connected,
      percent(row.connected_calls, row.total_dials), row.unanswered, row.busy, Math.round(row.talk_seconds / 60), row.interviews]);
    const csv = [header, ...lines].map((line) => line.map(csvCell).join(",")).join("\r\n");
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob(["\ufeff" + csv], { type: "text/csv;charset=utf-8" }));
    link.download = `dialer-report-${data.from}-to-${data.to}.csv`;
    link.click();
    URL.revokeObjectURL(link.href);
  }

  return <>
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
      <h1 className="text-2xl font-bold text-slate-900">Dialer report</h1>
      {data && <Button type="button" variant="outline" onClick={download}>Download CSV</Button>}
    </div>
    <div className="mb-3 flex flex-wrap gap-2" role="group" aria-label="Period">
      {presets.map((preset) => <Button key={preset.label} type="button" size="sm"
        variant={range.label === preset.label ? "default" : "outline"}
        onClick={() => { setRange(preset); setSelected(undefined); }}>{preset.label}</Button>)}
    </div>
    <form className="mb-5 flex flex-wrap items-end gap-2" onSubmit={(event: FormEvent) => {
      event.preventDefault();
      if (custom.from && custom.to && custom.from <= custom.to) { setRange({ label: "Custom", ...custom }); setSelected(undefined); }
    }}>
      <label className="grid gap-1 text-sm">From<Input type="date" value={custom.from} max={presets[0].to}
        onChange={(event) => setCustom({ ...custom, from: event.target.value })} /></label>
      <label className="grid gap-1 text-sm">To<Input type="date" value={custom.to} max={presets[0].to}
        onChange={(event) => setCustom({ ...custom, to: event.target.value })} /></label>
      <Button type="submit" variant={range.label === "Custom" ? "default" : "outline"}>Show</Button>
      <span className="text-xs text-slate-500">Up to 93 days</span>
    </form>

    {team.error ? <p role="alert" className="text-sm text-red-700">{team.error}</p> : team.pending && !data ? <CrmLoader label="Loading calling records…" /> : data && <>
      <p className="mb-3 text-sm text-slate-600">
        {data.from === data.to ? showDay(data.from) : `${showDay(data.from)} – ${showDay(data.to)}`} · {data.totals.recruiters} recruiters
        {live && " · updates every 30 seconds"}
      </p>
      <div className="mb-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {[
          ["Total dials", String(data.totals.total_dials), `${data.totals.unique_dials ?? 0} unique candidates`],
          ["Connected", String(data.totals.connected_calls), `${percent(data.totals.connected_calls, data.totals.total_dials)} of dials`],
          ["Talk time", talkTime(data.totals.talk_seconds), "Android active-call time"],
          ["Interviews arranged", String(data.totals.interviews), `${data.totals.unanswered ?? 0} no answer · ${data.totals.busy ?? 0} busy`],
        ].map(([label, value, note]) => <Card key={label} className="p-4">
          <p className="text-sm text-slate-600">{label}</p>
          <p className="text-2xl font-bold tabular-nums text-slate-900">{value}</p>
          <p className="text-xs text-slate-500">{note}</p>
        </Card>)}
      </div>

      <h2 className="mb-2 text-lg font-semibold">Recruiter-wise</h2>
      {!data.rows.length ? <p role="status" className="text-sm">No recruiters in your scope.</p> :
        <Card className="mb-5 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-100 text-slate-700">
              <tr>{["Recruiter", "Total dials", "Unique dials", "Connected", "Connected %", "No answer", "Busy", "Talk time", "Interviews"].map((label) =>
                <th key={label} scope="col" className="px-4 py-3 font-semibold">{label}</th>)}</tr>
            </thead>
            <tbody className="divide-y">
              {data.rows.map((row) => <tr key={row.uid} className={selected?.uid === row.uid ? "bg-blue-50" : undefined}>
                <th scope="row" className="px-4 py-3 font-medium">
                  <button type="button" className="text-left text-blue-800 underline-offset-2 hover:underline"
                    onClick={() => setSelected(selected?.uid === row.uid ? undefined : row)}>{row.label}</button>
                  <span className="block text-xs font-normal text-slate-500">{row.team}</span>
                </th>
                <td className="px-4 py-3 tabular-nums">{row.total_dials}</td>
                <td className="px-4 py-3 tabular-nums">{row.unique_dials}</td>
                <td className="px-4 py-3 tabular-nums">{row.connected_calls}</td>
                <td className="px-4 py-3 tabular-nums">{percent(row.connected_calls, row.total_dials)}</td>
                <td className="px-4 py-3 tabular-nums">{row.unanswered}</td>
                <td className="px-4 py-3 tabular-nums">{row.busy}</td>
                <td className="px-4 py-3 tabular-nums">{talkTime(row.talk_seconds)}</td>
                <td className="px-4 py-3 tabular-nums">{row.interviews}</td>
              </tr>)}
            </tbody>
          </table>
        </Card>}

      <h2 className="mb-2 text-lg font-semibold">Day by day · {selected ? selected.label : "whole team"}
        {selected && <Button type="button" variant="link" size="sm" onClick={() => setSelected(undefined)}>Show whole team</Button>}
      </h2>
      {(() => {
        const days = selected ? person.data?.days : data.days;
        if (selected && person.pending) return <p role="status" className="text-sm">Loading {selected.label}’s records…</p>;
        if (selected && person.error) return <p role="alert" className="text-sm text-red-700">{person.error}</p>;
        return <Card className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-100 text-slate-700">
              <tr>{["Day", "Total dials", "Connected", "Connected %", "Talk time", "Interviews"].map((label) =>
                <th key={label} scope="col" className="px-4 py-3 font-semibold">{label}</th>)}</tr>
            </thead>
            <tbody className="divide-y">
              {(days ?? []).map((day) => <tr key={day.day}>
                <th scope="row" className="px-4 py-3 font-medium">{showDay(day.day)}</th>
                <td className="px-4 py-3 tabular-nums">{day.total_dials}</td>
                <td className="px-4 py-3 tabular-nums">{day.connected_calls}</td>
                <td className="px-4 py-3 tabular-nums">{percent(day.connected_calls, day.total_dials)}</td>
                <td className="px-4 py-3 tabular-nums">{talkTime(day.talk_seconds)}</td>
                <td className="px-4 py-3 tabular-nums">{day.interviews}</td>
              </tr>)}
            </tbody>
          </table>
        </Card>;
      })()}
      <p className="mt-3 text-sm text-slate-600">
        A dial is a SIM call from CareerSync Dialer, or a saved outcome without one. Connected counts calls with a connected outcome.
        Talk time is the Android active-call time recorded in default Phone mode.
      </p>
    </>}

    {canApproveApp && <ManagerAppApproval request={request} />}
  </>;
}

function ManagerAppApproval({ request }: { request: Request }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  return <Card className="mt-6 grid gap-2 p-4">
    <h2 className="text-lg font-semibold">Approve CareerSync Manager app sign-in</h2>
    <p className="text-sm text-slate-600">Open CareerSync Manager on your phone, tap Get sign-in code, and enter the code here. Only approve a code shown on your own phone.</p>
    <form className="flex flex-wrap items-end gap-2" onSubmit={async (event) => {
      event.preventDefault();
      if (busy) return;
      const form = event.currentTarget;
      const code = String(new FormData(form).get("managerCode") ?? "");
      setBusy(true);
      setNote("");
      try {
        await request("dialer_desktop_approve", { code });
        form.reset();
        setNote("Approved. CareerSync Manager will sign in within a few seconds.");
      } catch (reason) {
        setNote(reason instanceof Error ? reason.message : "Could not approve this code.");
      } finally {
        setBusy(false);
      }
    }}>
      <label className="grid gap-1 text-sm">Sign-in code shown on your phone
        <Input name="managerCode" autoComplete="off" maxLength={23} required placeholder="XXXX-XXXX-XXXX-XXXX" />
      </label>
      <Button disabled={busy}>{busy ? "Approving…" : "Approve sign-in"}</Button>
    </form>
    {note && <p role="status" className="text-sm">{note}</p>}
  </Card>;
}
