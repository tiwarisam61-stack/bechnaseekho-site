import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { CrmLoader } from "@/components/crm/crm-loader";
import type { crmRequest } from "@/lib/crm-api";

// Refer a friend: the candidate's own link, and the list of friends who filled in a form.

type Request = typeof crmRequest;
type Referral = { code: string | null; friends: number; joined: number; referred_by: { code: string; name: string | null; id: string | null } | null };
const errorText = (reason: unknown) => (reason instanceof Error ? reason.message : "This operation failed.");
const person = (name: string | null | undefined, code: string, id: string | null | undefined) => id
  ? <a className="font-medium text-blue-700 hover:underline" href={"/crm/candidates/" + id}>{name}</a> : <span>{code}</span>;

export function ReferAFriend({ request, id }: { request: Request; id: string }) {
  const [data, setData] = useState<Referral>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState("");
  const run = useCallback(async (action?: "start" | "stop") => {
    setBusy(true);
    setError("");
    setCopied("");
    try { setData(await request<Referral>("phase2_referral", { id, ...(action ? { action } : {}) })); }
    catch (reason) { setError(errorText(reason)); }
    setBusy(false);
  }, [request, id]);
  useEffect(() => { void run(); }, [run]);
  const link = data?.code ? `${window.location.origin}/refer/${data.code}` : "";
  const words = `Hello, if any of your friends are looking for a job, please share this link with them. They can fill in their details and our team will call them.\n\n${link}\n\nTeam Bechnaseekho`;
  async function copy(text: string, what: string) {
    try { await navigator.clipboard.writeText(text); setCopied(what + " copied."); }
    catch { setError("It could not be copied. Select the link and copy it yourself."); }
  }
  return <Card className="p-5">
    <h2 className="font-bold">Refer a friend</h2>
    {data?.referred_by && <p className="mt-2 text-sm">Referred by {person(data.referred_by.name, data.referred_by.code, data.referred_by.id)}</p>}
    {!data ? !error && <p className="mt-2 text-sm text-slate-600">Loading…</p> : <>
      <p className="mt-2 text-sm text-slate-600">{data.friends > 0 ? `${data.friends} ${data.friends === 1 ? "friend" : "friends"} added, ${data.joined} joined.`
        : "Share this candidate's link. A friend who fills in the form becomes a new lead."}</p>
      {link ? <div className="mt-3 grid gap-2">
        <Input readOnly value={link} aria-label="Referral link" onFocus={(event) => event.target.select()} />
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" onClick={() => void copy(words, "Message")}>Copy message</Button>
          <Button type="button" size="sm" variant="outline" onClick={() => void copy(link, "Link")}>Copy link</Button>
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void run("stop")}>Turn off link</Button>
        </div>
      </div> : <Button className="mt-3" type="button" size="sm" disabled={busy} onClick={() => void run("start")}>Create link</Button>}
    </>}
    {copied && <p className="mt-2 text-sm text-emerald-800" role="status">{copied}</p>}
    {error && <p className="mt-2 text-sm text-red-700" role="alert">{error}</p>}
  </Card>;
}

type Row = { id: string; created_at: string; outcome: "created" | "exists" | "do_not_call"; friend_code: string | null; friend_name: string | null; friend_id: string | null;
  referrer_code: string; referrer_name: string | null; referrer_id: string | null; recruiter: string | null; stage: string | null };
const day = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });
const notAdded = { exists: "Already in the CRM, not added again", do_not_call: "Asked not to be called, not added" };

export function Referrals({ request }: { request: Request }) {
  const [rows, setRows] = useState<Row[]>();
  const [error, setError] = useState("");
  const load = useCallback(() => request<Row[]>("phase2_referrals", {}).then((value) => { setRows(value); setError(""); })
    .catch((reason) => setError(errorText(reason))), [request]);
  useEffect(() => { void load(); }, [load]);
  const added = (rows ?? []).filter((row) => row.outcome === "created");
  const count = (stage: string) => added.filter((row) => row.stage === stage).length;
  return <>
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Referrals</h1>
        <p className="text-sm text-slate-600">Friends who filled in a candidate's referral form. Create a link on the candidate's page, under Refer a friend.</p>
      </div>
      <Button type="button" variant="outline" onClick={() => void load()}>Refresh</Button>
    </div>
    {error && <p role="alert" className="mb-3 text-red-700">{error}</p>}
    {!rows ? !error && <CrmLoader label="Loading referrals…" /> : !rows.length ? <p className="text-sm text-slate-600">No friend has filled in a form yet.</p> : <>
      <p className="mb-3 text-sm"><b className="tabular-nums">{added.length}</b> added as leads · <b className="tabular-nums">{count("Interview")}</b> in interviews · <b className="tabular-nums">{count("Selected")}</b> selected · <b className="tabular-nums">{count("Joined")}</b> joined</p>
      <Card className="overflow-x-auto p-0">
        <table className="w-full min-w-[640px] text-left text-sm">
          <thead className="bg-slate-50 text-slate-700"><tr>{["Date", "Friend", "Referred by", "Recruiter", "Status"].map((name) => <th key={name} className="px-4 py-3 font-semibold">{name}</th>)}</tr></thead>
          <tbody className="divide-y">{rows.map((row) => <tr key={row.id}>
            <td className="whitespace-nowrap px-4 py-3">{day.format(new Date(row.created_at))}</td>
            <td className="px-4 py-3">{row.friend_code ? person(row.friend_name, row.friend_code, row.friend_id) : "—"}</td>
            <td className="px-4 py-3">{person(row.referrer_name, row.referrer_code, row.referrer_id)}</td>
            <td className="px-4 py-3">{row.outcome === "created" ? row.recruiter ?? "Not assigned" : "—"}</td>
            <td className="px-4 py-3">{row.outcome === "created" ? <span className={row.stage === "Joined" ? "font-semibold text-emerald-800" : ""}>{row.stage}</span>
              : <span className="text-slate-600">{notAdded[row.outcome]}</span>}</td>
          </tr>)}</tbody>
        </table>
      </Card>
    </>}
  </>;
}
