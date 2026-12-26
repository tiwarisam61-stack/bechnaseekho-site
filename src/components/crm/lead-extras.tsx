import { useState, type FormEvent } from "react";
import { Mail, Phone, Pin } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import type { crmRequest } from "@/lib/crm-api";

// Missing details, mobile numbers and the pinned note on a lead's page. The server checks every save.

type Request = typeof crmRequest;
type Props = { request: Request; id: string; onSaved: () => void };
const errorText = (reason: unknown) => (reason instanceof Error ? reason.message : "This operation failed.");

function useSave(onSaved: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // The action returns a message when the server refused, or nothing when it saved.
  async function save(action: () => Promise<string | void>) {
    if (busy) return false;
    setBusy(true);
    setError("");
    try {
      const refused = await action();
      if (refused) { setError(refused); return false; }
      onSaved();
      return true;
    } catch (reason) {
      setError(errorText(reason));
      return false;
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, save };
}

const wantedDetails = [
  ["city", "City", ["Noida", "Greater Noida", "Delhi", "Gurgaon", "Ghaziabad", "Faridabad", "Mumbai", "Thane"]],
  ["preferred_role", "Job role", ["Customer Support", "Telesales", "Sales Executive", "Back Office", "Team Leader"]],
  ["expected_salary", "Expected salary", ["₹15,000 a month", "₹18,000 a month", "₹20,000 a month", "₹25,000 a month", "₹30,000 a month"]],
  ["experience", "Experience", ["Fresher", "6 months", "1 year", "2 years", "3 years", "5+ years"]],
] as const;

export function MissingDetails({ request, id, fields, onSaved }: Props & { fields: Record<string, string> }) {
  const { busy, error, save } = useSave(onSaved);
  const missing = wantedDetails.filter(([key]) => !fields[key]?.trim());
  if (!missing.length) return null;
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = Object.fromEntries([...new FormData(event.currentTarget)].filter(([, value]) => String(value).trim()));
    if (!Object.keys(values).length) return;
    void save(async () => { await request("update", { ...values, id }); });
  }
  return <Card className="mb-4 border-amber-200 bg-amber-50 p-4">
    <h2 className="font-semibold text-amber-950">Ask on this call: {missing.map(([, label]) => label.toLowerCase()).join(", ")}</h2>
    <form className="mt-2 flex flex-wrap items-end gap-3" onSubmit={submit}>
      {missing.map(([key, label, choices]) => <label key={key} className="grid gap-1 text-sm">{label}
        <Input name={key} list={`missing-${key}`} maxLength={80} autoComplete="off" className="w-44 bg-white" />
        <datalist id={`missing-${key}`}>{choices.map((choice) => <option key={choice} value={choice} />)}</datalist>
      </label>)}
      <Button size="sm" disabled={busy}>Save details</Button>
    </form>
    {error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
  </Card>;
}

const numberErrors: Record<string, string> = {
  invalid: "Enter a valid 10-digit Indian mobile number.",
  in_use: "This number is already on another lead, so it can't be added here.",
  do_not_call: "This lead or number is marked Do Not Call, so it can't be used.",
  limit: "This lead already has 4 mobile numbers.",
};

export function LeadContacts({ request, id, contacts, callNumber, editable, wrongNumber, onSaved }: Props & {
  contacts: { kind: string; value: string }[]; callNumber?: string | null; editable: boolean; wrongNumber: boolean;
}) {
  const { busy, error, save } = useSave(onSaved);
  const [adding, setAdding] = useState(false);
  const several = contacts.filter((contact) => contact.kind === "phone").length > 1;
  const use = (phone: string) => save(async () => {
    const { state } = await request<{ state: string }>("phase2_lead_number", { id, phone });
    if (state !== "saved") return numberErrors[state] ?? "This number could not be saved.";
  });
  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (await use(String(new FormData(event.currentTarget).get("phone") ?? ""))) setAdding(false);
  }
  return <>
    {contacts.length ? <dl className="grid gap-2">{contacts.map((contact) => {
      const Icon = contact.kind === "phone" ? Phone : Mail;
      return <div key={contact.value} className="flex min-w-0 items-center gap-3 rounded-lg bg-slate-50 px-3 py-2">
        <Icon aria-hidden="true" className="size-4 shrink-0 text-slate-500" />
        <div className="min-w-0 flex-1">
          <dt className="text-xs text-slate-600">{contact.kind === "phone" ? "Mobile" : "Email"}</dt>
          <dd className="break-words text-sm font-medium text-slate-950">{contact.value}</dd>
        </div>
        {contact.kind === "phone" && several && (contact.value === callNumber
          ? <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-900">Used for calls</span>
          : editable && <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void use(contact.value)}>Use for calls</Button>)}
      </div>;
    })}</dl> : <p className="text-sm text-slate-600">No contact details recorded.</p>}
    {editable && (adding
      ? <form className="mt-3 flex flex-wrap items-end gap-2" onSubmit={(event) => void add(event)}>
        <label className="grid gap-1 text-sm">New mobile number
          <Input name="phone" type="tel" inputMode="tel" required maxLength={20} autoComplete="off" autoFocus />
        </label>
        <Button size="sm" disabled={busy}>Save number</Button>
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setAdding(false)}>Cancel</Button>
        <p className="w-full text-xs text-slate-600">Calls and messages will go to the new number. The old one stays on the lead.</p>
      </form>
      : <Button type="button" size="sm" variant={wrongNumber ? "default" : "outline"} className="mt-3" onClick={() => setAdding(true)}>
        {wrongNumber ? "Add the correct number" : "Add another number"}</Button>)}
    {error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
  </>;
}

export type PinnedNoteValue = { body: string; author_name: string; updated_at: string };
const noteDay = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" });

export function PinnedNote({ request, id, note, onSaved }: Props & { note?: PinnedNoteValue | null }) {
  const { busy, error, save } = useSave(onSaved);
  const [editing, setEditing] = useState(false);
  const store = async (body: string) => {
    if (await save(async () => { await request("phase2_pinned_note", { id, body }); })) setEditing(false);
  };
  if (!editing && !note) return <Button type="button" size="sm" variant="outline" className="mb-4" onClick={() => setEditing(true)}>
    <Pin aria-hidden="true" className="size-4" /> Pin a note</Button>;
  return <Card className="mb-4 border-blue-200 bg-blue-50 p-4 text-sm">
    {editing ? <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => {
      event.preventDefault();
      void store(String(new FormData(event.currentTarget).get("body") ?? ""));
    }}>
      <label className="grid min-w-60 flex-1 gap-1">Pinned note
        <Input name="body" required maxLength={200} defaultValue={note?.body} placeholder="Only night shift, call after 6 PM…" autoFocus className="bg-white" />
      </label>
      <Button size="sm" disabled={busy}>Save note</Button>
      <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setEditing(false)}>Cancel</Button>
    </form> : note && <div className="flex flex-wrap items-start justify-between gap-2">
      <p className="min-w-0 flex-1 break-words"><Pin aria-hidden="true" className="mr-1 inline size-4 text-blue-700" /><b>{note.body}</b>
        <span className="ml-2 text-xs text-slate-600">{note.author_name}, {noteDay.format(new Date(note.updated_at))}</span></p>
      <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setEditing(true)}>Edit</Button>
      <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void store("")}>Remove</Button>
    </div>}
    {error && <p role="alert" className="mt-2 text-red-700">{error}</p>}
  </Card>;
}
