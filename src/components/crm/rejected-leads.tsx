import { useEffect, useState, type FormEvent } from "react";
import { Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { CrmLoader } from "@/components/crm/crm-loader";
import { ListTotal } from "@/components/crm/lead-status";
import { downloadCsv } from "@/components/crm/management-insights";
import type { crmRequest } from "@/lib/crm-api";
import { callbackBookingWindow } from "@/lib/crm-callback";

type Request = typeof crmRequest;
const reasons = ["Not interested", "Not looking for a job", "Future prospect", "Wrong number",
  "Not eligible for any job", "Student", "Do not call", "DND number", "Other"];
const formatTime = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });
const errorText = (value: unknown) => value instanceof Error ? value.message : "Please try again.";

export function CandidateName({ request, id, name, onSave }: {
  request: Request; id: string; name: string; onSave: (name: string) => void;
}) {
  const [draft, setDraft] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy || !draft?.trim()) return;
    setBusy(true);
    setError("");
    try {
      const result = await request<{ name: string }>("candidate_rename", { id, name: draft.trim() });
      onSave(result.name);
      setDraft(undefined);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }
  return draft === undefined ? <div className="flex min-w-0 items-center gap-2">
    <h2 className="break-words font-bold text-slate-950">{name}</h2>
    <Button type="button" size="icon" variant="ghost" className="size-8 shrink-0"
      aria-label="Edit candidate name" onClick={() => { setDraft(name); setError(""); }}>
      <Pencil aria-hidden="true" className="size-4" />
    </Button>
  </div> : <form className="flex flex-wrap items-center gap-2" onSubmit={(event) => void save(event)}>
    <Input aria-label="Candidate name" className="min-w-32 flex-1" autoFocus value={draft} maxLength={160}
      onChange={(event) => setDraft(event.target.value)} required />
    <Button type="submit" size="sm" disabled={busy || !draft.trim()}>Save name</Button>
    <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setDraft(undefined)}>Cancel</Button>
    {error && <p role="alert" className="w-full text-sm text-red-700">{error}</p>}
  </form>;
}

export function RejectCandidateLead({ request, id, onRejected }: { request: Request; id: string; onRejected: () => void }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function reject(event: FormEvent) {
    event.preventDefault();
    if (!reason || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await request<{ state: string }>("candidate_reject", { id, reason, note });
      if (result.state === "busy") {
        setError("Finish the active call or wait for the other recruiter’s reservation to end.");
      } else if (result.state === "rejected") onRejected();
      else setError("The lead could not be rejected.");
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }
  if (!open) return <Button type="button" variant="outline" size="sm" className="text-red-700"
    onClick={() => setOpen(true)}>Reject lead</Button>;
  return <form className="mt-3 grid w-full gap-2 rounded-lg border border-red-200 bg-white p-3" onSubmit={(event) => void reject(event)}>
    <label className="grid gap-1 text-sm">Rejection reason
      <select autoFocus className="w-full rounded-md border px-2 py-2" required value={reason}
        onChange={(event) => setReason(event.target.value)}>
        <option value="">Select a reason</option>{reasons.map((option) => <option key={option}>{option}</option>)}
      </select>
    </label>
    <label className="grid gap-1 text-sm">Comment (optional)
      <textarea className="rounded-md border px-2 py-2" rows={2} maxLength={2000}
        value={note} onChange={(event) => setNote(event.target.value)} />
    </label>
    {(reason === "Do not call" || reason === "DND number") && <p className="text-xs text-red-800">This also applies Do Not Call to the candidate’s saved contact details.</p>}
    <div className="flex gap-2">
      <Button type="submit" variant="destructive" size="sm" disabled={!reason || busy}>{busy ? "Rejecting…" : "Confirm rejection"}</Button>
      <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => { setOpen(false); setReason(""); setNote(""); setError(""); }}>Cancel</Button>
    </div>
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
  </form>;
}

