import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Lock, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { crmRequest } from "@/lib/crm-api";

// The shared WhatsApp Business number. The server builds every message, checks consent and limits, and sends it.

type Request = typeof crmRequest;
const errorText = (reason: unknown) => (reason instanceof Error ? reason.message : "This operation failed.");
const time = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });
const selectStyle = "h-10 rounded-md border border-slate-300 bg-white px-3 text-sm";

type Choice = { key: string; language: "en" | "hi"; label: string; subject_id: string; preview: string };
type Message = { id: string; direction: "in" | "out"; body: string; status: string; error?: string | null; answers?: string | null; sent_by?: string | null; created_at: string };
type View = { enabled: boolean; connected: boolean; blocked: string | null; window_open: boolean; unread?: number; agreed: boolean; choices: Choice[];
  templates?: { key: string; label: string; approved: boolean }[]; messages: Message[] };
export type SendReply = { state: "sent" | "blocked" | "failed" | "unconfirmed"; reason?: string; error?: string };

export const blockText: Record<string, string> = {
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
const templateNeeds: Record<string, string> = {
  interview_details: "Needs an upcoming interview.",
  interview_reminder: "Needs an upcoming interview.",
  interview_missed: "Needs a last interview marked No-show.",
  joining_reminder: "Needs a saved joining date.",
  job_opening: "Needs an open job, no coming interview, and no job message in the last 24 hours. Not available if the candidate turned off WhatsApp job offers.",
};
// What the CRM did with a YES, by the template it answered.
const yesText: Record<string, string> = {
  job_opening: "Interested in the job. Call them now.",
  interview_details: "Interview confirmed",
  interview_reminder: "Interview confirmed",
  joining_reminder: "Joining confirmed on WhatsApp",
};
const statusText: Record<string, string> = { sending: "Not confirmed yet", sent: "Sent", delivered: "Delivered", read: "Read", failed: "Not sent" };

const whatsAppIcon = <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className="size-5"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z" /></svg>;
// An alert's link opens the candidate with the WhatsApp box already open.
const openHash = "#whatsapp";
const replyLink = (id: string) => "/crm/candidates/" + id + openHash;
// Sent when messages were read, so the alert's count drops at once.
const readEvent = "crm-whatsapp-read";

function UnreadBadge({ count }: { count: number }) {
  if (count < 1) return null;
  return <span className="absolute -right-2 -top-2 grid h-6 min-w-6 place-items-center rounded-full bg-red-600 px-1.5 text-xs font-bold tabular-nums text-white ring-2 ring-white">
    {count > 99 ? "99+" : count}<span className="sr-only"> new {count === 1 ? "message" : "messages"}</span></span>;
}

// Green, with WhatsApp's logo: the shared Business number. The plain "WhatsApp" button beside it is the recruiter's own phone.
export function WhatsAppButton({ request, id, unread, onOpened, onClosed }: {
  request: Request; id: string; unread: number; onOpened: () => void; onClosed: () => void;
}) {
  const [open, setOpen] = useState(() => typeof window !== "undefined" && window.location.hash === openHash);
  useEffect(() => {
    const show = () => { if (window.location.hash === openHash) setOpen(true); };
    window.addEventListener("hashchange", show);
    return () => window.removeEventListener("hashchange", show);
  }, []);
  function change(next: boolean) {
    setOpen(next);
    if (next) return onOpened();
    if (window.location.hash === openHash) window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
    onClosed();
  }
  return <Dialog open={open} onOpenChange={change}>
    <DialogTrigger asChild>
      <Button type="button" className="relative ml-2 bg-[#25D366] text-slate-950 hover:bg-[#1fb857]" title="Message from the company's WhatsApp number">
        {whatsAppIcon}
        CRM WhatsApp
        <UnreadBadge count={unread} />
      </Button>
    </DialogTrigger>
    <DialogContent className="max-h-[90vh] overflow-y-auto">
      <DialogHeader>
        <DialogTitle>CRM WhatsApp</DialogTitle>
        <DialogDescription>Sent from the company's WhatsApp number, not from your phone.</DialogDescription>
      </DialogHeader>
      <WhatsAppBox request={request} id={id} dialog />
    </DialogContent>
  </Dialog>;
}

// The box on the page only looks; the opened dialog, or a reply, marks the candidate's messages as read.
export function WhatsAppBox({ request, id, dialog = false, onUnread }: {
  request: Request; id: string; dialog?: boolean; onUnread?: (count: number) => void;
}) {
  const [view, setView] = useState<View>();
  const [picked, setPicked] = useState("");
  const [chosen, setLanguage] = useState<"en" | "hi">("en");
  const [text, setText] = useState("");
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [loadError, setLoadError] = useState("");
  const load = useCallback((read = dialog) => request<View>("phase2_whatsapp", { id, peek: !read })
    .then((next) => { setView(next); setLoadError(""); onUnread?.(next.unread ?? 0);
      if (read) window.dispatchEvent(new Event(readEvent)); })
    .catch((reason) => setLoadError(errorText(reason))), [request, id, dialog, onUnread]);
  const live = Boolean(view?.enabled && view.connected);
  useEffect(() => { onUnread?.(0); void load(); }, [load, onUnread]);
  useEffect(() => {
    if (!live) return;
    const refresh = () => { if (!document.hidden) void load(); };
    const timer = window.setInterval(refresh, 15_000);
    document.addEventListener("visibilitychange", refresh);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", refresh); };
  }, [live, load]);
  if (dialog && !view) return <p role="status" className={"text-sm " + (loadError ? "text-red-700" : "text-slate-600")}>{loadError || "Loading…"}</p>;
  if (!view || (!dialog && !live && !view.messages.length)) return null;

  // Only languages approved by Meta are offered.
  const languages = new Set(view.choices.map((item) => item.language));
  const language = languages.has(chosen) ? chosen : view.choices[0]?.language;
  const options = view.choices.filter((choice) => choice.language === language);
  const locked = (view.templates ?? []).filter((item) => !view.choices.some((other) => other.key === item.key));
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
      await load(true);
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(false);
    }
  }
  const blocked = !view.connected ? blockText.off : view.blocked && blockText[view.blocked];
  const Box = dialog ? "div" : Card;
  return <Box className={dialog ? "min-w-0" : "p-5"}>
    {!dialog && <h2 className="font-bold">CRM WhatsApp</h2>}
    {view.messages.length > 0 && <ul className="mt-3 grid max-h-96 gap-2 overflow-y-auto" aria-label="WhatsApp messages">
      {view.messages.map((message) => <li key={message.id} className={"max-w-[85%] rounded-lg p-3 text-sm " +
        (message.direction === "in" ? "justify-self-start bg-slate-100" : "justify-self-end bg-emerald-50")}>
        <p className="whitespace-pre-wrap break-words">{message.body}</p>
        <p className="mt-1 text-xs text-slate-600">{[time.format(new Date(message.created_at)), message.direction === "in" ? "Candidate" : message.sent_by,
          message.direction === "out" && statusText[message.status]].filter(Boolean).join(" · ")}</p>
        {message.answers && yesText[message.answers] && <p className="mt-1 text-xs font-semibold text-emerald-800">{yesText[message.answers]}</p>}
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
              {options.filter((other) => other.label === item.label).length > 1 && ` ${options.filter((other) => other.label === item.label).indexOf(item) + 1}`}</option>)}
          </select>
          {languages.size > 1 && <select aria-label="Language" className={selectStyle} value={language} disabled={busy} onChange={(event) => setLanguage(event.target.value as "en" | "hi")}>
            <option value="hi">हिन्दी</option><option value="en">English</option></select>}
        </div>
        {choice && <>
          <p className="whitespace-pre-wrap break-words rounded-lg border bg-slate-50 p-3 text-sm">{choice.preview}</p>
          <Button type="button" className="w-fit bg-emerald-600 text-white hover:bg-emerald-700" disabled={busy || !(view.agreed || agreed)}
            onClick={() => void send({ key: choice.key, language: choice.language, subject_id: choice.subject_id })}>{busy ? "Sending…" : "Send on WhatsApp"}</Button>
        </>}
      </div> : !view.window_open && <p className="text-sm text-slate-600">No message can be sent right now. You can also reply for 24 hours after the candidate writes.</p>}
      {locked.length > 0 && <ul className="divide-y rounded-lg border bg-slate-50 text-sm" aria-label="Messages that can't be sent yet">
        {locked.map((item) => <li key={item.key} className="flex items-start gap-2 p-3">
          <Lock aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-slate-500" />
          <span className="min-w-0"><span className="font-medium text-slate-800">{item.label}</span>
            <span className="block text-slate-600">{[!item.approved && "Waiting for WhatsApp's approval.", templateNeeds[item.key]].filter(Boolean).join(" ")}</span></span>
        </li>)}
      </ul>}
      {view.window_open && <form className="flex flex-wrap gap-2" onSubmit={(event: FormEvent) => { event.preventDefault(); if (text.trim()) void send({ text: text.trim() }); }}>
        <Input aria-label="Reply" className="min-w-56 flex-1" maxLength={1000} placeholder="Reply to the candidate" value={text} disabled={busy} onChange={(event) => setText(event.target.value)} />
        <Button type="submit" variant="outline" disabled={busy || !text.trim() || !(view.agreed || agreed)}>Send reply</Button>
      </form>}
    </div>}
    {note && <p role="status" className="mt-2 text-sm text-emerald-800">{note}</p>}
    {error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
  </Box>;
}

