import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { CrmLoader } from "@/components/crm/crm-loader";
import { reminderText } from "@/components/crm/whatsapp";
import type { crmRequest } from "@/lib/crm-api";

// Selected candidates until they join, and the check before booking someone who has missed interviews.
// The server decides whose candidates each person sees and which reminder call is due.

type Request = typeof crmRequest;
const errorText = (reason: unknown) => (reason instanceof Error ? reason.message : "This operation failed.");
const selectStyle = "h-10 rounded-md border border-slate-300 bg-white px-3 text-sm";
const dayFormat = new Intl.DateTimeFormat("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "Asia/Kolkata" });
const showDay = (day: string) => dayFormat.format(new Date(day + "T12:00:00+05:30"));
const indiaToday = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
const backOutReasons = ["Got another job", "Salary too low", "Too far", "Family or personal", "Not answering", "Company delayed or cancelled", "Other"];

export type JoiningPlanData = {
  expected_on?: string | null; salary?: string | null; status?: "Expected" | "Backed out"; reason?: string | null;
  note?: string | null; date_changes?: number | null; call_due?: string | null;
};

// The joining date, salary and what the candidate said on the last reminder call, for one Selected interview.
export function JoiningPlan({ request, interviewId, plan, onSaved }: {
  request: Request; interviewId: string; plan?: JoiningPlanData | null; onSaved: () => void;
}) {
  const [form, setForm] = useState<"" | "date" | "backed_out">("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const today = indiaToday();
  const backedOut = plan?.status === "Backed out";
  const planned = Boolean(plan?.expected_on) && !backedOut;
  async function save(input: Record<string, unknown>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await request("phase2_joining_plan", { interview_id: interviewId, ...input });
      setForm("");
      onSaved();
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(false);
    }
  }
  const submit = (action: string) => (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void save({ action, ...Object.fromEntries(new FormData(event.currentTarget)) });
  };
  return <div className="grid gap-2 rounded-lg bg-slate-50 p-3 text-sm">
    <p>{backedOut ? <><b>Backed out</b> · {plan?.reason}</> : planned
      ? <><b>{plan!.expected_on! >= today ? "Joining" : "Was to join"} {showDay(plan!.expected_on!)}</b>{plan?.salary && ` · ${plan.salary}`}
        {plan?.call_due && <span className={plan.call_due <= today ? "font-medium text-amber-800" : "text-slate-600"}>
          {plan.call_due <= today ? " · Reminder call due" : ` · Next reminder call ${showDay(plan.call_due)}`}</span>}</>
      : "Selected. Ask when they will join and add the date."}
      {plan?.note && <span className="block text-slate-600">{plan.note}</span>}</p>
    {form === "" ? <div className="flex flex-wrap gap-2">
      {planned && plan?.call_due && plan.call_due <= today && <Button type="button" size="sm" disabled={busy} onClick={() => void save({ action: "confirmed" })}>
        {plan.expected_on! <= today ? "Called: they joined" : "Called: still joining"}</Button>}
      <Button type="button" size="sm" variant={planned || backedOut ? "outline" : "default"} disabled={busy} onClick={() => setForm("date")}>
        {backedOut ? "Joining after all" : planned ? "Change date" : "Add joining date"}</Button>
      {!backedOut && <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setForm("backed_out")}>Backed out</Button>}
    </div> : <form className="grid gap-2 sm:grid-cols-2" onSubmit={submit(form)}>
      {form === "date" ? <>
        <label className="grid gap-1">Joining date<Input type="date" name="expected_on" required min={today}
          defaultValue={plan?.expected_on && plan.expected_on >= today ? plan.expected_on : undefined} /></label>
        <label className="grid gap-1">Salary offered (optional)<Input name="salary" maxLength={80} placeholder="₹18,000 a month" defaultValue={plan?.salary ?? ""} /></label>
      </> : <label className="grid gap-1">Why did they back out?
        <select name="reason" required className={selectStyle} defaultValue="">
          <option value="">Choose a reason</option>
          {backOutReasons.map((reason) => <option key={reason}>{reason}</option>)}
        </select></label>}
      <label className="grid gap-1 sm:col-span-2">Note (optional)<Input name="note" maxLength={300} defaultValue={form === "date" ? plan?.note ?? "" : ""} /></label>
      <div className="flex gap-2"><Button type="submit" size="sm" disabled={busy}>{busy ? "Saving…" : "Save"}</Button>
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setForm("")}>Cancel</Button></div>
    </form>}
    {planned && !plan?.call_due && <p className="text-slate-600">All reminder calls are done. Management or a Team Leader confirms the joining.</p>}
    {error && <p role="alert" className="text-red-700">{error}</p>}
  </div>;
}