// Management only: rejects the selected leads through phase2_bulk_reject, 25 at a time.
export function BulkRejectLeads({ request, ids, disabled, onPending, onComplete }: {
  request: Request; ids: string[]; disabled: boolean; onPending: (pending: boolean) => void; onComplete: (text: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(0);
  useEffect(() => setTyped(""), [ids.length]);
  // Leads are reopened one by one, so a large rejection asks for one more confirmation.
  const ready = Boolean(reason) && (ids.length <= 100 || typed === "REJECT");
  const count = `${ids.length} lead${ids.length === 1 ? "" : "s"}`;
  async function reject(event: FormEvent) {
    event.preventDefault();
    if (!ready || busy) return;
    setDone(0);
    setBusy(true);
    onPending(true);
    const total = { rejected: 0, busy: 0, blocked: 0 };
    let processed = 0;
    let failure = "";
    try {
      while (processed < ids.length) {
        const batch = ids.slice(processed, processed + 25);
        const result = await request<typeof total>("phase2_bulk_reject", { ids: batch, reason, note });
        total.rejected += result.rejected;
        total.busy += result.busy;
        total.blocked += result.blocked;
        processed += batch.length;
        setDone(processed);
      }
    } catch (error) {
      failure = ` · Unconfirmed: ${ids.length - processed}. ${errorText(error)}`;
    }
    setBusy(false);
    onPending(false);
    onComplete(`Rejected: ${total.rejected}` + (total.busy ? ` · On a call now: ${total.busy}` : "") +
      (total.blocked ? ` · Unavailable: ${total.blocked}` : "") + failure);
  }
  if (!open) return <div className="mb-4"><Button type="button" variant="outline" className="text-red-700" disabled={disabled}
    onClick={() => setOpen(true)}>Delete / reject {count}</Button></div>;
  return <Card className="mb-4 border-red-200 p-4">
    <form className="grid max-w-xl gap-2" onSubmit={(event) => void reject(event)}>
      <h2 className="font-semibold">Delete / reject {count}</h2>
      <p className="text-sm text-slate-600">The {ids.length === 1 ? "lead is" : "leads are"} removed from the recruiter’s CRM and moved to Rejected leads, where you can reopen {ids.length === 1 ? "it" : "them"}.</p>
      <label className="grid gap-1 text-sm">Rejection reason
        <select autoFocus className="w-full rounded-md border bg-white px-2 py-2" required value={reason} disabled={busy}
          onChange={(event) => setReason(event.target.value)}>
          <option value="">Select a reason</option>{reasons.map((option) => <option key={option}>{option}</option>)}
        </select>
      </label>
      <label className="grid gap-1 text-sm">Comment (optional)
        <textarea className="rounded-md border px-2 py-2" rows={2} maxLength={2000} value={note} disabled={busy}
          onChange={(event) => setNote(event.target.value)} />
      </label>
      {(reason === "Do not call" || reason === "DND number") && <p className="text-xs text-red-800">This also applies Do Not Call to the saved contact details of every selected candidate.</p>}
      {ids.length > 100 && <label className="grid gap-1 text-sm">Type REJECT to confirm {count}. They can only be reopened one by one.
        <Input className="max-w-xs bg-white" autoComplete="off" value={typed} disabled={busy} onChange={(event) => setTyped(event.target.value)} /></label>}
      {busy && ids.length > 25 && <p role="status" className="text-sm">Keep this page open until it finishes.</p>}
      <div className="flex gap-2">
        <Button type="submit" variant="destructive" size="sm" disabled={!ready || busy}>{busy ? (ids.length > 25 ? `Rejecting… ${done} of ${ids.length}` : "Rejecting…") : `Reject ${count}`}</Button>
        <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => setOpen(false)}>Cancel</Button>
      </div>
    </form>
  </Card>;
}

type RejectedLead = {
  id: string; name: string; candidate_code: string | null; contact_status: string; restriction: string;
  reason: string; note: string | null; rejected_at: string; rejected_by: string;
  reopened_at: string | null; reopened_by: string | null; reassigned_to: string | null;
};
type Entry = { id: string; author: string; created_at: string };
type History = {
  comments: (Entry & { body: string })[];
  dispositions: (Entry & { outcome: string; notes: string | null })[];
};

function RejectedLeadHistory({ request, id }: { request: Request; id: string }) {
  const [history, setHistory] = useState<History>();
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    void request<History>("rejected_lead_history", { id }).then(
      (data) => { if (active) setHistory(data); },
      (failure) => { if (active) setError(errorText(failure)); },
    );
    return () => { active = false; };
  }, [id, request]);
  if (error) return <p role="alert" className="text-sm text-red-700">{error}</p>;
  if (!history) return <p className="text-sm">Loading comments and dispositions…</p>;
  return <div className="mt-3 grid gap-4 md:grid-cols-2">
    {(["comments", "dispositions"] as const).map((kind) => <section key={kind} className="min-w-0">
      <h3 className="font-semibold capitalize">{kind}</h3>
      {history[kind].length ? <ul className="mt-2 divide-y">{history[kind].map((entry) => <li key={entry.id} className="py-2 text-sm">
        <p className="text-xs text-slate-600">{entry.author} · {formatTime.format(new Date(entry.created_at))} IST</p>
        {"outcome" in entry && <p className="font-medium">{entry.outcome}</p>}
        <p className="whitespace-pre-wrap break-words">{"body" in entry ? entry.body : entry.notes}</p>
      </li>)}</ul> : <p className="text-sm text-slate-600">No {kind} recorded.</p>}
    </section>)}
  </div>;
}