type Reply = { candidate_id: string; candidate_name: string; candidate_code?: string; body: string; answers?: string | null; unread?: number; created_at: string };

// At the top of every page: how many messages wait, who wrote, and a note when a new one arrives.
export function WhatsAppAlerts({ request }: { request: Request }) {
  const [rows, setRows] = useState<Reply[]>([]);
  const [fresh, setFresh] = useState<Reply>();
  const latest = useRef<string>(undefined);
  useEffect(() => {
    let active = true;
    const load = () => {
      if (document.hidden) return;
      request<Reply[]>("phase2_whatsapp_inbox", {}).then((value) => {
        if (!active) return;
        const newest = value[0];
        // Messages that waited before this page opened are only counted.
        if (newest && latest.current !== undefined && newest.created_at > latest.current) setFresh(newest);
        else setFresh((shown) => shown && value.some((row) => row.candidate_id === shown.candidate_id) ? shown : undefined);
        if (latest.current === undefined || (newest && newest.created_at > latest.current)) latest.current = newest?.created_at ?? "";
        setRows(value);
      }).catch(() => {});
    };
    load();
    const timer = window.setInterval(load, 30_000);
    document.addEventListener("visibilitychange", load);
    window.addEventListener(readEvent, load);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", load);
      window.removeEventListener(readEvent, load);
    };
  }, [request]);
  const total = rows.reduce((sum, row) => sum + (row.unread ?? 1), 0);
  return <>
    <Popover>
      <PopoverTrigger asChild>
        <Button type="button" size="sm" variant="outline" className="relative mr-1 text-emerald-700" aria-label={"CRM WhatsApp messages, " + total + " new"}
          title="New messages on the company's WhatsApp number">{whatsAppIcon}<UnreadBadge count={total} /></Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 max-w-[calc(100vw-2rem)] bg-white p-0 text-slate-900">
        <p className="border-b px-4 py-3 text-sm font-bold">New WhatsApp messages</p>
        {rows.length ? <ul className="max-h-96 divide-y overflow-y-auto">{rows.map((row) => <li key={row.candidate_id}>
          <a className="block px-4 py-3 text-sm hover:bg-slate-50" href={replyLink(row.candidate_id)}>
            <span className="flex items-center justify-between gap-2"><span className="min-w-0 truncate font-semibold text-blue-700">{row.candidate_name}</span>
              <span className="grid h-5 min-w-5 shrink-0 place-items-center rounded-full bg-red-600 px-1.5 text-xs font-bold tabular-nums text-white">{row.unread ?? 1}</span></span>
            <span className="line-clamp-2 break-words text-slate-700">{row.body}</span>
            <span className="text-xs text-slate-600">{row.candidate_code} · {time.format(new Date(row.created_at))}</span>
          </a></li>)}</ul> : <p className="px-4 py-3 text-sm text-slate-600">No new messages.</p>}
      </PopoverContent>
    </Popover>
    <div role="status" className="fixed bottom-4 right-4 z-40">
      {fresh && <div className="flex w-80 max-w-[calc(100vw-2rem)] items-start gap-2 rounded-lg border border-emerald-300 bg-white p-4 text-sm text-slate-900 shadow-lg">
        <a className="min-w-0 flex-1" href={replyLink(fresh.candidate_id)} onClick={() => setFresh(undefined)}>
          <span className="block break-words font-bold">New WhatsApp message from {fresh.candidate_name}</span>
          <span className="line-clamp-2 break-words text-slate-700">{fresh.body}</span>
          <span className="font-semibold text-blue-700">Open and reply</span>
        </a>
        <button type="button" aria-label="Close this alert" className="rounded p-1 text-slate-600 hover:bg-slate-100" onClick={() => setFresh(undefined)}><X aria-hidden="true" className="size-4" /></button>
      </div>}
    </div>
  </>;
}

