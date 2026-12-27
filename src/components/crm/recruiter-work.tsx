import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { CrmLoader } from "@/components/crm/crm-loader";
import { contactBlockText } from "@/components/crm/calling";
import { RefusedMatches } from "@/components/crm/refusals";
import { NoShowCheck } from "@/components/crm/selected";
import type { crmRequest } from "@/lib/crm-api";

// Pending work, lead requests and matching candidates. The server decides whose leads each person sees.

type Request = typeof crmRequest;
const errorText = (reason: unknown) => (reason instanceof Error ? reason.message : "This operation failed.");
const time = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });
const showTime = (value: string) => time.format(new Date(value));

function useOperation<T>(request: Request, operation: string, input = "{}") {
  const [data, setData] = useState<T>();
  const [error, setError] = useState("");
  const load = useCallback(() => request<T>(operation, JSON.parse(input))
    .then((result) => { setData(result); setError(""); })
    .catch((reason) => setError(errorText(reason))), [request, operation, input]);
  useEffect(() => { void load(); }, [load]);
  return { data, error, setError, load };
}

const candidateLink = (row: { candidate_id: string; candidate_name: string; candidate_code?: string }) => <>
  <a className="font-semibold text-blue-700 hover:underline" href={"/crm/candidates/" + row.candidate_id}>{row.candidate_name}</a>
  {row.candidate_code && <span className="ml-1 text-xs text-slate-600">{row.candidate_code}</span>}
</>;

// ---------- Pending work (recruiter) ----------

type PendingRow = {
  candidate_id: string; candidate_code?: string; candidate_name: string; city?: string | null; last_call?: string | null;
  company?: string | null; role_title?: string | null; interview_at?: string | null; interview_id?: string | null; no_shows?: number;
};
type Pending = Record<"interested" | "callback" | "missed", { total: number; rows: PendingRow[] }>;
const pendingSections = [
  ["interested", "Interested, but no interview booked", "Call them and book an interview."],
  ["callback", "Asked for a callback, but no time set", "Call them, or set a callback time."],
  ["missed", "Missed the interview, and not booked again", "Call the same or next day, ask what happened and book a new time."],
] as const;

// A new time for a missed interview; the new time and address can then go to the candidate on WhatsApp.
function Rebook({ request, row }: { request: Request; row: PendingRow }) {
  const [state, setState] = useState<"closed" | "open" | "busy" | "booked">("closed");
  const [error, setError] = useState("");
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const interview_at = new FormData(event.currentTarget).get("interview_at");
    setState("busy");
    setError("");
    try {
      await request("phase2_interview_schedule", { id: row.candidate_id, interview_id: row.interview_id, company: row.company, role_title: row.role_title, interview_at });
      setState("booked");
    } catch (reason) {
      setError(errorText(reason));
      setState("open");
    }
  }
  if (!row.interview_id) return null;
  if (state === "booked") return <div className="flex w-full flex-wrap items-center gap-2"><span className="font-medium text-emerald-800">Booked again.</span>
    <SendDetails request={request} id={row.candidate_id} details={{ interview_id: row.interview_id }} label="Send new time on WhatsApp" /></div>;
  if (state === "closed") return <Button type="button" size="sm" variant="outline" onClick={() => setState("open")}>Book again</Button>;
  return <form className="grid w-full gap-2 rounded-lg bg-slate-50 p-3 sm:grid-cols-2" onSubmit={(event) => void save(event)}>
    <label className="grid gap-1">New date and time (IST)
      <Input type="datetime-local" name="interview_at" required min={new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 16)} /></label>
    <NoShowCheck count={row.no_shows} />
    <div className="flex items-end gap-2 sm:col-span-2"><Button type="submit" size="sm" disabled={state === "busy"}>{state === "busy" ? "Saving…" : "Save new time"}</Button>
      <Button type="button" size="sm" variant="outline" disabled={state === "busy"} onClick={() => setState("closed")}>Cancel</Button></div>
    {error && <p role="alert" className="text-red-700 sm:col-span-2">{error}</p>}
  </form>;
}

