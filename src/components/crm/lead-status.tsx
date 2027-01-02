import { useEffect, useState } from "react";
import { Card } from "@/components/ui/card";
import type { crmRequest } from "@/lib/crm-api";

type Request = typeof crmRequest;
export type LeadCounts = { total: number; active?: number; rejected?: number; lead_statuses: Record<string, number>; call_statuses: Record<string, number> };

// Worked out by the server from dials and talk time (crm.lead_stage).
export const leadStatuses = ["Valid (Not called)", "Valid", "Contacted", "Interested", "Prospect", "Joined"];
// Only Management sees rejected leads here; they stay out of the list until this or a call status is chosen.
export const rejectedStatus = "Rejected";
const meaning: Record<string, string> = {
  "Valid (Not called)": "Not dialed yet",
  Valid: "Dialed, no talk time",
  Contacted: "Talked for less than 1 minute",
  Interested: "Talked for 1 to 3 minutes",
  Prospect: "Talked for more than 3 minutes",
  Joined: "In Joined Candidates, not in the calling list",
  Rejected: "In Rejected leads, reopen to work on it again",
};
const tone: Record<string, string> = {
  "Valid (Not called)": "bg-slate-100 text-slate-800",
  Valid: "bg-amber-100 text-amber-950",
  Contacted: "bg-sky-100 text-sky-900",
  Interested: "bg-emerald-100 text-emerald-900",
  Prospect: "bg-violet-100 text-violet-900",
  Joined: "bg-blue-100 text-blue-900",
  Rejected: "bg-red-100 text-red-900",
};
// The status a recruiter records after a call.
export const callStatusFilters = ["Not Called", "Not Answered", "Busy", "Answered", "Callback Requested", "Interested",
  "Interview Scheduled", "Not Interested", "Not Looking for Job", "Wrong Number", "Do Not Call", "Status Unknown"];
export const callStatusLabel = (status: string) => status === "Not Answered" ? "Ringing / Not Answered" : status;

export function LeadStatusBadge({ status, prefix = false }: { status?: string; prefix?: boolean }) {
  if (!status) return null;
  return <span title={meaning[status]} className={"whitespace-nowrap rounded-full px-3 py-1 text-xs font-medium " + (tone[status] ?? "bg-slate-100")}>
    {prefix && "Lead status: "}{status}</span>;
}

export function LeadStatusCounts({ counts, pending, error, leadStatus, callStatus, disabled, showRejected = false, onPick }: {
  counts?: LeadCounts; pending: boolean; error: string; leadStatus: string; callStatus: string; disabled: boolean; showRejected?: boolean;
  onPick: (change: { lead_status: string; status: string }) => void;
}) {
  if (error) return <p role="alert" className="mb-4 text-sm text-red-700">Lead counts could not be loaded. {error}</p>;
  const chip = (label: string, count: number | undefined, active: boolean, pick: () => void, title?: string) =>
    <button key={label} type="button" title={title} aria-pressed={active} disabled={disabled} onClick={pick}
      className={"rounded-full border px-3 py-1 text-sm " + (active ? "border-blue-700 bg-blue-700 text-white" : "border-slate-300 bg-white text-slate-800 hover:bg-slate-50")}>
      {label} <strong className="tabular-nums">{pending ? "…" : count ?? 0}</strong>
    </button>;
  // Choosing in one row clears the other, so the number on a button is always the number of leads it lists.
  const allChip = chip(showRejected ? "All active" : "All", counts?.active ?? counts?.total, !leadStatus && !callStatus,
    () => onPick({ lead_status: "", status: "" }), showRejected ? "Every lead except rejected ones" : undefined);
  return <Card className="mb-4 grid gap-3 p-4">
    <p role="status" className="font-semibold">{pending || !counts ? "Counting leads…" :
      `${counts.total.toLocaleString("en-IN")} lead${counts.total === 1 ? "" : "s"} match these filters` + (!counts.rejected ? "" :
        leadStatus || callStatus ? ` (${counts.rejected.toLocaleString("en-IN")} rejected)` : `, plus ${counts.rejected.toLocaleString("en-IN")} rejected`)}</p>
    <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Leads by lead status">
      <span className="w-20 text-sm text-slate-600">Lead status</span>
      {allChip}
      {[...leadStatuses, ...(showRejected ? [rejectedStatus] : [])].map((status) => chip(status, counts?.lead_statuses[status], leadStatus === status,
        () => onPick({ lead_status: leadStatus === status ? "" : status, status: "" }), meaning[status]))}
    </div>
    <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Leads by call status">
      <span className="w-20 text-sm text-slate-600">Call status</span>
      {allChip}
      {callStatusFilters.map((status) => chip(callStatusLabel(status), counts?.call_statuses[status], callStatus === status,
        () => onPick({ lead_status: "", status: callStatus === status ? "" : status })))}
    </div>
  </Card>;
}

// Total for a paged list with the same filters, from phase2_list_total.
export function ListTotal({ request, list, filters, noun, revision }: {
  request: Request; list: string; filters: Record<string, string | undefined>; noun: string; revision?: unknown;
}) {
  const [total, setTotal] = useState<number>();
  const input = JSON.stringify({ ...filters, list });
  useEffect(() => {
    let active = true;
    setTotal(undefined);
    void request<{ total: number }>("phase2_list_total", JSON.parse(input)).then(
      (data) => { if (active) setTotal(data.total); }, () => undefined);
    return () => { active = false; };
  }, [request, input, revision]);
  return total === undefined ? null :
    <p role="status" className="mb-3 text-sm font-semibold">{total.toLocaleString("en-IN")} {noun}{total === 1 ? "" : "s"}</p>;
}