function ReopenLead({ request, row, canReassign, onSave, onCancel }: {
  request: Request; row: RejectedLead; canReassign: boolean; onSave: () => void; onCancel: () => void;
}) {
  const [options, setOptions] = useState<{
    state: string; can_schedule: boolean; recruiters: { uid: string; name: string; previous: boolean }[];
  }>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const { day, lastDay } = callbackBookingWindow(new Date());
  useEffect(() => {
    let active = true;
    void request<NonNullable<typeof options>>("rejected_lead_reopen_options", { id: row.id }).then(
      (result) => { if (active) setOptions(result); },
      (failure) => { if (active) setError(errorText(failure)); },
    );
    return () => { active = false; };
  }, [request, row.id]);
  async function reopen(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || options?.state !== "ready") return;
    const form = new FormData(event.currentTarget);
    if (Boolean(form.get("callback_date")) !== Boolean(form.get("callback_time"))) {
      setError("Choose both a callback date and time.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const result = await request<{ state: string }>("rejected_lead_reopen", {
        ...Object.fromEntries(form), id: row.id, rejected_at: row.rejected_at,
      });
      if (result.state === "reopened") onSave();
      else setError("This rejection changed. Refresh the list and try again.");
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }
  return <form className="mt-4 grid gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3" onSubmit={(event) => void reopen(event)}>
    {!options && !error && <p className="text-sm">Loading reopening options…</p>}
    {options?.state === "stale" && <p role="status" className="text-sm">This lead has already been reopened.</p>}
    {options?.state === "ready" && <>
      {canReassign && <label className="grid gap-1 text-sm">Assign recruiter
        <select name="recruiter" className="rounded-md border bg-white px-2 py-2">
          <option value="">Leave unassigned</option>
          {options.recruiters.map((person) => <option key={person.uid} value={person.uid}>
            {person.name}{person.previous ? " (previous recruiter)" : ""}
          </option>)}
        </select>
      </label>}
      {options.can_schedule ? <fieldset className="flex flex-wrap gap-2">
        <legend className="mb-1 text-sm font-medium">Optional callback (IST)</legend>
        <label className="grid gap-1 text-sm">Date<Input name="callback_date" type="date" min={day} max={lastDay} /></label>
        <label className="grid gap-1 text-sm">Time<Input name="callback_time" type="time" min="09:30" max="19:00" /></label>
      </fieldset> : <p className="text-sm">Contact restrictions will remain in effect. Reopen unassigned.</p>}
    </>}
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    <div className="flex gap-2">
      <Button size="sm" type="submit" disabled={busy || options?.state !== "ready"}>{busy ? "Reopening…" : "Confirm reopen"}</Button>
      <Button size="sm" type="button" variant="ghost" disabled={busy} onClick={onCancel}>Cancel</Button>
    </div>
  </form>;
}