export function PendingWork({ request }: { request: Request }) {
  const { data, error, load } = useOperation<Pending>(request, "phase2_pending_work");
  return <>
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Pending work</h1>
        <p className="text-sm text-slate-600">Your leads that need a next step. Open one to call, set a callback or book an interview.</p>
      </div>
      <Button type="button" variant="outline" onClick={() => void load()}>Refresh</Button>
    </div>
    {error && <p role="alert" className="mb-3 text-red-700">{error}</p>}
    {!data ? !error && <CrmLoader label="Loading pending work…" /> : <div className="grid gap-4">
      {pendingSections.map(([key, title, hint]) => <Card key={key} className="p-5">
        <h2 className="flex items-center justify-between gap-2 text-lg font-bold">{title}<span className="tabular-nums">{data[key].total}</span></h2>
        {data[key].rows.length ? <>
          <p className="text-sm text-slate-600">{hint}</p>
          <ul className="mt-2 divide-y">{data[key].rows.map((row) => <li key={row.candidate_id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
            <span>{candidateLink(row)}{(row.no_shows ?? 0) >= 2 &&
              <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-900">Missed {row.no_shows} interviews</span>}</span>
            <span className="text-slate-600">{[
              row.city,
              key === "missed" && row.interview_at ? `${row.company} · ${showTime(row.interview_at)}` : "",
              row.last_call ? `Last call ${showTime(row.last_call)}` : "",
            ].filter(Boolean).join(" · ")}</span>
            {key === "missed" && <Rebook request={request} row={row} />}
          </li>)}</ul>
          {data[key].total > data[key].rows.length && <p className="mt-2 text-xs text-slate-600">Showing the latest {data[key].rows.length}.</p>}
        </> : <p className="mt-1 text-sm text-slate-600">Nothing pending here.</p>}
      </Card>)}
      <MyLeadRequests request={request} />
    </div>}
  </>;
}

// ---------- Lead requests ----------

type LeadRequest = {
  id: string; entered_name: string; reason: string; created_at: string; decision?: "approved" | "refused" | null;
  decided_at?: string | null; candidate_id?: string | null;
};
type ManagedRequest = LeadRequest & {
  candidate_id: string; candidate_name: string; candidate_code?: string; recruiter: string; contact_status: string;
  current_recruiter?: string | null; last_call?: string | null; blocked?: string | null;
};
const badge = (tone: string, text: string) => <span className={"rounded-full px-2 py-1 text-xs font-medium " + tone}>{text}</span>;
const decisionBadge = (decision: LeadRequest["decision"]) => decision === "approved" ? badge("bg-emerald-100 text-emerald-900", "Approved")
  : decision === "refused" ? badge("bg-slate-100 text-slate-800", "Refused") : badge("bg-amber-100 text-amber-900", "Waiting");

function MyLeadRequests({ request }: { request: Request }) {
  const { data, error } = useOperation<LeadRequest[]>(request, "phase2_lead_requests");
  if (error) return <p role="alert" className="text-sm text-red-700">{error}</p>;
  if (!data?.length) return null;
  return <Card className="p-5">
    <h2 className="text-lg font-bold">Leads you asked for</h2>
    <ul className="mt-2 divide-y">{data.map((row) => <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
      <span>{row.candidate_id
        ? <a className="font-semibold text-blue-700 hover:underline" href={"/crm/candidates/" + row.candidate_id}>{row.entered_name}</a>
        : <b>{row.entered_name}</b>} <span className="text-slate-600">· {showTime(row.created_at)}</span></span>
      {decisionBadge(row.decision)}
    </li>)}</ul>
  </Card>;
}

// Shown on Add Candidate when the number or email is already in the CRM. `contact` is what the recruiter typed.
export function RequestLead({ request, contact }: { request: Request; contact: Record<string, unknown> }) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState("");
  const [sent, setSent] = useState(false);
  async function send() {
    if (busy) return;
    setBusy(true);
    setResult("");
    try {
      const { state } = await request<{ state: string }>("phase2_lead_request", { ...contact, reason });
      setSent(state === "sent");
      setResult({
        sent: "Request sent to Management. You can see the answer in Pending work.",
        yours: "This candidate is already in your leads.",
        limit: "You have sent 20 requests in the last 24 hours. Try again later.",
        not_found: "This contact is no longer in the CRM. Save the candidate again.",
        do_not_call: "This person asked not to be called.",
      }[state] ?? "The request could not be sent.");
    } catch (error) {
      setResult(errorText(error));
    } finally {
      setBusy(false);
    }
  }
  return <div className="mt-4 rounded-lg bg-slate-50 p-4">
    {!sent && <>
      <label className="grid gap-1 text-sm font-medium">
        Why do you need this lead?
        <textarea className="min-h-20 rounded-md border border-slate-300 bg-white p-2 text-sm font-normal" maxLength={300} value={reason}
          placeholder="For example: the candidate called me back" onChange={(event) => setReason(event.target.value)} />
      </label>
      <Button type="button" className="mt-3" disabled={busy || reason.trim().length < 5} onClick={() => void send()}>Request this lead</Button>
    </>}
    {result && <p role="status" className={sent ? "text-sm" : "mt-2 text-sm"}>{result}</p>}
  </div>;
}

const blockedText: Record<string, string> = {
  inactive: "This lead was rejected or archived. Reopen it first.",
  restricted: "This lead is on hold or restricted.",
  in_call: "The current recruiter is calling this lead now. Try again in a few minutes.",
  not_allowed: "This lead can't be given to that recruiter. Check their account and hiring group.",
};

export function LeadRequests({ request }: { request: Request }) {
  const { data, error, setError, load } = useOperation<{ open: number; rows: ManagedRequest[] }>(request, "phase2_lead_requests");
  const [busy, setBusy] = useState("");
  async function decide(row: ManagedRequest, decision: "approved" | "refused") {
    if (busy) return;
    setBusy(row.id);
    try {
      const { state } = await request<{ state: string }>("phase2_lead_request_decide", { id: row.id, decision });
      await load();
      if (blockedText[state]) setError(`${row.candidate_name}: ${blockedText[state]}`);
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy("");
    }
  }
  return <>
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Lead requests{data ? ` (${data.open})` : ""}</h1>
        <p className="text-sm text-slate-600">Recruiters asking for a lead that is already in the CRM. Approving moves the lead to them.</p>
      </div>
      <Button type="button" variant="outline" onClick={() => void load()}>Refresh</Button>
    </div>
    {error && <p role="alert" className="mb-3 text-red-700">{error}</p>}
    {!data ? !error && <CrmLoader label="Loading lead requests…" /> : !data.rows.length ? <p className="text-sm">No lead requests yet.</p> :
      <div className="grid gap-3">{data.rows.map((row) => <Card key={row.id} className="flex flex-wrap items-start justify-between gap-3 p-4 text-sm">
        <div className="min-w-0 flex-1">
          <p>{candidateLink(row)}</p>
          <p className="mt-1"><b>{row.recruiter}</b> asked on {showTime(row.created_at)}: <span className="whitespace-pre-wrap break-words">{row.reason}</span></p>
          {row.entered_name.toLowerCase() !== row.candidate_name.trim().toLowerCase() && <p className="mt-1 text-amber-800">
            The recruiter typed a different name: {row.entered_name}</p>}
          <p className="mt-1 text-slate-600">{[row.current_recruiter ? `Now with ${row.current_recruiter}` : "Unassigned", row.contact_status,
            row.last_call ? `Last call ${showTime(row.last_call)}` : "No calls recorded"].join(" · ")}</p>
          {!row.decision && row.blocked && <p className="mt-1 text-amber-800">{blockedText[row.blocked]}</p>}
        </div>
        {row.decision ? decisionBadge(row.decision) : <div className="flex gap-2">
          <Button type="button" size="sm" disabled={Boolean(busy)} onClick={() => void decide(row, "approved")}>Approve</Button>
          <Button type="button" size="sm" variant="outline" disabled={Boolean(busy)} onClick={() => void decide(row, "refused")}>Refuse</Button>
        </div>}
      </Card>)}</div>}
  </>;
}

// Management dashboard: a line that appears only while requests are waiting.
export function LeadRequestsNotice({ request }: { request: Request }) {
  const { data } = useOperation<{ open: number }>(request, "phase2_lead_requests");
  if (!data?.open) return null;
  return <Card className="mb-5 flex flex-wrap items-center justify-between gap-3 bg-amber-50 p-4 text-sm">
    <span><b>{data.open}</b> lead {data.open === 1 ? "request is" : "requests are"} waiting for your decision.</span>
    <Button asChild size="sm" variant="outline"><a href="/crm/lead-requests">Open lead requests</a></Button>
  </Card>;
}

// ---------- This week (recruiter dashboard) ----------

type Week = { connected: number; interviews: number; joined: number };
type Weekly = { to: string; this_week: Week; last_week_so_far: Week; last_week: Week };
const weekday = new Intl.DateTimeFormat("en-IN", { weekday: "long", timeZone: "Asia/Kolkata" });

export function WeeklyProgress({ request }: { request: Request }) {
  const { data, error } = useOperation<Weekly>(request, "phase2_weekly_progress");
  const day = data && weekday.format(new Date(data.to + "T12:00:00+05:30"));
  return <Card className="mb-5 p-5">
    <h2 className="text-lg font-bold">This week</h2>
    <p className="text-sm text-slate-600">{day ? `Monday to ${day}, compared with the same days last week. Only you and your managers see your numbers.` : "Your progress since Monday."}</p>
    {error ? <p role="alert" className="mt-2 text-sm text-red-700">{error}</p> : !data ? <CrmLoader label="Loading your week…" /> :
      <div className="mt-3 grid gap-3 sm:grid-cols-3">{([["connected", "Connected calls"], ["interviews", "Interviews booked"], ["joined", "Joined"]] as const).map(([key, label]) => {
        const now = data.this_week[key], change = now - data.last_week_so_far[key];
        return <div key={key} className="rounded-lg bg-slate-50 p-4">
          <p className="text-sm text-slate-600">{label}</p>
          <p className="text-3xl font-bold tabular-nums">{now}</p>
          <p className={"text-sm font-medium " + (change > 0 ? "text-emerald-700" : change < 0 ? "text-amber-800" : "text-slate-600")}>
            {change > 0 ? `${change} more than last week` : change < 0 ? `${-change} fewer than last week` : "Same as last week"}</p>
          <p className="text-xs text-slate-600">Last week in total: {data.last_week[key]}</p>
        </div>;
      })}</div>}
  </Card>;
}

// ---------- Matching candidates for an opening (recruiter) ----------

type Match = {
  candidate_id: string; candidate_code?: string; candidate_name: string; contact_status: string; city?: string | null;
  place: "any" | "same" | "nearby" | "unknown"; role_fits: boolean; salary_fits?: boolean | null; expected_salary?: string | null; experience?: string | null;
};

// Puts job or interview details in a WhatsApp draft on the recruiter's phone; they press Send there themselves.
export function SendDetails({ request, id, details, label }: {
  request: Request; id: string; details: { requirement_id: string } | { interview_id: string }; label: string;
}) {
  const [state, setState] = useState<"idle" | "busy" | "sent">("idle");
  const [error, setError] = useState("");
  async function send() {
    setState("busy");
    setError("");
    try {
      const reply = await request<{ state?: string; reason?: string }>("phase3_android_queue_message", { id, channel: "whatsapp", ...details });
      if (reply.state === "queued") { setState("sent"); return; }
      setError(reply.state === "offline" ? "Open CareerSync Dialer on your paired phone first."
        : reply.state === "test_number_required" ? contactBlockText(reply.reason) : "The phone could not receive this message.");
    } catch {
      setError("This lead can't be messaged right now. It may have a callback booked, a call in the last 30 minutes, or no calls left today.");
    }
    setState("idle");
  }
  return <>
    <Button type="button" size="sm" variant="outline" disabled={state !== "idle"} onClick={() => void send()}>
      {state === "sent" ? "Open WhatsApp on your phone" : state === "busy" ? "Sending to phone…" : label}</Button>
    {error && <span role="alert" className="w-full text-xs text-red-700">{error}</span>}
  </>;
}

export function OpeningMatches({ request, id }: { request: Request; id: string }) {
  const { data, error } = useOperation<{ total: number; no_city: number; rows: Match[] }>(request, "phase2_requirement_matches", JSON.stringify({ id }));
  if (error) return <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>;
  if (!data) return <CrmLoader label="Finding your matching leads…" />;
  const good = "bg-emerald-100 text-emerald-900", plain = "bg-slate-100 text-slate-800", warn = "bg-amber-100 text-amber-900";
  const tags = (row: Match): [string, string][] => [
    ...(row.place === "same" ? [[good, "Same city"]] : row.place === "nearby" ? [[plain, "Nearby city"]] : row.place === "unknown" ? [[warn, "City not saved"]] : []) as [string, string][],
    ...(row.role_fits ? [[good, "Role fits"]] : []) as [string, string][],
    ...(row.salary_fits === true ? [[good, "Salary fits"]] : row.salary_fits === false ? [[warn, "Expects more salary"]] : []) as [string, string][],
  ];
  const note = data.no_city > 0 && <p className="mt-2 text-xs text-slate-600">
    {data.no_city} more of your leads have no city saved, so they can't be matched. Ask for the city on your next call.</p>;
  return <div className="mt-3 border-t pt-3">
    <p className="text-sm font-semibold">{data.total ? `${data.total} of your leads match` : "None of your leads match this opening yet."}</p>
    {data.rows.length > 0 && <ul className="mt-1 divide-y">{data.rows.map((row) => <li key={row.candidate_id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
      <span>{candidateLink(row)} <span className="text-slate-600">· {[row.city, row.contact_status, row.experience && `Experience ${row.experience}`,
        row.expected_salary && `Expects ${row.expected_salary}`].filter(Boolean).join(" · ") as ReactNode}</span></span>
      <span className="flex flex-wrap items-center gap-1">{tags(row).map(([tone, text]) => <span key={text} className={"rounded-full px-2 py-0.5 text-xs font-medium " + tone}>{text}</span>)}
        <SendDetails request={request} id={row.candidate_id} details={{ requirement_id: id }} label="Send job on WhatsApp" /></span>
    </li>)}</ul>}
    {data.total > data.rows.length && <p className="mt-2 text-xs text-slate-600">Showing the best {data.rows.length}.</p>}
    {note}
    <RefusedMatches request={request} id={id} />
  </div>;
}
