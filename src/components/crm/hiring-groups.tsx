import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import type { crmRequest } from "@/lib/crm-api";
import { CrmLoader } from "@/components/crm/crm-loader";

type Request = typeof crmRequest;
type Staff = { uid: string; name: string; role: "leader" | "recruiter" };
type Group = {
  id: string; code: string; name: string; leader: string | null; leader_name: string | null;
  status: "active" | "paused" | "archived"; cities: string[]; states: string[];
  daily_limit: number; priority: number; rules: Record<string, string[]>;
  recruiters: { uid: string; name: string; available: boolean }[];
  history: { id: number; action: string; actor: string; created_at: string; details: { reason?: string } }[];
};
type GroupList = { groups: Group[]; staff: Staff[] };
type Review = { id: string; name: string; city: string | null; state: string | null; preferred_location: string | null; review_reason: string };
type Report = {
  group_id: string; name: string; recruiter_name: string; leads: number; available: number; assigned: number;
  unassigned: number; fresh: number; calls: number; connected: number; followups: number; resumes: number;
  interviews: number; joinings: number; selected_current: number; talk_seconds: number | null;
  linked_registrations: number;
};

const ruleLabels = {
  qualification: "Qualifications", experience: "Experience values", preferred_company: "Preferred companies",
  preferred_role: "Job roles", hiring_process: "Hiring processes",
};
const reviewLabels: Record<string, string> = {
  no_match: "No matching group", ambiguous: "Multiple matching groups",
  capacity_or_absence: "No available recruiter with capacity", not_callable: "Calling eligibility needs review",
};
const selectClass = "w-full rounded-lg border bg-white px-3 py-2 text-sm";
const split = (value: FormDataEntryValue | null) => String(value ?? "").split(",").map((part) => part.trim()).filter(Boolean);

function useGroups(request: Request, revision = 0) {
  const [data, setData] = useState<GroupList>();
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    void request<GroupList>("hiring_groups_list", {}).then(
      (value) => { if (active) { setData(value); setError(""); } },
      () => { if (active) setError("Hiring Groups could not be loaded."); },
    );
    return () => { active = false; };
  }, [request, revision]);
  return { data, error };
}

function GroupForm({ group, staff, onSave }: {
  group?: Group; staff: Staff[]; onSave: (operation: string, input: Record<string, unknown>) => Promise<boolean>;
}) {
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const rules = Object.fromEntries(Object.keys(ruleLabels).map((key) => [key, split(fields.get(key))])
      .filter(([, values]) => values.length));
    await onSave("hiring_groups_save", {
      group_id: group?.id, code: fields.get("code"), name: fields.get("name"),
      leader: fields.get("leader"), status: fields.get("status"), recruiters: fields.getAll("recruiters"),
      cities: split(fields.get("cities")), states: split(fields.get("states")), rules,
      daily_limit: Number(fields.get("daily_limit")), priority: Number(fields.get("priority")),
    });
  }
  return <form onSubmit={(event) => void submit(event)} className="mt-4 grid gap-3 md:grid-cols-2">
    <label className="text-sm">Group name<Input name="name" defaultValue={group?.name} required maxLength={100} /></label>
    <label className="text-sm">Group code<Input name="code" defaultValue={group?.code} required pattern="[A-Za-z0-9-]{2,30}" /></label>
    <label className="text-sm">Team leader<select name="leader" className={selectClass} defaultValue={group?.leader ?? ""}>
      <option value="">Select leader</option>
      {staff.filter((person) => person.role === "leader").map((person) => <option key={person.uid} value={person.uid}>{person.name}</option>)}
    </select></label>
    <label className="text-sm">Status<select name="status" className={selectClass} defaultValue={group?.status ?? "paused"}>
      <option value="paused">Paused</option><option value="active">Active</option><option value="archived">Archived</option>
    </select></label>
    <label className="text-sm">Cities and preferred locations<Input name="cities" defaultValue={group?.cities.join(", ")} placeholder="Mumbai, Thane" /></label>
    <label className="text-sm">States<Input name="states" defaultValue={group?.states.join(", ")} placeholder="Separate with commas" /></label>
    <label className="text-sm">Daily fresh lead limit<Input name="daily_limit" type="number" min={1} max={500} defaultValue={group?.daily_limit ?? 30} required /></label>
    <label className="text-sm">Priority<Input name="priority" type="number" min={0} max={100} defaultValue={group?.priority ?? 0} required /></label>
    {Object.entries(ruleLabels).map(([key, label]) => <label key={key} className="text-sm">{label}
      <Input name={key} defaultValue={group?.rules[key]?.join(", ")} placeholder="Any, or enter comma-separated values" />
    </label>)}
    <fieldset className="md:col-span-2">
      <legend className="mb-1 text-sm">Recruiters</legend>
      <div className="flex flex-wrap gap-3">{staff.filter((person) => person.role === "recruiter").map((person) =>
        <label className="flex items-center gap-1 text-sm" key={person.uid}>
          <input type="checkbox" name="recruiters" value={person.uid} defaultChecked={group?.recruiters.some((r) => r.uid === person.uid)} />
          {person.name}
        </label>)}</div>
    </fieldset>
    <Button type="submit" className="w-fit">Save group</Button>
  </form>;
}