type Selected = {
  interview_id: string; candidate_id: string; candidate_name: string; candidate_code?: string; recruiter: string; company: string; role_title: string;
  expected_on?: string | null; salary?: string | null; reason?: string | null; note?: string | null; date_changes?: number | null;
  call_due?: string | null; stage: "no_date" | "due" | "upcoming" | "waiting" | "backed_out"; risks: string[];
  reminder?: string;
};
const stages = [
  ["due", "Call now", "A reminder call is due before their joining date."],
  ["no_date", "No joining date yet", "Ask when they will join."],
  ["upcoming", "Joining soon", "No call needed yet."],
  ["waiting", "Waiting for joining to be confirmed", "Management or a Team Leader confirms it on the candidate's page."],
  ["backed_out", "Backed out in the last 60 days", ""],
] as const;

export function SelectedCandidates({ request, recruiter }: { request: Request; recruiter: boolean }) {
  const [data, setData] = useState<{ rows: Selected[] }>();
  const [error, setError] = useState("");
  const [only, setOnly] = useState("");
  const load = useCallback(() => request<{ rows: Selected[] }>("phase2_selected", {})
    .then((value) => { setData(value); setError(""); }).catch((reason) => setError(errorText(reason))), [request]);
  useEffect(() => { void load(); }, [load]);
  const recruiters = [...new Set((data?.rows ?? []).map((row) => row.recruiter))].sort();
  const rows = (data?.rows ?? []).filter((row) => !only || row.recruiter === only);
  const risky = rows.filter((row) => row.risks.length).length;
  return <>
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Selected, not joined yet</h1>
        <p className="text-sm text-slate-600">Call 3 days before, the day before and on the joining day, so selected candidates don't drop out.</p>
      </div>
      <div className="flex flex-wrap gap-2">
        {!recruiter && recruiters.length > 1 && <select aria-label="Recruiter" className={selectStyle} value={only} onChange={(event) => setOnly(event.target.value)}>
          <option value="">All recruiters</option>{recruiters.map((name) => <option key={name}>{name}</option>)}</select>}
        <Button type="button" variant="outline" onClick={() => void load()}>Refresh</Button>
      </div>
    </div>
    {error && <p role="alert" className="mb-3 text-red-700">{error}</p>}
    {!data ? !error && <CrmLoader label="Loading selected candidates…" /> : !rows.length
      ? <p className="text-sm text-slate-600">No selected candidates waiting to join. They appear here once an interview outcome is saved as Selected.</p>
      : <div className="grid gap-4">
        {risky > 0 && <p className="rounded-lg bg-amber-50 p-3 text-sm font-medium text-amber-900 ring-1 ring-amber-200">{risky === 1 ? "1 candidate is" : `${risky} candidates are`} at risk of not joining.</p>}
        {stages.map(([stage, title, hint]) => {
          const listed = rows.filter((row) => row.stage === stage);
          return listed.length > 0 && <Card key={stage} className="p-5">
            <h2 className="flex items-center justify-between gap-2 text-lg font-bold">{title}<span className="tabular-nums">{listed.length}</span></h2>
            {hint && <p className="text-sm text-slate-600">{hint}</p>}
            <ul className="mt-2 divide-y">{listed.map((row) => <li key={row.interview_id} className="grid gap-2 py-3 text-sm lg:grid-cols-2">
              <div>
                <a className="font-semibold text-blue-700 hover:underline" href={"/crm/candidates/" + row.candidate_id}>{row.candidate_name}</a>
                {row.candidate_code && <span className="ml-1 text-xs text-slate-600">{row.candidate_code}</span>}
                <p className="text-slate-600">{[row.company, row.role_title, !recruiter && row.recruiter].filter(Boolean).join(" · ")}</p>
                {row.risks.map((risk) => <span key={risk} className="mr-1 mt-1 inline-block rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-900">{risk}</span>)}
                {row.reminder && <p className={"mt-1 text-xs " + (row.reminder === "yes" ? "font-medium text-emerald-800" : "text-amber-900")}>{reminderText[row.reminder] ?? reminderText.not_sent}</p>}
              </div>
              <JoiningPlan request={request} interviewId={row.interview_id} onSaved={() => void load()}
                plan={{ ...row, status: row.stage === "backed_out" ? "Backed out" : "Expected" }} />
            </li>)}</ul>
          </Card>;
        })}
      </div>}
  </>;
}

// Inside a booking form: after 2 missed interviews the box must be ticked before the form can be saved.
export function NoShowCheck({ count }: { count?: number }) {
  if (!count || count < 2) return null;
  return <label className="flex items-start gap-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-900 ring-1 ring-amber-200 sm:col-span-2">
    <input type="checkbox" required className="mt-1" />
    <span><b>Missed {count} interviews before.</b> I called and they confirmed they will attend this one.</span>
  </label>;
}

export function CandidateNoShowCheck({ request, id }: { request: Request; id: string }) {
  const [count, setCount] = useState(0);
  useEffect(() => {
    let active = true;
    // Booking still works if this can't be loaded.
    request<{ no_shows?: number }[]>("phase2_candidate_interviews", { id }).then((rows) => active && setCount(rows[0]?.no_shows ?? 0)).catch(() => {});
    return () => { active = false; };
  }, [request, id]);
  return <NoShowCheck count={count} />;
}
