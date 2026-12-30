import { RefusalFields } from "@/components/crm/refusals";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { crmRequest } from "@/lib/crm-api";
import { CrmLoader } from "@/components/crm/crm-loader";
import { candidateMessageTemplates } from "@/lib/crm-message-templates";
import { callbackBookingWindow, callbackIndiaDateTime, callbackTimes, callbackTimeZone } from "@/lib/crm-callback";

type Request = typeof crmRequest;
type StaffRole = "management" | "leader" | "recruiter";
const selectStyle = "min-h-9 rounded-md border border-slate-300 bg-white px-2 text-sm";
const outcomes = ["Answered", "Not Answered", "Busy", "Callback Requested", "Interested", "Not Interested", "Not Looking for Job", "Wrong Number", "Do Not Call"];
const time = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: callbackTimeZone });
const errorText = (error: unknown) => error instanceof Error ? error.message : "Please try again.";

// Why the server refused a call or message request ("test_number_required" plus a reason).
export function contactBlockText(reason?: string) {
  switch (reason) {
    case "no_phone": return "This lead has no mobile number, so it can't be called or messaged.";
    case "invalid_phone": return "This lead's mobile number isn't a valid 10-digit Indian number. It needs to be corrected before calling or messaging.";
    case "multiple_phones": return "This lead has more than one mobile number. Open the lead and choose 'Use for calls' on the right one.";
    case "live_off": return "Live calling and messaging are switched off on staging. Only approved test numbers can be used right now.";
    case "channel_not_allowed": return "This lead can't be contacted this way.";
    default: return "This lead can't be called or messaged from the CRM right now.";
  }
}

const testChannels = [["call", "Calls"], ["sms", "SMS"], ["whatsapp", "WhatsApp"]] as const;
type TestChannel = (typeof testChannels)[number][0];
type TestApproval = { state: string; last_four?: string; phone_version?: string; channels?: TestChannel[] };
const approvalErrors: Record<string, string> = {
  candidate_not_found: "Enter a unique Candidate ID.",
  test_candidate_required: "Select an active test candidate created manually in staging.",
  one_test_number_required: "The candidate must have exactly one valid test mobile number.",
  number_changed: "The candidate’s number changed. Look up the candidate again.",
};

export function StagingTestNumberApproval({ request }: { request: Request }) {
  const [candidateId, setCandidateId] = useState("");
  const [approval, setApproval] = useState<TestApproval>();
  const [channels, setChannels] = useState<TestChannel[]>([]);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>, save: boolean) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setFeedback("");
    setError("");
    try {
      const result = await request<TestApproval>(save ? "phase3_test_approval_save" : "phase3_test_approval_lookup",
        { candidate_id: candidateId.trim(), last_four: approval?.last_four,
          phone_version: approval?.phone_version, channels, consent_confirmed: confirmed });
      if (result.state !== "ready") {
        setApproval(undefined);
        setError(approvalErrors[result.state] ?? "Unable to check this candidate.");
        return;
      }
      setApproval(result);
      setChannels(result.channels ?? []);
      setConfirmed(false);
      if (save) setFeedback(result.channels?.length ? "Test number approval saved." : "Test number approval revoked.");
    } catch (reason) { setError(errorText(reason)); }
    finally { setBusy(false); }
  }

  return <Card className="mb-4 p-5">
    <h2 className="text-lg font-bold">Staging test number approval</h2>
    <form className="mt-3 flex flex-wrap items-end gap-2" onSubmit={(event) => void submit(event, false)}>
      <label className="grid gap-1 text-sm">Candidate ID
        <Input value={candidateId} required maxLength={80} disabled={busy} onChange={(event) => {
          setCandidateId(event.target.value);
          setApproval(undefined);
          setChannels([]);
          setConfirmed(false);
          setError("");
          setFeedback("");
        }} />
      </label>
      <Button type="submit" variant="outline" disabled={busy}>Look up candidate</Button>
    </form>
    {approval && <form className="mt-3 grid gap-3" onSubmit={(event) => void submit(event, true)}>
      <fieldset disabled={busy}>
        <legend className="text-sm font-medium">Approve test channels for the number ending in {approval.last_four}</legend>
        <div className="mt-2 flex flex-wrap gap-4">
          {testChannels.map(([value, label]) => <label key={value} className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={channels.includes(value)} onChange={(event) => {
              setChannels(event.target.checked ? [...channels, value] : channels.filter((item) => item !== value));
              setConfirmed(false);
            }} />{label}
          </label>)}
        </div>
      </fieldset>
      {channels.length > 0 && <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={confirmed} disabled={busy} onChange={(event) => setConfirmed(event.target.checked)} />
        The number’s owner agreed to testing on the selected channels.
      </label>}
      <Button className="w-fit" type="submit" disabled={busy || (channels.length > 0 ? !confirmed : !approval.channels?.length)}>
        {channels.length ? "Save approval" : "Revoke approval"}
      </Button>
    </form>}
    {error && <p className="mt-2 text-sm text-red-700" role="alert">{error}</p>}
    {feedback && <p className="mt-2 text-sm" role="status">{feedback}</p>}
  </Card>;
}