export function HiringGroups({ request, management }: { request: Request; management: boolean }) {
  const [revision, setRevision] = useState(0);
  const { data, error } = useGroups(request, revision);
  const [feedback, setFeedback] = useState("");
  const [busy, setBusy] = useState(false);
  const [review, setReview] = useState<Review[]>([]);
  const [report, setReport] = useState<Report[]>();
  const [filters, setFilters] = useState<Record<string, unknown>>({});
  const [destination, setDestination] = useState("");
  useEffect(() => {
    let active = true;
    void Promise.all([
      request<Review[]>("hiring_groups_review", {}),
      request<Report[]>("hiring_groups_report", filters),
    ]).then(([pending, rows]) => {
      if (active) { setReview(pending); setReport(rows); }
    }, () => { if (active) setFeedback("The review queue or report could not be loaded."); });
    return () => { active = false; };
  }, [request, revision, filters]);

  async function mutate(operation: string, input: Record<string, unknown>) {
    if (busy) return false;
    setBusy(true);
    setFeedback("");
    try {
      const result = await request<{ state?: string }>(operation, input);
      setFeedback(reviewLabels[result.state ?? ""] ?? "Hiring Groups updated.");
      setRevision((value) => value + 1);
      return true;
    } catch (failure) {
      setFeedback(failure instanceof Error ? failure.message : "The change could not be saved.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  function transfer(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void mutate("hiring_groups_transfer", Object.fromEntries(new FormData(event.currentTarget)));
  }
  const groups = data?.groups ?? [];
  const reports = ["Leads", "Available", "Assigned", "Unassigned", "Fresh", "Calls", "Connected", "Talk time", "Follow-ups", "Resumes",
    "Linked registrations", "Interviews", "Currently selected", "Joinings"];
  return <div className="grid gap-5">
    <h1 className="text-2xl font-bold">Hiring Groups</h1>
    {(error || feedback) && <p role="status" className="text-sm">{error || feedback}</p>}
    {management && data && <Card className="p-4"><details><summary className="cursor-pointer font-semibold">Create hiring group</summary>
      <GroupForm key={revision} staff={data.staff} onSave={mutate} /></details></Card>}
    {!data ? <CrmLoader label="Loading groups…" /> : groups.length === 0 ? <p>No hiring groups in your scope.</p> :
      <div className="grid gap-3 xl:grid-cols-3">{groups.map((group) => <Card key={group.id} className="p-4">
        <h2 className="text-lg font-semibold">{group.name}</h2>
        <p className="text-sm text-slate-600">{group.code} · {group.status} · {group.daily_limit} fresh leads/day</p>
        <p className="mt-2 text-sm">Team leader · {group.leader_name ?? "Unassigned"}</p>
        <p className="text-sm capitalize">{[...new Set([...group.cities, ...group.states])].join(", ") || "No locations configured"}</p>
        <ul className="mt-2 divide-y">{group.recruiters.map((person) => <li key={person.uid} className="flex items-center justify-between gap-2 py-2 text-sm">
          <span>{person.name} · {person.available ? "Available" : "Unavailable"}</span>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void mutate("hiring_groups_attendance", {
            group_id: group.id, recruiter: person.uid, available: !person.available,
          })}>{person.available ? "Mark unavailable" : "Mark available"}</Button>
        </li>)}</ul>
        {management && <details className="mt-3"><summary className="cursor-pointer text-sm font-semibold">Edit group</summary>
          <GroupForm key={revision} group={group} staff={data.staff} onSave={mutate} /></details>}
        {group.history.length > 0 && <details className="mt-3"><summary className="cursor-pointer text-sm font-semibold">History</summary>
          <ul className="mt-2 space-y-1 text-sm">{group.history.map((item) => <li key={item.id}>
            {item.action} · {item.actor} · {new Date(item.created_at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}
            {item.details.reason ? ` · ${item.details.reason}` : ""}
          </li>)}</ul></details>}
      </Card>)}</div>}
    <Card className="p-4">
      <h2 className="mb-3 font-semibold">Allocation review</h2>
      {review.length ? <ul className="divide-y">{review.map((lead) => <li className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm" key={lead.id}>
        <span>{lead.name} · {lead.preferred_location || [lead.city, lead.state].filter(Boolean).join(", ") || "No location"} · {reviewLabels[lead.review_reason] ?? lead.review_reason}</span>
        {management && <Button variant="outline" size="sm" disabled={busy} onClick={() => void mutate("hiring_groups_retry", { id: lead.id })}>Retry allocation</Button>}
      </li>)}</ul> : <p className="text-sm text-slate-600">No leads awaiting review.</p>}
      <details className="mt-3"><summary className="cursor-pointer text-sm font-semibold">Transfer or assign a lead</summary>
        <form onSubmit={transfer} className="mt-2 grid gap-2 md:grid-cols-2">
          <label className="text-sm">Candidate ID<Input name="id" required placeholder="CS-000001" /></label>
          <label className="text-sm">Group<select required name="group_id" className={selectClass} value={destination} onChange={(e) => setDestination(e.target.value)}>
            <option value="">Select group</option>{groups.filter((g) => g.status === "active").map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
          </select></label>
          <label className="text-sm">Recruiter<select required name="recruiter" className={selectClass} key={destination}>
            <option value="">Select recruiter</option>{groups.find((g) => g.id === destination)?.recruiters.filter((p) => p.available)
              .map((p) => <option key={p.uid} value={p.uid}>{p.name}</option>)}
          </select></label>
          <label className="text-sm">Reason<Input required name="reason" minLength={3} maxLength={500} /></label>
          <Button type="submit" disabled={busy} className="w-fit">Save allocation</Button>
        </form>
      </details>
    </Card>
    <Card className="overflow-auto p-4">
      <h2 className="mb-3 font-semibold">Group report</h2>
      <form className="mb-3 grid gap-2 md:grid-cols-4" onSubmit={(event) => {
        event.preventDefault();
        setFilters(Object.fromEntries([...new FormData(event.currentTarget)].filter(([, value]) => value !== "")));
      }}>
        <label className="text-sm">Group<select name="group_id" className={selectClass}><option value="">All groups</option>
          {groups.map((group) => <option value={group.id} key={group.id}>{group.name}</option>)}</select></label>
        <label className="text-sm">Recruiter<select name="recruiter" className={selectClass}><option value="">All recruiters</option>
          {[...new Map(groups.flatMap((group) => group.recruiters.map((person) => [person.uid, person] as const))).values()]
            .map((person) => <option value={person.uid} key={person.uid}>{person.name}</option>)}</select></label>
        {["location", "company", "process"].map((name) => <label key={name} className="text-sm capitalize">{name}<Input name={name} /></label>)}
        <label className="text-sm">From (IST)<Input type="date" name="from" /></label>
        <label className="text-sm">To (IST)<Input type="date" name="to" /></label>
        <Button type="submit" className="self-end">Apply filters</Button>
      </form>
      {report?.length ? <table className="w-full text-left text-sm">
        <thead><tr>{["Group", "Recruiter", ...reports, "Connection rate"].map((field) => <th key={field} className="p-2">{field}</th>)}</tr></thead>
        <tbody>{report.map((row) => <tr className="border-t" key={row.group_id + row.recruiter_name}>
          {[row.name, row.recruiter_name, row.leads, row.available, row.assigned, row.unassigned, row.fresh, row.calls, row.connected,
            row.talk_seconds == null ? "—" : `${Math.floor(row.talk_seconds / 60)}m ${row.talk_seconds % 60}s`,
            row.followups, row.resumes, row.linked_registrations, row.interviews, row.selected_current, row.joinings,
            row.calls ? `${Math.round(row.connected * 100 / row.calls)}%` : "—"]
            .map((value, index) => <td className="p-2" key={index}>{value}</td>)}
        </tr>)}</tbody>
      </table> : <p className="text-sm text-slate-600">No group activity for these filters.</p>}
    </Card>
  </div>;
}
