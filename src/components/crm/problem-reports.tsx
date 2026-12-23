import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type { crmRequest } from "@/lib/crm-api";

type Report = {
  id: string; recruiter: string; team?: string | null; message: string; app_version: string; phone_model: string;
  default_phone_app: boolean; created_at: string; closed_at?: string | null;
};
const time = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });
const errorText = (reason: unknown) => (reason instanceof Error ? reason.message : "This operation failed.");

// Management only: problems recruiters sent from the dialer (phase2_problem_reports). The server refuses other roles.
export function ProblemReports({ request }: { request: typeof crmRequest }) {
  const [data, setData] = useState<{ open: number; rows: Report[] }>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [showClosed, setShowClosed] = useState(false);
  const load = useCallback(() => request<{ open: number; rows: Report[] }>("phase2_problem_reports")
    .then((result) => { setData(result); setError(""); })
    .catch((reason) => setError(errorText(reason))), [request]);
  useEffect(() => { void load(); }, [load]);

  async function close(id: string) {
    setBusy(id);
    try {
      await request("phase2_problem_report_close", { id });
      await load();
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy("");
    }
  }

  const rows = data?.rows.filter((row) => showClosed || !row.closed_at) ?? [];
  const closed = data?.rows.some((row) => row.closed_at);
  return <Card className="mb-5 p-5" aria-labelledby="problem-reports-title">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 id="problem-reports-title" className="text-lg font-bold">Problems reported from the dialer{data ? ` (${data.open})` : ""}</h2>
      {closed && <Button type="button" size="sm" variant="outline" aria-pressed={showClosed}
        onClick={() => setShowClosed(!showClosed)}>{showClosed ? "Hide solved" : "Show solved"}</Button>}
    </div>
    {error && <p className="mt-2 text-sm text-red-700" role="alert">{error}</p>}
    {data && (rows.length ? <ul className="mt-3 divide-y">
      {rows.map((row) => <li key={row.id} className="flex flex-wrap items-start justify-between gap-3 py-3 text-sm">
        <div className="min-w-0 flex-1">
          <p className="whitespace-pre-wrap break-words font-medium">{row.message}</p>
          <p className="mt-1 text-slate-600">
            {row.recruiter}{row.team ? ` · ${row.team}` : ""} · {time.format(new Date(row.created_at))} · Dialer {row.app_version} · {row.phone_model}
            {!row.default_phone_app && " · Not the default calling app"}
          </p>
        </div>
        {row.closed_at ? <span className="rounded-full bg-emerald-100 px-2 py-1 text-xs font-medium text-emerald-900">Solved</span> :
          <Button type="button" size="sm" variant="outline" disabled={busy === row.id} onClick={() => void close(row.id)}>Mark solved</Button>}
      </li>)}
    </ul> : <p className="mt-2 text-sm text-slate-600">No open problems.</p>)}
  </Card>;
}
