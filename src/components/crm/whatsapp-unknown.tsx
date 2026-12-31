import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { CrmLoader } from "@/components/crm/crm-loader";
import type { crmRequest } from "@/lib/crm-api";

// WhatsApp messages from numbers that are not in the CRM. Management adds the person as a lead or hides the number.

type Request = typeof crmRequest;
type Waiting = { phone: string; name: string | null; total: number; last_at: string; messages: { id: string; body: string; created_at: string }[] };
type Recruiter = { uid: string; label: string; team?: string | null };
type Decision = { state: string; candidate_id?: string | null; customer_id?: string };
const errorText = (reason: unknown) => (reason instanceof Error ? reason.message : "This operation failed.");
const time = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });
const operation = "phase2_whatsapp_unknown";
const page = "/crm/whatsapp-unknown";

function useWaiting(request: Request) {
  const [rows, setRows] = useState<Waiting[]>();
  const [error, setError] = useState("");
  const load = useCallback(() => request<Waiting[]>(operation, {}).then((value) => { setRows(value); setError(""); })
    .catch((reason) => setError(errorText(reason))), [request]);
  useEffect(() => {
    void load();
    const timer = window.setInterval(() => { if (!document.hidden) void load(); }, 60_000);
    return () => window.clearInterval(timer);
  }, [load]);
  return { rows, error, load };
}

export function UnknownNumbers({ request }: { request: Request }) {
  const { rows, error, load } = useWaiting(request);
  const [recruiters, setRecruiters] = useState<Recruiter[]>();
  const [recruiterError, setRecruiterError] = useState("");
  const [busy, setBusy] = useState("");
  const [problem, setProblem] = useState<{ phone: string; text: string }>();
  const [done, setDone] = useState<{ text: string; id?: string | null }>();
  useEffect(() => {
    request<Recruiter[]>("direct_recruiters", {}).then(setRecruiters).catch((reason) => setRecruiterError(errorText(reason)));
  }, [request]);

  async function decide(row: Waiting, input: { action: "ignore" } | { action: "add"; name: string; recruiter_uid: string }) {
    if (busy) return;
    setBusy(row.phone);
    setProblem(undefined);
    setDone(undefined);
    try {
      const result = await request<Decision>("phase2_whatsapp_unknown_decide", { phone: row.phone, ...input });
      const text = {
        created: `Lead ${result.customer_id} added. The recruiter now sees the messages as new.`,
        exists: "This number is already in the CRM. The messages moved to that candidate.",
        ignored: "Number removed from the list. It comes back if they write again.",
        gone: "This number is no longer waiting.",
      }[result.state];
      if (text) setDone({ text, id: result.candidate_id });
      else setProblem({ phone: row.phone, text: result.state === "do_not_call" ? "This person asked not to be called, so they can't be added."
        : result.state === "invalid" ? "Enter a name. Only Indian mobile numbers can be added." : "This number could not be added." });
      await load();
    } catch (reason) {
      setProblem({ phone: row.phone, text: errorText(reason) });
    } finally {
      setBusy("");
    }
  }

  return <>
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Unknown numbers{rows ? ` (${rows.length})` : ""}</h1>
        <p className="text-sm text-slate-600">People who wrote to the company's WhatsApp number but are not in the CRM.</p>
      </div>
      <Button type="button" variant="outline" onClick={() => void load()}>Refresh</Button>
    </div>
    <div role="status">{done && <p className="mb-3 rounded-lg bg-emerald-50 p-3 text-sm text-emerald-900">{done.text}
      {done.id && <a className="ml-2 font-semibold text-blue-700 hover:underline" href={"/crm/candidates/" + done.id}>Open candidate</a>}</p>}</div>
    {(error || recruiterError) && <p role="alert" className="mb-3 text-red-700">{error || recruiterError}</p>}
    {!rows ? !error && <CrmLoader label="Loading unknown numbers…" /> : !rows.length ? <p className="text-sm">No unknown numbers are waiting.</p> :
      <div className="grid gap-3">{rows.map((row) => <Card key={row.phone} className="p-4 text-sm">
        <p className="flex flex-wrap items-baseline justify-between gap-2"><span className="min-w-0 break-words"><b>{row.name ?? "No name"}</b>
          <span className="ml-2 tabular-nums text-slate-600">{row.phone}</span></span>
          <span className="text-xs text-slate-600">{row.total} {row.total === 1 ? "message" : "messages"} · last {time.format(new Date(row.last_at))}</span></p>
        <ul className="mt-2 grid max-h-60 gap-2 overflow-y-auto" aria-label={"Messages from " + (row.name ?? row.phone)}>
          {row.messages.map((item) => <li key={item.id} className="w-fit max-w-full rounded-lg bg-slate-100 px-3 py-2">
            <p className="whitespace-pre-wrap break-words">{item.body}</p>
            <p className="text-xs text-slate-600">{time.format(new Date(item.created_at))}</p></li>)}
        </ul>
        <form className="mt-3 flex flex-wrap items-end gap-2" onSubmit={(event: FormEvent<HTMLFormElement>) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          void decide(row, { action: "add", name: String(form.get("name")), recruiter_uid: String(form.get("recruiter_uid")) });
        }}>
          <label className="grid min-w-48 flex-1 gap-1 font-medium">Name<Input name="name" required minLength={2} maxLength={160} defaultValue={row.name ?? ""} /></label>
          <label className="grid min-w-48 flex-1 gap-1 font-medium">Recruiter
            <select name="recruiter_uid" required defaultValue="" disabled={!recruiters} className="h-10 rounded-md border border-slate-300 bg-white px-3 text-sm font-normal">
              <option value="" disabled>{recruiters || recruiterError ? "Select recruiter" : "Loading recruiters…"}</option>
              {recruiters?.map((user) => <option key={user.uid} value={user.uid}>{user.label}{user.team ? ` · ${user.team}` : ""}</option>)}
            </select></label>
          <Button type="submit" disabled={Boolean(busy) || !recruiters}>{busy === row.phone ? "Saving…" : "Add as lead"}</Button>
          <Button type="button" variant="outline" disabled={Boolean(busy)} onClick={() => void decide(row, { action: "ignore" })}>Not a candidate</Button>
        </form>
        {problem?.phone === row.phone && <p role="alert" className="mt-2 text-red-700">{problem.text}</p>}
      </Card>)}</div>}
  </>;
}

// Management dashboard: a line that appears only while numbers are waiting.
export function UnknownNumbersNotice({ request }: { request: Request }) {
  const { rows } = useWaiting(request);
  if (!rows?.length) return null;
  return <Card className="mb-5 flex flex-wrap items-center justify-between gap-3 bg-emerald-50 p-4 text-sm">
    <span><b>{rows.length}</b> unknown {rows.length === 1 ? "number" : "numbers"} wrote to the company's WhatsApp.</span>
    <Button asChild size="sm" variant="outline"><a href={page}>Open unknown numbers</a></Button>
  </Card>;
}