// New replies on the dashboard; a reply leaves the list once its recruiter opens the CRM WhatsApp box or answers it.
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
      <a className="font-semibold text-blue-700 hover:underline" href={replyLink(row.candidate_id)}>{row.candidate_name}</a>
      <span className="ml-1 text-xs text-slate-600">{row.candidate_code} · {time.format(new Date(row.created_at))}</span>
      <p className="break-words text-slate-700">{row.body}</p>
      {row.answers && yesText[row.answers] && <p className="text-xs font-semibold text-emerald-800">{yesText[row.answers]}</p>}
    </li>)}</ul>
  </Card>;
}

// What happened to the automatic WhatsApp reminder for an interview or a joining.
const unanswered = "WhatsApp reminder sent, no reply. Call them.";
export const reminderText: Record<string, string> = {
  yes: "They said YES on WhatsApp.",
  sending: unanswered, sent: unanswered, delivered: unanswered, read: "WhatsApp reminder read, no reply. Call them.",
  replied: "They replied on WhatsApp, but not a plain YES. Read the reply.",
  consent: "No WhatsApp reminder: they have not agreed to messages. Call them.",
  stopped: "No WhatsApp reminder: they sent STOP. Call them.",
  not_sent: "The WhatsApp reminder did not go. Call them.",
};
type Counts = { sent: number; not_sent: number };
type Settings = { enabled: boolean; connected: boolean; monthly_limit: number; used: number; auto_reminder?: boolean; auto_joining?: boolean;
  reminders?: Counts; joining_reminders?: Counts };

