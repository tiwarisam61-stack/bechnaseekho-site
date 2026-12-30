import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import type { crmRequest } from "@/lib/crm-api";

// The shared WhatsApp Business number. The server builds every message, checks consent and limits, and sends it.

type Request = typeof crmRequest;
const errorText = (reason: unknown) => (reason instanceof Error ? reason.message : "This operation failed.");
const time = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });
const selectStyle = "h-10 rounded-md border border-slate-300 bg-white px-3 text-sm";

type Choice = { key: string; language: "en" | "hi"; label: string; subject_id: string; preview: string };
type Message = { id: string; direction: "in" | "out"; body: string; status: string; error?: string | null; sent_by?: string | null; created_at: string };
type View = { enabled: boolean; connected: boolean; blocked: string | null; window_open: boolean; agreed: boolean; choices: Choice[]; messages: Message[] };
type SendReply = { state: "sent" | "blocked" | "failed" | "unconfirmed"; reason?: string; error?: string };

const blockText: Record<string, string> = {
  off: "WhatsApp is switched off for now.",
  restricted: "This candidate can't be messaged because of their status or a restriction.",
  stopped: "This candidate asked to stop WhatsApp messages. They can start again by sending START.",
  no_number: "This candidate has no single valid mobile number. Choose one first.",
  limit: "This month's WhatsApp limit is used up. Ask Management.",
  consent: "Confirm that the candidate agreed to WhatsApp messages.",
  window: "They haven't written in the last 24 hours, so only a template can be sent.",
  duplicate: "This message was already sent in the last 12 hours.",
  daily: "This candidate already got 4 messages today. Try again tomorrow.",
};
const statusText: Record<string, string> = { sending: "Not confirmed yet", sent: "Sent", delivered: "Delivered", read: "Read", failed: "Not sent" };

export function WhatsAppBox({ request, id }: { request: Request; id: string }) {
  const [view, setView] = useState<View>();
  const [picked, setPicked] = useState("");
  const [chosen, setLanguage] = useState<"en" | "hi">("en");
  const [text, setText] = useState("");
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const load = useCallback(() => request<View>("phase2_whatsapp", { id }).then(setView).catch(() => {}), [request, id]);
  const live = Boolean(view?.enabled && view.connected);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (!live) return;
    const timer = window.setInterval(() => { if (!document.hidden) void load(); }, 30_000);
    return () => window.clearInterval(timer);
  }, [live, load]);
  if (!view || (!live && !view.messages.length)) return null;

  // Only languages approved by Meta are offered.
  const languages = new Set(view.choices.map((item) => item.language));
  const language = languages.has(chosen) ? chosen : view.choices[0]?.language;
  const options = view.choices.filter((choice) => choice.language === language);
  const choice = options.find((item) => item.key + item.subject_id === picked);
  async function send(input: Record<string, unknown>) {
    if (busy) return;
    setBusy(true);
    setNote("");
    setError("");
    try {
      const reply = await request<SendReply>("phase2_whatsapp_send", { id, agreed: view!.agreed || agreed, ...input });
      if (reply.state === "sent") { setNote("Sent."); setPicked(""); setText(""); }
      else if (reply.state === "unconfirmed") setNote("WhatsApp didn't answer in time. Check the status below before sending again.");
      else setError(reply.error ?? blockText[reply.reason ?? ""] ?? "The message was not sent.");
      await load();
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(false);
    }
  }
  const blocked = !view.connected ? blockText.off : view.blocked && blockText[view.blocked];
  return <Card className="p-5">
    <h2 className="font-bold">WhatsApp</h2>
    {view.messages.length > 0 && <ul className="mt-3 grid max-h-96 gap-2 overflow-y-auto" aria-label="WhatsApp messages">
      {view.messages.map((message) => <li key={message.id} className={"max-w-[85%] rounded-lg p-3 text-sm " +
        (message.direction === "in" ? "justify-self-start bg-slate-100" : "justify-self-end bg-emerald-50")}>
        <p className="whitespace-pre-wrap break-words">{message.body}</p>
        <p className="mt-1 text-xs text-slate-600">{[time.format(new Date(message.created_at)), message.direction === "in" ? "Candidate" : message.sent_by,
          message.direction === "out" && statusText[message.status]].filter(Boolean).join(" · ")}</p>
        {message.status === "failed" && message.error && <p className="text-xs text-red-700">{message.error}</p>}
      </li>)}
    </ul>}
    {blocked ? <p className="mt-3 text-sm text-amber-900">{blocked}</p> : <div className="mt-3 grid gap-3">
      {!view.agreed && <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={agreed} onChange={(event) => setAgreed(event.target.checked)} />
        The candidate agreed to get WhatsApp messages from us.</label>}
      {view.choices.length ? <div className="grid gap-2">
        <div className="flex flex-wrap gap-2">
          <select aria-label="Message" className={selectStyle} value={picked} disabled={busy} onChange={(event) => { setPicked(event.target.value); setNote(""); setError(""); }}>
            <option value="">Choose a message</option>
            {options.map((item) => <option key={item.key + item.subject_id} value={item.key + item.subject_id}>{item.label}
              {options.filter((other) => other.key === item.key).length > 1 && ` ${options.filter((other) => other.key === item.key).indexOf(item) + 1}`}</option>)}
          </select>
          {languages.size > 1 && <select aria-label="Language" className={selectStyle} value={language} disabled={busy} onChange={(event) => setLanguage(event.target.value as "en" | "hi")}>
            <option value="hi">हिन्दी</option><option value="en">English</option></select>}
        </div>
        {choice && <>
          <p className="whitespace-pre-wrap break-words rounded-lg border bg-slate-50 p-3 text-sm">{choice.preview}</p>
          <Button type="button" className="w-fit bg-emerald-600 text-white hover:bg-emerald-700" disabled={busy || !(view.agreed || agreed)}
            onClick={() => void send({ key: choice.key, language: choice.language, subject_id: choice.subject_id })}>{busy ? "Sending…" : "Send on WhatsApp"}</Button>
        </>}
      </div> : !view.window_open && <p className="text-sm text-slate-600">Messages appear here once an interview is booked or missed, or a joining date is saved.</p>}
      {view.window_open && <form className="flex flex-wrap gap-2" onSubmit={(event: FormEvent) => { event.preventDefault(); if (text.trim()) void send({ text: text.trim() }); }}>
        <Input aria-label="Reply" className="min-w-56 flex-1" maxLength={1000} placeholder="Reply to the candidate" value={text} disabled={busy} onChange={(event) => setText(event.target.value)} />
        <Button type="submit" variant="outline" disabled={busy || !text.trim() || !(view.agreed || agreed)}>Send reply</Button>
      </form>}
    </div>}
    {note && <p role="status" className="mt-2 text-sm text-emerald-800">{note}</p>}
    {error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
  </Card>;
}

