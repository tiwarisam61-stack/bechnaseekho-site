import { useEffect, useState } from "react";
import { Card } from "@/components/ui/card";
import type { crmRequest } from "@/lib/crm-api";

type Request = typeof crmRequest;

type Backup = { last_at: string | null; bytes: number | null; files: number | null; copies: number | null; candidates: number | null; late: boolean; error: string | null };
const when = (value: string) => new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(value));

function useBackup(request: Request) {
  const [data, setData] = useState<Backup>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let current = true;
    request<Backup>("phase2_backup_status", {}).then((value) => { if (current) setData(value); }).catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [request]);
  return { data, failed };
}

/** On Management's dashboard: only when the nightly backup is overdue. */
export function BackupWarning({ request }: { request: Request }) {
  const { data } = useBackup(request);
  if (!data?.late) return null;
  return <p role="alert" className="mb-4 rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800">
    <b>CRM backup is overdue.</b> {data.last_at ? `The last good backup was on ${when(data.last_at)}.` : "No backup has been made yet."}{data.error && ` Last problem: ${data.error}.`}
  </p>;
}

/** In Settings. */
export function BackupStatus({ request }: { request: Request }) {
  const { data, failed } = useBackup(request);
  return <Card className="mb-4 p-5">
    <h2 className="font-bold">Nightly backup</h2>
    {data && <>
      <p className={`mt-1 text-sm ${data.late ? "font-semibold text-red-700" : "text-slate-600"}`}>
        {data.last_at ? `Last good backup: ${when(data.last_at)}${data.late ? " (overdue)" : ""}` : "No backup has been made yet."}</p>
      {data.last_at && <p className="mt-1 text-sm">{data.candidates?.toLocaleString("en-IN")} candidates and {data.files} files, {((data.bytes ?? 0) / 1048576).toFixed(1)} MB. {data.copies} {data.copies === 1 ? "night" : "nights"} kept (up to 14).</p>}
      {data.error && <p className="mt-1 text-sm text-red-700">Last try failed: {data.error}. It is tried again every hour.</p>}
      <p className="mt-2 text-xs text-slate-500">Made every night after 2:00 AM and stored locked, outside the database. Only your backup key file opens it.</p>
    </>}
    {failed && <p role="alert" className="mt-2 text-sm text-red-700">The backup status could not be loaded.</p>}
  </Card>;
}