function AutoReminder({ title, on, enabled, busy, counts, onChange, children }: {
  title: string; on: boolean; enabled: boolean; busy: boolean; counts?: Counts; onChange: (on: boolean) => void; children: ReactNode;
}) {
  return <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t pt-4 text-sm">
    <div className="min-w-0 max-w-2xl flex-1">
      <h3 className="font-semibold">{title}: {!on ? "off" : enabled ? "on" : "waiting, because WhatsApp is off"}</h3>
      <p className="text-slate-600">{children}</p>
      {counts && counts.sent + counts.not_sent > 0 &&
        <p className="mt-1">Last 24 hours: <b className="tabular-nums">{counts.sent}</b> sent, <b className="tabular-nums">{counts.not_sent}</b> not sent.</p>}
    </div>
    <Button type="button" variant={on ? "outline" : "default"} disabled={busy} aria-label={(on ? "Stop: " : "Start: ") + title} onClick={() => onChange(!on)}>
      {on ? "Stop reminders" : "Start reminders"}</Button>
  </div>;
}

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
      {data.auto_reminder !== undefined && <AutoReminder title="Automatic interview reminder" on={data.auto_reminder} enabled={data.enabled} busy={busy}
        counts={data.reminders} onChange={(on) => void run({ auto_reminder: on })}>
        Between 6:00 and 8:30 PM, tomorrow's interview candidates get the Interview reminder message. It goes only to
        candidates who agreed to WhatsApp messages, and each message counts in the monthly limit.</AutoReminder>}
      {data.auto_joining !== undefined && <AutoReminder title="Automatic joining reminder" on={data.auto_joining} enabled={data.enabled} busy={busy}
        counts={data.joining_reminders} onChange={(on) => void run({ auto_joining: on })}>
        Between 6:00 and 8:30 PM, selected candidates who join tomorrow get the Joining reminder message, under the same rules.
        It needs a joining date saved on the Selected page.</AutoReminder>}
    </>}
    {error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
  </Card>;
}