const deleteLimit = 500;
// Only for the Management accounts the database lists. It decides which leads can go and checks them again on delete.
function DeleteRejected({ request, ids, onDone }: { request: Request; ids: string[]; onDone: (message: string) => void }) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { setOpen(false); setTyped(""); setError(""); }, [ids]);
  const count = `${ids.length} ${ids.length === 1 ? "lead" : "leads"}`;
  async function remove(event: FormEvent) {
    event.preventDefault();
    if (busy || typed !== "DELETE") return;
    setBusy(true);
    setError("");
    try {
      const result = await request<{ state: string; deleted: number }>("phase2_rejected_delete", { ids, confirmation: "DELETE" });
      onDone(result.state === "deleted" ? `${result.deleted} ${result.deleted === 1 ? "lead was" : "leads were"} permanently deleted.` :
        "Nothing was deleted, because one of these leads has changed. Select them again.");
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }
  if (!open) return <Button type="button" variant="destructive" disabled={!ids.length} onClick={() => setOpen(true)}>
    {ids.length ? `Delete permanently (${ids.length})` : "Delete permanently"}</Button>;
  return <form className="grid w-full gap-3 rounded-lg border border-red-300 bg-red-50 p-4" onSubmit={(event) => void remove(event)}>
    <p className="font-semibold text-red-900">Permanently delete {count}?</p>
    <p className="text-sm text-red-900">The name, number, comments and call history are removed and cannot be brought back in the CRM. Past call totals will also go down.
      Do Not Call numbers stay blocked. Any other number becomes a new lead if it is imported again.</p>
    <label className="grid gap-1 text-sm">Type DELETE to confirm
      <Input className="max-w-xs bg-white" autoFocus autoComplete="off" value={typed} disabled={busy} onChange={(event) => setTyped(event.target.value)} /></label>
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    <div className="flex gap-2">
      <Button type="submit" variant="destructive" disabled={busy || typed !== "DELETE"}>{busy ? "Deleting…" : `Delete ${count}`}</Button>
      <Button type="button" variant="outline" disabled={busy} onClick={() => setOpen(false)}>Cancel</Button>
    </div>
  </form>;
}

type RejectedExport = { total: number; rows: {
  candidate_code: string | null; name: string; mobile: string | null; email: string | null; city: string | null; reason: string;
  note: string | null; contact_status: string; restriction: string; recruiter: string | null; rejected_by: string; rejected_at: string;
  reopened_by: string | null; reopened_at: string | null; reassigned_to: string | null;
}[] };

// Management only: every rejected lead matching the applied dates and status. The database records each export.
function ExportRejected({ request, filters }: { request: Request; filters: { from: string; to: string; status: string } }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  useEffect(() => setMessage(""), [filters]);
  async function download() {
    setBusy(true);
    setMessage("");
    try {
      const { total, rows } = await request<RejectedExport>("phase2_rejected_export", filters);
      if (!rows.length) { setMessage("No rejected leads to export."); return; }
      const time = (value: string | null) => value ? formatTime.format(new Date(value)) : "";
      downloadCsv(`rejected-leads-${new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date())}.csv`,
        ["Candidate ID", "Name", "Mobile", "Email", "City", "Reason", "Note", "Call status", "Restriction", "Recruiter",
          "Rejected by", "Rejected on (IST)", "Reopened by", "Reopened on (IST)", "Given to"],
        rows.map((row) => [row.candidate_code ?? "", row.name, row.mobile ?? "", row.email ?? "", row.city ?? "", row.reason, row.note ?? "",
          row.contact_status, row.restriction, row.recruiter ?? "", row.rejected_by, time(row.rejected_at), row.reopened_by ?? "",
          time(row.reopened_at), row.reassigned_to ?? ""]));
      setMessage(total > rows.length ? `Exported the newest ${rows.length} of ${total}. Choose dates to export the rest.` : `Exported ${rows.length} rejected leads.`);
    } catch (failure) {
      setMessage(errorText(failure));
    } finally {
      setBusy(false);
    }
  }
  return <>
    <Button type="button" variant="outline" disabled={busy} onClick={() => void download()}>{busy ? "Exporting…" : "Export to Excel"}</Button>
    {message && <p role="status" className="self-center text-sm">{message}</p>}
  </>;
}