type Reply = { candidate_id: string; candidate_name: string; candidate_code?: string; body: string; created_at: string };

// New replies on the dashboard; a reply leaves the list once its recruiter opens the candidate.
export function WhatsAppReplies({ request }: { request: Request }) {
  const [rows, setRows] = useState<Reply[]>([]);
  useEffect(() => {
    let active = true;
    const load = () => { if (!document.hidden) request<Reply[]>("phase2_whatsapp_inbox", {}).then((value) => active && setRows(value)).catch(() => {}); };
    load();
    const timer = window.setInterval(load, 60_000);
    return () => { active = false; window.clearInterval(timer); };
  }, [request]);
  if (!rows.length) return null;
  return <Card className="mb-5 p-5">
    <h2 className="flex items-center justify-between text-lg font-bold">New WhatsApp replies<span className="tabular-nums">{rows.length}</span></h2>
    <ul className="mt-2 max-h-80 divide-y overflow-y-auto">{rows.map((row) => <li key={row.candidate_id} className="py-2 text-sm">
      <a className="font-semibold text-blue-700 hover:underline" href={"/crm/candidates/" + row.candidate_id}>{row.candidate_name}</a>
      <span className="ml-1 text-xs text-slate-600">{row.candidate_code} · {time.format(new Date(row.created_at))}</span>
      <p className="break-words text-slate-700">{row.body}</p>
    </li>)}</ul>
  </Card>;
}

type Settings = { enabled: boolean; connected: boolean; monthly_limit: number; used: number };

export function WhatsAppSettings({ request }: { request: Request }) {
  const [data, setData] = useState<Settings>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const run = useCallback((input: Record<string, unknown>) => {
    setBusy(true);
    setError("");
    return request<Settings>("phase2_whatsapp_settings", input).then(setData).catch((reason) => setError(errorText(reason))).finally(() => setBusy(false));
  }, [request]);
  useEffect(() => { void run({}); }, [run]);
  return <Card className="mb-4 p-5">
    <h2 className="font-bold">WhatsApp Business number</h2>
    {data && <>
      <p className="mt-1 text-sm text-slate-600">{!data.connected ? "Not connected to Meta yet, so no message can be sent."
        : data.enabled ? "On. Recruiters can send messages from a candidate's page." : "Connected, but switched off."}</p>
      <p className="mt-2 text-sm"><b className="tabular-nums">{data.used}</b> of {data.monthly_limit} messages used this month. Meta charges you for messages; at the limit, sending stops until next month.</p>
      <form key={data.monthly_limit} className="mt-3 flex flex-wrap items-end gap-2" onSubmit={(event) => { event.preventDefault();
        void run({ monthly_limit: String(new FormData(event.currentTarget).get("monthly_limit")) }); }}>
        <label className="grid gap-1 text-sm">Monthly message limit<Input type="number" name="monthly_limit" min={0} max={20000} required defaultValue={data.monthly_limit} /></label>
        <Button type="submit" variant="outline" disabled={busy}>Save limit</Button>
        <Button type="button" variant={data.enabled ? "outline" : "default"} disabled={busy || (!data.connected && !data.enabled)}
          onClick={() => void run({ enabled: !data.enabled })}>{data.enabled ? "Switch off" : "Switch on"}</Button>
      </form>
    </>}
    {error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
  </Card>;
}
