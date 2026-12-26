import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type { crmRequest } from "@/lib/crm-api";

// Why candidates say "Not Interested": the fields saved with the call, the totals per opening for Management and
// Team Leaders, and a recruiter's own leads another opening may suit. The server decides what each person sees.

type Request = typeof crmRequest;
const errorText = (reason: unknown) => (reason instanceof Error ? reason.message : "This operation failed.");
const selectStyle = "h-10 rounded-md border border-slate-300 bg-white px-3 text-sm";
const reasons = ["Salary too low", "Too far", "Shift timing", "Already got a job", "Not the right role", "Other"] as const;
const shortDay = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" });

type Opening = { id: string; company: string; role_title: string; city?: string | null; status: string };

// Part of the outcome form: its values are sent with the outcome as refusal_reason and requirement_id.
export function RefusalFields({ request }: { request: Request }) {
  const [openings, setOpenings] = useState<Opening[]>([]);
  useEffect(() => {
    let active = true;
    // Without the list the reason can still be saved.
    request<Opening[]>("phase2_requirements", {}).then((rows) => active && setOpenings(rows.filter((row) => row.status === "Open"))).catch(() => {});
    return () => { active = false; };
  }, [request]);
  return <>
    <label className="grid gap-1 text-sm">Why not interested?
      <select name="refusal_reason" required className={selectStyle} defaultValue="">
        <option value="">Choose a reason</option>
        {reasons.map((reason) => <option key={reason}>{reason}</option>)}
      </select>
    </label>
    {openings.length > 0 && <label className="grid gap-1 text-sm">Which opening did they refuse?
      <select name="requirement_id" className={selectStyle} defaultValue="">
        <option value="">No particular opening</option>
        {openings.map((row) => <option key={row.id} value={row.id}>{[row.company, row.role_title, row.city].filter(Boolean).join(" · ")}</option>)}
      </select>
    </label>}
  </>;
}

type Report = { total: number; rows: { requirement_id: string | null; company: string | null; role_title: string | null; city: string | null;
  salary: string | null; total: number; reasons: Partial<Record<(typeof reasons)[number], number>> }[] };

export function RefusalReport({ request }: { request: Request }) {
  const [data, setData] = useState<Report>();
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    request<Report>("phase2_refusal_report", {}).then((value) => active && setData(value)).catch((reason) => active && setError(errorText(reason)));
    return () => { active = false; };
  }, [request]);
  return <Card className="mt-5 p-4">
    <h2 className="text-lg font-semibold">Why candidates said no <span className="text-sm font-normal text-slate-600">last 30 days</span></h2>
    {error ? <p role="alert" className="mt-2 text-sm text-red-700">{error}</p> : !data ? <p className="mt-2 text-sm">Loading…</p>
      : !data.total ? <p className="mt-2 text-sm text-slate-600">No reasons recorded yet. Recruiters choose one when they save Not Interested.</p>
      : <div className="mt-3 overflow-x-auto"><table className="w-full text-left text-sm">
        <thead className="border-b text-slate-600"><tr><th className="p-2">Opening</th>
          {reasons.map((reason) => <th key={reason} className="p-2 text-right">{reason}</th>)}<th className="p-2 text-right">Total</th></tr></thead>
        <tbody className="divide-y">{data.rows.map((row) => {
          const most = Math.max(...Object.values(row.reasons));
          return <tr key={row.requirement_id ?? "none"}>
            <td className="p-2">{row.company ? <><b>{row.company}</b> · {row.role_title}
              <div className="text-xs text-slate-600">{[row.city, row.salary].filter(Boolean).join(" · ")}</div></> : "No particular opening"}</td>
            {reasons.map((reason) => <td key={reason} className={"p-2 text-right tabular-nums " + (row.reasons[reason] === most ? "font-bold text-amber-800" : "")}>{row.reasons[reason] ?? 0}</td>)}
            <td className="p-2 text-right font-semibold tabular-nums">{row.total}</td>
          </tr>;
        })}</tbody>
      </table></div>}
  </Card>;
}

type Refused = { candidate_id: string; candidate_code?: string; candidate_name: string; city?: string | null; expected_salary?: string | null;
  reason: string; refused_at: string; refused_company?: string | null; refused_role?: string | null };

// Under an opening's matching candidates: people who refused another job only because of salary or distance.
export function RefusedMatches({ request, id }: { request: Request; id: string }) {
  const [rows, setRows] = useState<Refused[]>([]);
  const [added, setAdded] = useState<string[]>([]);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    request<Refused[]>("phase2_refusal_matches", { id }).then((value) => active && setRows(value)).catch((reason) => active && setError(errorText(reason)));
    return () => { active = false; };
  }, [request, id]);
  async function reopen(candidate: string) {
    setBusy(candidate);
    setError("");
    try {
      await request("phase2_refusal_reopen", { id: candidate, requirement_id: id });
      setAdded((current) => [...current, candidate]);
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy("");
    }
  }
  if (!rows.length && !error) return null;
  return <div className="mt-3 border-t pt-3">
    {rows.length > 0 && <p className="text-sm font-semibold">Said no to another job, but this one may suit them</p>}
    <ul className="mt-1 divide-y">{rows.map((row) => <li key={row.candidate_id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
      <span><a className="font-semibold text-blue-700 hover:underline" href={"/crm/candidates/" + row.candidate_id}>{row.candidate_name}</a>
        {row.candidate_code && <span className="ml-1 text-xs text-slate-600">{row.candidate_code}</span>}
        <span className="text-slate-600"> · {[`${row.reason}${row.refused_company ? ` for ${row.refused_company}` : ""}, ${shortDay.format(new Date(row.refused_at))}`,
          row.city, row.expected_salary && `Expects ${row.expected_salary}`].filter(Boolean).join(" · ")}</span></span>
      <Button type="button" size="sm" variant="outline" disabled={Boolean(busy) || added.includes(row.candidate_id)} onClick={() => void reopen(row.candidate_id)}>
        {added.includes(row.candidate_id) ? "Back in your calling list" : "Call again"}</Button>
    </li>)}</ul>
    {error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
  </div>;
}