export function RejectedLeads({ request, canReassign }: { request: Request; canReassign: boolean }) {
  const [dates, setDates] = useState({ from: "", to: "", status: "" });
  const [cursor, setCursor] = useState<{ before: string; before_id: string }[]>([]);
  const [rows, setRows] = useState<RejectedLead[]>();
  const [open, setOpen] = useState<string>();
  const [reopening, setReopening] = useState<string>();
  const [revision, setRevision] = useState(0);
  const [feedback, setFeedback] = useState("");
  const [error, setError] = useState("");
  // undefined: this account cannot delete permanently.
  const [deletable, setDeletable] = useState<string[]>();
  // Kept while moving between pages, so leads from several pages can be deleted together.
  const [chosen, setChosen] = useState<string[]>([]);
  const [choosing, setChoosing] = useState(false);
  useEffect(() => setChosen([]), [dates, revision]);
  async function chooseAll() {
    setChoosing(true);
    setFeedback("");
    try {
      const result = await request<{ ids: string[]; total: number }>("phase2_rejected_delete", { ...dates, matching: true });
      setChosen(result.ids);
      if (result.total > result.ids.length) setFeedback(`The newest ${result.ids.length} of ${result.total} leads are selected. Delete these, then select again for the rest.`);
    } catch (failure) {
      setFeedback(errorText(failure));
    } finally {
      setChoosing(false);
    }
  }
  useEffect(() => {
    let active = true;
    setRows(undefined);
    setDeletable(undefined);
    setOpen(undefined);
    setReopening(undefined);
    setError("");
    void request<RejectedLead[]>("rejected_leads", { ...dates, ...cursor.at(-1) }).then(
      (data) => {
        if (!active) return;
        setRows(data);
        const ids = [...new Set(data.filter((row) => !row.reopened_at).map((row) => row.id))];
        if (canReassign && ids.length) void request<{ allowed: boolean; ids: string[] }>("phase2_rejected_delete", { ids }).then(
          (result) => { if (active && result.allowed) setDeletable(result.ids); }, () => undefined);
      }, (failure) => { if (active) setError(errorText(failure)); },
    );
    return () => { active = false; };
  }, [canReassign, cursor, dates, request, revision]);
  return <section className="grid gap-4">
    <h1 className="text-3xl font-bold">Rejected leads</h1>
    <form className="flex flex-wrap items-end gap-3" onSubmit={(event) => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      setDates({ from: String(data.get("from") ?? ""), to: String(data.get("to") ?? ""), status: String(data.get("status") ?? "") });
      setCursor([]);
    }}>
      <label className="grid gap-1 text-sm">From (IST)<Input name="from" type="date" /></label>
      <label className="grid gap-1 text-sm">Through (IST)<Input name="to" type="date" /></label>
      <label className="grid gap-1 text-sm">Status<select name="status" className="rounded-md border bg-white px-2 py-2">
        <option value="">All rejection history</option><option value="rejected">Pending reopen</option>
      </select></label>
      <Button type="submit">Apply dates</Button>
      {canReassign && <ExportRejected request={request} filters={dates} />}
    </form>
    <ListTotal request={request} list="rejected_leads" filters={dates} noun="rejected lead" revision={revision} />
    {feedback && <p role="status" className="text-sm">{feedback}</p>}
    {deletable && <div className="flex flex-wrap items-center gap-4">
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" disabled={!deletable.length}
        checked={deletable.length > 0 && deletable.every((id) => chosen.includes(id))}
        onChange={(event) => { const on = event.target.checked; setChosen((ids) => {
          const others = ids.filter((id) => !deletable.includes(id));
          return on ? [...others, ...deletable].slice(0, deleteLimit) : others; }); }} />Select all on this page</label>
      <Button type="button" variant="outline" disabled={choosing} onClick={() => void chooseAll()}>
        {choosing ? "Selecting…" : `Select all pages (up to ${deleteLimit})`}</Button>
      {chosen.length > 0 && <Button type="button" variant="ghost" onClick={() => setChosen([])}>Clear selection ({chosen.length})</Button>}
      <DeleteRejected request={request} ids={chosen} onDone={(text) => { setFeedback(text); setCursor([]); setRevision((value) => value + 1); }} />
    </div>}
    {error ? <p role="alert">{error}</p> : !rows ? <CrmLoader label="Loading rejected leads…" /> : !rows.length ? <p>No rejected leads found.</p> :
      <ul className="grid gap-3">{rows.map((row) => {
        const key = row.id + row.rejected_at;
        return <li key={key}><Card className="p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          {deletable && !row.reopened_at && <input type="checkbox" className="mt-1.5" aria-label={`Select ${row.name} to delete permanently`}
            disabled={!deletable.includes(row.id)} checked={chosen.includes(row.id)}
            onChange={(event) => { const on = event.target.checked; setChosen((ids) => on ? [...ids, row.id].slice(0, deleteLimit) : ids.filter((id) => id !== row.id)); }} />}
          <div className="mr-auto">
            <h2 className="font-semibold">{[row.candidate_code, row.name].filter(Boolean).join(" · ")}</h2>
            <p className="text-sm">{row.reason} · {row.contact_status} · {row.restriction}</p>
            <p className="text-xs text-slate-600">{row.rejected_by} · {formatTime.format(new Date(row.rejected_at))} IST</p>
            {deletable && !row.reopened_at && !deletable.includes(row.id) && <p className="mt-1 text-xs text-slate-600">
              Cannot be deleted permanently: it has an interview, joining, resume, website record, WhatsApp message or referral.</p>}
            {row.reopened_at && <p className="mt-1 text-xs text-emerald-800">Reopened by {row.reopened_by}
              {" · "}{formatTime.format(new Date(row.reopened_at))} IST · {row.reassigned_to ?? "Unassigned"}</p>}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" size="sm" aria-expanded={open === key}
              onClick={() => setOpen(open === key ? undefined : key)}>Comments & dispositions</Button>
            {!row.reopened_at && <Button type="button" size="sm" aria-expanded={reopening === key}
              onClick={() => setReopening(reopening === key ? undefined : key)}>Reopen lead</Button>}
          </div>
        </div>
        {row.note && <p className="mt-2 whitespace-pre-wrap break-words text-sm">{row.note}</p>}
        {open === key && <RejectedLeadHistory request={request} id={row.id} />}
        {reopening === key && <ReopenLead request={request} row={row} canReassign={canReassign}
          onCancel={() => setReopening(undefined)} onSave={() => {
            setFeedback("Lead reopened. Rejection history was saved.");
            setRevision((value) => value + 1);
          }} />}
      </Card></li>;
      })}</ul>}
    {(cursor.length > 0 || rows?.length === 25) && <div className="flex gap-2">
      <Button type="button" variant="outline" disabled={!cursor.length || !rows} onClick={() => setCursor(cursor.slice(0, -1))}>Newer</Button>
      <Button type="button" variant="outline" disabled={rows?.length !== 25} onClick={() => {
        const last = rows?.at(-1);
        if (last) setCursor([...cursor, { before: last.rejected_at, before_id: last.id }]);
      }}>Older</Button>
    </div>}
  </section>;
}