function useCallingData<T>(request: Request, operation: string, input: string) {
  const [version, setVersion] = useState(0);
  const [state, setState] = useState<{ data?: T; pending: boolean; error?: string }>({ pending: true });
  useEffect(() => {
    let active = true;
    setState((previous) => ({ ...previous, pending: true, error: undefined }));
    void request<T>(operation, JSON.parse(input)).then(
      (data) => { if (active) setState({ data, pending: false }); },
      (error) => { if (active) setState({ error: errorText(error), pending: false }); },
    );
    return () => { active = false; };
  }, [request, operation, input, version]);
  return { ...state, reload: () => setVersion((value) => value + 1) };
}

function StagingDialer({ request, id, claim, disabled }: { request: Request; id: string; claim: string; disabled: boolean }) {
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState<{ paired: boolean; online: boolean; push_registered?: boolean; state?: string; call_status?: string; active_since?: string }>();
  const [clock, setClock] = useState(Date.now);
  const states: Record<string, string> = {
    queued: "Sent · waiting for phone receipt",
    received: "Received by phone · waiting for recruiter confirmation",
    dialing: "Dialing",
    on_call: "On call",
    held: "On hold",
    ended: "Call ended",
    telemetry_stale: "Phone call updates interrupted · last status may be out of date",
    redeemed: "Phone accepted the request. Check the Pixel to see whether the phone app opened.",
    dialer_opened: "Phone accepted the SIM call handoff.",
    launch_failed: "Phone could not open the SIM dialer.",
    rejected: "Recruiter rejected the request on the phone. Release the lead if you need to start a new request.",
    expired: "Request expired. If no call was placed, release the lead and start a new call.",
    offline: "Paired phone is offline.",
    already_requested: "Check the request status above. To retry after an expiry or failed launch, first confirm no call was placed.",
    handoff_unresolved: "An earlier request for this lead is still unresolved. Check the phone and record the outcome before dialing again.",
    test_number_required: "No eligible mobile number was found for this call.",
  };
  useEffect(() => {
    let active = true;
    const refresh = () => void request<typeof status>("phase3_android_status", { claim_id: claim })
      .then((data) => { if (active) setStatus(data); }, () => { if (active) setStatus(undefined); });
    refresh();
    // Poll only while the CRM tab is on screen, and catch up as soon as it is shown again.
    const visible = () => document.visibilityState === "visible";
    const timer = window.setInterval(() => { if (visible()) refresh(); }, 2500);
    const tick = window.setInterval(() => setClock(Date.now()), 1000);
    const onShow = () => { if (visible()) refresh(); };
    document.addEventListener("visibilitychange", onShow);
    return () => { active = false; window.clearInterval(timer); window.clearInterval(tick); document.removeEventListener("visibilitychange", onShow); };
  }, [request, claim]);

  async function send() {
    setPending(true);
    setMessage("");
    try {
      const result = await request<{ state?: string; notification?: string; reason?: string }>("phase3_android_queue", { id, claim_id: claim });
      if (result.notification === "unavailable") setMessage("Notification unavailable. Open CareerSync Dialer on the phone to check for the request.");
      else if (result?.state === "test_number_required") setMessage(contactBlockText(result.reason));
      else if (result?.state) setMessage(states[result.state]);
    } catch (error) {
      setMessage(errorText(error));
    } finally {
      setPending(false);
    }
  }

  const stage = status?.call_status ?? status?.state;
  const start = status?.active_since ? Date.parse(status.active_since) : NaN;
  const seconds = stage === "on_call" && Number.isFinite(start) ? Math.max(0, Math.floor((clock - start) / 1000)) : null;
  const resend = status?.state === "queued";
  return (
    <div className="mb-3 grid gap-2">
      <p role="status" className="text-sm text-slate-600">
        {status ? (status.paired ? (status.online ? "Phone online" : status.push_registered ? "Phone idle · notifications enabled" : "Phone offline") : "Phone unpaired") : "Checking phone connection…"}
        {stage && " · " + (states[stage] ?? "")}
        {seconds !== null && ` · ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" disabled={disabled || pending || (Boolean(status?.state) && !resend) || !(status?.online || status?.push_registered)}
          onClick={() => void send()}>{resend ? "Resend notification" : "Send to phone"}</Button>
        {!status?.paired && <a href="/crm/calling" className="self-center text-sm underline">Manage dialer pairing</a>}
      </div>
      {message && <p role="status" className="text-sm text-slate-600">{message}</p>}
    </div>
  );
}
export function ManualCall({ request, id, onSaved, children }: { request: Request; id: string; onSaved: () => void; children?: ReactNode }) {
  const status = useCallingData<{
    claim_id: string | null;
    can_start: boolean;
    future_callback?: boolean;
    attempts_used?: number;
    attempt_limit?: number;
    limit_scope?: "day" | "total";
  }>(
    request, "phase2_call_status", JSON.stringify({ id }),
  );
  const [open, setOpen] = useState(false);
  const [claim, setClaim] = useState<string>();
  const [outcome, setOutcome] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");
  const { day, lastDay } = callbackBookingWindow(new Date());
  const attemptsUsed = status.data?.attempts_used;
  const attemptLimit = status.data?.attempt_limit;
  const limitReached = attemptsUsed !== undefined && attemptLimit !== undefined && attemptsUsed >= attemptLimit;
  const canContact = !busy && !status.pending && !limitReached &&
    Boolean(status.data?.can_start || status.data?.claim_id);
  const hasFutureCallback = status.data?.future_callback === true;
  const canMessage = canContact && !hasFutureCallback;
  const [templateId, setTemplateId] = useState("");
  const template = candidateMessageTemplates.find((item) => item.id === templateId);

  async function sendMessage(channel: "sms" | "whatsapp") {
    setBusy(true);
    setError("");
    setFeedback("");
    try {
      const response = await request<{ state?: string; notification?: string; reason?: string }>(
        "phase3_android_queue_message", { id, channel, template_id: templateId || undefined },
      );
      if (response.state === "queued") {
        setFeedback(response.notification === "unavailable"
          ? "Draft request queued. Open CareerSync Dialer on the phone."
          : "Draft request sent to CareerSync Dialer.");
      } else if (response.state === "offline") setError("Connect the recruiter’s paired phone to CareerSync Dialer.");
      else if (response.state === "test_number_required") setError(contactBlockText(response.reason));
      else setError("The phone could not receive this draft request.");
      status.reload();
    } catch (reason) { setError(errorText(reason)); }
    finally { setBusy(false); }
  }

  async function start() {
    setBusy(true);
    setError("");
    setFeedback("");
    try {
      const result = await request<{ claim_id: string }>("phase2_call_start", { id });
      setClaim(result.claim_id);
      setOutcome("");
      setOpen(true);
      try {
        const queued = await request<{ state?: string; reason?: string }>("phase3_android_queue", { id, claim_id: result.claim_id });
        if (queued?.state === "test_number_required") setError(contactBlockText(queued.reason));
      } catch {
        setError("The lead is reserved. Check the paired phone before sending a test call.");
      }
    } catch {
      setError("This lead is unavailable for calling. Check its restrictions, callback, or active claim.");
      status.reload();
    } finally { setBusy(false); }
  }
  async function finish(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!claim || busy) return;
    setBusy(true);
    setError("");
    try {
      await request("phase2_call_finish", { ...Object.fromEntries(new FormData(event.currentTarget)), id, claim_id: claim });
      setOpen(false);
      setClaim(undefined);
      setFeedback("Call outcome saved.");
      status.reload();
      onSaved();
    } catch (reason) { setError(errorText(reason)); }
    finally { setBusy(false); }
  }
  async function release() {
    if (!claim || busy) return;
    setBusy(true);
    setError("");
    try {
      await request("phase2_call_release", { id, claim_id: claim });
      setOpen(false);
      setClaim(undefined);
      status.reload();
    } catch (reason) { setError(errorText(reason)); }
    finally { setBusy(false); }
  }
  return (
    <div>
      <Popover open={open} onOpenChange={(next) => { if (!busy && !next) setOpen(false); }}>
        <PopoverTrigger asChild>
          <Button type="button" variant="outline" disabled={!canContact}
            onClick={(event) => { event.preventDefault(); if (!open) void start(); }}>
            {limitReached ? (status.data?.limit_scope === "day" ? "Today's call limit reached" : "Call limit reached") : busy && !open ? "Reserving…" : status.data?.claim_id ? "Resume call" : hasFutureCallback ? "Call now" : "Call"}
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-[min(22rem,calc(100vw-2rem))]">
          <h2 className="font-semibold">Call and record outcome</h2>
          <p className="my-2 text-sm text-slate-600">This lead is reserved for ten minutes. Send an approved test call to your paired CareerSync Dialer.</p>
          {open && claim && <StagingDialer key={claim} request={request} id={id} claim={claim} disabled={busy} />}
          <form className="grid gap-3" onSubmit={(event) => void finish(event)}>
            <label className="grid gap-1 text-sm">Disposition
              <select name="outcome" required className={selectStyle} value={outcome} onChange={(event) => setOutcome(event.target.value)}>
                <option value="">Choose an outcome</option>
                {outcomes.map((item) => <option key={item}>{item}</option>)}
              </select>
            </label>
            {outcome === "Callback Requested" && (
              <div className="grid gap-2 sm:grid-cols-2">
                <label className="grid gap-1 text-sm">Callback date
                  <Input name="date" type="date" min={day} max={lastDay} required />
                </label>
                <label className="grid gap-1 text-sm">Callback time (IST)
                  <select name="time" className={selectStyle} required defaultValue="">
                    <option value="">Choose time</option>
                    {callbackTimes.map((slot) => <option value={slot.value} key={slot.value}>{slot.label}</option>)}
                  </select>
                </label>
              </div>
            )}
            {outcome === "Not Interested" && <RefusalFields request={request} />}
            <label className="grid gap-1 text-sm">Call notes
              <textarea name="notes" maxLength={1000} rows={3} className="rounded-md border px-2 py-1" />
            </label>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={busy || !outcome}>Save call outcome</Button>
              <Button type="button" variant="outline" disabled={busy} onClick={() => void release()}>Release lead</Button>
            </div>
          </form>
          {error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
        </PopoverContent>
      </Popover>
      <Button type="button" variant="outline" className="ml-2" disabled={!canMessage}
        onClick={() => void sendMessage("sms")}>SMS</Button>
      <Button type="button" variant="outline" className="ml-2" disabled={!canMessage}
        title="Open a draft in WhatsApp on your phone" onClick={() => void sendMessage("whatsapp")}>WhatsApp</Button>
      {children}
      <label className="mt-2 grid gap-1 text-sm">
        Message template
        <select className={selectStyle} value={templateId} disabled={busy}
          onChange={(event) => setTemplateId(event.target.value)}>
          <option value="">Blank draft</option>
          {candidateMessageTemplates.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select>
      </label>
      {template && <p className="mt-1 max-w-sm text-sm text-slate-600">{template.text}</p>}
      {attemptsUsed !== undefined && attemptLimit !== undefined && (
        <p className="mt-1 text-sm text-slate-600" role="status">
          {attemptsUsed} of {attemptLimit} {status.data?.limit_scope === "day" ? "calls recorded today" : "call attempts recorded"}
        </p>
      )}
      {!open && error && <p role="alert" className="mt-1 text-sm text-red-700">{error}</p>}
      {feedback && <p role="status" className="mt-1 text-sm">{feedback}</p>}
    </div>
  );
}

type Interaction = { id: string; recruiter: string; outcome: string; notes: string | null; created_at: string;
  has_recording?: boolean };

function CallRecording({ request, id, call }: { request: Request; id: string; call: Interaction }) {
  const [url, setUrl] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function play() {
    setPending(true);
    setError("");
    try {
      const recording = await request<{ url: string }>("phase2_recording_play", { id, call_id: call.id });
      setUrl(recording.url);
    } catch (reason) { setError(errorText(reason)); }
    finally { setPending(false); }
  }

  if (!call.has_recording) return null;
  return <div className="mt-2 space-y-2">
      <Button size="sm" variant="outline" type="button" disabled={pending} onClick={() => void play()}>Play recording</Button>
      {url && <audio key={url} src={url} controls autoPlay controlsList="nodownload" className="w-full max-w-md"
        aria-label="Call recording" onError={() => setError("Playback expired or failed. Select Play recording again.")} />}
    {error && <p className="text-red-700" role="alert">{error}</p>}
  </div>;
}
type ResumeStatus = { status: string; requested_at: string | null; next_action: string | null };
type DeviceLog = {
  calls: {
    id: string; recruiter: string; state: string; event_at: string;
    sim_dialed_at: string | null; sim_disconnected_at: string | null; elapsed_seconds: number | null;
    timing_state?: string | null; talk_seconds?: number | null;
  }[];
  assignments: {
    id: string; role: string; assignee: string; assigned_by: string;
    started_at: string; ended_at: string | null;
    hiring_group?: string | null;
  }[];
};
const logTime = (value: string | null) => value ? `${time.format(new Date(value))} IST` : "Unavailable";
const dialStates: Record<string, string> = {
  queued: "Waiting for phone", redeemed: "Accepted", dialer_opened: "Phone handoff accepted",
  launch_failed: "Phone could not dial", rejected: "Rejected", expired: "Expired",
};

export function CandidateDeviceLog({ request, id, revision, mode = "all" }: {
  request: Request; id: string; revision: number; mode?: "all" | "calls" | "assignments";
}) {
  const log = useCallingData<DeviceLog>(request, "phase2_device_log", JSON.stringify({ id, revision }));
  if (log.pending) return <p className="mt-2 text-sm">Loading call and assignment log…</p>;
  if (log.error) return <p className="mt-2 text-sm" role="alert">{log.error}</p>;
  if (!log.data) return null;
  return <div className="mt-3 grid gap-4 text-sm">
    <Button variant="outline" size="sm" className="w-fit" onClick={log.reload}>Refresh log</Button>
    {mode !== "assignments" && <section>
      <h3 className="font-semibold">SIM call requests</h3>
      {log.data.calls.length ? <ol className="mt-3 space-y-3 border-l-2 border-slate-200 pl-4">
        {log.data.calls.map((call) => <li className="relative rounded-xl border bg-white p-4 before:absolute before:-left-[22px] before:top-5 before:size-2.5 before:rounded-full before:bg-blue-600" key={call.id}>
          <p className="text-xs text-slate-600">{logTime(call.event_at)} · {call.recruiter}</p>
          <p className="mb-3 mt-1 font-semibold">{dialStates[call.state] ?? call.state}</p>
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div><dt className="text-xs text-slate-600">Dialed</dt><dd>{logTime(call.sim_dialed_at)}</dd></div>
            <div><dt className="text-xs text-slate-600">Disconnected</dt><dd>{logTime(call.sim_disconnected_at)}</dd></div>
            <div><dt className="text-xs text-slate-600">Talk time</dt><dd>{call.talk_seconds != null
            ? `${Math.floor(call.talk_seconds / 60)}m ${call.talk_seconds % 60}s`
            : call.timing_state && !call.sim_disconnected_at ? "Awaiting final phone timing" : "Unavailable"}</dd></div>
            <div><dt className="text-xs text-slate-600">Dial-to-disconnect</dt><dd>{call.elapsed_seconds == null ? "Unavailable" :
            `${Math.floor(call.elapsed_seconds / 60)}m ${call.elapsed_seconds % 60}s`}</dd></div>
          </dl>
        </li>)}
      </ol> : <p>No SIM call requests recorded.</p>}
    </section>}
    {mode !== "calls" && <section>
      <h3 className="font-semibold">Assignment history</h3>
      {log.data.assignments.length ? <ol className="mt-3 space-y-3 border-l-2 border-slate-200 pl-4">
        {log.data.assignments.map((assignment) => <li className="relative rounded-xl border bg-white p-4 before:absolute before:-left-[22px] before:top-5 before:size-2.5 before:rounded-full before:bg-indigo-600" key={assignment.id}>
          <p className="mb-3 text-xs text-slate-600">{logTime(assignment.started_at)} · {assignment.ended_at ? "Ended" : "Active"}</p>
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <div><dt className="text-xs text-slate-600">Assigned to</dt><dd className="font-semibold">{assignment.assignee}</dd><dd>{assignment.role}</dd></div>
            <div><dt className="text-xs text-slate-600">Hiring group</dt><dd>{assignment.hiring_group ?? "Unavailable"}</dd></div>
            <div><dt className="text-xs text-slate-600">Assigned by</dt><dd>{assignment.assigned_by}</dd></div>
          </dl>
          {assignment.ended_at && <p className="mt-2 text-xs text-slate-600">Ended {logTime(assignment.ended_at)}</p>}
        </li>)}
      </ol> : <p>No assignments recorded.</p>}
    </section>}
  </div>;
}

export function CandidateOutcomeHistory({ request, id, revision }: { request: Request; id: string; revision: number }) {
  const [cursor, setCursor] = useState<{ before: string; before_id: string }[]>([]);
  const history = useCallingData<Interaction[]>(request, "phase2_history", JSON.stringify({ id, revision, ...cursor.at(-1) }));
  return <>
    {history.pending ? <p>Loading calls…</p> : history.error ? <p role="alert">{history.error}</p> :
      history.data?.length ? <ul className="mt-2 divide-y">
        {history.data.map((item) => <li className="py-2 text-sm" key={item.id}>
          <strong>{item.outcome}</strong>
          <p>{item.recruiter} · <time dateTime={item.created_at}>{time.format(new Date(item.created_at))} IST</time></p>
          {item.notes && <p className="whitespace-pre-wrap">{item.notes}</p>}
          <CallRecording request={request} id={id} call={item} />
        </li>)}
      </ul> : <p className="text-sm">No call outcomes recorded.</p>}
    {(cursor.length > 0 || history.data?.length === 25) && <div className="mt-2 flex gap-2">
      <Button size="sm" variant="outline" disabled={!cursor.length || history.pending} onClick={() => setCursor(cursor.slice(0, -1))}>Newer calls</Button>
      <Button size="sm" variant="outline" disabled={history.data?.length !== 25 || history.pending} onClick={() => {
        const last = history.data?.at(-1);
        if (last) setCursor([...cursor, { before: last.created_at, before_id: last.id }]);
      }}>Older calls</Button>
    </div>}
  </>;
}

export function CandidateCallLog({ request, id, revision, includeOutcomes = true }: {
  request: Request; id: string; revision: number; includeOutcomes?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return <details className="my-2" onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary className="cursor-pointer text-sm font-medium">Call and assignment log</summary>
    {open && <>
      {includeOutcomes && <section className="mt-3">
        <h3 className="text-sm font-semibold">Call history</h3>
        <CandidateOutcomeHistory key={id} request={request} id={id} revision={revision} />
      </section>}
      <CandidateDeviceLog request={request} id={id} revision={revision} />
    </>}
  </details>;
}

export function CallingCandidateDetails({ request, id, role, revision, onRecycle, includeCallHistory = true }: {
  request: Request; id: string; role: StaffRole; revision: number; onRecycle: () => void; includeCallHistory?: boolean;
}) {
  const resume = useCallingData<ResumeStatus>(request, "phase2_resume_status", JSON.stringify({ id, revision }));
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [error, setError] = useState("");

  async function update(operation: string, input = {}) {
    setBusy(true);
    setError("");
    setFeedback("");
    try {
      await request(operation, { id, ...input });
      if (operation === "phase2_recycle") { setFeedback("Lead returned to allocations."); onRecycle(); }
      else { setFeedback("Resume collection updated."); resume.reload(); }
    } catch (reason) {
      setError(operation === "phase2_recycle" ? "This lead cannot be recycled while it has a protected follow-up, active call, or calling restriction." : errorText(reason));
    } finally { setBusy(false); }
  }
  return (
    <div className={includeCallHistory ? "grid gap-4 xl:grid-cols-2" : undefined}>
      {includeCallHistory && <Card className="p-5">
        <h2 className="text-lg font-bold">Call history</h2>
        <CandidateCallLog request={request} id={id} revision={revision} includeOutcomes={false} />
        <CandidateOutcomeHistory key={id} request={request} id={id} revision={revision} />
      </Card>}
      <Card className="p-5">
        <h2 className="text-lg font-bold">Resume collection</h2>
        {resume.pending ? <p>Loading collection status…</p> : resume.error ? <p role="alert">{resume.error}</p> : resume.data && (
          <>
            <p className="my-2 text-sm">{resume.data.status}{resume.data.requested_at && ` · Requested ${time.format(new Date(resume.data.requested_at))} IST`}</p>
            {resume.data.status !== "Received" && <form className="grid gap-2" onSubmit={(event) => {
              event.preventDefault();
              void update("phase2_resume_request", Object.fromEntries(new FormData(event.currentTarget)));
            }}>
              <label className="grid gap-1 text-sm">Next action
                <Input name="next_action" required maxLength={500} defaultValue={resume.data.next_action ?? ""} />
              </label>
              <Button type="submit" variant="outline" disabled={busy}>Save resume request</Button>
            </form>}
          </>
        )}
        {role !== "recruiter" && (
          <Button className="mt-4" type="button" variant="outline" disabled={busy} onClick={() => {
            if (window.confirm("Return this lead to the unassigned allocation pool?")) void update("phase2_recycle");
          }}>Recycle lead</Button>
        )}
        {feedback && <p role="status" className="mt-2 text-sm">{feedback}</p>}
        {error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
      </Card>
    </div>
  );
}

type ReportRow = { uid: string; label: string; team: string; calls: number; connected: number; unanswered: number; overdue: number; ready: number; resumes: number };
type CallingReport = {
  rows: ReportRow[];
  teams: string[];
  recruiters: { uid: string; label: string }[];
  outcomes: Record<string, number>;
  trend: { day: string; calls: number }[];
  totals: { calls: number; ready: number; overdue: number; resumes: number };
  followup_count: number;
  followups: { id: string; name: string; scheduled_at: string; recruiter: string | null; team: string | null }[];
};

type DialerStatus = {
  paired: boolean;
  online: boolean;
  device_name: string | null;
  last_seen: string | null;
  pair_expires_at: string | null;
  push_registered?: boolean;
};

function DialerDevicePanel({ request }: { request: Request }) {
  const [approval, setApproval] = useState("");
  const [approving, setApproving] = useState(false);
  const [status, setStatus] = useState<DialerStatus>();
  const [pairing, setPairing] = useState<{ code: string; expires_at: string }>();
  const [name, setName] = useState("");
  const [now, setNow] = useState(Date.now);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [statusError, setStatusError] = useState("");
  const seconds = pairing ? Math.max(0, Math.ceil((Date.parse(pairing.expires_at) - now) / 1000)) : 0;

  useEffect(() => {
    let active = true;
    let checking = false;
    async function refresh() {
      if (checking) return;
      checking = true;
      try {
        const data = await request<DialerStatus>("phase3_android_status", {});
        if (!active) return;
        setStatus(data);
        setStatusError("");
        if (pairing && data.pair_expires_at !== pairing.expires_at) setPairing(undefined);
      } catch (reason) {
        if (active) { setStatus(undefined); setStatusError(errorText(reason)); }
      } finally {
        checking = false;
      }
    }
    void refresh();
    const interval = import.meta.env.VITE_CRM_HOSTED_STAGING === "true" ? 15_000 : 3000;
    const visible = () => document.visibilityState === "visible";
    const timer = window.setInterval(() => { if (visible()) void refresh(); }, interval);
    const onShow = () => { if (visible()) void refresh(); };
    document.addEventListener("visibilitychange", onShow);
    return () => { active = false; window.clearInterval(timer); document.removeEventListener("visibilitychange", onShow); };
  }, [request, pairing]);

  useEffect(() => {
    if (!pairing) return;
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, [pairing]);

  async function changeDevice(action: "pair" | "revoke") {
    setBusy(true);
    setError("");
    try {
      if (action === "pair") {
        const code = await request<{ code: string; expires_at: string }>("phase3_android_pair", { device_name: name });
        setNow(Date.now());
        setPairing(code);
      } else {
        await request("phase3_android_revoke", {});
        setPairing(undefined);
        setStatus({ paired: false, online: false, device_name: null, last_seen: null, pair_expires_at: null });
      }
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="mb-5 grid gap-3 p-4">
      <h2 className="text-lg font-semibold">CareerSync Dialer</h2>
      {import.meta.env.VITE_CRM_HOSTED_STAGING === "true" && <details>
        <summary className="cursor-pointer font-semibold">Approve phone sign-in</summary>
        <form className="mt-2 flex flex-wrap items-end gap-2" onSubmit={async (event) => {
          event.preventDefault();
          if (approving) return;
          const code = String(new FormData(event.currentTarget).get("signInCode") ?? "");
          setApproving(true);
          setApproval("");
          try {
            await request("dialer_desktop_approve", { code });
            setApproval("Phone sign-in approved. Wait for Pair phone to appear, then generate the six-digit pairing code below.");
          } catch (reason) { setApproval(errorText(reason)); }
          finally { setApproving(false); }
        }}>
          <label className="grid gap-1 text-sm">Sign-in code shown on your phone
            <Input name="signInCode" autoComplete="off" maxLength={23} required placeholder="XXXX-XXXX-XXXX-XXXX" />
          </label>
          <Button disabled={approving}>{approving ? "Approving…" : "Approve sign-in"}</Button>
        </form>
        <p className="mt-2 text-sm">Only approve a code displayed on your own phone.</p>
        {approval && <p role="status" className="mt-2 text-sm">{approval}</p>}
      </details>}
      <p className="text-sm" role="status">
        {status ? (status.paired ? `${status.device_name} · ${status.online ? "Online" : "Offline"}` : "No device connected") : "Device status unavailable"}
      </p>
      {status?.last_seen && <p className="text-sm text-slate-600">Last device activity {time.format(new Date(status.last_seen))} IST</p>}
      {status?.paired && <p className="text-sm text-slate-600">
        {status.push_registered ? "Background notifications enabled" : "Background notifications unavailable"}
      </p>}
      <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => {
        event.preventDefault();
        void changeDevice("pair");
      }}>
        <label className="grid gap-1 text-sm">Device name
          <Input value={name} maxLength={80} placeholder="e.g. Pixel 8"
            onChange={(event) => setName(event.target.value)} />
        </label>
        <Button type="submit" disabled={busy || !status}>{status?.paired ? "Replace device" : "Generate pairing code"}</Button>
        {status?.paired && <Button type="button" variant="outline" disabled={busy}
          onClick={() => void changeDevice("revoke")}>Disconnect device</Button>}
      </form>
      {pairing && (seconds > 0 ? (
        <div className="rounded-md bg-slate-100 p-3 text-sm">
          <p>Enter this six-digit code in the Android app using the same recruiter account.</p>
          <code className="block break-all select-all font-semibold">{pairing.code}</code>
          <p>Expires in <time>{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}</time></p>
        </div>
      ) : <p className="text-sm">Pairing code expired. Generate a new code.</p>)}
      {(error || statusError) && <p role="alert" className="text-sm text-red-700">{error || statusError}</p>}
    </Card>
  );
}

export function CallingDashboard({ request, role }: { request: Request; role: StaffRole }) {
  const today = callbackIndiaDateTime(new Date()).day;
  const [filters, setFilters] = useState({ from: today, to: today, team: "", recruiter: "" });
  const [applied, setApplied] = useState(filters);
  const report = useCallingData<CallingReport>(request, "phase2_report", JSON.stringify(applied));
  const totals = report.data?.totals;

  return (
    <>
      <h1 className="mb-5 text-3xl font-bold tracking-tight">Calling &amp; Follow-ups</h1>
      {role === "recruiter" && <DialerDevicePanel request={request} />}
      <form className="mb-4 flex flex-wrap items-end gap-2" onSubmit={(event) => {
        event.preventDefault();
        setApplied(filters);
      }}>
        <label className="grid gap-1 text-sm">From
          <Input type="date" value={filters.from} max={filters.to} required
            onChange={(event) => setFilters({ ...filters, from: event.target.value })} />
        </label>
        <label className="grid gap-1 text-sm">Through
          <Input type="date" value={filters.to} min={filters.from} required
            onChange={(event) => setFilters({ ...filters, to: event.target.value })} />
        </label>
        {role === "management" && (
          <label className="grid gap-1 text-sm">Process
            <select className={selectStyle} value={filters.team} onChange={(event) => setFilters({ ...filters, team: event.target.value, recruiter: "" })}>
              <option value="">All processes</option>
              {report.data?.teams.map((team) => <option key={team}>{team}</option>)}
            </select>
          </label>
        )}
        {role !== "recruiter" && (
          <label className="grid gap-1 text-sm">Recruiter
            <select className={selectStyle} value={filters.recruiter} onChange={(event) => setFilters({ ...filters, recruiter: event.target.value })}>
              <option value="">All recruiters</option>
              {report.data?.recruiters.map((person) => <option key={person.uid} value={person.uid}>{person.label}</option>)}
            </select>
          </label>
        )}
        <Button type="submit" variant="secondary">Apply filters</Button>
        {role === "recruiter" && <Button asChild><a href="/crm/candidates">Open calling queue</a></Button>}
      </form>
      {report.pending ? <CrmLoader label="Loading calling activity…" /> : report.error ? <p role="alert">{report.error}</p> : report.data && totals && (
        <div className="grid gap-4">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {([["Recorded calls", totals.calls], ["Ready to call now", totals.ready], ["Overdue callbacks now", totals.overdue], ["Requested resumes received", totals.resumes]] as const)
              .map(([label, value]) => <Card className="p-4" key={label}><p className="text-sm">{label}</p><strong className="text-2xl">{value}</strong></Card>)}
          </div>
          <Card className="overflow-x-auto p-4">
            <h2 className="text-lg font-semibold">{role === "recruiter" ? "My performance" : "Recruiter performance"}</h2>
            {report.data.rows.length ? (
              <table className="mt-3 w-full text-left text-sm">
                <thead><tr>{["Recruiter", "Process", "Calls", "Connected", "Unanswered / busy", "Ready now", "Overdue now", "Resumes received"].map((label) =>
                  <th className="p-2" scope="col" key={label}>{label}</th>)}</tr></thead>
                <tbody>{report.data.rows.map((row) => <tr key={row.uid} className="border-t">
                  {[row.label, row.team, row.calls, row.connected, row.unanswered, row.ready, row.overdue, row.resumes].map((value, index) =>
                    <td key={index} className="p-2">{value}</td>)}
                </tr>)}</tbody>
              </table>
            ) : <p className="mt-2 text-sm">No recruiters match the selected scope.</p>}
          </Card>
          <div className="grid gap-4 lg:grid-cols-2">
            <Card className="p-4">
              <h2 className="text-lg font-semibold">Call outcomes</h2>
              {Object.entries(report.data.outcomes).length ? <ul className="mt-2 divide-y text-sm">
                {Object.entries(report.data.outcomes).map(([label, value]) => <li className="flex justify-between py-2" key={label}><span>{label}</span><strong>{value}</strong></li>)}
              </ul> : <p className="mt-2 text-sm">No recorded calls in this period.</p>}
              {report.data.trend.length > 0 && <>
                <h3 className="mt-4 font-semibold">Calls by day (IST)</h3>
                <ul className="mt-2 divide-y text-sm">{report.data.trend.map((day) => <li className="flex justify-between py-2" key={day.day}><time>{day.day}</time><strong>{day.calls}</strong></li>)}</ul>
              </>}
            </Card>
            <Card className="p-4">
              <h2 className="text-lg font-semibold">Scheduled follow-ups</h2>
              {report.data.followups.length ? <ul className="mt-2 divide-y text-sm">
                {report.data.followups.map((item) => <li className="py-2" key={item.id}>
                  <a href={"/crm/candidates/" + item.id} className="font-semibold text-blue-700 hover:underline">{item.name}</a>
                  <p>{time.format(new Date(item.scheduled_at))} IST · {item.recruiter ?? "Unassigned"}{new Date(item.scheduled_at).getTime() < Date.now() ? " · Overdue" : ""}</p>
                </li>)}
              </ul> : <p className="mt-2 text-sm">No scheduled follow-ups in this scope.</p>}
              {report.data.followup_count > report.data.followups.length && (
                <p className="mt-2 text-sm">Showing the first {report.data.followups.length} of {report.data.followup_count} follow-ups.</p>
              )}
            </Card>
          </div>
        </div>
      )}
    </>
  );
}
