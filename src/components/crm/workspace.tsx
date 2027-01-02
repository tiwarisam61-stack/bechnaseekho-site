import { lazy, Suspense, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { CrmLoader } from "@/components/crm/crm-loader";
import {
  ChevronRight,
  ChevronDown,
  LayoutDashboard,
  Users,
  Upload,
  ShieldCheck,
  History,
  GitCompare,
  UserPlus,
  UserRoundCheck,
  Phone,
  Mail,
  UserRound,
  CalendarDays,
  BadgeCheck,
  Activity,
  BarChart3,
  AlarmClock,
  Target,
  PieChart,
  ClipboardList,
  CalendarCheck,
  Filter,
  Inbox,
  MessageCircle,
  ListTodo,
} from "lucide-react";
import { CandidateDeviceLog, CandidateOutcomeHistory, CallingCandidateDetails, CallingDashboard, ManualCall, StagingTestNumberApproval } from "@/components/crm/calling";
import { HiringGroups } from "@/components/crm/hiring-groups";
import { BulkRejectLeads, CandidateName, RejectCandidateLead, RejectedLeads } from "@/components/crm/rejected-leads";
import { callStatusFilters, callStatusLabel, LeadStatusBadge, LeadStatusCounts, leadStatuses, ListTotal, rejectedStatus, type LeadCounts } from "@/components/crm/lead-status";
import { CandidatePortalPanel } from "@/components/crm/candidate-portal";
import { WebsiteProfile } from "@/components/crm/website-profile";
import { DialerBrowserSignIn } from "@/components/crm/dialer-browser-sign-in";
import { DialerReport } from "@/components/crm/dialer-report";
import { ProblemReports } from "@/components/crm/problem-reports";
import { LeadRequests, LeadRequestsNotice, PendingWork, RequestLead, SendDetails, WeeklyProgress } from "@/components/crm/recruiter-work";
import { RefusalFields } from "@/components/crm/refusals";
import { BackupStatus, BackupWarning } from "@/components/crm/backup";
import { ReferAFriend, Referrals } from "@/components/crm/referrals";
import { UnknownNumbers, UnknownNumbersNotice } from "@/components/crm/whatsapp-unknown";
import { reminderText, WhatsAppAlerts, WhatsAppBox, WhatsAppButton, WhatsAppReplies, WhatsAppSettings } from "@/components/crm/whatsapp";
import { CandidateNoShowCheck, JoiningPlan, NoShowCheck, SelectedCandidates, type JoiningPlanData } from "@/components/crm/selected";
import { LeadContacts, MissingDetails, PinnedNote, type PinnedNoteValue } from "@/components/crm/lead-extras";
import { HiringFunnel, JoiningFollowups, OpeningPicker, RequirementsBoard, type Requirement } from "@/components/crm/hiring-pipeline";
import { downloadCsv, RecruiterScorecard, SourcePerformance, UntouchedLeads } from "@/components/crm/management-insights";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Sheet, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { CrmRequestError, crmRequest, uploadCrmResume } from "@/lib/crm-api";
import { callbackBookingWindow, callbackCalendarDate, callbackIndiaDateTime, callbackTimes, callbackTimeZone } from "@/lib/crm-callback";
import { firebaseChangeCrmPassword, firebaseSignInForCrm, firebaseSignOut } from "@/lib/firebase-auth";
import { candidateImportRow, csvCell, markSpreadsheetDuplicates, readSpreadsheet, safeSpreadsheetResumeLink, spreadsheetColumnIndex } from "@/lib/crm-spreadsheet";

type Request = typeof crmRequest;
type Session = { role: "management" | "leader" | "recruiter" | "marketing"; label: string; designation?: "manager" };
type Candidate = {
  id: string;
  name: string;
  city?: string;
  contact_status: string;
  lead_status?: string;
  restriction: string;
  ownership: string;
  recruiter?: string;
  created_at: string;
  team_leader?: string;
  assigned_recruiter?: string;
  mobile_numbers?: string[];
  external_candidate_id?: string;
  candidate_code?: string;
  state?: string;
  mail_ids?: string[];
  experience?: string;
  skills?: string;
  has_private_resume?: boolean;
  source_resume_url?: string;
};
type CandidateDetail = Candidate & {
  deletable?: boolean;
  fields: Record<string, string>;
  contacts: { kind: string; value: string }[];
  call_number?: string | null;
  pinned_note?: PinnedNoteValue | null;
  sources?: { kind: string; created_at: string }[];
  assignments: {
    id: number;
    recruiter: string;
    reason: string;
    started_at: string;
    ended_at: string | null;
    ended_reason?: string;
  }[];
  applications: { application_id: string; status: string }[];
};
type Recruiter = { uid: string; label: string; team: string };
type FounderTeamRow = Recruiter & {
  total: number;
  recruiters: (Recruiter & { assigned: number; contacted: number })[];
};
const stagingHandoffs = import.meta.env.DEV && import.meta.env.VITE_CRM_STAGING_LOCAL === "true";
const hostedStaging = import.meta.env.VITE_CRM_HOSTED_STAGING === "true";
const callingPilot = stagingHandoffs || hostedStaging;
const assignmentControls = stagingHandoffs || hostedStaging;
const CallbackCalendar = lazy(async () => ({ default: (await import("@/components/ui/calendar")).Calendar }));
type Dashboard = Record<
  | "total"
  | "fresh"
  | "contacted"
  | "unknown"
  | "assigned"
  | "unassigned"
  | "restricted"
  | "conflicts",
  number
> & { allocation: { label: string; count: number }[] };
type HistoryEntry = {
  id: string;
  filename: string;
  total: number;
  created_at: string;
  outcomes: { row: number; outcome: string }[];
  archivable?: number;
  archived_from_batch?: number;
  deletable?: number;
};

const statuses = [
  "Status Unknown",
  "Not Called",
  ...(stagingHandoffs ? ["Answered"] : []),
  "Not Answered",
  "Busy",
  "Callback Requested",
  "Interested",
  "Not Interested",
  "Not Looking for Job",
  "Wrong Number",
  "Do Not Call",
];
const options = [
  "Screening Pending",
  "Eligible",
  "Not Eligible",
  "Interview Scheduled",
  "Interview Not Attended",
  "Interview Attended",
  "Feedback Pending",
  "Rejected",
  "Selected",
  "Joining Pending",
  "Joined",
  "Offer Declined",
  "Candidate Dropped",
];
const metrics = [
  ["total", "Total candidates"],
  ["fresh", "Fresh candidates"],
  ["contacted", "Previously contacted"],
  ["unknown", "Unknown status"],
  ["assigned", "Assigned"],
  ["unassigned", "Unassigned"],
  ["restricted", "Restricted"],
  ["conflicts", "Duplicate conflicts"],
] as const;
const selectStyle =
  "min-h-10 rounded-md border border-slate-300 bg-white px-3 text-sm text-slate-800";
const textStyle = "text-sm text-slate-600";
const candidateRefreshMs = 3000;
const noRequest = (async () => null) as unknown as Request;

function useLoad<T>(request: Request, operation: string, input = "", refreshMs = 0) {
  const [data, setData] = useState<T>();
  const [failure, setFailure] = useState<unknown>();
  const [pending, setPending] = useState(true);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let active = true;
    let timer: number | undefined;
    async function load(initial: boolean) {
      if (initial) {
        setPending(true);
        setFailure(undefined);
      }
      try {
        if (initial || document.visibilityState === "visible") {
          const result = await request<T>(operation, input ? JSON.parse(input) : {});
          if (active) {
            setData(result);
            setFailure(undefined);
          }
        }
      } catch (reason) {
        if (active && (initial || (reason instanceof CrmRequestError &&
          [401, 403, 404].includes(reason.status)))) {
          setFailure(reason);
          setData(undefined);
        }
      } finally {
        if (active) {
          if (initial) setPending(false);
          if (refreshMs) timer = window.setTimeout(() => void load(false), refreshMs);
        }
      }
    }
    void load(true);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [request, operation, input, version, refreshMs]);
  return {
    data,
    error: failure === undefined ? "" : errorText(failure),
    status: failure instanceof CrmRequestError ? failure.status : undefined,
    pending,
    setData,
    reload: () => setVersion((value) => value + 1),
  };
}

function errorText(error: unknown) {
  return error instanceof Error ? error.message : "This operation failed.";
}
function message(text: string) {
  // Loading states show the animated BechNaSeekho logo; errors and empty states stay plain text.
  if (/^(Loading|Checking your access)/.test(text)) return <CrmLoader label={text} />;
  return (
    <p role="status" className="my-3 text-sm text-slate-700">
      {text}
    </p>
  );
}
function date(value: string) {
  return new Date(value).toLocaleString();
}
function lead(session: Session) {
  return session.role === "management" || session.role === "leader";
}

function EmployeeLogin({ denied, onSignedIn }: { denied: boolean; onSignedIn: () => void }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const fields = new FormData(event.currentTarget);
    setPending(true);
    setError("");
    try {
      await firebaseSignInForCrm(String(fields.get("email") ?? "").trim(), String(fields.get("password") ?? ""));
      onSignedIn();
    } catch {
      setError("Sign-in failed. Check your employee credentials or contact your CRM administrator.");
    } finally {
      setPending(false);
    }
  }

  return (
    <form className="mt-5 grid gap-4" onSubmit={submit}>
      <h2 className="text-lg font-semibold">Employee sign-in</h2>
      {denied && (
        <p role="status" className="text-sm text-slate-700">
          This account does not currently have approved CRM access. Contact your CRM administrator
          or sign in with another employee account.
        </p>
      )}
      <label className="grid gap-1 text-sm font-medium">
        Employee email
        <Input name="email" type="email" autoComplete="username" required />
      </label>
      <label className="grid gap-1 text-sm font-medium">
        Password
        <Input name="password" type="password" autoComplete="current-password" required />
      </label>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      <Button type="submit" disabled={pending}>{pending ? "Signing in…" : "Sign in to CRM"}</Button>
    </form>
  );
}

export function CrmWorkspace({ path = "/crm", request = crmRequest }: { path?: string; request?: Request }) {
  if (hostedStaging && path === "/crm/dialer-sign-in") return <DialerBrowserSignIn />;
  return <CrmEmployeeWorkspace path={path} request={request} />;
}

function CrmEmployeeWorkspace({
  path = "/crm",
  request = crmRequest,
}: {
  path?: string;
  request?: Request;
}) {
  const session = useLoad<Session>(request, "session");
  const [signedInHere, setSignedInHere] = useState(false);
  const [resumedWork, setResumedWork] = useState(false);
  const [resumeError, setResumeError] = useState("");
  const [resumeAttempt, setResumeAttempt] = useState(0);
  const entry = path === "/crm" || path === "/crm/login";
  const shouldResumeWork = signedInHere && callingPilot && request === crmRequest &&
    session.data?.role === "recruiter" && !resumedWork;
  useEffect(() => {
    if (!shouldResumeWork) return;
    let current = true;
    async function resumeWork() {
      setResumeError("");
      try {
        const availability = await request<{ status: string }>("phase2_my_availability");
        if (!current) return;
        if (availability.status !== "available") {
          const updated = await request<{ status: string }>("phase2_set_availability", { status: "available" });
          if (updated.status !== "available") throw new Error("Availability was not restored.");
        }
        if (current) setResumedWork(true);
      } catch (error) {
        if (!current) return;
        if (error instanceof CrmRequestError && [403, 404].includes(error.status))
          setResumedWork(true);
        else setResumeError("You’re signed in, but the CRM couldn’t mark you Available.");
      }
    }
    void resumeWork();
    return () => { current = false; };
  }, [request, resumeAttempt, shouldResumeWork]);

  const redirectToDashboard = request === crmRequest && !!session.data &&
    (entry || signedInHere) && !shouldResumeWork;
  useEffect(() => {
    if (redirectToDashboard && path !== "/crm/dashboard") window.location.replace("/crm/dashboard");
  }, [path, redirectToDashboard]);

  if (shouldResumeWork) return (
    <main className="mx-auto max-w-xl p-8">
      <Card className="p-8">
        <h1 className="text-2xl font-bold">CareerSync CRM</h1>
        {resumeError ? (
          <>
            <p className="my-3 text-sm text-red-700" role="alert">{resumeError}</p>
            <Button type="button" onClick={() => setResumeAttempt((attempt) => attempt + 1)}>Retry</Button>
          </>
        ) : message("Restoring your availability…")}
      </Card>
    </main>
  );

  if (!session.data)
    return (
      <main className="mx-auto max-w-xl p-8">
        <Card className="p-8">
          <h1 className="text-2xl font-bold">CareerSync CRM</h1>
          {session.pending ? (
            <CrmLoader label="Checking your access…" size="large" />
          ) : session.status === 401 || session.status === 403 ? (
            <EmployeeLogin
              denied={session.status === 403}
              onSignedIn={() => {
                setSignedInHere(true);
                session.reload();
              }}
            />
          ) : (
            <>
              {message(session.error || "The CRM service is unavailable.")}
              <Button type="button" variant="outline" onClick={session.reload}>Retry access check</Button>
            </>
          )}
        </Card>
      </main>
    );
  const person = session.data;
  // `request` is the CRM API caller, not a Fetch Request, so read the query from the browser address.
  // This only picks the reduced form layout; the server still authorises every save.
  const joinedForm = typeof window !== "undefined" &&
    new URLSearchParams(window.location.search).get("joined") === "1";
  if (person.designation === "manager") return <ProcessManager request={request} person={person} path={path} />;
  const founderView = stagingHandoffs && person.role === "management";
  type NavItem = readonly [string, string, typeof Activity];
  const nav: ReadonlyArray<NavItem> = [
    ["/crm/dashboard", "Dashboard", LayoutDashboard],
    ...(callingPilot && person.role !== "marketing" && person.role !== "management" ? ([["/crm/calling", "Calling & Follow-ups", Phone]] as const) : []),
    ...(person.role === "leader"
      ? ([["/crm/my-team", "My Team", Users], ["/crm/member-leads", "Member’s Leads", UserRoundCheck]] as const)
      : founderView
        ? ([["/crm/candidates", "Candidates", Users], ["/crm/my-team", "My Team", UserRoundCheck]] as const)
        : ([["/crm/candidates", "Candidates", Users], ["/crm/my-candidates", "My Candidates", UserRoundCheck]] as const)),
    ...((callingPilot && person.role === "recruiter" ? [["/crm/pending-work", "Pending work", ListTodo], ["/crm/candidates/new", "Add Candidate", UserPlus]]
      : callingPilot && person.role === "management" ? [["/crm/lead-requests", "Lead requests", Inbox], ["/crm/whatsapp-unknown", "Unknown numbers", MessageCircle]] : []) as NavItem[]),
    ...(callingPilot && (person.role === "recruiter" || person.role === "management") ? ([["/crm/interviews", "Interviews", CalendarDays]] as const) : []),
    ...(callingPilot && (person.role === "recruiter" || person.role === "management") ? ([
      ["/crm/joined-candidates", "Joined Candidates", BadgeCheck],
    ] as const) : []),
    ...(lead(person)
      ? ([
          ["/crm/candidates/import", "Bulk Import", Upload],
          ["/crm/allocations", "Allocations", Users],
          ["/crm/duplicates", "Duplicate Review", GitCompare],
          ["/crm/import-history", "Import History", History],
        ] as const)
      : []),
    ...(person.role === "management"
      ? ([["/crm/settings", "Settings & Audit", ShieldCheck]] as const)
      : []),
    ...(callingPilot && person.role !== "marketing" ? ([["/crm/referrals", "Referrals", UserPlus]] as NavItem[]) : []),
    ...(callingPilot && lead(person) ? ([["/crm/real-time", "Real Time Panel", Activity]] as const) : []),
    ...(callingPilot && lead(person) ? ([["/crm/dialer-report", "Dialer report", BarChart3]] as const) : []),
    ...(callingPilot && lead(person) ? ([["/crm/untouched-leads", "Untouched leads", AlarmClock]] as const) : []),
    ...(callingPilot && lead(person) ? ([["/crm/scorecard", "Scorecard", Target]] as const) : []),
    ...(callingPilot && person.role === "management" ? ([["/crm/lead-sources", "Lead sources", PieChart]] as const) : []),
    ...(callingPilot && (lead(person) || person.role === "recruiter") ? ([["/crm/requirements", "Requirements", ClipboardList]] as const) : []),
    ...(callingPilot && lead(person) ? ([["/crm/hiring-funnel", "Hiring funnel", Filter]] as const) : []),
    ...(callingPilot && (lead(person) || person.role === "recruiter") ? ([["/crm/selected", "Selected candidates", UserRoundCheck], ["/crm/joining-followups", "Joining follow-ups", CalendarCheck]] as const) : []),
    ...(hostedStaging && lead(person) ? ([["/crm/hiring-groups", "Hiring Groups", Users]] as const) : []),
    ...(hostedStaging && lead(person) ? ([["/crm/rejected-leads", "Rejected leads", History]] as const) : []),
  ] as const;
  let content: ReactNode;
  if (entry || path === "/crm/dashboard")
    content = <>
      {hostedStaging && person.role === "management" && <BackupWarning request={request} />}
      <Overview request={request} role={person.role} />
    </>;
  else if (callingPilot && lead(person) && path === "/crm/real-time")
    content = <RealTimePanel request={request} />;
  else if (callingPilot && lead(person) && path === "/crm/dialer-report")
    content = <>
      {person.role === "management" && <ProblemReports request={request} />}
      <DialerReport request={request} canApproveApp={hostedStaging && person.role === "management"} />
    </>;
  else if (callingPilot && lead(person) && path === "/crm/untouched-leads")
    content = <UntouchedLeads request={request} management={person.role === "management"} />;
  else if (callingPilot && lead(person) && path === "/crm/scorecard")
    content = <RecruiterScorecard request={request} management={person.role === "management"} />;
  else if (callingPilot && (lead(person) || person.role === "recruiter") && path === "/crm/requirements")
    content = <RequirementsBoard request={request} management={person.role === "management"} recruiter={person.role === "recruiter"} />;
  else if (callingPilot && lead(person) && path === "/crm/hiring-funnel")
    content = <HiringFunnel request={request} />;
  else if (callingPilot && (lead(person) || person.role === "recruiter") && path === "/crm/joining-followups")
    content = <JoiningFollowups request={request} />;
  else if (callingPilot && (lead(person) || person.role === "recruiter") && path === "/crm/selected")
    content = <SelectedCandidates request={request} recruiter={person.role === "recruiter"} />;
  else if (callingPilot && person.role === "management" && path === "/crm/lead-sources")
    content = <SourcePerformance request={request} />;
  else if (hostedStaging && lead(person) && path === "/crm/hiring-groups")
    content = <HiringGroups request={request} management={person.role === "management"} />;
  else if (hostedStaging && lead(person) && path === "/crm/rejected-leads")
    content = <RejectedLeads request={request} canReassign={person.role === "management"} />;
  else if (callingPilot && path === "/crm/calling" && person.role !== "marketing" && person.role !== "management")
    content = <CallingDashboard request={request} role={person.role} />;
  else if (callingPilot && person.role === "management" && path === "/crm/interviews")
    content = <AllInterviews request={request} />;
  else if (callingPilot && ((person.role === "recruiter" && path === "/crm/interviews") ||
    ((person.role === "recruiter" || person.role === "management") && path === "/crm/joined-candidates")))
    content = <RecruitmentPipeline key={path} request={request} joined={path === "/crm/joined-candidates"} canAddCandidate={person.role === "management"} />;
  else if (founderView && (path === "/crm/my-team" || path.startsWith("/crm/my-team/") || path === "/crm/my-candidates"))
    content = <FounderTeam request={request} person={person} path={path} />;
  else if (founderView && path === "/crm/candidates")
    content = <CandidateList key={path} request={request} path={path} person={person} incoming />;
  else if (founderView && path === "/crm/archived-leads")
    content = <ArchivedLeads request={request} />;
  else if (person.role === "leader" && (path === "/crm/my-team" || path === "/crm/candidates"))
    content = <><Title title="My Team" /><TeamRecruiters request={request} /></>;
  else if (person.role === "leader" && (
    path === "/crm/my-candidates" || path === "/crm/member-leads" || path.startsWith("/crm/member-leads/")
  ))
    content = (
      <>
        <Title title="Member’s Leads" />
        <TeamRecruiters request={request} leads={{
          person,
          selected: path.startsWith("/crm/member-leads/") ? path.slice("/crm/member-leads/".length) : "",
        }} />
      </>
    );
  else if (callingPilot && person.role === "recruiter" && path === "/crm/candidates")
    content = <RecruiterLeadQueue request={request} person={person} />;
  else if (
    path === "/crm/candidates" ||
    path === "/crm/my-candidates" ||
    path === "/crm/allocations"
  ) {
    content = <CandidateList key={path} request={request} path={path} person={person} />;
  } else if (path === "/crm/pending-work" && callingPilot && person.role === "recruiter") {
    content = <PendingWork request={request} />;
  } else if (path === "/crm/lead-requests" && callingPilot && person.role === "management") {
    content = <LeadRequests request={request} />;
  } else if (path === "/crm/referrals" && callingPilot && person.role !== "marketing") {
    content = <Referrals request={request} />;
  } else if (path === "/crm/whatsapp-unknown" && callingPilot && person.role === "management") {
    content = <UnknownNumbers request={request} />;
  } else if (path === "/crm/candidates/new" && callingPilot && person.role === "recruiter") {
    content = <Manual request={request} numbered={false} own />;
  } else if (path === "/crm/candidates/new" && (lead(person) || person.role === "marketing")) {
    content = <Manual request={request} numbered={(stagingHandoffs && lead(person)) || (hostedStaging && person.role === "management")} joined={joinedForm} />;
  } else if (path === "/crm/candidates/import" && lead(person))
    content = <Imports request={request} googleSheetEnabled={founderView} />;
  else if (path === "/crm/import-history" && lead(person))
    content = <ImportHistory request={request} canArchive={founderView} />;
  else if (path === "/crm/duplicates" && lead(person)) content = <Duplicates request={request} />;
  else if (path === "/crm/settings" && person.role === "management")
    content = <Settings request={request} />;
  else if (path === "/crm/account" && request === crmRequest)
    content = <EmployeePassword />;
  else if (/^\/crm\/candidates\/[\da-f-]{36}$/i.test(path)) {
    const candidateId = path.split("/").at(-1)!;
    content = <Profile key={candidateId} request={request} person={person} id={candidateId} />;
  } else content = <Title title="Page unavailable" />;
  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 lg:grid lg:grid-cols-[244px_1fr]">
      <aside className="bg-[#112044] px-4 py-6 text-white lg:min-h-screen">
        <a href="/crm" className="flex items-center gap-3 px-2 pb-5">
          <img src="/crm-logo.png" alt="BechNaSeekho" width={36} height={36}
            className="h-9 w-9 shrink-0 rounded-lg bg-white object-contain p-0.5" />
          <span className="font-bold leading-tight">
            CareerSync CRM
            <span className="block text-xs font-normal text-blue-200">BechNaSeekho</span>
          </span>
        </a>
        <nav aria-label="CRM" className="flex flex-wrap gap-1 lg:flex-col">
          {nav.map(([href, label, Icon]) => {
            const active = path === href ||
              ((href === "/crm/member-leads" || href === "/crm/my-team") && path.startsWith(href + "/"));
            return (
              <a
                key={href}
                href={href}
                aria-current={active ? "page" : undefined}
                className={
                  (active ? "bg-white/15 text-white " : "text-blue-100 hover:bg-white/10 ") +
                  "flex items-center gap-2 rounded-md px-3 py-2.5 text-sm"
                }
              >
                <Icon size={17} />
                {label}
              </a>
            );
          })}
        </nav>
      </aside>
      <main className="min-w-0">
        <header className={callingPilot && person.role === "recruiter"
          ? "grid grid-cols-2 items-center gap-2 border-b bg-white px-5 py-4 lg:grid-cols-[1fr_auto_1fr] lg:px-9"
          : "flex flex-wrap items-center justify-between gap-2 border-b bg-white px-5 py-4 lg:px-9"}>
          <a href="/crm" className="flex items-center gap-2 text-sm font-semibold text-slate-700">
            Recruitment workspace <ChevronRight size={15} />
          </a>
          {callingPilot && person.role === "recruiter" && (
            <div className="col-span-2 row-start-2 justify-self-center lg:col-span-1 lg:col-start-2 lg:row-start-1">
              <RecruiterAvailability request={request} />
            </div>
          )}
          <div className="flex flex-wrap items-center justify-end gap-3 text-sm text-slate-600">
            {callingPilot && person.role === "recruiter" && <WhatsAppAlerts request={request} />}
            <span>{person.label} · {designation(person.role)}</span>
            {request === crmRequest && (
              <>
                <a className="font-semibold text-blue-700 hover:underline" href="/crm/account">
                  Change password
                </a>
                <EmployeeSignOut />
              </>
            )}
          </div>
        </header>
        <div className="mx-auto max-w-7xl p-5 lg:p-9">{content}</div>
      </main>
    </div>
  );
}

function EmployeeSignOut() {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function signOut() {
    setPending(true);
    setError("");
    const result = await firebaseSignOut();
    if (!result.error) {
      window.location.replace("/crm/login");
      return;
    }
    setError("Could not sign out. Please try again.");
    setPending(false);
  }

  return (
    <>
      <Button size="sm" variant="outline" type="button" disabled={pending} onClick={() => void signOut()}>
        {pending ? "Signing out…" : "Sign out"}
      </Button>
      {error && <p className="text-red-700" role="alert">{error}</p>}
    </>
  );
}

function EmployeePassword() {
  const [pending, setPending] = useState(false);
  const [changed, setChanged] = useState(false);
  const [error, setError] = useState("");
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const current = String(fields.get("current") ?? "");
    const next = String(fields.get("next") ?? "");
    setError("");
    if (next !== fields.get("confirm")) {
      setError("The new passwords do not match.");
      return;
    }
    if (current === next) {
      setError("Enter a password different from your current password.");
      return;
    }
    setPending(true);
    try {
      const { error: signOutError } = await firebaseChangeCrmPassword(current, next);
      form.reset();
      setChanged(true);
      if (!signOutError) window.location.replace("/crm/login");
    } catch (reason) {
      const code = (reason as { code?: string } | null)?.code;
      if (code === "auth/wrong-password" || code === "auth/invalid-credential")
        setError("The current password is incorrect.");
      else if (code === "auth/weak-password" || code === "auth/password-does-not-meet-requirements")
        setError("The new password does not meet the password requirements.");
      else if (code === "auth/too-many-requests")
        setError("Too many attempts. Wait a moment and try again.");
      else setError("Your password could not be changed. Sign in again and retry.");
    } finally {
      setPending(false);
    }
  }
  return (
    <>
      <Title title="Change password" />
      <Card className="max-w-lg p-5">
        {changed ? (
          <>
            {message("Your password was changed. Sign out and use your new password to sign in again.")}
            <Button type="button" onClick={async () => {
              const result = await firebaseSignOut();
              if (result.error) setError("Could not sign out. Please try again.");
              else window.location.replace("/crm/login");
            }}>Sign out</Button>
          </>
        ) : (
          <form className="grid gap-4" onSubmit={(event) => void submit(event)}>
            <label className="grid gap-1 text-sm font-medium">
              Current password
              <Input name="current" type="password" autoComplete="current-password" required />
            </label>
            <label className="grid gap-1 text-sm font-medium">
              New password
              <Input name="next" type="password" autoComplete="new-password" required />
            </label>
            <label className="grid gap-1 text-sm font-medium">
              Confirm new password
              <Input name="confirm" type="password" autoComplete="new-password" required />
            </label>
            <Button type="submit" disabled={pending}>{pending ? "Updating…" : "Change password"}</Button>
          </form>
        )}
        {error && <p className="mt-3 text-sm text-red-700" role="alert">{error}</p>}
      </Card>
    </>
  );
}

function Title({ title, action }: { title: string; action?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
      <h1 className="text-3xl font-bold tracking-tight">{title}</h1>
      {action}
    </div>
  );
}

type DailyCalling = {
  day: string;
  total_dials: number;
  unique_dials: number;
  connected_calls: number;
  unique_connected: number;
  unanswered: number;
  busy: number;
  failed_launches: number;
  awaiting_outcome: number;
  recorded_outcomes: number;
  callbacks_today: number;
  elapsed_seconds: number;
  observed_ended_calls: number;
  talk_seconds?: number | null;
};

const availabilityOptions = {
  available: "Available",
  team: "Team break",
  lunch: "Lunch break",
  tea: "Tea break",
  bio: "Bio break",
  meeting: "Meeting",
  day_end: "Day End",
} as const;

function RecruiterAvailability({ request }: { request: Request }) {
  const state = useLoad<{ status: keyof typeof availabilityOptions }>(request, "phase2_my_availability", "", 10000);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const active = state.data?.status;
  async function update(status: string) {
    if (saving || status === active) return;
    setSaving(true);
    setError("");
    try {
      const result = await request<{ status: keyof typeof availabilityOptions }>("phase2_set_availability", { status });
      state.setData(result);
      if (result.status !== "available" && request === crmRequest) {
        const signOut = await firebaseSignOut();
        if (!signOut.error) {
          window.location.replace("/crm/login");
          return;
        }
        setError("Break saved. Automatic sign-out failed. Use Sign out to end this session.");
      }
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setSaving(false);
    }
  }
  return <div className="relative flex justify-center">
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" size="sm" variant="outline" disabled={saving || !active}
          aria-label={active ? `Break, current status ${availabilityOptions[active]}` : "Break"}
          className={active && active !== "available" ? "border-amber-300 bg-amber-50 text-amber-900" : undefined}>
          Break{active && active !== "available" && ` · ${availabilityOptions[active]}`}
          <ChevronDown className="size-4" aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="center" className="min-w-40">
        <DropdownMenuRadioGroup value={active} onValueChange={(status) => void update(status)}>
          {Object.entries(availabilityOptions).map(([value, label]) => (
            <DropdownMenuRadioItem key={value} value={value}>{label}</DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
    {(error || state.error) && <p role="alert" className="absolute top-full z-10 mt-1 min-w-40 rounded-md border bg-white p-2 text-center text-xs text-red-700">{error || state.error}</p>}
  </div>;
}

type LiveRecruiter = Pick<DailyCalling, "total_dials" | "unique_dials" | "connected_calls" | "unique_connected"> & {
  uid: string;
  label: string;
  team: string;
  status: "waiting" | "dial_started" | "dialing" | "on_call" | "held" | "idle" | "offline" | keyof typeof availabilityOptions;
  dialed_at: string | null;
  active_since?: string | null;
  active_seconds?: number;
  talk_seconds?: number | null;
  dial_elapsed_seconds: number | null;
  interviews: number;
};

const liveStatus = {
  ...availabilityOptions,
  waiting: "Waiting for phone",
  dial_started: "Dial started",
  dialing: "Dialing",
  on_call: "On Call",
  held: "On hold",
  idle: "Idle",
  offline: "Phone offline",
};

function formatCallDuration(seconds: number) {
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map((part) => String(part).padStart(2, "0")).join(":");
}

function RealTimePanel({ request }: { request: Request }) {
  const state = useLoad<{ day: string; rows: LiveRecruiter[] }>(request, "phase2_live_panel", "", 5000);
  const [clock, setClock] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setClock(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const day = state.data?.day;
  return <>
    <Title title="Real Time Panel" />
    {day && <p className="mb-4 text-sm text-slate-600">
      {new Intl.DateTimeFormat("en-IN", { dateStyle: "long", timeZone: callbackTimeZone })
        .format(new Date(day + "T00:00:00+05:30"))} · Resets at midnight IST
    </p>}
    {state.error ? <p role="alert">{state.error}</p> : state.pending ? message("Loading recruiter activity…") :
      !state.data?.rows.length ? message("No active recruiters in your scope.") :
      <Card className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="bg-slate-100 text-slate-700">
            <tr>{["Recruiter", "Status", "Total dials", "Unique dials", "Connected calls", "Unique connected",
              "Talk time", "Dial-to-disconnect", "Interviews arranged"].map((label) =>
              <th key={label} scope="col" className="px-4 py-3 font-semibold">{label}</th>)}</tr>
          </thead>
          <tbody className="divide-y">
            {state.data.rows.map((row) => <tr key={row.uid}>
              <th scope="row" className="px-4 py-3 font-medium">{row.label}<span className="block text-xs text-slate-500">{row.team}</span></th>
              <td className="px-4 py-3">
                <span className={["dial_started", "dialing", "on_call", "held"].includes(row.status) ? "rounded-full bg-blue-100 px-2 py-1 font-medium text-blue-900"
                  : row.status === "idle" ? "rounded-full bg-emerald-100 px-2 py-1 text-emerald-900"
                  : "rounded-full bg-slate-100 px-2 py-1 text-slate-700"}>{liveStatus[row.status]}</span>
                {row.status === "on_call" && row.active_since && <span className="mt-1 block tabular-nums text-slate-600">
                  {formatCallDuration((row.active_seconds ?? 0) + Math.max(0, Math.floor((clock - Date.parse(row.active_since)) / 1000)))} connected
                </span>}
                {(row.status === "dial_started" || row.status === "dialing") && row.dialed_at && <span className="mt-1 block tabular-nums text-slate-600">
                  {formatCallDuration(Math.max(0, Math.floor((clock - Date.parse(row.dialed_at)) / 1000)))} since dial
                </span>}
              </td>
              <td className="px-4 py-3 tabular-nums">{row.total_dials}</td>
              <td className="px-4 py-3 tabular-nums">{row.unique_dials}</td>
              <td className="px-4 py-3 tabular-nums">{row.connected_calls}</td>
              <td className="px-4 py-3 tabular-nums">{row.unique_connected}</td>
              <td className="px-4 py-3 tabular-nums">{row.talk_seconds == null ? "Unavailable" : formatCallDuration(row.talk_seconds)}</td>
              <td className="px-4 py-3 tabular-nums">{row.dial_elapsed_seconds === null ? "—" : formatCallDuration(row.dial_elapsed_seconds)}</td>
              <td className="px-4 py-3 tabular-nums">{row.interviews}</td>
            </tr>)}
          </tbody>
        </table>
      </Card>}
    <p className="mt-3 text-sm text-slate-600">Connected counts use recorded outcomes. Talk time uses Android active-call intervals from CRM calls in default Phone mode.</p>
  </>;
}

type TodayEntry = {
  id?: string; candidate_id: string; candidate_code: string; candidate_name: string;
  scheduled_at?: string; interview_at?: string; company?: string; role_title?: string; confirmation?: string | null;
  reminder?: string;
  expected_on?: string | null; no_shows?: number;
};
type TodayPanel = { day: string; callbacks: TodayEntry[]; interviews: TodayEntry[]; outcomes_due: TodayEntry[];
  joinings_due?: TodayEntry[]; no_shows_due?: TodayEntry[] };
const joiningDay = new Intl.DateTimeFormat("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: callbackTimeZone });
const todayTime = new Intl.DateTimeFormat("en-IN", { timeStyle: "short", timeZone: callbackTimeZone });

// The recruiter's day at a glance: today's callbacks, today's interviews and interviews waiting for an outcome,
// for candidates currently assigned to them (phase2_recruiter_today). Each row opens the candidate.
function RecruiterToday({ request }: { request: Request }) {
  const state = useLoad<TodayPanel>(request, "phase2_recruiter_today", "", 60000);
  const data = state.data;
  const now = Date.now();
  const section = (title: string, rows: TodayEntry[], empty: string, render: (row: TodayEntry) => ReactNode, tone: string) => (
    <section className={"rounded-lg p-4 " + tone} aria-label={title}>
      <h3 className="flex items-center justify-between text-sm font-semibold">{title}<span className="tabular-nums">{rows.length}</span></h3>
      {rows.length ? <ul className="mt-2 divide-y divide-black/5">
        {rows.map((row) => <li key={(row.id ?? row.candidate_id) + (row.scheduled_at ?? "")} className="py-2 text-sm">
          <a className="font-medium text-blue-700 hover:underline" href={"/crm/candidates/" + row.candidate_id}>
            {row.candidate_name}</a> <span className="text-xs text-slate-600">{row.candidate_code}</span>
          <div className="text-slate-700">{render(row)}</div>
        </li>)}
      </ul> : <p className="mt-2 text-sm text-slate-600">{empty}</p>}
    </section>
  );
  return <Card className="mb-5 p-5" aria-labelledby="recruiter-today-title">
    <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
      <h2 id="recruiter-today-title" className="flex items-center gap-2 text-lg font-bold">
        <CalendarDays aria-hidden="true" className="size-4 text-blue-700" /> Today
      </h2>
      <Button type="button" size="sm" variant="outline" disabled={state.pending} onClick={state.reload}>Refresh</Button>
    </div>
    {state.error ? <p className="text-sm text-red-700" role="alert">{errorText(state.error)}</p> : !data ? message("Loading today…") : (
      <div className="grid gap-3 lg:grid-cols-3">
        {section("Callbacks today", data.callbacks, "No callbacks booked for today.", (row) => {
          const due = row.scheduled_at && new Date(row.scheduled_at).getTime() <= now;
          return <>{row.scheduled_at && todayTime.format(new Date(row.scheduled_at))} IST
            {due && <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-900">Due now</span>}</>;
        }, "bg-blue-50")}
        {section("Interviews today", data.interviews, "No interviews today.", (row) => <>
          {row.interview_at && todayTime.format(new Date(row.interview_at))} IST · {row.company} · {row.role_title}
          <div className="mt-1"><InterviewAnswer answer={row.confirmation} /></div>
          {!row.confirmation && row.reminder && <p className="mt-1 text-xs text-amber-900">{reminderText[row.reminder] ?? reminderText.not_sent}</p>}</>, "bg-emerald-50")}
        {section("Awaiting interview outcome", data.outcomes_due, "All interview outcomes are recorded.", (row) => <>
          {row.interview_at && interviewTime.format(new Date(row.interview_at))} · {row.company}
          <span className="ml-1 text-xs text-amber-900">Open to record the outcome</span></>,
          data.outcomes_due.length ? "bg-amber-50 ring-1 ring-amber-200" : "bg-slate-50")}
        {Boolean(data.joinings_due?.length) && section("Selected: call about joining", data.joinings_due!, "", (row) => <>
          {row.company} · {row.expected_on ? <>Joining {joiningDay.format(new Date(row.expected_on + "T12:00:00+05:30"))}</> : "No joining date yet"}
          {row.reminder && <span className={"block text-xs " + (row.reminder === "yes" ? "font-medium text-emerald-800" : "text-amber-900")}>{reminderText[row.reminder] ?? reminderText.not_sent}</span>}
          <a className="ml-2 text-xs text-blue-700 underline" href="/crm/selected">Update</a></>, "bg-emerald-50 ring-1 ring-emerald-200")}
        {Boolean(data.no_shows_due?.length) && section("Missed the interview: call back", data.no_shows_due!, "", (row) => <>
          {row.interview_at && interviewTime.format(new Date(row.interview_at))} · {row.company}
          {(row.no_shows ?? 0) >= 2 && <span className="ml-1 text-xs font-medium text-amber-900">Missed {row.no_shows} interviews</span>}
          <a className="ml-2 text-xs text-blue-700 underline" href="/crm/pending-work">Book again</a></>, "bg-amber-50 ring-1 ring-amber-200")}
      </div>
    )}
  </Card>;
}

function TodayCalling({ request }: { request: Request }) {
  const state = useLoad<DailyCalling>(request, "phase2_today_calling", "", 5000);
  const today = state.data;
  const number = (value: number) => value.toLocaleString("en-IN");
  const metrics = today && [
    ["Total dials", number(today.total_dials)],
    ["Unique dials", number(today.unique_dials)],
    ["Total connected calls", number(today.connected_calls)],
    ["Unique connected calls", number(today.unique_connected)],
    ["Missed outgoing calls", number(today.unanswered)],
    ["Busy", number(today.busy)],
    ["Failed to dial", number(today.failed_launches)],
    ["Awaiting outcome", number(today.awaiting_outcome)],
    ["Callbacks today", number(today.callbacks_today)],
    ["Connection rate", today.recorded_outcomes ? `${Math.round(100 * today.connected_calls / today.recorded_outcomes)}%` : "—"],
    ["Talk time", today.talk_seconds == null ? "Unavailable" : formatCallDuration(today.talk_seconds)],
    ["Dial-to-disconnect", today.observed_ended_calls
      ? `${Math.floor(today.elapsed_seconds / 60)}m ${today.elapsed_seconds % 60}s` : "—"],
  ];
  return <Card className="mb-5 p-5" aria-labelledby="daily-calling-title">
    <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
      <div>
        <h2 id="daily-calling-title" className="flex items-center gap-2 text-lg font-bold">
          <Phone aria-hidden="true" className="size-4 text-blue-700" /> Today’s Calling
        </h2>
        {today && <p className="mt-1 text-sm text-slate-600">
          {new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeZone: callbackTimeZone })
            .format(new Date(today.day + "T00:00:00+05:30"))} · IST
        </p>}
      </div>
      <Button type="button" size="sm" variant="outline" disabled={state.pending} onClick={state.reload}>Refresh</Button>
    </div>
    {state.error ? <p className="text-sm text-red-700" role="alert">{state.error}</p> : metrics ? <>
      <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-6">
        {metrics.map(([label, value], index) => <div key={label}
          className={index < 4 ? "rounded-lg bg-blue-50 p-3 text-blue-950" : "rounded-lg bg-slate-50 p-3 text-slate-950"}>
          <dt className="text-xs font-medium">{label}</dt>
          <dd className="mt-1 text-lg font-semibold tabular-nums">{value}</dd>
        </div>)}
      </dl>
      <p className="mt-3 text-xs text-slate-600">
        Unique counts are per candidate. Connected and missed outgoing calls use saved outcomes.
        Talk time uses Android active-call intervals from CRM calls in default Phone mode. Dial-to-disconnect includes ringing.
      </p>
    </> : message("Loading today’s calling activity…")}
  </Card>;
}

function Overview({ request, role }: { request: Request; role: Session["role"] }) {
  const state = useLoad<Dashboard>(request, "dashboard");
  return (
    <>
      <Title title="Recruitment Dashboard" action={stagingHandoffs && (role === "management" || role === "leader") && (
        <Button asChild><a href="/crm/candidates/new">Create lead</a></Button>
      )} />
      {role === "leader" && <TeamRecruiters request={request} />}
      {callingPilot && role === "management" && <LeadRequestsNotice request={request} />}
      {callingPilot && role === "management" && <UnknownNumbersNotice request={request} />}
      {stagingHandoffs && role === "management" && <FounderTeam request={request} />}
      {callingPilot && role === "management" && <StagingTestNumberApproval request={request} />}
      {callingPilot && role === "recruiter" && <WhatsAppReplies request={request} />}
      {callingPilot && role === "recruiter" && <RecruiterToday request={request} />}
      {callingPilot && role === "recruiter" && <WeeklyProgress request={request} />}
      {callingPilot && role === "recruiter" && <TodayCalling request={request} />}
      {state.pending
        ? message("Loading dashboard…")
        : state.error
          ? message(state.error)
          : state.data && (
              <>
                <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
                  {metrics.map(([key, title]) => (
                    <Card key={key} className="border-slate-200 bg-white p-5">
                      <p className={textStyle}>{title}</p>
                      <p className="mt-2 text-3xl font-bold tabular-nums">
                        {state.data?.[key].toLocaleString()}
                      </p>
                    </Card>
                  ))}
                </div>
                {callingPilot && role !== "marketing" ? <AllocationStats request={request} /> : <Card className="mt-6 p-5">
                  <h2 className="text-lg font-bold">Recruiter allocation</h2>
                  {state.data.allocation.length === 0 ? (
                    message("No active assignments in your view.")
                  ) : (
                    <ul className="mt-3 divide-y">
                      {state.data.allocation.map((row) => (
                        <li key={row.label} className="flex justify-between py-3 text-sm">
                          <span>{row.label}</span>
                          <strong>{row.count}</strong>
                        </li>
                      ))}
                    </ul>
                  )}
                </Card>}
              </>
            )}
    </>
  );
}

type AllocationRow = { uid: string; label: string; team: string; total: number; assigned_today: number;
  rejected: number; rejected_today: number; interviews: number; interviews_upcoming: number };

function AllocationStats({ request }: { request: Request }) {
  const state = useLoad<AllocationRow[]>(request, "phase2_allocation_stats");
  const rows = state.data ?? [];
  const sum = (key: keyof AllocationRow) => rows.reduce((total, row) => total + Number(row[key]), 0);
  const cell = "px-3 py-3 text-right tabular-nums";
  const small = (value: number, text: string) => value > 0
    ? <span className="block text-xs font-normal text-slate-500">{value} {text}</span> : null;
  return (
    <Card className="mt-6 p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-bold">Recruiter allocation</h2>
        <Button type="button" size="sm" variant="outline" disabled={state.pending} onClick={state.reload}>Refresh</Button>
      </div>
      {state.pending && !state.data ? message("Loading recruiter allocation…")
        : state.error ? message(state.error)
        : rows.length === 0 ? message("No recruiters in your view.")
        : <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[560px] text-sm">
            <thead>
              <tr className="border-b text-left text-xs uppercase tracking-wide text-slate-600">
                <th scope="col" className="px-3 py-2 font-semibold">Recruiter</th>
                <th scope="col" className="px-3 py-2 text-right font-semibold">Total leads</th>
                <th scope="col" className="px-3 py-2 text-right font-semibold">Assigned today</th>
                <th scope="col" className="px-3 py-2 text-right font-semibold">Rejected leads</th>
                <th scope="col" className="px-3 py-2 text-right font-semibold">Interviews scheduled</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {rows.map((row) => (
                <tr key={row.uid}>
                  <th scope="row" className="px-3 py-3 text-left font-normal">{row.label}</th>
                  <td className={cell + " font-bold"}>{row.total}</td>
                  <td className={cell + (row.assigned_today ? " font-semibold text-blue-700" : " text-slate-500")}>{row.assigned_today}</td>
                  <td className={cell + " font-semibold"}>{row.rejected}{small(row.rejected_today, "today")}</td>
                  <td className={cell + " font-semibold"}>{row.interviews}{small(row.interviews_upcoming, "upcoming")}</td>
                </tr>
              ))}
            </tbody>
            {rows.length > 1 && <tfoot>
              <tr className="border-t-2 font-bold">
                <th scope="row" className="px-3 py-3 text-left">Total</th>
                <td className={cell}>{sum("total")}</td>
                <td className={cell}>{sum("assigned_today")}</td>
                <td className={cell}>{sum("rejected")}</td>
                <td className={cell}>{sum("interviews")}</td>
              </tr>
            </tfoot>}
          </table>
          <p className="mt-3 text-xs text-slate-600">Total leads are the leads each recruiter holds now. Assigned today counts IST today.
            Rejected leads and interviews scheduled are all-time totals.</p>
        </div>}
    </Card>
  );
}

function FounderTeam({ request, person, path = "" }: { request: Request; person?: Session; path?: string }) {
  const state = useLoad<FounderTeamRow[]>(request, "founder_teams");
  const [, , , leaderSegment, recruiterSegment] = path.split("/");
  const leader = state.data?.find((item) => encodeURIComponent(item.uid) === leaderSegment);
  const recruiter = leader?.recruiters.find((item) => encodeURIComponent(item.uid) === recruiterSegment);
  return (
    <>
      {person && <Title title="My Team" />}
      <Card className="mb-6 p-5">
        <h2 className="text-lg font-bold">Team leaders and recruiters</h2>
        {state.pending && message("Loading teams…")}
        {state.error && message(state.error)}
        {!state.pending && state.data?.length === 0 && message("No active team leaders.")}
        {state.data?.map((item) => (
          <section className="mt-4 border-t pt-4" key={item.uid}>
            <h3 className="font-semibold">{item.label} · Team Leader</h3>
            <p className={textStyle}>{item.team} · {item.recruiters.length} recruiters · {item.total} routed leads</p>
            {item.recruiters.length > 0 && (
              <div className="mt-2 overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead><tr>
                    {["Name", "Process", "Designation", "Assigned", "Contacted"].map((field) => (
                      <th className="p-2" scope="col" key={field}>{field}</th>
                    ))}
                  </tr></thead>
                  <tbody>
                    {item.recruiters.map((member) => (
                      <tr key={member.uid} className="border-t">
                        <td className="p-2">
                          <a className="font-semibold text-blue-700 hover:underline"
                            href={`/crm/my-team/${encodeURIComponent(item.uid)}/${encodeURIComponent(member.uid)}`}>
                            {member.label}
                          </a>
                        </td>
                        <td className="p-2">{member.team}</td>
                        <td className="p-2">Recruiter</td>
                        <td className="p-2">{member.assigned}</td>
                        <td className="p-2">{member.contacted}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        ))}
      </Card>
      {person && leader && recruiter && (
        <CandidateList key={leader.uid + recruiter.uid} request={request} person={person}
          path="/crm/my-team" recruiter={recruiter} leaderUid={leader.uid} />
      )}
      {!state.pending && recruiterSegment && !recruiter && message("That recruiter is unavailable in the selected team.")}
    </>
  );
}

function TeamRecruiters({ request, leads }: {
  request: Request;
  leads?: { person: Session; selected: string };
}) {
  const { data, pending, error } = useLoad<Recruiter[]>(request, "recruiters");
  const selected = data?.find((recruiter) =>
    recruiter.uid === leads?.selected || encodeURIComponent(recruiter.uid) === leads?.selected,
  );
  return (
    <>
    <Card className="mb-6 p-5">
      <h2 className="text-lg font-bold">My team recruiters</h2>
      {pending ? (
        message("Loading your team…")
      ) : error ? (
        message(error)
      ) : (
        <>
          <p className={textStyle}>{data?.length ?? 0} active {(data?.length ?? 0) === 1 ? "recruiter" : "recruiters"}</p>
          {data?.length ? (
            <div className="overflow-x-auto">
              {leads && !selected && message(leads.selected
                ? "This recruiter is unavailable in your team. Select a team member below."
                : "Select a team member to see their assigned candidates.")}
              <table className="mt-3 w-full text-left text-sm">
                <thead>
                  <tr className="border-b">
                    {["Name", "Process", "Designation"].map((label) => (
                      <th key={label} scope="col" className="p-2 font-semibold">{label}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {data.map((recruiter) => (
                    <tr key={recruiter.uid} className={selected?.uid === recruiter.uid
                      ? "border-b bg-blue-50 last:border-0"
                      : "border-b last:border-0"}>
                      <td className="p-2">
                        <a
                          className="font-semibold text-blue-700 hover:underline"
                          href={"/crm/member-leads/" + encodeURIComponent(recruiter.uid)}
                          aria-current={selected?.uid === recruiter.uid ? "page" : undefined}
                        >
                          {recruiter.label}
                        </a>
                      </td>
                      <td className="p-2">{recruiter.team}</td>
                      <td className="p-2">Recruiter</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            message("No active recruiters are assigned to your team.")
          )}
        </>
      )}
    </Card>
    {leads && selected && (
      <CandidateList key={selected.uid} request={request} path="/crm/member-leads" person={leads.person} recruiter={selected} />
    )}
    </>
  );
}

// Finds a candidate by exact mobile number or email and shows their details. Uses the same list operation
// as the page, so the server applies the caller's usual candidate scope.
type LookupGroups = { groups: { id?: string; name: string; status: string; recruiters: { uid: string; name?: string }[] }[] };

// Management's search result: Candidate ID, name, city, assigned recruiter and their hiring group.
// The ID and name open the candidate's profile. Recruiter names and groups come from the
// Management-only direct_recruiters and hiring_groups_list operations.
function LookupSummary({ request, rows }: { request: Request; rows: Candidate[] }) {
  const recruiters = useLoad<Recruiter[]>(request, "direct_recruiters");
  const groups = useLoad<LookupGroups>(request, hostedStaging ? "hiring_groups_list" : "direct_recruiters");
  const nameOf = (uid?: string) => recruiters.data?.find((user) => user.uid === uid);
  const groupOf = (uid?: string) => {
    if (!uid) return "—";
    if (!hostedStaging) return nameOf(uid)?.team || "—";
    if (groups.pending) return "Loading…";
    const names = (groups.data?.groups ?? [])
      .filter((group) => group.status !== "archived" && group.recruiters.some((user) => user.uid === uid))
      .map((group) => group.name);
    return names.length ? names.join(", ") : "No hiring group";
  };
  return (
    <div className="mt-3 overflow-x-auto rounded-lg border">
      <table className="w-full min-w-[36rem] text-left text-sm">
        <thead className="border-b bg-slate-50">
          <tr><th className="p-3">Candidate ID</th><th className="p-3">Name</th><th className="p-3">City</th>
            <th className="p-3">Assigned recruiter</th><th className="p-3">Group</th></tr>
        </thead>
        <tbody className="divide-y bg-white">
          {rows.map((row) => {
            const uid = row.recruiter ?? row.assigned_recruiter;
            const recruiter = nameOf(uid);
            return <tr key={row.id}>
              <td className="p-3"><a className="font-medium text-blue-700 underline-offset-2 hover:underline" href={"/crm/candidates/" + row.id}>
                {row.candidate_code ?? row.external_candidate_id ?? "Open"}</a></td>
              <td className="p-3"><a className="font-medium text-blue-700 underline-offset-2 hover:underline" href={"/crm/candidates/" + row.id}>{row.name}</a></td>
              <td className="p-3">{row.city || "—"}</td>
              <td className="p-3">{!uid ? "Unassigned" : recruiter?.label ?? (recruiters.pending ? "Loading…" : "Recruiter not listed")}</td>
              <td className="p-3">{groupOf(uid)}</td>
            </tr>;
          })}
        </tbody>
      </table>
    </div>
  );
}

function CandidateLookup({ request, operation, scope, management }: {
  request: Request; operation: string; scope: { mine: boolean; recruiter?: string; leader?: string }; management: boolean;
}) {
  const [value, setValue] = useState("");
  const [state, setState] = useState<{ pending?: boolean; error?: string; rows?: Candidate[]; searched?: string }>({});
  async function search(event: FormEvent) {
    event.preventDefault();
    const text = value.trim();
    const digits = text.replace(/\D/g, "");
    const email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text);
    if (!email && (digits.length < 10 || /[a-z]/i.test(text))) {
      setState({ error: "Enter a 10-digit mobile number or a full email address." });
      return;
    }
    setState({ pending: true });
    try {
      const rows = await request<Candidate[]>(operation, { ...scope, q: email ? text.toLowerCase() : text });
      setState({ rows: rows.slice(0, 5), searched: text });
    } catch (reason) {
      setState({ error: errorText(reason) });
    }
  }
  return (
    <Card className="mb-4 p-4">
      <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => void search(event)}>
        <label className="grid gap-1 text-sm font-medium">
          Find by mobile number or email
          <Input className="w-72 bg-white" value={value} inputMode="email" autoComplete="off"
            placeholder="Mobile number or email ID" onChange={(event) => setValue(event.target.value)} />
        </label>
        <Button type="submit" disabled={state.pending || !value.trim()}>{state.pending ? "Searching…" : "Search"}</Button>
        {(state.rows || state.error) && <Button type="button" variant="outline" onClick={() => { setValue(""); setState({}); }}>Clear</Button>}
      </form>
      {state.error && <p className="mt-2 text-sm text-red-700" role="alert">{state.error}</p>}
      {state.rows && !state.rows.length && <p className="mt-3 text-sm text-slate-600" role="status">No candidate found with {state.searched}.</p>}
      {management && state.rows && state.rows.length > 0 && <LookupSummary request={request} rows={state.rows} />}
      {!management && state.rows?.map((row) => (
        <div key={row.id} className="mt-3 rounded-lg border bg-slate-50 p-4 text-sm">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <div className="text-xs text-slate-600">{row.candidate_code ?? row.external_candidate_id}</div>
              <div className="text-base font-semibold">{row.name}</div>
            </div>
            <Button asChild size="sm"><a href={"/crm/candidates/" + row.id}>Open profile</a></Button>
          </div>
          <dl className="mt-3 grid gap-x-6 gap-y-2 sm:grid-cols-2 lg:grid-cols-3">
            {([
              ["Mobile", row.mobile_numbers?.join(", ")],
              ["Email", row.mail_ids?.join(", ")],
              ["City", [row.city, row.state].filter(Boolean).join(", ")],
              ["Lead status", row.lead_status],
              ["Call status", callStatusLabel(row.contact_status)],
              ["Experience", row.experience],
              ["Skills", row.skills],
              ["Added on", row.created_at && new Date(row.created_at).toLocaleDateString("en-IN", { timeZone: callbackTimeZone })],
            ] as const).map(([label, text]) => (
              <div key={label} className="min-w-0"><dt className="text-xs text-slate-600">{label}</dt><dd className="[overflow-wrap:anywhere]">{text || "—"}</dd></div>
            ))}
          </dl>
        </div>
      ))}
    </Card>
  );
}

// Recruiter names and hiring groups for the Candidates table (Management and team leaders).
// Uses the same scoped recruiters and hiring_groups_list operations as the rest of the CRM.
type AssigneeDirectory = {
  names: Map<string, string>;
  groups: Map<string, string[]>;
  staff: Recruiter[];
  groupList: LookupGroups["groups"];
  pending: boolean;
};
function useAssigneeDirectory(request: Request, enabled: boolean): AssigneeDirectory {
  const [directory, setDirectory] = useState<AssigneeDirectory>({ names: new Map(), groups: new Map(), staff: [], groupList: [], pending: enabled });
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    void Promise.allSettled([
      request<Recruiter[]>("recruiters", {}),
      hostedStaging ? request<LookupGroups>("hiring_groups_list", {}) : Promise.resolve<LookupGroups>({ groups: [] }),
    ]).then(([people, groupList]) => {
      if (!active) return;
      const staff = people.status === "fulfilled" ? people.value : [];
      const groups = new Map<string, string[]>();
      const activeGroups = hostedStaging && groupList.status === "fulfilled"
        ? (groupList.value.groups ?? []).filter((group) => group.status !== "archived") : [];
      if (hostedStaging && groupList.status === "fulfilled") {
        for (const group of activeGroups) {
          if (group.status === "archived") continue;
          for (const member of group.recruiters) groups.set(member.uid, [...(groups.get(member.uid) ?? []), group.name]);
        }
      } else if (!hostedStaging) {
        for (const member of staff) if (member.team) groups.set(member.uid, [member.team]);
      }
      setDirectory({ names: new Map(staff.map((member) => [member.uid, member.label])), groups, staff, groupList: activeGroups, pending: false });
    });
    return () => { active = false; };
  }, [request, enabled]);
  return directory;
}

function CandidateList({
  request,
  path,
  person,
  recruiter,
  incoming = false,
  leaderUid,
}: {
  request: Request;
  path: string;
  person: Session;
  recruiter?: Recruiter;
  incoming?: boolean;
  leaderUid?: string;
}) {
  const [query, setQuery] = useState({
    q: "",
    lead_status: "",
    status: "",
    city: "",
    qualification: "",
    experience: "",
    source: "",
    application_status: "",
    added_from: "",
    added_through: "",
    assignment: "",
    hiring_group: "",
    recruiter_filter: "",
  });
  const [cursor, setCursor] = useState<{ after: string; after_id: string }[]>([]);
  const [filters, setFilters] = useState(query);
  const [selected, setSelected] = useState<string[]>([]);
  const [dateSelection, setDateSelection] = useState<string[] | null>(null);
  const [selectingDate, setSelectingDate] = useState(false);
  const [assignmentResult, setAssignmentResult] = useState("");
  const [assigning, setAssigning] = useState(false);
  const [exporting, setExporting] = useState("");
  const mine = path.endsWith("my-candidates");
  const allocation = path.endsWith("allocations");
  const bulkRole = assignmentControls && (person.role === "management" || person.role === "leader") ? person.role : null;
  const invalidDateRange = Boolean(query.added_from && query.added_through && query.added_from > query.added_through);
  const listOperation = incoming ? "incoming_leads" : leaderUid ? "leader_recruiter_leads" : "list";
  const listInput = { ...filters, mine, recruiter: recruiter?.uid ?? (filters.recruiter_filter || undefined), leader: leaderUid };
  const state = useLoad<Candidate[]>(request, listOperation, JSON.stringify({ ...listInput, ...cursor.at(-1) }));
  const showCounts = callingPilot && listOperation === "list";
  const counts = useLoad<LeadCounts | null>(showCounts ? request : noRequest, "phase2_lead_counts", JSON.stringify(listInput));
  const canReject = showCounts && person.role === "management";
  function pickStatus(change: { lead_status: string; status: string }) {
    setQuery((current) => ({ ...current, ...change }));
    setFilters((current) => ({ ...current, ...change }));
    setCursor([]);
    setSelected([]);
    setDateSelection(null);
  }
  const showAssignee = !incoming && (person.role === "management" || person.role === "leader");
  const directory = useAssigneeDirectory(request, showAssignee);
  const assigneeName = (row: Candidate) => !row.recruiter ? (row.ownership === "Assigned" ? "Assigned" : "Unassigned")
    : directory.names.get(row.recruiter) ?? (directory.pending ? "Loading…" : "Inactive recruiter");
  const assigneeGroup = (row: Candidate) => !row.recruiter ? "—" : directory.pending ? "Loading…"
    : directory.groups.get(row.recruiter)?.join(", ") ?? "No hiring group";
  // Management can select any lead, because a lead that cannot be assigned can still be rejected.
  const eligible = (state.data ?? [])
    .filter((row) => row.lead_status !== rejectedStatus && (canReject || (row.restriction === "Available" && row.ownership !== "On Hold")))
    .map((row) => row.id);
  // Kept while moving between pages, so leads from several pages can be handled together.
  const selectedIds = dateSelection ?? selected;
  const selectedSet = new Set(selectedIds);
  const allSelected = eligible.length > 0 && eligible.every((id) => selectedSet.has(id));
  const selectionDisabled = state.pending || assigning || selectingDate;
  const canSelectDate = bulkRole === "management" && !mine && !recruiter &&
    filters.assignment === "unassigned" && Boolean(filters.added_from && filters.added_through);

  // Management only: every lead matching the applied filters, up to 5,000 rows, logged in the audit log first.
  async function exportCandidates() {
    const limit = 5000;
    setExporting("Collecting leads…");
    try {
      const rows: Candidate[] = [];
      let next: { after: string; after_id: string } | undefined;
      for (;;) {
        const page = await request<Candidate[]>(listOperation, { ...listInput, ...next });
        rows.push(...page);
        setExporting(`Collecting leads… ${rows.length}`);
        const last = page.at(-1);
        if (page.length < 25 || !last || rows.length >= limit) break;
        if (last.id === next?.after_id) throw new Error("Could not finish loading the leads.");
        next = { after: last.created_at, after_id: last.id };
      }
      const shown = rows.slice(0, limit);
      await request("phase2_export_log", { rows: shown.length });
      downloadCsv(`candidates-${new Date().toISOString().slice(0, 10)}.csv`,
        ["Candidate ID", "Name", "Mobile", "Email", "City", "State", "Experience", "Skills", "Lead status", "Call status", "Restriction",
          "Recruiter", "Group", "Added on"],
        shown.map((row) => [row.candidate_code ?? "", row.name, (row.mobile_numbers ?? []).join(" / "), (row.mail_ids ?? []).join(" / "),
          row.city ?? "", row.state ?? "", row.experience ?? "", row.skills ?? "", row.lead_status ?? "", callStatusLabel(row.contact_status), row.restriction,
          assigneeName(row), assigneeGroup(row), new Date(row.created_at).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata" })]));
      setExporting(rows.length > limit ? `Exported the first ${limit} leads. Narrow the filters to export the rest.` : `Exported ${shown.length} leads.`);
    } catch (reason) {
      setExporting(errorText(reason));
    }
  }

  // The newest leads matching the applied filters: a number, or "" for every one.
  async function selectMany(count: string) {
    setSelectingDate(true);
    setAssignmentResult("");
    try {
      const result = await request<{ ids: string[]; total: number }>("phase2_select_leads", { ...listInput, count });
      setDateSelection(null);
      setSelected(result.ids);
      if (!result.ids.length) setAssignmentResult("No leads that can be selected match the applied filters.");
      else if (result.ids.length < Number(count)) setAssignmentResult(`Only ${result.total} leads match the applied filters. All of them are selected.`);
    } catch (reason) {
      setAssignmentResult(errorText(reason));
    } finally {
      setSelectingDate(false);
    }
  }

  async function selectUploadDate() {
    setSelectingDate(true);
    setAssignmentResult("");
    try {
      const ids = new Set<string>();
      let next: { after: string; after_id: string } | undefined;
      for (;;) {
        const rows = await request<Candidate[]>(listOperation, { ...listInput, ...next });
        for (const row of rows) {
          if (row.restriction === "Available" && row.ownership !== "On Hold" && row.lead_status !== rejectedStatus) ids.add(row.id);
        }
        const last = rows.at(-1);
        if (rows.length < 25 || !last) break;
        if (last.id === next?.after_id) throw new Error("Could not finish loading the selected leads.");
        next = { after: last.created_at, after_id: last.id };
      }
      setSelected([]);
      setDateSelection(ids.size ? [...ids] : null);
      if (!ids.size) setAssignmentResult("No eligible unassigned leads match the applied filters.");
    } catch (reason) {
      setAssignmentResult(errorText(reason));
    } finally {
      setSelectingDate(false);
    }
  }
  return (
    <>
      <Title
        title={incoming ? "Incoming Leads" : recruiter ? `Leads assigned to ${recruiter.label}` : allocation ? (stagingHandoffs && person.role === "management" ? "Lead Allocation" : "Recruiter Allocation") : mine ? "My Candidates" : "Master Candidates"}
        action={
          incoming ? (
            <div className="flex flex-wrap gap-2">
              <Button asChild variant="outline"><a href="/crm/candidates/import">Import spreadsheet leads</a></Button>
              <Button asChild variant="outline"><a href="/crm/archived-leads">Archived leads</a></Button>
            </div>
          ) : !recruiter && (lead(person) || person.role === "marketing" || (callingPilot && person.role === "recruiter")) && (
            <div className="flex flex-wrap gap-2">
              {person.role === "management" && !allocation && (
                <Button type="button" variant="outline" disabled={exporting.startsWith("Collecting") || directory.pending}
                  onClick={() => void exportCandidates()}>Export to Excel</Button>
              )}
              <Button asChild>
                <a href="/crm/candidates/new">Add Candidate</a>
              </Button>
            </div>
          )
        }
      />
      {exporting && <p role="status" className="mb-3 text-sm">{exporting}</p>}
      {!allocation && <CandidateLookup request={request} operation={listOperation}
        scope={{ mine, recruiter: recruiter?.uid, leader: leaderUid }} management={person.role === "management"} />}
      <form
        className="mb-4 flex flex-wrap gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (invalidDateRange) return;
          setCursor([]);
          setSelected([]);
          setDateSelection(null);
          setFilters(query);
        }}
      >
        <Input
          className="w-56 bg-white"
          aria-label={callingPilot ? "Search by name, Candidate ID, number or email" : "Search candidates"}
          placeholder={callingPilot ? "Name, Candidate ID, number or email" : "Name, phone or email"}
          value={query.q}
          onChange={(e) => setQuery({ ...query, q: e.target.value })}
        />
        <Input
          className="w-40 bg-white"
          aria-label="City"
          placeholder="City"
          value={query.city}
          onChange={(e) => setQuery({ ...query, city: e.target.value })}
        />
        {showCounts && (
          <select
            className={selectStyle}
            aria-label="Lead status"
            value={query.lead_status}
            onChange={(e) => setQuery({ ...query, lead_status: e.target.value })}
          >
            <option value="">All lead statuses</option>
            {[...leadStatuses, ...(canReject ? [rejectedStatus] : [])].map((status) => <option key={status}>{status}</option>)}
          </select>
        )}
        <select
          className={selectStyle}
          aria-label="Call status"
          value={query.status}
          onChange={(e) => setQuery({ ...query, status: e.target.value })}
        >
          <option value="">All call statuses</option>
          {(showCounts ? callStatusFilters : statuses).map((status) => (
            <option key={status} value={status}>{callStatusLabel(status)}</option>
          ))}
        </select>
        {bulkRole && (
          <select
            className={selectStyle}
            aria-label="Assignment status"
            value={query.assignment}
            onChange={(event) => setQuery({ ...query, assignment: event.target.value })}
          >
            <option value="">All assignments</option>
            <option value="unassigned">Unassigned</option>
            <option value="assigned">Assigned</option>
          </select>
        )}
        {showAssignee && !recruiter && !leaderUid && (
          <>
            <select
              className={selectStyle}
              aria-label="Hiring group"
              value={query.hiring_group}
              onChange={(event) => {
                const group = directory.groupList.find((item) => item.id === event.target.value);
                const keep = !group || group.recruiters.some((member) => member.uid === query.recruiter_filter);
                setQuery({ ...query, hiring_group: event.target.value, recruiter_filter: keep ? query.recruiter_filter : "" });
              }}
            >
              <option value="">All groups</option>
              {directory.groupList.filter((group) => group.id).map((group) => (
                <option key={group.id} value={group.id}>{group.name}</option>
              ))}
            </select>
            <select
              className={selectStyle}
              aria-label="Recruiter"
              value={query.recruiter_filter}
              onChange={(event) => setQuery({ ...query, recruiter_filter: event.target.value })}
            >
              <option value="">{directory.pending ? "Loading recruiters…" : "All recruiters"}</option>
              {directory.staff
                .filter((member) => !query.hiring_group || directory.groupList.find((group) => group.id === query.hiring_group)
                  ?.recruiters.some((item) => item.uid === member.uid))
                .map((member) => <option key={member.uid} value={member.uid}>{member.label}</option>)}
            </select>
          </>
        )}
        {person.role === "management" && (
          <div className="flex flex-wrap gap-2">
            <label className="grid gap-1 text-sm">
              Lead added from
              <Input className="w-40 bg-white" type="date" value={query.added_from}
                onChange={(event) => setQuery({ ...query, added_from: event.target.value })} />
            </label>
            <label className="grid gap-1 text-sm">
              Lead added through
              <Input className="w-40 bg-white" type="date" value={query.added_through}
                onChange={(event) => setQuery({ ...query, added_through: event.target.value })} />
            </label>
            {invalidDateRange && <p role="alert" className="self-end text-sm text-red-700">End date must be on or after start date.</p>}
          </div>
        )}
        <details className="w-full text-sm">
          <summary className="mb-2 cursor-pointer">More filters</summary>
          <div className="flex flex-wrap gap-2">
            {(["qualification", "experience", "source"] as const)
              .filter((field) => field !== "source" || !stagingHandoffs || person.role !== "recruiter")
              .map((field) => (
              <Input
                key={field}
                className="w-40 bg-white"
                aria-label={field}
                placeholder={field}
                value={query[field]}
                onChange={(event) => setQuery({ ...query, [field]: event.target.value })}
              />
            ))}
            <select
              className={selectStyle}
              aria-label="Job application status"
              value={query.application_status}
              onChange={(event) => setQuery({ ...query, application_status: event.target.value })}
            >
              <option value="">Any application status</option>
              {options.map((status) => (
                <option key={status}>{status}</option>
              ))}
            </select>
            {person.role !== "management" && <Input
              className="w-40 bg-white"
              type="date"
              aria-label="Added from"
              value={query.added_from}
              onChange={(event) => setQuery({ ...query, added_from: event.target.value })}
            />}
          </div>
        </details>
        <Button type="submit" variant="secondary" disabled={assigning || selectingDate || invalidDateRange}>
          Apply filters
        </Button>
      </form>
      {showCounts && <LeadStatusCounts counts={counts.data ?? undefined} pending={counts.pending} error={counts.error}
        leadStatus={filters.lead_status} callStatus={filters.status} disabled={assigning || selectingDate}
        showRejected={canReject} onPick={pickStatus} />}
      {bulkRole && showCounts && (
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <select className={selectStyle} aria-label="Select many leads" value="" disabled={selectionDisabled || !!state.error || !state.data?.length}
            onChange={(event) => void selectMany(event.target.value === "all" ? "" : event.target.value)}>
            <option value="" disabled>{selectingDate ? "Selecting…" : "Select leads"}</option>
            {[50, 100, 150, 200, 500].map((count) => <option key={count} value={count}>Newest {count}</option>)}
            <option value="all">All leads</option>
          </select>
          {selectedIds.length > 0 && <Button type="button" variant="ghost" disabled={selectionDisabled}
            onClick={() => { setSelected([]); setDateSelection(null); }}>Clear selection ({selectedIds.length})</Button>}
          <span className="text-sm text-slate-600">Filters you have applied are followed.</span>
        </div>
      )}
      {canSelectDate && (
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <Button type="button" variant="outline" disabled={selectionDisabled || !!state.error}
            onClick={() => dateSelection ? setDateSelection(null) : void selectUploadDate()}>
            {selectingDate ? "Selecting across pages…" : dateSelection ? "Clear selection" : "Select all unassigned leads across pages"}
          </Button>
          <span className="text-sm text-slate-600">
            {filters.added_from === filters.added_through ? filters.added_from : `${filters.added_from} to ${filters.added_through}`} (IST)
          </span>
        </div>
      )}
      {assignmentResult && message(assignmentResult)}
      {bulkRole && selectedIds.length > 0 && (
        <BulkLeadAssignment request={request} role={bulkRole} ids={selectedIds} acrossPages={dateSelection !== null}
          onPending={setAssigning} onComplete={(result) => {
            setAssignmentResult(`Assigned: ${result.assigned} · Already assigned: ${result.unchanged} · Unavailable: ${result.blocked}` +
              (result.interrupted ? ` · Unconfirmed: ${result.remaining}. ${result.interrupted} Reapply the filters to review or retry.` : ""));
            setSelected([]);
            setDateSelection(null);
            setCursor([]);
            state.reload();
            counts.reload();
          }} />
      )}
      {canReject && selectedIds.length > 0 && (
        <BulkRejectLeads request={request} ids={selectedIds} disabled={selectionDisabled} onPending={setAssigning}
          onComplete={(text) => {
            setAssignmentResult(text);
            setSelected([]);
            setDateSelection(null);
            setCursor([]);
            state.reload();
            counts.reload();
          }} />
      )}
      {state.pending ? (
        message("Loading candidates…")
      ) : state.error ? (
        message(state.error)
      ) : !state.data?.length ? (
        message(recruiter ? "No assigned candidates match your filters." : "No candidates found.")
      ) : (
        <Card className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b bg-slate-100 text-slate-700">
              <tr>
                {bulkRole && (
                  <th className="p-4" scope="col">
                    <input type="checkbox" checked={allSelected} disabled={selectionDisabled || dateSelection !== null || !eligible.length}
                      aria-label="Select all eligible leads on this page"
                      onChange={(event) => {
                        const checked = event.target.checked;
                        setSelected((current) => [...current.filter((id) => !eligible.includes(id)), ...(checked ? eligible : [])]);
                      }} />
                  </th>
                )}
                {[
                  ...(stagingHandoffs ? candidateSpreadsheetFields.map(([, label]) => label) :
                    hostedStaging ? ["Candidate ID", "Candidate", "City"] : ["Candidate", "City"]),
                  ...(person.role === "management" ? ["Date added (IST)"] : []),
                  ...(showCounts ? ["Lead status"] : []), "Call status", "Restriction", ...(incoming ? ["Team leader", "Recruiter"] : showAssignee ? ["Recruiter", "Group"] : ["Assignment"]),
                ].map((key) => (
                  <th key={key} className="p-4">
                    {key}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y">
              {state.data.map((row) => (
                <tr key={row.id}>
                  {bulkRole && (
                    <td className="p-4">
                      <input type="checkbox" checked={selectedSet.has(row.id)}
                        disabled={selectionDisabled || dateSelection !== null || !eligible.includes(row.id)}
                        aria-label={`Select lead ${row.name}`}
                        onChange={(event) => {
                          const checked = event.target.checked;
                          setSelected((current) => checked ? [...current, row.id] : current.filter((id) => id !== row.id));
                        }} />
                    </td>
                  )}
                  {callingPilot && <td className="whitespace-nowrap p-4 text-sm">{row.candidate_code || row.external_candidate_id || "—"}</td>}
                  <td className="p-4 font-semibold text-blue-700">
                    {row.lead_status === rejectedStatus ? <><span className="text-slate-900">{row.name}</span>
                      <a className="block text-xs font-normal underline" href="/crm/rejected-leads">Reopen in Rejected leads</a></> :
                      <a href={"/crm/candidates/" + row.id}>{row.name}</a>}
                  </td>
                  {stagingHandoffs && (
                    <td className="whitespace-nowrap p-4 tabular-nums">
                      {row.mobile_numbers?.length ? row.mobile_numbers.join(" · ") : "—"}
                    </td>
                  )}
                  <td className="p-4">{row.city || "—"}</td>
                  {stagingHandoffs && (
                    <>
                      <td className="p-4">{row.state || "—"}</td>
                      <td className="p-4 break-all">{row.mail_ids?.join(" · ") || "—"}</td>
                      <td className="p-4">{row.experience || "—"}</td>
                      <td className="p-4">{row.skills || "—"}</td>
                      <td className="p-4">{row.lead_status === rejectedStatus ? "—" : <LeadResumeLink request={request} row={row} />}</td>
                    </>
                  )}
                  {person.role === "management" && <td className="whitespace-nowrap p-4">
                    <time dateTime={row.created_at}>{new Intl.DateTimeFormat("en-IN", {
                      day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata",
                    }).format(new Date(row.created_at))}</time>
                  </td>}
                  {showCounts && <td className="p-4"><LeadStatusBadge status={row.lead_status} /></td>}
                  <td className="p-4">{callStatusLabel(row.contact_status)}</td>
                  <td className="p-4">{row.restriction}</td>
                  {incoming ? (
                    <>
                      <td className="p-4">{row.team_leader ?? "Unassigned"}</td>
                      <td className="p-4">{row.assigned_recruiter ?? "Unassigned"}</td>
                    </>
                  ) : showAssignee ? (
                    <>
                      <td className="p-4">{assigneeName(row)}</td>
                      <td className="p-4">{assigneeGroup(row)}</td>
                    </>
                  ) : <td className="p-4">{row.ownership}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
      <div className="mt-4 flex gap-2">
        <Button
          variant="outline"
          disabled={!cursor.length || selectionDisabled}
          onClick={() => setCursor(cursor.slice(0, -1))}
        >
          Previous
        </Button>
        <Button
          variant="outline"
          disabled={state.data?.length !== 25 || selectionDisabled}
          onClick={() => {
            const last = state.data?.at(-1);
            if (last) setCursor([...cursor, { after: last.created_at, after_id: last.id }]);
          }}
        >
          Next
        </Button>
      </div>
    </>
  );
}

type BulkAssignmentResult = { assigned: number; unchanged: number; blocked: number };
type AssignmentDestination = "leader" | "recruiter";

function ManagementAssignmentType({ value, onChange, disabled }: {
  value: AssignmentDestination;
  onChange: (value: AssignmentDestination) => void;
  disabled: boolean;
}) {
  return (
    <label className="flex items-center gap-2 text-sm">
      Assign to
      <select className={selectStyle} value={value} disabled={disabled}
        onChange={(event) => onChange(event.target.value === "recruiter" ? "recruiter" : "leader")}>
        <option value="leader">Team Leader</option>
        <option value="recruiter">Recruiter</option>
      </select>
    </label>
  );
}

function BulkLeadAssignment({ request, role, ids, acrossPages, onPending, onComplete }: {
  request: Request;
  role: "management" | "leader";
  ids: string[];
  acrossPages: boolean;
  onPending: (pending: boolean) => void;
  onComplete: (result: BulkAssignmentResult & { interrupted?: string; remaining?: number }) => void;
}) {
  const founder = role === "management";
  const [destinationType, setDestinationType] = useState<AssignmentDestination>(founder ? "leader" : "recruiter");
  const direct = founder && destinationType === "recruiter";
  const title = destinationType === "leader" ? "Team Leader" : "Recruiter";
  const destinations = useLoad<Recruiter[]>(request, direct ? "direct_recruiters" : founder ? "team_leaders" : "recruiters");
  const [pending, setPending] = useState(false);
  const [done, setDone] = useState(0);
  const [error, setError] = useState("");

  async function assign(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    setPending(true);
    onPending(true);
    setError("");
    const total = { assigned: 0, unchanged: 0, blocked: 0 };
    let processed = 0;
    setDone(0);
    try {
      while (processed < ids.length) {
        const batch = ids.slice(processed, processed + 25);
        const result = await request<BulkAssignmentResult>(direct ? "bulk_assign_direct" : "bulk_assign", {
          ids: batch,
          destination: fields.get("destination"),
          reassign: !acrossPages && fields.has("reassign"),
          ...(acrossPages ? { unassigned_only: true } : {}),
        });
        total.assigned += result.assigned;
        total.unchanged += result.unchanged;
        total.blocked += result.blocked;
        processed += batch.length;
        setDone(processed);
      }
      onComplete(total);
    } catch (reason) {
      if (acrossPages || processed) onComplete({ ...total, interrupted: errorText(reason), remaining: ids.length - processed });
      else setError(errorText(reason));
    } finally {
      setPending(false);
      onPending(false);
    }
  }

  return (
    <Card className="mb-4 p-4">
      <h2 className="font-semibold">{ids.length} {ids.length === 1 ? "lead" : "leads"} selected{acrossPages ? " across all pages" : ""}</h2>
      <form className="mt-3 flex flex-wrap items-center gap-2" onSubmit={(event) => void assign(event)}>
        {founder && <ManagementAssignmentType value={destinationType} onChange={setDestinationType} disabled={pending} />}
        <select key={destinationType} name="destination" aria-label={title} className={selectStyle} required defaultValue="" disabled={pending || destinations.pending}>
          <option value="" disabled>Select {title}</option>
          {destinations.data?.map((member) => (
            <option key={member.uid} value={member.uid}>{member.label} · {member.team}</option>
          ))}
        </select>
        {!acrossPages && <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" name="reassign" disabled={pending} /> Replace existing assignments
        </label>}
        <Button type="submit" disabled={pending || destinations.pending || !destinations.data?.length}>
          {pending ? (ids.length > 25 ? `Assigning… ${done} of ${ids.length}` : "Assigning…") : `Assign to ${title}`}
        </Button>
      </form>
      {pending && ids.length > 25 && <p className="mt-2 text-sm" role="status">Keep this page open until it finishes.</p>}
      {destinations.error && message(destinations.error)}
      {!destinations.pending && !destinations.error && !destinations.data?.length && message(`No eligible ${title.toLowerCase()} is available.`)}
      {error && <p className="mt-2 text-sm text-red-700" role="alert">{error}</p>}
    </Card>
  );
}

function LeadResumeLink({ request, row }: { request: Request; row: Candidate }) {
  const url = safeSpreadsheetResumeLink(row.source_resume_url);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  async function open() {
    setPending(true);
    setError("");
    try {
      const signed = await request<{ url: string }>("resume_latest", { id: row.id });
      const destination = new URL(signed.url);
      if (!["http:", "https:"].includes(destination.protocol)) throw new Error("Invalid resume URL.");
      window.location.assign(destination.href);
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setPending(false);
    }
  }
  if (!url && !row.has_private_resume) return <>—</>;
  return (
    <div className="grid gap-1">
      {row.has_private_resume && (
        <button type="button" className="text-left font-semibold text-blue-700 hover:underline" disabled={pending} onClick={() => void open()}>
          {pending ? "Opening…" : "View resume"}
        </button>
      )}
      {url && (
        <a href={url} target="_blank" rel="noopener noreferrer" className="font-semibold text-blue-700 hover:underline">
          Open source link
        </a>
      )}
      {error && <p className="text-red-700" role="alert">{error}</p>}
    </div>
  );
}

const candidateSpreadsheetFields = [
  ["external_candidate_id", "Candidate ID"],
  ["name", "Name"],
  ["phone", "Number"],
  ["city", "City"],
  ["state", "State"],
  ["email", "Mail ID"],
  ["experience", "Experience"],
  ["skills", "Skills"],
  ["source_resume_url", "Resume Link"],
] as const;

const mappings = [
  ["name", "Full name"],
  ["phone", "Primary mobile"],
  ["alternate_phone", "Alternate mobile"],
  ["email", "Email"],
  ["city", "City"],
  ["state", "State"],
  ["qualification", "Qualification"],
  ["experience", "Experience"],
  ["preferred_location", "Preferred location"],
  ["current_company", "Current company"],
  ["current_salary", "Current salary"],
  ["expected_salary", "Expected salary"],
  ["preferred_role", "Preferred role"],
  ["preferred_industry", "Preferred industry"],
  ["contact_status", "Previous call status"],
  ["historical_recruiter", "Previous recruiter"],
  ["remarks", "Remarks"],
  ["callback_date", "Callback date"],
  ["interview_status", "Interview status"],
  ["selection_status", "Selection status"],
  ["joining_status", "Joining status"],
] as const;

const profileOnlyImportFields = new Set([
  "contact_status", "preferred_industry", "selection_status", "interview_status",
  "joining_status", "preferred_location",
]);

const joinedFormFields = [
  ["name", "Full name"], ["phone", "Primary mobile"], ["email", "Email"], ["city", "City"],
  ["current_salary", "Salary"], ["interview_date", "Interview date"], ["joined_on", "Joined date"],
  ["joining_date", "Joining date"],
] as const;
const joinedDateFields = new Set<string>(["interview_date", "joined_on", "joining_date"]);
const joinedCompanies = ["Smile India Trust", "Policymeta", "Turtlemint", "Cogent", "Frankfinn", "AMS BPO", "Pronivy", "Anshuman Marketing", "My MoneyMantra"];

// Management picks the recruiter who placed the candidate; the server checks it is an active recruiter.
function JoinedRecruiterSelect({ request }: { request: Request }) {
  const recruiters = useLoad<Recruiter[]>(request, "direct_recruiters");
  return (
    <label className="grid gap-1 text-sm font-medium">
      Recruiter
      <select className={selectStyle} name="recruiter_uid" required defaultValue="" disabled={recruiters.pending}>
        <option value="" disabled>{recruiters.pending ? "Loading recruiters…" : "Select recruiter"}</option>
        {recruiters.data?.map((user) => (
          <option value={user.uid} key={user.uid}>{user.label}{user.team ? ` · ${user.team}` : ""}</option>
        ))}
      </select>
      {recruiters.error && <span className="text-xs text-red-700">{errorText(recruiters.error)}</span>}
    </label>
  );
}

// `own`: a recruiter adds a candidate, who is assigned to that recruiter (phase2_recruiter_add_lead).
function Manual({ request, numbered, joined = false, own = false }: { request: Request; numbered: boolean; joined?: boolean; own?: boolean }) {
  const [state, setState] = useState("");
  const [saved, setSaved] = useState<string>();
  const [taken, setTaken] = useState<{ key: string; contact: Record<string, unknown> }>();
  const [busy, setBusy] = useState(false);
  return (
    <>
      <Title title={joined ? "Add Joined Candidate" : numbered ? "Create lead" : "Add Candidate"}
        action={joined ? <Button asChild variant="outline"><a href="/crm/joined-candidates">Back to Joined Candidates</a></Button> : undefined} />
      {joined && <p className="mb-4 max-w-3xl text-sm text-slate-600">For someone who has already joined a company. They go straight to Joined Candidates, not to the calling list. If their number is already in the CRM, the same record is used.</p>}
      <Card className="max-w-3xl p-6">
        <form
          onSubmit={async (event) => {
            event.preventDefault();
            if (busy) return;
            const form = event.currentTarget;
            const input = Object.fromEntries(new FormData(form));
            setBusy(true);
            setState("");
            setSaved(undefined);
            setTaken(undefined);
            try {
              const result: { outcome: string; customer_id?: string; candidate_id?: string; candidate_name?: string } = own
                ? await request<{ outcome: string; customer_id?: string; candidate_id?: string }>("phase2_recruiter_add_lead", input)
                : joined
                ? await request<{ outcome: string; customer_id?: string; candidate_name?: string }>("phase2_joined_candidate_create", input)
                : numbered
                  ? await request<{ outcome: string; customer_id?: string }>("create_numbered_lead", input)
                  : { outcome: await request<string>("create", input), customer_id: undefined };
              if (result.customer_id && result.outcome !== "already_joined") form.reset();
              if (own) setSaved(result.candidate_id);
              if (own && result.outcome === "exists") setTaken({ key: crypto.randomUUID(),
                contact: { name: input.name, phone: input.phone, alternate_phone: input.alternate_phone, email: input.email } });
              setState({
                existing: `${result.candidate_name} (${result.customer_id}) was already in the CRM and is now in Joined Candidates. No new lead was made.`,
                already_joined: `${result.candidate_name} (${result.customer_id}) is already in Joined Candidates.`,
                several: "This mobile number and email belong to two different candidates in the CRM. Enter only the correct one.",
                created: joined && result.customer_id ? `${result.candidate_name ?? "The candidate"} (${result.customer_id}) was added to Joined Candidates.`
                  : own ? `Candidate ${result.customer_id} added to your leads.`
                  : result.customer_id ? `Lead saved with Candidate ID ${result.customer_id}.` : "Candidate saved.",
                review: "This phone or email is already in the CRM, so no second lead was made.",
                submitted: "Lead submitted.",
                invalid: own ? "Enter a valid name and 10-digit mobile number. Check the email too, if you added one."
                  : "Enter a valid name and at least one contact method.",
                yours: "This candidate is already in your leads.",
                exists: "This mobile number or email is already in the CRM. You can ask Management for this lead.",
                do_not_call: "This person asked not to be called, so they can't be added.",
              }[result.outcome] ?? result.outcome);
            } catch (error) {
              setState(errorText(error));
            } finally {
              setBusy(false);
            }
          }}
        >
          <div className="grid gap-4 md:grid-cols-2">
            {(joined ? joinedFormFields : mappings.slice(0, 14)).map(([field, label]) => (
              <label className="grid gap-1 text-sm font-medium" key={field}>
                {label}
                <Input
                  name={field}
                  type={joinedDateFields.has(field) ? "date" : undefined}
                  required={field === "name" || (own && field === "phone") || (joined && field === "joined_on")}
                  maxLength={joinedDateFields.has(field) ? undefined : field === "email" ? 254 : 160}
                />
              </label>
            ))}
            {joined && <JoinedRecruiterSelect request={request} />}
            {joined && <label className="grid gap-1 text-sm font-medium">
              Company
              <select className={selectStyle} name="company" required defaultValue="">
                <option value="" disabled>Select company</option>
                {joinedCompanies.map((company) => <option value={company} key={company}>{company}</option>)}
              </select>
            </label>}
          </div>
          <Button className="mt-5" disabled={busy}>
            {joined ? "Save joined candidate" : numbered ? "Save lead" : "Save candidate"}
          </Button>
          {state && message(state)}
          {saved && <Button asChild variant="outline" className="mt-3"><a href={"/crm/candidates/" + saved}>Open candidate</a></Button>}
        </form>
        {taken && <RequestLead key={taken.key} request={request} contact={taken.contact} />}
      </Card>
    </>
  );
}

type RecruiterQueueAction = "skip" | "next";
type QueueLead = { id: string; due_callback?: string | null; priority?: number; interview_at?: string | null };

function queueReason(lead: QueueLead) {
  if (lead.priority === 0) return lead.interview_at
    ? `Interview reminder: ${new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: callbackTimeZone }).format(new Date(lead.interview_at))}`
    : "Interview reminder";
  if (lead.priority === undefined) return lead.due_callback ? "Callback due" : "";
  return ["", "New lead", "Callback due", "Interested: follow up", "Follow-up call", "Said YES on WhatsApp"][lead.priority] ?? "";
}

function RecruiterLeadQueue({ request, person }: { request: Request; person: Session }) {
  const [queueId, setQueueId] = useState(() => crypto.randomUUID());
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [error, setError] = useState("");
  const attempt = useRef<{ candidate: string; action: RecruiterQueueAction; id: string } | undefined>(undefined);
  const queue = useLoad<QueueLead | null>(request, "recruiter_queue", JSON.stringify({ queue_id: queueId }));

  async function move(candidate: string, action: RecruiterQueueAction) {
    if (pending) return;
    const current = attempt.current;
    const requestId = current?.candidate === candidate && current.action === action ? current.id : crypto.randomUUID();
    attempt.current = { candidate, action, id: requestId };
    setPending(true);
    setFeedback("");
    setError("");
    try {
      await request("recruiter_queue_action", { id: candidate, action, queue_id: queueId, request_id: requestId });
      attempt.current = undefined;
      setFeedback(action === "skip" ? "Lead skipped for today." : "");
      queue.reload();
    } catch (reason) {
      if (reason instanceof CrmRequestError && reason.status === 403) {
        setFeedback("That lead is no longer available. Loading your next lead.");
        queue.reload();
      } else setError(errorText(reason));
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      {feedback && message(feedback)}
      {error && <p role="alert" className="mb-3 text-sm text-red-700">{error}</p>}
      {queue.pending ? message("Loading your next lead…") : queue.error ? message(queue.error) : queue.data ? (
        <Profile key={queue.data.id} request={request} person={person} id={queue.data.id} onRejected={() => {
          setFeedback("Lead rejected. Loading your next lead.");
          queue.reload();
        }}
          onScheduled={() => {
            setFeedback("Interview scheduled. The candidate moved to Interviews. Loading your next lead.");
            queue.reload();
          }}
          queueControls={(row) => (
            <div className="flex flex-wrap gap-2">
              {queue.data && queueReason(queue.data) && <span className="self-center text-sm font-semibold text-amber-800">{queueReason(queue.data)}</span>}
              <Button type="button" variant="outline" disabled={pending} onClick={() => void move(row.id, "skip")}>Skip this lead</Button>
              <Button type="button" disabled={pending} onClick={() => void move(row.id, "next")}>Next lead</Button>
            </div>
          )} />
      ) : (
        <Card className="p-5">
          <h1 className="text-xl font-bold">No more leads in this queue</h1>
          <div className="mt-4 flex flex-wrap gap-2">
            <Button type="button" variant="outline" onClick={() => { setFeedback(""); setQueueId(crypto.randomUUID()); }}>
              Restart queue
            </Button>
            <Button asChild variant="outline"><a href="/crm/my-candidates">My Candidates</a></Button>
          </div>
        </Card>
      )}
    </>
  );
}

function Profile({ request, person, id, queueControls, onRejected, onScheduled }: {
  request: Request;
  person: Session;
  id: string;
  queueControls?: (row: CandidateDetail) => ReactNode;
  onRejected?: () => void;
  onScheduled?: () => void;
}) {
  const state = useLoad<CandidateDetail>(request, "detail", JSON.stringify({ id }),
    callingPilot && person.role !== "marketing" ? candidateRefreshMs : 0);
  const [feedback, setFeedback] = useState("");
  const [statusDraft, setStatusDraft] = useState<string>();
  const [interviewOpen, setInterviewOpen] = useState(false);
  const [interviewsRevision, setInterviewsRevision] = useState(0);
  const [whatsAppRevision, setWhatsAppRevision] = useState(0);
  const [whatsAppUnread, setWhatsAppUnread] = useState(0);
  const [busy, setBusy] = useState(false);
  const [panel, setPanel] = useState<"communicate" | "assignments" | "activity">("communicate");
  const [panelOpen, setPanelOpen] = useState(false);
  const panelReturnFocus = useRef<HTMLElement | null>(null);
  const [commentRevision, setCommentRevision] = useState(0);
  function save(event: FormEvent<HTMLFormElement>, operation: string) {
    event.preventDefault();
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    setBusy(true);
    void request<string>(operation, { ...fields, id })
      .then((value) => {
        setFeedback(value === "saved" ? "Saved." : value);
        if (operation === "status" && value === "saved") {
          setStatusDraft(undefined);
          setCommentRevision((revision) => revision + 1);
        }
        state.reload();
      })
      .catch((error: unknown) => setFeedback(errorText(error)))
      .finally(() => setBusy(false));
  }
  if (!state.data) return message(state.error || "Loading candidate…");
  const row = state.data;
  const profileFields = Object.entries(row.fields)
    .filter(([key, value]) => Boolean(value) && !profileOnlyImportFields.has(key))
    .map(([key, value]) => [key, value] as const);
  for (const [key, label] of mappings) {
    if (!profileOnlyImportFields.has(key)) continue;
    const value = key === "contact_status"
      ? row.contact_status === "Status Unknown" ? undefined : row.contact_status
      : row.fields[key];
    profileFields.push([label, value?.trim() || "NA"]);
  }
  const showSidebar = callingPilot;
  const archiveControls = stagingHandoffs && person.role === "management" && (
    <div className="flex flex-wrap gap-2">
      <ArchiveAction request={request} operation="archive_lead" id={id} label="Archive lead"
        prompt="Archive this lead? You can restore it from Archived leads."
        onSuccess={() => window.location.assign("/crm/archived-leads")} />
      {row.deletable && (
        <ArchiveAction request={request} operation="delete_lead" id={id} label="Delete permanently"
          prompt="Permanently delete this lead? This cannot be undone."
          onSuccess={() => window.location.assign("/crm/candidates")} />
      )}
    </div>
  );
  return (
    <div className={showSidebar ? "grid gap-4 lg:-ml-9 lg:grid-cols-[3.75rem_minmax(0,1fr)] lg:items-start" : undefined}>
      <div className={`flex min-w-0 flex-wrap items-start justify-between gap-4 ${showSidebar ? "lg:col-start-2 lg:row-start-1" : "mb-5"}`}>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <h1 className="text-3xl font-bold tracking-tight">{row.candidate_code ? `${row.candidate_code} – ${row.name}` : row.name}</h1>
          {callingPilot && (person.role === "leader" || person.role === "recruiter") && (
            <CandidateCallback key={id} request={request} id={id} revision={commentRevision} />
          )}
        </div>
        <div id={`candidate-call-controls-${id}`} className="flex scroll-mt-5 flex-wrap items-start gap-2">
          {callingPilot && person.role === "recruiter" && <ManualCall request={request} id={id} onSaved={() => {
            state.reload();
            setCommentRevision((revision) => revision + 1);
          }}>
            <WhatsAppButton key={id} request={request} id={id} unread={whatsAppUnread} onOpened={() => setWhatsAppUnread(0)}
              onClosed={() => setWhatsAppRevision((revision) => revision + 1)} />
          </ManualCall>}
          {queueControls ? queueControls(row) : archiveControls}
        </div>
      </div>
        {showSidebar && (
          <Sheet open={panelOpen} onOpenChange={setPanelOpen}>
            <nav aria-label="Candidate tools" className="flex flex-wrap divide-x divide-slate-200 border-b border-slate-300 bg-white lg:sticky lg:top-4 lg:col-start-1 lg:row-start-1 lg:row-span-2 lg:flex-col lg:self-start lg:divide-x-0 lg:divide-y lg:border-b-0 lg:border-r">
              {([["communicate", "Communication", ["Comm", "unication"], Phone], ["assignments", "Assignment & group", ["Assignment", "& group"], Users], ["activity", "Activity", ["Activity"], Activity]] as const)
                .map(([value, label, lines, Icon]) => <SheetTrigger asChild key={value}>
                  <Button type="button" variant="ghost" size="sm" className="h-auto min-h-12 gap-1.5 rounded-none px-1 py-2 text-center text-[9px] font-medium leading-tight lg:w-full lg:flex-col"
                    aria-label={label}
                    aria-expanded={panelOpen && panel === value}
                    onClick={(event) => { panelReturnFocus.current = event.currentTarget; setPanel(value); }}>
                    <Icon className="size-4 shrink-0 text-blue-700" aria-hidden="true" />
                    <span aria-hidden="true">{lines.map((line) => <span key={line} className="block">{line}</span>)}</span>
                  </Button>
                </SheetTrigger>)}
            </nav>
            <SheetContent side="left" className="flex w-full flex-col gap-0 overflow-hidden bg-slate-50 p-0 sm:max-w-2xl"
              onCloseAutoFocus={(event) => {
                if (panelReturnFocus.current?.isConnected) {
                  event.preventDefault();
                  panelReturnFocus.current.focus();
                }
              }}>
              <header className="border-b bg-white px-5 pb-4 pt-5 pr-14">
                <SheetTitle>Candidate activity workspace</SheetTitle>
                <SheetDescription>{[row.candidate_code, row.name].filter(Boolean).join(" · ")}</SheetDescription>
                <nav aria-label="Candidate tools sections" className="mt-4 flex flex-wrap gap-2">
                  {([["communicate", "Communicate"], ["assignments", "Assignment & group"], ["activity", "Activity"]] as const)
                    .map(([value, label]) => <Button key={value} type="button" size="sm" aria-pressed={panel === value}
                      variant={panel === value ? "default" : "outline"} onClick={() => setPanel(value)}>{label}</Button>)}
                </nav>
              </header>
              <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4" key={id + panel}>
                {person.role === "marketing" ? message("Detailed candidate history is available to authorized recruitment staff.") :
                  panel === "assignments" ? <CandidateDeviceLog request={request} id={id} revision={commentRevision} mode="assignments" /> :
                  panel === "activity" ? <>
                    <CandidateHistory request={request} id={id} section="log" />
                    <CandidateDeviceLog request={request} id={id} revision={commentRevision} mode="calls" />
                  </> : <>
                    {person.role === "recruiter" && <Button type="button" variant="outline" onClick={() => {
                      panelReturnFocus.current = document.getElementById(`candidate-call-controls-${id}`)?.querySelector("button") ?? null;
                      setPanelOpen(false);
                    }}>Go to call and message controls</Button>}
                    <h2 className="mt-4 text-sm font-semibold">Call outcomes</h2>
                    <CandidateOutcomeHistory request={request} id={id} revision={commentRevision} />
                    <CandidateDeviceLog request={request} id={id} revision={commentRevision} mode="calls" />
                    <details className="mt-5"><summary className="cursor-pointer text-sm font-semibold">Resume collection</summary>
                      <CallingCandidateDetails request={request} id={id} role={person.role} revision={commentRevision} includeCallHistory={false}
                        onRecycle={() => { state.reload(); setCommentRevision((revision) => revision + 1); }} />
                    </details>
                  </>}
              </div>
            </SheetContent>
          </Sheet>
        )}
        <div className={showSidebar ? "min-w-0 lg:col-start-2 lg:row-start-2" : "min-w-0"}>
            {callingPilot && person.role !== "marketing" &&
              <PinnedNote key={"note" + id} request={request} id={id} note={row.pinned_note} onSaved={state.reload} />}
            {callingPilot && person.role === "recruiter" &&
              <MissingDetails key={"missing" + id} request={request} id={id} fields={row.fields} onSaved={state.reload} />}
            {hostedStaging && person.role !== "marketing" && <>
              <WebsiteProfile key={"website" + id} id={id} request={request} />
              <CandidatePortalPanel key={id} id={id} request={request} />
            </>}
      <div className="grid items-start gap-4 xl:grid-cols-2">
        <div className="grid min-w-0 gap-4">
        <Card className="min-w-0 overflow-hidden">
          <div className="border-b border-slate-200 bg-slate-50 px-5 py-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              {hostedStaging ? <CandidateName request={request} id={id} name={row.name} onSave={(name) => {
                state.setData((current) => current ? { ...current, name } : current);
                state.reload();
              }} /> : <h2 className="flex items-center gap-2 font-bold text-slate-950">
                <UserRound aria-hidden="true" className="size-4 text-blue-700" /> {row.name}
              </h2>}
              {hostedStaging && <RejectCandidateLead request={request} id={id} onRejected={() => {
                if (onRejected) onRejected();
                else window.location.assign(person.role === "management" ? "/crm/rejected-leads" :
                  person.role === "recruiter" ? "/crm/my-candidates" : "/crm/candidates");
              }} />}
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              <LeadStatusBadge status={row.lead_status} prefix />
              <span className="rounded-full bg-blue-100 px-3 py-1 text-xs font-medium text-blue-900">{callStatusLabel(row.contact_status)}</span>
              <span className={row.restriction === "Available"
                ? "rounded-full bg-emerald-100 px-3 py-1 text-xs font-medium text-emerald-900"
                : "rounded-full bg-amber-100 px-3 py-1 text-xs font-medium text-amber-950"}>{row.restriction}</span>
              <span className="rounded-full bg-white px-3 py-1 text-xs font-medium text-slate-700 ring-1 ring-inset ring-slate-200">{row.ownership}</span>
            </div>
          </div>
          <div className="p-5">
            <LeadContacts key={"contacts" + id} request={request} id={id} contacts={row.contacts} callNumber={row.call_number}
              editable={callingPilot && person.role !== "marketing" && row.restriction !== "Do Not Call"}
              wrongNumber={row.contact_status === "Wrong Number"} onSaved={() => {
                state.reload();
                setCommentRevision((revision) => revision + 1);
              }} />
            {profileFields.length > 0 && <dl className="mt-4 grid gap-x-5 gap-y-3 border-t border-slate-200 pt-4 text-sm sm:grid-cols-2">
              {profileFields.map(([key, value]) => <div key={key} className="min-w-0">
                <dt className="capitalize text-slate-600">{key.replaceAll("_", " ")}</dt>
                <dd className="break-words font-medium text-slate-950">{value}</dd>
              </div>)}
            </dl>}
          </div>
        </Card>
        {callingPilot && person.role !== "marketing" &&
          <CandidateComments key={id} request={request} id={id} revision={commentRevision}
            live />}
        </div>
        {person.role !== "marketing" && (
          <Card className="p-5">
            <h2 className="mb-3 font-bold">Update candidate</h2>
            <form className="flex flex-wrap gap-2" onSubmit={(event) => save(event, "status")}>
              <select
                className={selectStyle}
                name="status"
                aria-label={stagingHandoffs ? "Call disposition" : "Contact status"}
                value={statusDraft ?? row.contact_status}
                onChange={(event) => setStatusDraft(event.target.value)}
                disabled={busy}
              >
                {!statuses.includes(row.contact_status) && <option>{row.contact_status}</option>}
                {statuses.map((status) => (
                  <option key={status}>{status}</option>
                ))}
                {callingPilot && <option value={interviewScheduledOption} className="font-semibold text-emerald-700">{interviewScheduledOption}</option>}
              </select>
              {callingPilot && statusDraft === interviewScheduledOption
                ? <Button type="button" className="bg-emerald-600 text-white hover:bg-emerald-700" disabled={busy}
                    onClick={() => setInterviewOpen(true)}>Schedule interview</Button>
                : <>
                  {callingPilot && statusDraft === "Not Interested" && <RefusalFields request={request} />}
                  <Button disabled={busy}>{stagingHandoffs ? "Save disposition" : "Save status"}</Button>
                </>}
            </form>
            {callingPilot && <ScheduleInterviewDialog request={request} id={id} name={row.name} open={interviewOpen}
              onOpenChange={setInterviewOpen} onScheduled={() => {
                setStatusDraft(undefined);
                setInterviewsRevision((value) => value + 1);
                if (onScheduled) onScheduled();
                else if (person.role === "recruiter") window.location.assign("/crm/interviews");
              }} />}
            <details className="mt-4 border-t border-slate-200 pt-3">
              <summary className="cursor-pointer text-sm font-medium text-blue-700">Edit profile details</summary>
              <form className="mt-3 grid gap-3 sm:grid-cols-2" onSubmit={(event) => save(event, "update")}>
                {mappings.slice(4, 14).map(([key, label]) => (
                  <label className="grid gap-1 text-sm" key={key}>
                    {label}
                    <Input key={row.fields[key]} name={key} defaultValue={row.fields[key] ?? ""} />
                  </label>
                ))}
                <Button className="w-fit sm:col-span-2" disabled={busy} variant="secondary">Save profile</Button>
              </form>
            </details>
          </Card>
        )}
        {lead(person) && (
          <>
            {assignmentControls && person.role === "management" ? (
              <TeamHandoff request={request} busy={busy} save={save} current={row.team_leader} />
            ) : <Allocation request={request} busy={busy} save={save} />}
            <Card className="p-5">
              <h2 className="mb-3 font-bold">Contact restrictions</h2>
              {row.restriction === "Do Not Call" ? (
                message("This candidate opted out.")
              ) : (
                <form className="grid gap-2" onSubmit={(event) => save(event, "restriction")}>
                  <select
                    className={selectStyle}
                    name="restriction"
                    aria-label="Restriction"
                    key={row.restriction}
                    defaultValue={row.restriction}
                  >
                    {["Available", "Temporarily Restricted", "Follow-up Only"].map((item) => (
                      <option key={item}>{item}</option>
                    ))}
                  </select>
                  <Input
                    name="reason"
                    aria-label="Restriction reason"
                    placeholder="Reason for restriction"
                  />
                  <Button variant="secondary" disabled={busy}>
                    Save restriction
                  </Button>
                </form>
              )}
            </Card>
          </>
        )}
        {!showSidebar && <Card className="p-5">
          <h2 className="font-bold">Assignment history</h2>
          {row.assignments.length
            ? row.assignments.map((assignment) => (
                <div key={assignment.id} className="mt-3 border-t pt-2 text-sm">
                  {assignment.recruiter} · {assignment.ended_at ? "Ended" : "Active"}
                  {!stagingHandoffs && <p>{assignment.reason}</p>}
                  {!stagingHandoffs && assignment.ended_reason && <p>{assignment.ended_reason}</p>}
                  <p className="text-slate-500">{date(assignment.started_at)}</p>
                </div>
              ))
            : message("No assignments recorded.")}
        </Card>}
        {callingPilot && person.role !== "marketing" && <CandidateInterviews key={id + ":" + interviewsRevision} request={request} id={id}
          canConfirm={lead(person)} canMessage={person.role === "recruiter"} />}
        {callingPilot && person.role !== "marketing" && <WhatsAppBox key={"whatsapp:" + id + ":" + interviewsRevision + ":" + whatsAppRevision} request={request} id={id} onUnread={setWhatsAppUnread} />}
        <Card className="p-5">
          <h2 className="font-bold">Job applications</h2>
          {row.applications.length
            ? row.applications.map((entry) => (
                <form
                  key={entry.application_id}
                  onSubmit={(event) => save(event, "application_status")}
                  className="mt-3 flex flex-wrap items-center gap-2"
                >
                  <span className="break-all text-xs">{entry.application_id}</span>
                  <input type="hidden" name="application" value={entry.application_id} />
                  <select
                    className={selectStyle}
                    aria-label="Application status"
                    name="status"
                    defaultValue={entry.status}
                  >
                    {options.map((item) => (
                      <option key={item}>{item}</option>
                    ))}
                  </select>
                  <Button size="sm" disabled={busy}>
                    Save
                  </Button>
                </form>
              ))
            : message("No linked applications.")}
        </Card>
        {callingPilot && person.role !== "marketing" && <ReferAFriend key={"refer:" + id} request={request} id={id} />}
        {person.role !== "recruiter" && row.sources && <Card className="p-5">
          <h2 className="font-bold">Sources</h2>
          {row.sources.map((source, index) => (
            <p className="mt-2 text-sm" key={index}>
              {source.kind} · {date(source.created_at)}
            </p>
          ))}
        </Card>}
        {person.role !== "marketing" && request === crmRequest && (
          <CandidateResumes key={id} id={id} request={request} canUpload={hostedStaging && person.role === "recruiter"} />
        )}
      </div>
      {feedback && message(feedback)}
        </div>
    </div>
  );
}

type CandidateHistoryEntry = {
  id: string;
  label: string;
  person: string;
  created_at: string;
  ended_at: string | null;
};

function CandidateHistory({ request, id, section }: {
  request: Request;
  id: string;
  section: "log" | "assignments";
}) {
  const assignment = section === "assignments";
  const [cursor, setCursor] = useState<{ before: string; before_id: string }[]>([]);
  const history = useLoad<CandidateHistoryEntry[]>(request,
    assignment ? "candidate_assignment_history" : "candidate_activity",
    JSON.stringify({ id, ...cursor.at(-1) }));
  return (
    <Card className="p-5">
      <h2 className="text-lg font-bold">{assignment ? "Assignment history" : "Activity log"}</h2>
      {history.pending ? message("Loading history…") : history.error ? message(history.error) : history.data?.length ? (
        <ul className="mt-4 space-y-3 border-l-2 border-slate-200 pl-4">
          {history.data.map((entry) => (
            <li key={entry.id} className="relative rounded-xl border bg-white px-4 py-3 text-sm before:absolute before:-left-[22px] before:top-5 before:size-2.5 before:rounded-full before:bg-slate-500">
              <strong className="capitalize">{entry.label.replaceAll("_", " ")}</strong>
              <p className={textStyle}>
                {entry.person} · <time dateTime={entry.created_at}>{date(entry.created_at)}</time>
              </p>
              {assignment && <p className={textStyle}>{entry.ended_at
                ? <>Ended <time dateTime={entry.ended_at}>{date(entry.ended_at)}</time></>
                : "Active"}</p>}
            </li>
          ))}
        </ul>
      ) : message(assignment ? "No assignments recorded." : "No activity recorded.")}
      {(cursor.length > 0 || history.data?.length === 25) && (
        <div className="mt-3 flex gap-2">
          <Button size="sm" variant="outline" disabled={!cursor.length || history.pending}
            onClick={() => setCursor(cursor.slice(0, -1))}>Newer entries</Button>
          <Button size="sm" variant="outline" disabled={history.data?.length !== 25 || history.pending} onClick={() => {
            const last = history.data?.at(-1);
            if (last) setCursor([...cursor, { before: last.created_at, before_id: last.id }]);
          }}>Older entries</Button>
        </div>
      )}
    </Card>
  );
}

type InterviewRow = {
  id: string;
  company: string;
  role_title: string;
  interview_at: string;
  joined_on: string | null;
  recruiter: string;
  outcome?: InterviewOutcome | null;
  outcome_note?: string | null;
  outcome_by?: string | null;
  confirmation?: string | null;
  joining?: JoiningPlanData | null;
  no_shows?: number;
};
type InterviewOutcome = "Selected" | "Rejected" | "No-show";
const interviewOutcomes: InterviewOutcome[] = ["Selected", "Rejected", "No-show"];
const outcomeBadge: Record<string, string> = {
  Selected: "bg-emerald-100 text-emerald-900", Rejected: "bg-red-100 text-red-900", "No-show": "bg-amber-100 text-amber-900",
  "Awaiting outcome": "bg-amber-50 text-amber-900 ring-1 ring-amber-200",
  Confirmed: "bg-emerald-100 text-emerald-900", "Not coming": "bg-red-100 text-red-900",
};

// The candidate's answer on the reminder call, saved from the dialer (phase2 interview lists return it).
function InterviewAnswer({ answer }: { answer?: string | null }) {
  return <span className={"w-fit whitespace-nowrap rounded-full px-2 py-1 text-xs font-medium " +
    (answer ? outcomeBadge[answer] ?? "" : "bg-slate-100 text-slate-700")}>{answer || "Not confirmed yet"}</span>;
}

type ConfirmationDay = { total: number; confirmed: number; not_coming: number };
// Today's and tomorrow's interviews by answer: all for Management, the recruiter's own otherwise.
function InterviewConfirmations({ request }: { request: Request }) {
  const state = useLoad<{ today: ConfirmationDay; tomorrow: ConfirmationDay }>(request, "phase2_interview_confirmations", "", 60000);
  if (state.error) return <p className="mb-4 text-sm text-red-700" role="alert">{errorText(state.error)}</p>;
  if (!state.data) return null;
  return <div className="mb-4 grid gap-3 sm:grid-cols-2">
    {([["Today", state.data.today], ["Tomorrow", state.data.tomorrow]] as const).map(([label, day]) => (
      <Card key={label} className="p-4">
        <h2 className="text-sm font-semibold">{label}: {day.total} {day.total === 1 ? "interview" : "interviews"}</h2>
        <p className="mt-1 text-sm text-slate-700">
          {day.confirmed} confirmed · {day.not_coming} not coming · {day.total - day.confirmed - day.not_coming} not confirmed yet
        </p>
      </Card>
    ))}
  </div>;
}
type PipelineRow = {
  id: string;
  candidate_id: string;
  candidate_code: string;
  candidate_name: string;
  company: string | null;
  role_title: string | null;
  city?: string | null;
  salary?: string | number | null;
  recruiter?: string | null;
  team_leader?: string | null;
  interview_at?: string;
  joined_on?: string | null;
  interview_date?: string | null;
  joining_date?: string | null;
  mobile?: string | null;
  email?: string | null;
  management_entry?: boolean;
  sort_day?: string;
  credited?: boolean;
  can_open?: boolean;
  interview_status?: string;
  confirmation?: string | null;
};
const interviewTime = new Intl.DateTimeFormat("en-IN", {
  dateStyle: "medium", timeStyle: "short", timeZone: callbackTimeZone,
});

// Takes the candidate off Joined Candidates only. The server checks the caller is Management,
// keeps the candidate and its history, and records who removed it, when and why.
function RemoveJoinedCandidate({ request, row, onRemoved }: { request: Request; row: PipelineRow; onRemoved: () => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  async function remove() {
    setBusy(true);
    setError("");
    try {
      const result = await request<{ outcome: string }>("phase2_joined_candidate_remove", {
        candidate_id: row.candidate_id, reason: reason.trim() || undefined,
      });
      setOpen(false);
      setReason("");
      if (result.outcome !== "removed") setError("This candidate was already removed from Joined Candidates.");
      onRemoved();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }
  return <>
    <AlertDialog open={open} onOpenChange={(next) => { if (!busy) { setOpen(next); if (next) setError(""); } }}>
      <AlertDialogTrigger asChild>
        <Button size="sm" variant="outline" className="text-red-700">Remove</Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Remove {row.candidate_name} from Joined Candidates?</AlertDialogTitle>
          <AlertDialogDescription>
            {row.candidate_code} will no longer appear in Joined Candidates. The candidate record, profile, assignments,
            calls, comments, interviews and resume are kept, and the candidate can be booked again.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <label className="grid gap-1 text-sm font-medium">
          Reason (optional)
          <Input value={reason} maxLength={300} onChange={(event) => setReason(event.target.value)} disabled={busy} />
        </label>
        {error && <p className="text-sm text-red-700" role="alert">{error}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          <Button className="bg-red-700 hover:bg-red-800" disabled={busy} onClick={() => void remove()}>
            {busy ? "Removing…" : "Remove from Joined Candidates"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    {!open && error && <p className="mt-1 text-xs text-red-700" role="alert">{error}</p>}
  </>;
}

function RecruitmentPipeline({ request, joined, canAddCandidate }: { request: Request; joined: boolean; canAddCandidate?: boolean }) {
  const [dates, setDates] = useState<{ from?: string; to?: string }>({});
  const [pages, setPages] = useState<{ cursor_date: string; cursor_id: string }[]>([]);
  const state = useLoad<PipelineRow[]>(request, joined ? "phase2_joined_candidates" : "phase2_interviews",
    JSON.stringify({ ...dates, ...pages.at(-1) }));
  const [filterError, setFilterError] = useState("");
  const rows = state.data ?? [];
  return <>
    <Title title={joined ? "Joined Candidates" : "Interviews"} action={joined && canAddCandidate ? <Button asChild><a href="/crm/candidates/new?joined=1">Add joined candidate</a></Button> : undefined} />
    {!joined && <InterviewConfirmations request={request} />}
    {!joined && <Card className="mb-4 p-4">
      <form className="flex flex-wrap items-end gap-3" onSubmit={(event) => {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        const from = String(fields.get("from") ?? "");
        const to = String(fields.get("to") ?? "");
        if (from && to && to < from) { setFilterError("The end date must be on or after the start date."); return; }
        setFilterError("");
        setPages([]);
        setDates({ from: from || undefined, to: to || undefined });
      }} onReset={() => { setDates({}); setPages([]); setFilterError(""); }}>
        <label className="grid gap-1 text-sm">From date<Input type="date" name="from" /></label>
        <label className="grid gap-1 text-sm">To date<Input type="date" name="to" /></label>
        <Button type="submit">Apply dates</Button>
        <Button type="reset" variant="outline">Clear dates</Button>
      </form>
      {filterError && <p className="mt-2 text-sm text-red-700" role="alert">{filterError}</p>}
    </Card>}
    <ListTotal request={request} list={joined ? "phase2_joined_candidates" : "phase2_interviews"} filters={dates}
      noun={joined ? "joined candidate" : "interview"} revision={state.data} />
    <Card className="overflow-x-auto">
      {state.pending ? message("Loading candidates…") : state.error ? message(state.error) : rows.length ? (
        <table className="w-full min-w-[36rem] text-left text-sm">
          <thead className="border-b bg-slate-50">
            <tr>
              <th className="p-4">Candidate</th><th className="p-4">Mobile</th><th className="p-4">Email</th><th className="p-4">City</th><th className="p-4">Salary</th><th className="p-4">Company and role</th>
              {joined && <th className="p-4">Interview date</th>}
              <th className="p-4">{joined ? "Joined on" : "Interview (IST)"}</th>
              {!joined && <th className="p-4">Candidate's answer</th>}
              {joined && <th className="p-4">Joining date</th>}
              {joined && <th className="p-4">Recruiter</th>}
              {joined && <th className="p-4">Incentive credit</th>}
              {joined && canAddCandidate && <th className="p-4"><span className="sr-only">Actions</span></th>}
            </tr>
          </thead>
          <tbody className="divide-y">
            {rows.map((row) => <tr key={row.id}>
              <td className="p-4">
                <div className="text-xs text-slate-600">{row.candidate_code}</div>
                {row.can_open === false ? row.candidate_name :
                  <a className="font-medium text-blue-700" href={"/crm/candidates/" + row.candidate_id}>{row.candidate_name}</a>}
              </td>
              <td className="p-4">{row.mobile || "—"}</td>
              <td className="p-4">{row.email || "—"}</td>
              <td className="p-4">{row.city || "—"}</td>
              <td className="p-4">{row.salary || "—"}</td>
              <td className="p-4">{row.company || "—"}{row.role_title && <div className="text-slate-600">{row.role_title}</div>}</td>
              {joined && <td className="p-4">{row.interview_date || "—"}</td>}
              <td className="p-4">{joined ? row.joined_on || "Date not recorded" :
                row.interview_at && interviewTime.format(new Date(row.interview_at))}</td>
              {!joined && <td className="p-4"><InterviewAnswer answer={row.confirmation} /></td>}
              {joined && <td className="p-4">{row.joining_date || "—"}</td>}
              {joined && <td className="p-4">{row.recruiter || "—"}</td>}
              {joined && <td className="p-4">
                {row.credited ? <span className="rounded-full bg-emerald-100 px-2 py-1 text-xs font-medium text-emerald-900">Credited to you</span> :
                  row.management_entry ? <span className="text-slate-600">Added by Management</span> :
                  <span className="text-slate-600">Awaiting confirmation</span>}
              </td>}
              {joined && canAddCandidate && <td className="p-4">
                {row.management_entry && <RemoveJoinedCandidate request={request} row={row} onRemoved={state.reload} />}
              </td>}
            </tr>)}
          </tbody>
        </table>
      ) : message(joined ? "No joined candidates to show." : "No upcoming interviews match these dates.")}
    </Card>
    {(pages.length > 0 || rows.length === 25) && <div className="mt-3 flex gap-2">
      <Button variant="outline" disabled={!pages.length || state.pending} onClick={() => setPages(pages.slice(0, -1))}>Previous</Button>
      <Button variant="outline" disabled={rows.length !== 25 || state.pending} onClick={() => {
        const last = rows.at(-1);
        const date = joined ? last?.sort_day : last?.interview_at;
        if (last && date) setPages([...pages, { cursor_date: date, cursor_id: last.id }]);
      }}>Next</Button>
    </div>}
  </>;
}

// Management only: every recruiter's interviews from phase2_all_interviews. The server refuses other roles.
function AllInterviews({ request }: { request: Request }) {
  const [scope, setScope] = useState<"upcoming" | "past">("upcoming");
  const [filters, setFilters] = useState<{ from?: string; to?: string; recruiter_uid?: string }>({});
  const [pages, setPages] = useState<{ cursor_date: string; cursor_id: string }[]>([]);
  const [filterError, setFilterError] = useState("");
  const recruiters = useLoad<Recruiter[]>(request, "direct_recruiters");
  const state = useLoad<PipelineRow[]>(request, "phase2_all_interviews",
    JSON.stringify({ scope, ...filters, ...pages.at(-1) }));
  const rows = state.data ?? [];
  const badge: Record<string, string> = {
    ...outcomeBadge, Upcoming: "bg-sky-100 text-sky-900", Joined: "bg-blue-100 text-blue-900", "Interview done": "bg-slate-100 text-slate-700",
  };
  return <>
    <Title title="Interviews" />
    <p className="-mt-2 mb-4 text-sm text-slate-600">Interviews scheduled by all recruiters.</p>
    <InterviewConfirmations request={request} />
    <div className="mb-4 flex gap-2" role="group" aria-label="Which interviews">
      {(["upcoming", "past"] as const).map((value) => (
        <Button key={value} variant={scope === value ? "default" : "outline"} aria-pressed={scope === value}
          className={scope === value && value === "upcoming" ? "bg-emerald-600 text-white hover:bg-emerald-700" : undefined}
          onClick={() => { setScope(value); setPages([]); }}>
          {value === "upcoming" ? "Upcoming" : "Past"}
        </Button>
      ))}
    </div>
    <Card className="mb-4 p-4">
      <form className="flex flex-wrap items-end gap-3" onSubmit={(event) => {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        const from = String(fields.get("from") ?? "");
        const to = String(fields.get("to") ?? "");
        const recruiter = String(fields.get("recruiter_uid") ?? "");
        if (from && to && to < from) { setFilterError("The end date must be on or after the start date."); return; }
        setFilterError("");
        setPages([]);
        setFilters({ from: from || undefined, to: to || undefined, recruiter_uid: recruiter || undefined });
      }} onReset={() => { setFilters({}); setPages([]); setFilterError(""); }}>
        <label className="grid gap-1 text-sm">Recruiter
          <select className={selectStyle} name="recruiter_uid" defaultValue="" disabled={recruiters.pending}>
            <option value="">All recruiters</option>
            {recruiters.data?.map((user) => (
              <option value={user.uid} key={user.uid}>{user.label}{user.team ? ` · ${user.team}` : ""}</option>
            ))}
          </select>
        </label>
        <label className="grid gap-1 text-sm">From date<Input type="date" name="from" /></label>
        <label className="grid gap-1 text-sm">To date<Input type="date" name="to" /></label>
        <Button type="submit">Apply filters</Button>
        <Button type="reset" variant="outline">Clear</Button>
      </form>
      {filterError && <p className="mt-2 text-sm text-red-700" role="alert">{filterError}</p>}
    </Card>
    <ListTotal request={request} list="phase2_all_interviews" filters={{ scope, ...filters }} noun="interview" />
    <Card className="overflow-x-auto">
      {state.pending ? message("Loading interviews…") : state.error ? message(errorText(state.error)) : rows.length ? (
        <table className="w-full min-w-[40rem] text-left text-sm">
          <thead className="border-b bg-slate-50">
            <tr>
              <th className="p-4">Candidate</th><th className="p-4">Company and role</th><th className="p-4">Interview (IST)</th>
              <th className="p-4">Recruiter</th><th className="p-4">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {rows.map((row) => <tr key={row.id}>
              <td className="p-4">
                <div className="text-xs text-slate-600">{row.candidate_code}</div>
                <a className="font-medium text-blue-700" href={"/crm/candidates/" + row.candidate_id}>{row.candidate_name}</a>
              </td>
              <td className="p-4">{row.company || "—"}{row.role_title && <div className="text-slate-600">{row.role_title}</div>}</td>
              <td className="p-4">{row.interview_at && interviewTime.format(new Date(row.interview_at))}</td>
              <td className="p-4">{row.recruiter || "—"}</td>
              <td className="p-4">{row.interview_status &&
                <span className={"rounded-full px-2 py-1 text-xs font-medium " + (badge[row.interview_status] ?? "")}>{row.interview_status}</span>}</td>
            </tr>)}
          </tbody>
        </table>
      ) : message(scope === "upcoming" ? "No upcoming interviews match these filters." : "No past interviews match these filters.")}
    </Card>
    {(pages.length > 0 || rows.length === 25) && <div className="mt-3 flex gap-2">
      <Button variant="outline" disabled={!pages.length || state.pending} onClick={() => setPages(pages.slice(0, -1))}>Previous</Button>
      <Button variant="outline" disabled={rows.length !== 25 || state.pending} onClick={() => {
        const last = rows.at(-1);
        if (last?.interview_at) setPages([...pages, { cursor_date: last.interview_at, cursor_id: last.id }]);
      }}>Next</Button>
    </div>}
  </>;
}

const interviewScheduledOption = "Interview Scheduled";

const isUpcoming = (row: InterviewRow) => !row.joined_on && new Date(row.interview_at).getTime() > Date.now();

// Asked before a second interview is booked, so a change of time does not leave the old interview behind.
function UpcomingInterviewChoice({ rows, onMove, onSeparate }: { rows: InterviewRow[]; onMove: (row: InterviewRow) => void; onSeparate: () => void }) {
  return <div className="mt-3 grid gap-3 rounded-lg bg-amber-50 p-4 text-sm ring-1 ring-amber-200" role="group" aria-label="Interview already booked">
    <p className="font-semibold">This candidate already has an interview booked.</p>
    {rows.map((row) => <div key={row.id} className="flex flex-wrap items-center justify-between gap-2">
      <span>{row.company} · {row.role_title}<br />{interviewTime.format(new Date(row.interview_at))} IST</span>
      <Button type="button" size="sm" onClick={() => onMove(row)}>Change its time</Button>
    </div>)}
    <Button className="w-fit" type="button" size="sm" variant="outline" onClick={onSeparate}>Book a separate interview</Button>
  </div>;
}

function UpcomingInterviewCheck({ request, id, onMove, onSeparate }: {
  request: Request; id: string; onMove: (row: InterviewRow) => void; onSeparate: () => void;
}) {
  const state = useLoad<InterviewRow[]>(request, "phase2_candidate_interviews", JSON.stringify({ id }));
  const rows = (state.data ?? []).filter(isUpcoming);
  const none = Boolean(state.data) && rows.length === 0;
  useEffect(() => { if (none) onSeparate(); }, [none]); // eslint-disable-line react-hooks/exhaustive-deps
  if (state.error) return <div className="grid gap-2 text-sm"><p className="text-red-700" role="alert">{errorText(state.error)}</p>
    <Button className="w-fit" type="button" size="sm" variant="outline" onClick={state.reload}>Try again</Button></div>;
  return rows.length ? <UpcomingInterviewChoice rows={rows} onMove={onMove} onSeparate={onSeparate} /> : message("Checking booked interviews…");
}

// Books the interview through phase2_interview_schedule; the server checks access and records the audit.
// While the interview is upcoming the candidate leaves the calling queue and My Candidates and shows in Interviews.
function ScheduleInterviewDialog({ request, id, name, open, onOpenChange, onScheduled }: {
  request: Request; id: string; name: string; open: boolean;
  onOpenChange: (open: boolean) => void; onScheduled: () => void;
}) {
  const [day, setDay] = useState<Date>();
  const [time, setTime] = useState("");
  const [company, setCompany] = useState("");
  const [role, setRole] = useState("");
  const [opening, setOpening] = useState<Requirement>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  // Undecided until the candidate's booked interviews are known: move one of them, or book a new one.
  const [target, setTarget] = useState<InterviewRow | "new">();
  const moving = target === "new" ? undefined : target;
  useEffect(() => {
    if (open) { setDay(undefined); setTime(""); setCompany(""); setRole(""); setOpening(undefined); setError(""); setTarget(undefined); }
  }, [open]);
  const now = callbackBookingWindow(new Date());
  const chosenDate = day && callbackCalendarDate(day);
  const isToday = chosenDate === now.day;
  const canSave = !!chosenDate && chosenDate >= now.day && chosenDate <= now.lastDay && !!time &&
    (!isToday || time > now.time) && (Boolean(moving) || Boolean(opening) || (!!company && role.trim().length > 0));
  function toggle(next: boolean) {
    if (!saving) onOpenChange(next);
  }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSave || saving) return;
    setSaving(true);
    setError("");
    try {
      await request("phase2_interview_schedule", moving
        ? { id, interview_id: moving.id, company: moving.company, role_title: moving.role_title, interview_at: `${chosenDate}T${time}` }
        : opening ? { id, requirement_id: opening.id, company: opening.company, role_title: opening.role_title, interview_at: `${chosenDate}T${time}` }
        : { id, company, role_title: role.trim(), interview_at: `${chosenDate}T${time}` });
      onOpenChange(false);
      onScheduled();
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setSaving(false);
    }
  }
  return <Dialog open={open} onOpenChange={toggle}>
    <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-md">
      <DialogHeader>
        <DialogTitle>{moving ? "Reschedule interview" : "Schedule interview"}</DialogTitle>
        <DialogDescription>{name} will move to Interviews and leave the calling queue until the interview time.</DialogDescription>
      </DialogHeader>
      {open && !target && <UpcomingInterviewCheck request={request} id={id} onMove={setTarget} onSeparate={() => setTarget("new")} />}
      {target && <form className="grid gap-3" onSubmit={(event) => void save(event)}>
        {moving && <p className="text-sm">{moving.company} · {moving.role_title}. Now booked for {interviewTime.format(new Date(moving.interview_at))} IST.</p>}
        <Suspense fallback={message("Loading calendar…")}>
          <CallbackCalendar mode="single" selected={day} today={now.calendarDay} defaultMonth={day ?? now.calendarDay}
            captionLayout="dropdown" startMonth={now.calendarDay} endMonth={now.lastCalendarDay}
            disabled={saving ? true : [{ before: now.calendarDay }, { after: now.lastCalendarDay }]}
            onSelect={(selection) => { setDay(selection); setTime(""); }} />
        </Suspense>
        <label className="grid gap-1 text-sm font-medium">
          Interview time (IST)
          <select className={selectStyle} required value={time} disabled={!day || saving} onChange={(event) => setTime(event.target.value)}>
            <option value="">{day ? "Select time" : "Pick a date first"}</option>
            {callbackTimes.map((slot) => (
              <option key={slot.value} value={slot.value} disabled={isToday && slot.value <= now.time}>{slot.label}</option>
            ))}
          </select>
        </label>
        {open && !moving && <OpeningPicker request={request} value={opening?.id ?? ""} disabled={saving} onChange={setOpening} />}
        {!opening && !moving && <>
        <label className="grid gap-1 text-sm font-medium">
          Company
          <select className={selectStyle} required value={company} disabled={saving} onChange={(event) => setCompany(event.target.value)}>
            <option value="">Select company</option>
            {joinedCompanies.map((item) => <option key={item} value={item}>{item}</option>)}
          </select>
        </label>
        <label className="grid gap-1 text-sm font-medium">
          Role
          <Input value={role} maxLength={120} required disabled={saving} onChange={(event) => setRole(event.target.value)} />
        </label>
        </>}
        {open && <CandidateNoShowCheck request={request} id={id} />}
        {error && <p className="text-sm text-red-700" role="alert">{error}</p>}
        <Button type="submit" className="bg-emerald-600 text-white hover:bg-emerald-700" disabled={!canSave || saving}>
          {saving ? "Saving…" : moving ? "Save new time" : "Schedule interview"}
        </Button>
      </form>}
    </DialogContent>
  </Dialog>;
}

// Records Selected, Rejected or No-show once the interview time has passed (phase2_interview_outcome).
// The server checks the caller may update this candidate and audits each save.
function InterviewOutcomeForm({ request, row, onSaved }: { request: Request; row: InterviewRow; onSaved: () => void }) {
  const [open, setOpen] = useState(!row.outcome);
  const [choice, setChoice] = useState<InterviewOutcome | "">(row.outcome ?? "");
  const [note, setNote] = useState(row.outcome_note ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (!open) return <Button className="w-fit" type="button" size="sm" variant="ghost" onClick={() => setOpen(true)}>Change outcome</Button>;
  return <form className="grid gap-2 rounded-lg border bg-slate-50 p-3" onSubmit={async (event) => {
    event.preventDefault();
    if (!choice || busy) return;
    setBusy(true);
    setError("");
    try {
      await request("phase2_interview_outcome", { interview_id: row.id, outcome: choice, note: note.trim() || undefined });
      setOpen(false);
      onSaved();
    } catch (reason) { setError(errorText(reason)); }
    finally { setBusy(false); }
  }}>
    <p className="text-sm font-medium">How did the interview go?</p>
    <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Interview outcome">
      {interviewOutcomes.map((value) => (
        <Button key={value} type="button" size="sm" role="radio" aria-checked={choice === value}
          variant={choice === value ? "default" : "outline"}
          className={choice === value ? (value === "Selected" ? "bg-emerald-600 text-white hover:bg-emerald-700"
            : value === "Rejected" ? "bg-red-600 text-white hover:bg-red-700" : "bg-amber-500 text-white hover:bg-amber-600") : undefined}
          onClick={() => setChoice(value)}>{value}</Button>
      ))}
    </div>
    <label className="grid gap-1 text-sm">Note (optional)
      <Input value={note} maxLength={300} onChange={(event) => setNote(event.target.value)}
        placeholder={choice === "No-show" ? "e.g. Not reachable, asked to reschedule" : "Anything to remember"} />
    </label>
    {choice === "Selected" && <p className="text-xs text-slate-600">Management or a Team Leader confirms the joining date once the candidate joins.</p>}
    {choice === "No-show" && <p className="text-xs text-slate-600">Use Reschedule to book a new time; that clears this outcome.</p>}
    <div className="flex gap-2">
      <Button type="submit" size="sm" disabled={!choice || busy}>{busy ? "Saving…" : "Save outcome"}</Button>
      {row.outcome && <Button type="button" size="sm" variant="outline" onClick={() => setOpen(false)}>Cancel</Button>}
    </div>
    {error && <p className="text-sm text-red-700" role="alert">{error}</p>}
  </form>;
}

function CandidateInterviews({ request, id, canConfirm, canMessage }: { request: Request; id: string; canConfirm: boolean; canMessage: boolean }) {
  const state = useLoad<InterviewRow[]>(request, "phase2_candidate_interviews", JSON.stringify({ id }));
  const [editing, setEditing] = useState<InterviewRow>();
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  const [opening, setOpening] = useState<Requirement>();
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [error, setError] = useState("");
  const now = callbackIndiaDateTime(new Date());
  const initial = editing && callbackIndiaDateTime(new Date(editing.interview_at));
  async function save(event: FormEvent<HTMLFormElement>, operation: string, interviewId?: string) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setFeedback("");
    setError("");
    try {
      const fields: Record<string, FormDataEntryValue> = Object.fromEntries(new FormData(event.currentTarget));
      await request(operation, { id, ...fields, interview_id: interviewId,
        ...(operation === "phase2_interview_schedule" && opening && !interviewId
          ? { requirement_id: opening.id, company: opening.company, role_title: opening.role_title } : {}) });
      setOpening(undefined);
      setFeedback(operation === "phase2_interview_joined" ? "Joining confirmed and recruiter credited."
        : (interviewId ? "Interview moved to " : "New interview saved for ") + interviewTime.format(new Date(fields.interview_at + ":00+05:30")) + " IST.");
      setScheduleOpen(false);
      setEditing(undefined);
      state.reload();
    } catch (reason) { setError(errorText(reason)); }
    finally { setBusy(false); }
  }
  const upcoming = (state.data ?? []).filter(isUpcoming);
  function show(row?: InterviewRow) {
    setEditing(row);
    setAsking(false);
    setScheduleOpen(true);
    setFeedback("");
    setError("");
  }
  const form = <form key={editing?.id ?? "new"} className="mt-3 grid gap-3 sm:grid-cols-2"
      onSubmit={(event) => void save(event, "phase2_interview_schedule", editing?.id)}>
      {!editing && <div className="sm:col-span-2"><OpeningPicker request={request} value={opening?.id ?? ""} disabled={busy} onChange={setOpening} /></div>}
      {editing && <p className="font-semibold sm:col-span-2">New time for this interview</p>}
      {(editing || !opening) && <>
      <label className="grid gap-1 text-sm">Company<Input name="company" maxLength={120} required defaultValue={editing?.company} /></label>
      <label className="grid gap-1 text-sm">Role<Input name="role_title" maxLength={120} required defaultValue={editing?.role_title} /></label>
      </>}
      <label className="grid gap-1 text-sm">Interview date and time (IST)
        <Input type="datetime-local" name="interview_at" min={`${now.day}T${now.time}`} required
          defaultValue={initial ? `${initial.day}T${initial.time}` : undefined} />
      </label>
      <NoShowCheck count={state.data?.[0]?.no_shows} />
      <div className="flex gap-2 self-end">
        <Button type="submit" disabled={busy}>{editing ? "Save new time" : "Save interview"}</Button>
        <Button type="button" variant="outline" disabled={busy} onClick={() => { setScheduleOpen(false); setEditing(undefined); setError(""); }}>Cancel</Button>
      </div>
      {error && <p className="text-sm text-red-700 sm:col-span-2" role="alert">{error}</p>}
    </form>;
  return <Card className="p-5">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="font-bold">Interviews and joining</h2>
      <Button type="button" size="sm" variant="outline" disabled={busy || !state.data} onClick={() => {
        if (scheduleOpen && !editing) return setScheduleOpen(false);
        if (!upcoming.length) return show();
        setEditing(undefined);
        setScheduleOpen(false);
        setAsking(!asking);
      }}>Schedule interview</Button>
    </div>
    {asking && upcoming.length > 0 && <UpcomingInterviewChoice rows={upcoming} onMove={show} onSeparate={() => show()} />}
    {scheduleOpen && !editing && form}
    {state.pending ? message("Loading interviews…") : state.error ? message(state.error) : state.data?.length ? (
      <ul className="mt-3 divide-y">
        {state.data.map((row) => <li key={row.id} className="py-3 text-sm">
          <p className="font-semibold">{row.company} · {row.role_title}</p>
          <p>{interviewTime.format(new Date(row.interview_at))} IST</p>
          {!row.joined_on && new Date(row.interview_at).getTime() > Date.now() && <p className="mt-1"><InterviewAnswer answer={row.confirmation} /></p>}
          {row.joined_on ? <p>Joined {row.joined_on} · Credited to {row.recruiter}</p> : (
            <div className="mt-2 grid gap-2">
              {new Date(row.interview_at).getTime() <= Date.now() && (row.outcome ? (
                <p className="flex flex-wrap items-center gap-2">
                  <span className={"rounded-full px-2 py-1 text-xs font-medium " + outcomeBadge[row.outcome]}>{row.outcome}</span>
                  {row.outcome_by && <span className="text-slate-600">Recorded by {row.outcome_by}</span>}
                  {row.outcome_note && <span className="w-full text-slate-700">{row.outcome_note}</span>}
                </p>
              ) : <span className="w-fit rounded-full px-2 py-1 text-xs font-medium bg-amber-50 text-amber-900 ring-1 ring-amber-200">Awaiting outcome</span>)}
              {new Date(row.interview_at).getTime() <= Date.now() &&
                <InterviewOutcomeForm request={request} row={row} onSaved={() => { setFeedback("Interview outcome saved."); state.reload(); }} />}
              {row.outcome === "Selected" && <JoiningPlan request={request} interviewId={row.id} plan={row.joining} onSaved={state.reload} />}
              {scheduleOpen && editing?.id === row.id ? form
                : <Button className="w-fit" type="button" size="sm" variant="outline" disabled={busy} onClick={() => show(row)}>Reschedule</Button>}
              {canMessage && new Date(row.interview_at).getTime() > Date.now() && <div className="flex flex-wrap items-center gap-2">
                <SendDetails request={request} id={id} details={{ interview_id: row.id }} label="Send interview details on WhatsApp" /></div>}
              {canConfirm && new Date(row.interview_at).getTime() <= Date.now() && row.outcome !== "Rejected" && row.outcome !== "No-show" && (
                <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => void save(event, "phase2_interview_joined", row.id)}>
                  <label className="grid gap-1">Joining date
                    <Input type="date" name="joined_on" min={callbackIndiaDateTime(new Date(row.interview_at)).day}
                      max={now.day} required />
                  </label>
                  <Button type="submit" size="sm" disabled={busy}>Confirm joining</Button>
                </form>
              )}
            </div>
          )}
        </li>)}
      </ul>
    ) : message("No interviews recorded.")}
    {feedback && <p className="mt-2 text-sm" role="status">{feedback}</p>}
    {error && !scheduleOpen && <p className="mt-2 text-sm text-red-700" role="alert">{error}</p>}
  </Card>;
}

type CallbackAppointment = { may_schedule: boolean; scheduled_at: string | null; booked_by: string | null };

function CandidateCallback({ request, id, revision }: { request: Request; id: string; revision: number }) {
  const status = useLoad<CallbackAppointment>(request, "candidate_callback", JSON.stringify({ id, revision }), candidateRefreshMs);
  const [open, setOpen] = useState(false);
  const [day, setDay] = useState<Date>();
  const [time, setTime] = useState("");
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [error, setError] = useState("");
  const now = callbackBookingWindow(new Date());
  const chosenDate = day && callbackCalendarDate(day);
  const started = status.data?.scheduled_at ? new Date(status.data.scheduled_at) : null;
  const isToday = now.day === chosenDate;
  const canSave = !!chosenDate && chosenDate >= now.day && chosenDate <= now.lastDay &&
    !!time && (!isToday || time > now.time);

  function toggle(nextOpen: boolean) {
    if (saving) return;
    if (nextOpen) {
      const scheduled = started && started.getTime() > Date.now() ? callbackIndiaDateTime(started) : null;
      const current = scheduled && scheduled.day <= now.lastDay ? scheduled : null;
      setDay(current?.calendarDay);
      setTime(current?.time ?? "");
      setError("");
      setFeedback("");
    }
    setOpen(nextOpen);
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || !canSave) return;
    setSaving(true);
    setError("");
    try {
      await request("candidate_callback_set", { id, date: chosenDate, time });
      setOpen(false);
      setFeedback("Callback saved.");
      status.reload();
    } catch (reason) {
      const failed = reason instanceof CrmRequestError && reason.status === 400;
      setError(failed ? "Choose a future date within one year and a time from 9:30 AM to 7:00 PM IST." : errorText(reason));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      {status.pending ? message("Loading callback…") : status.error ? message(status.error) : (
        <>
          {started ? (
            <p className="my-2 text-sm">
              <time dateTime={started.toISOString()}>
                {new Intl.DateTimeFormat("en-IN", {
                  dateStyle: "medium", timeStyle: "short", timeZone: callbackTimeZone,
                }).format(started)} IST
              </time>
              {status.data?.booked_by && <> · Set by {status.data.booked_by}</>}
            </p>
          ) : null}
          {status.data?.may_schedule ? (
            <Popover open={open} onOpenChange={toggle}>
              <PopoverTrigger asChild>
                <Button type="button" variant="outline">{started ? "Reschedule callback" : "Set callback"}</Button>
              </PopoverTrigger>
              <PopoverContent align="start" className="w-auto max-w-[calc(100vw-2rem)]">
                <h3 className="mb-2 font-semibold">Choose callback date and time</h3>
                <Suspense fallback={message("Loading calendar…")}>
                  <CallbackCalendar mode="single" selected={day} today={now.calendarDay} defaultMonth={day ?? now.calendarDay}
                    captionLayout="dropdown" startMonth={now.calendarDay} endMonth={now.lastCalendarDay}
                    disabled={saving ? true : [{ before: now.calendarDay }, { after: now.lastCalendarDay }]}
                    onSelect={(selection) => { setDay(selection); setTime(""); }} />
                </Suspense>
                <form className="grid gap-3" onSubmit={(event) => void save(event)}>
                  <label className="grid gap-1 text-sm font-medium">
                    Time (IST)
                    <select aria-label="Callback time (IST)" className={selectStyle} required
                      value={time} disabled={!day || saving} onChange={(event) => setTime(event.target.value)}>
                      <option value="">Select time</option>
                      {callbackTimes.map((slot) => (
                        <option key={slot.value} value={slot.value} disabled={isToday && slot.value <= now.time}>
                          {slot.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <Button type="submit" disabled={!canSave || saving}>{saving ? "Saving…" : "Save callback"}</Button>
                  {error && <p className="text-sm text-red-700" role="alert">{error}</p>}
                </form>
              </PopoverContent>
            </Popover>
          ) : message("Callbacks are unavailable while this lead is restricted or on hold.")}
        </>
      )}
      {feedback && message(feedback)}
    </div>
  );
}

type CandidateComment = {
  id: string;
  author_name: string;
  author_role: Session["role"];
  body: string;
  created_at: string;
};

function CandidateComments({ request, id, revision, live }: { request: Request; id: string; revision: number; live: boolean }) {
  const [cursor, setCursor] = useState<{ before: string; before_id: string }[]>([]);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [error, setError] = useState("");
  const attempt = useRef<{ body: string; id: string } | undefined>(undefined);
  const history = useLoad<CandidateComment[]>(request, "candidate_comments",
    JSON.stringify({ id, ...cursor.at(-1), revision }), live && cursor.length === 0 ? candidateRefreshMs : 0);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const body = draft.trim();
    if (saving || !body) return;
    setSaving(true);
    setFeedback("");
    setError("");
    const requestId = attempt.current?.body === body ? attempt.current.id : crypto.randomUUID();
    attempt.current = { body, id: requestId };
    try {
      await request("add_candidate_comment", { id, body, request_id: requestId });
      attempt.current = undefined;
      setDraft("");
      setFeedback("Comment saved.");
      setCursor([]);
      history.reload();
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card className="min-w-0 p-5">
      <h2 className="text-lg font-bold">Comments</h2>
      <form className="mt-3 grid gap-2" onSubmit={(event) => void save(event)}>
        <label className="grid gap-1 text-sm font-medium">
          Add comment
          <textarea className="min-h-24 rounded-md border border-slate-300 bg-white p-2 text-sm"
            value={draft} maxLength={2000} required disabled={saving}
            onChange={(event) => setDraft(event.target.value)} />
        </label>
        <Button className="justify-self-start" type="submit" disabled={saving || !draft.trim()}>
          {saving ? "Saving…" : "Save comment"}
        </Button>
      </form>
      {feedback && message(feedback)}
      {error && <p className="mt-2 text-sm text-red-700" role="alert">{error}</p>}
      <h3 className="mt-5 font-semibold">Comment history</h3>
      {history.pending ? message("Loading comments…") : history.error ? message(history.error) : history.data?.length ? (
        <ul className="mt-2 divide-y">
          {history.data.map((entry) => (
            <li key={entry.id} className="py-3">
              <div className="flex flex-wrap justify-between gap-2 text-sm">
                <strong>{entry.author_name} · {designation(entry.author_role)}</strong>
                <time dateTime={entry.created_at} className={textStyle}>
                  {new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "long" }).format(new Date(entry.created_at))}
                </time>
              </div>
              <p className="mt-1 whitespace-pre-wrap break-words text-sm">{entry.body}</p>
            </li>
          ))}
        </ul>
      ) : message("No comments on this page.")}
      {(cursor.length > 0 || history.data?.length === 25) && (
        <div className="mt-3 flex gap-2">
          <Button size="sm" variant="outline" disabled={!cursor.length || history.pending}
            onClick={() => setCursor(cursor.slice(0, -1))}>Newer comments</Button>
          <Button size="sm" variant="outline" disabled={history.data?.length !== 25 || history.pending} onClick={() => {
            const last = history.data?.at(-1);
            if (last) setCursor([...cursor, { before: last.created_at, before_id: last.id }]);
          }}>Older comments</Button>
        </div>
      )}
    </Card>
  );
}

function TeamHandoff({ request, busy, save, current }: {
  request: Request;
  busy: boolean;
  save: (event: FormEvent<HTMLFormElement>, operation: string) => void;
  current?: string;
}) {
  const [destinationType, setDestinationType] = useState<AssignmentDestination>("leader");
  const direct = destinationType === "recruiter";
  const title = direct ? "Recruiter" : "Team Leader";
  const destinations = useLoad<Recruiter[]>(request, direct ? "direct_recruiters" : "team_leaders");
  return (
    <Card className="p-5">
      <h2 className="mb-2 font-bold">Assign lead</h2>
      {current && <p className="mb-3 text-sm">Current team leader: {current}</p>}
      {destinations.error && message(destinations.error)}
      {!destinations.pending && !destinations.error && !destinations.data?.length && message(`No approved ${title.toLowerCase()} is available.`)}
      <form className="grid gap-3" onSubmit={(event) => save(event, direct ? "assign_direct" : "team_handoff")}>
        <ManagementAssignmentType value={destinationType} onChange={setDestinationType} disabled={busy} />
        <select key={destinationType} className={selectStyle} name={direct ? "destination" : "leader"}
          aria-label={title} required defaultValue="" disabled={busy || destinations.pending}>
          <option value="" disabled>Select {title}</option>
          {destinations.data?.map((member) => <option key={member.uid} value={member.uid}>{member.label} · {member.team}</option>)}
        </select>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" name="reassign" value="true" /> Replace the current assignment
        </label>
        <Button disabled={busy || destinations.pending || !destinations.data?.length}>Assign to {title}</Button>
      </form>
    </Card>
  );
}

function Allocation({
  request,
  busy,
  save,
}: {
  request: Request;
  busy: boolean;
  save: (event: FormEvent<HTMLFormElement>, operation: string) => void;
}) {
  const recruiters = useLoad<Recruiter[]>(request, "recruiters");
  return (
    <Card className="p-5">
      <h2 className="mb-3 font-bold">Recruiter allocation</h2>
      {recruiters.error && message(recruiters.error)}
      <form className="grid gap-3" onSubmit={(event) => save(event, "assign")}>
        <select
          className={selectStyle}
          name="recruiter"
          aria-label="Recruiter"
          required
          defaultValue=""
        >
          <option value="" disabled>
            Select recruiter
          </option>
          {recruiters.data?.map((user) => (
            <option value={user.uid} key={user.uid}>
              {user.label} · {user.team}
            </option>
          ))}
        </select>
        {!assignmentControls && (
          <Input name="reason" aria-label="Assignment reason" placeholder="Assignment reason" required maxLength={300} />
        )}
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" name="reassign" value="true" /> Replace an active assignment
        </label>
        <Button disabled={busy}>Save assignment</Button>
      </form>
      <form
        className="mt-4 grid gap-2 border-t pt-4"
        onSubmit={(event) => save(event, "ownership")}
      >
        <select className={selectStyle} name="ownership" aria-label="Ownership">
          <option>On Hold</option>
          <option>Released</option>
        </select>
        <Input
          name="reason"
          aria-label="Ownership change reason"
          placeholder="Reason for release or hold"
          required
          maxLength={300}
        />
        <Button variant="outline" disabled={busy}>
          Update ownership
        </Button>
      </form>
    </Card>
  );
}

type Parsed = Awaited<ReturnType<typeof readSpreadsheet>>;
function Imports({ request, googleSheetEnabled }: { request: Request; googleSheetEnabled: boolean }) {
  const [parsed, setParsed] = useState<Parsed>();
  const [filename, setName] = useState("");
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<string[]>([]);
  const [outcomes, setOutcomes] = useState<string[]>([]);
  const [batch, setBatch] = useState("");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [source, setSource] = useState("import");
  const fields = [...candidateSpreadsheetFields,
    ...mappings.filter(([key]) => !candidateSpreadsheetFields.some(([field]) => field === key))];
  const contactMapped = ["phone", "alternate_phone", "email"].some((key) => Boolean(mapping[key]));
  const rows = parsed?.rows.map((row) => candidateImportRow(row, mapping)) ?? [];
  const [progress, setProgress] = useState("");
  async function process(confirm: boolean) {
    if (busy || !contactMapped || !rows.length) return;
    setBusy(true);
    setFeedback("");
    setProgress(`${confirm ? "Processed" : "Checked"} 0 of ${rows.length} rows`);
    const id = batch || crypto.randomUUID();
    if (confirm) setBatch(id);
    const result: string[] = [];
    try {
      for (let i = 0; i < rows.length; i += 50) {
        const values = await request<string[]>(confirm ? source : "preview", {
          rows: rows.slice(i, i + 50),
          batch: id,
          filename,
          total: rows.length,
          offset: i,
        });
        result.push(...values);
        setProgress(`${confirm ? "Processed" : "Checked"} ${result.length} of ${rows.length} rows`);
      }
      if (confirm) {
        setOutcomes(result);
        setFeedback("Import complete.");
      } else setPreview(markSpreadsheetDuplicates(rows, result));
    } catch (error) {
      setFeedback(errorText(error));
    } finally {
      setBusy(false);
      setProgress("");
    }
  }
  const mappingControls = (options: ReadonlyArray<readonly [string, string]>) =>
    options.map(([key, label]) => (
      <label key={key} className="grid gap-1 text-sm">
        {label}
        <select className={selectStyle} disabled={busy || Boolean(batch)} value={mapping[key] ?? ""}
          onChange={(event) => {
            setPreview([]);
            setMapping({ ...mapping, [key]: event.target.value });
          }}>
          <option value="">Skip</option>
          {parsed?.columns.map((column, index) => <option key={index} value={index}>{column}</option>)}
        </select>
      </label>
    ));
  return (
    <>
      <Title title="Bulk Candidate Import" />
      <Card className="p-5">
        {googleSheetEnabled && (
          <label className="mb-4 grid max-w-sm gap-1 text-sm font-medium">
            Lead source
            <select className={selectStyle} value={source} disabled={busy || Boolean(batch)} onChange={(event) => {
              setSource(event.target.value);
              setPreview([]);
            }}>
              <option value="import">Candidate spreadsheet</option>
              <option value="google_sheet_import">Google Sheets export</option>
            </select>
          </label>
        )}
        <label className="block text-sm font-medium">
          Candidate spreadsheet
          <Input
            className="mt-2"
            type="file"
            accept=".csv,.xlsx"
            disabled={busy}
            onChange={async (event) => {
              const file = event.target.files?.[0];
              if (!file) return;
              setParsed(undefined);
              setPreview([]);
              setOutcomes([]);
              setBatch("");
              setFeedback("");
              setBusy(true);
              try {
                const sheet = await readSpreadsheet(file);
                setParsed(sheet);
                setName(file.name);
                setMapping(
                  Object.fromEntries(
                    fields
                      .map(([key, label]) => [
                        key,
                        String(spreadsheetColumnIndex(sheet.columns, key, label)),
                      ])
                      .filter(([, value]) => value !== "-1"),
                  ),
                );
              } catch (error) {
                setFeedback(errorText(error));
              } finally {
                setBusy(false);
              }
            }}
          />
        </label>
        {parsed && (
          <>
            <div className="my-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {mappingControls(candidateSpreadsheetFields)}
            </div>
            <details className="mb-4">
              <summary className="cursor-pointer text-sm font-medium">More optional fields</summary>
              <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {mappingControls(fields.filter(([key]) => !profileOnlyImportFields.has(key) &&
                  !candidateSpreadsheetFields.some(([field]) => field === key)))}
              </div>
            </details>
            {!contactMapped && message("Map a phone number or email column to enable import.")}
            {contactMapped && !mapping.name && message("Rows with a valid phone number or email will use NA for a missing name.")}
            <div className="flex flex-wrap items-center gap-2">
              <Button
                disabled={busy || !contactMapped || Boolean(batch)}
                variant="outline"
                onClick={() => void process(false)}
              >
                Preview {rows.length} rows
              </Button>
              <Button
                disabled={busy || !contactMapped || outcomes.length > 0}
                onClick={() => void process(true)}
              >
                {batch && !outcomes.length ? "Retry import" : "Confirm import"}
              </Button>
            </div>
            {progress && <p className="mt-2 text-sm" role="status">{progress}</p>}
          </>
        )}
        {feedback && message(feedback)}
        {(preview.length > 0 || outcomes.length > 0) && (
          <div className="mt-5">
            <OutcomeCounts outcomes={outcomes.length ? outcomes : preview} />
            <div className="mt-3 grid divide-y text-sm">
              {rows.slice(0, 10).map((row, i) => (
                <div className="flex justify-between gap-2 py-2" key={i}>
                  <span>
                    {i + 1} · {row.name || "Missing name"}
                  </span>
                  <strong>{(outcomes.length ? outcomes : preview)[i]}</strong>
                </div>
              ))}
            </div>
          </div>
        )}
        {outcomes.length > 0 && (
          <Button
            variant="outline"
            onClick={() =>
              downloadReport(outcomes.map((outcome, row) => ({ row: row + 1, outcome })))
            }
          >
            Download report
          </Button>
        )}
      </Card>
    </>
  );
}

function OutcomeCounts({ outcomes }: { outcomes: string[] }) {
  const counts = new Map<string, number>();
  for (const outcome of outcomes) counts.set(outcome, (counts.get(outcome) ?? 0) + 1);
  return (
    <p className="text-sm text-slate-700">
      {outcomes.length} total ·{" "}
      {Array.from(counts, ([key, count]) => count + " " + key).join(" · ")}
    </p>
  );
}
function downloadReport(rows: { row: number; outcome: string }[]) {
  const url = URL.createObjectURL(
    new Blob(
      [
        "Row,Outcome\r\n" +
          rows.map((entry) => [entry.row, entry.outcome].map(csvCell).join(",")).join("\r\n"),
      ],
      { type: "text/csv;charset=utf-8" },
    ),
  );
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "careersync-import-report.csv";
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}
type ArchiveOperation = "archive_lead" | "restore_lead" | "archive_import" | "restore_import" | "delete_lead" | "delete_import";

function ArchiveAction({ request, operation, id, label, prompt, expectedCount, onSuccess }: {
  request: Request;
  operation: ArchiveOperation;
  id: string;
  label: string;
  prompt?: string;
  expectedCount?: number;
  onSuccess: (changed: number, protectedCount?: number) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const permanent = operation === "delete_lead" || operation === "delete_import";
  async function run() {
    if (permanent) {
      if (window.prompt((prompt ?? "") + " Type DELETE to confirm.") !== "DELETE") return;
    } else if (prompt && !window.confirm(prompt)) return;
    setBusy(true);
    setError("");
    try {
      const result = await request<{ changed: number; protected?: number }>(operation, {
        id, ...(permanent ? { confirmation: "DELETE", expected_count: expectedCount } : {}),
      });
      onSuccess(result.changed, result.protected);
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div>
      <Button size="sm" variant={permanent ? "destructive" : "outline"} type="button" disabled={busy} onClick={() => void run()}>
        {busy ? "Saving…" : label}
      </Button>
      {error && <p className="mt-1 text-sm text-red-700" role="alert">{error}</p>}
    </div>
  );
}

function ArchivedLeads({ request }: { request: Request }) {
  type ArchivedLead = { id: string; name: string; city?: string; filename?: string; archived_at: string; deletable?: boolean };
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("");
  const [cursor, setCursor] = useState<{ after: string; after_id: string }[]>([]);
  const [feedback, setFeedback] = useState("");
  const state = useLoad<ArchivedLead[]>(request, "archived_leads", JSON.stringify({ q: filter, ...cursor.at(-1) }));
  return (
    <>
      <Title title="Archived leads" action={<Button asChild variant="outline"><a href="/crm/candidates">Back to candidates</a></Button>} />
      <form className="mb-4 flex gap-2" onSubmit={(event) => {
        event.preventDefault();
        setCursor([]);
        setFilter(query.trim());
      }}>
        <Input className="max-w-sm" value={query} placeholder="Search archived names"
          aria-label="Search archived names" onChange={(event) => setQuery(event.target.value)} />
        <Button type="submit" variant="secondary">Search</Button>
      </form>
      {feedback && message(feedback)}
      {state.pending ? message("Loading archived leads…") : state.error ? message(state.error) : (
        state.data?.length ? (
          <div className="grid gap-2">
            {state.data.map((row) => (
              <Card key={row.id} className="flex flex-wrap items-center justify-between gap-3 p-4">
                <div>
                  <strong>{row.name}</strong>
                  <p className={textStyle}>{[row.city, row.filename, date(row.archived_at)].filter(Boolean).join(" · ")}</p>
                </div>
                <div className="flex gap-2">
                  <ArchiveAction request={request} operation="restore_lead" id={row.id} label="Restore"
                    onSuccess={(changed) => {
                      setFeedback(changed ? "Lead restored." : "This lead was already restored.");
                      state.reload();
                    }} />
                  {row.deletable && (
                    <ArchiveAction request={request} operation="delete_lead" id={row.id} label="Delete permanently"
                      prompt="Permanently delete this archived lead? This cannot be undone."
                      onSuccess={() => { setFeedback("Lead permanently deleted."); state.reload(); }} />
                  )}
                </div>
              </Card>
            ))}
          </div>
        ) : message("No archived leads found.")
      )}
      <div className="mt-4 flex gap-2">
        <Button variant="outline" disabled={!cursor.length || state.pending} onClick={() => setCursor(cursor.slice(0, -1))}>Previous</Button>
        <Button variant="outline" disabled={state.data?.length !== 25 || state.pending} onClick={() => {
          const last = state.data?.at(-1);
          if (last) setCursor([...cursor, { after: last.archived_at, after_id: last.id }]);
        }}>Next</Button>
      </div>
    </>
  );
}

function ImportHistory({ request, canArchive }: { request: Request; canArchive: boolean }) {
  const state = useLoad<HistoryEntry[]>(request, "imports");
  const [feedback, setFeedback] = useState("");
  return (
    <>
      <Title title="Import History" />
      {feedback && message(feedback)}
      {state.data?.length ? (
        <div className="grid gap-3">
          {state.data.map((item) => (
            <Card key={item.id} className="flex flex-wrap items-center justify-between gap-3 p-4">
              <div>
                <h2 className="font-bold">{item.filename}</h2>
                <p className={textStyle}>
                  {date(item.created_at)} · {item.outcomes.length} of {item.total} processed
                </p>
                <OutcomeCounts outcomes={item.outcomes.map((row) => row.outcome)} />
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" variant="outline" onClick={() => downloadReport(item.outcomes)}>Download report</Button>
                {canArchive && Boolean(item.archivable) && (
                  <ArchiveAction request={request} operation="archive_import" id={item.id}
                    label={`Archive batch (${item.archivable})`}
                    prompt={`Archive the ${item.archivable} active leads created by this import? You can restore the batch in Import History.`}
                    onSuccess={(changed) => { setFeedback(`Archived ${changed} leads.`); state.reload(); }} />
                )}
                {canArchive && Boolean(item.archived_from_batch) && (
                  <ArchiveAction request={request} operation="restore_import" id={item.id}
                    label={`Restore batch (${item.archived_from_batch})`}
                    prompt={`Restore ${item.archived_from_batch} leads archived from this batch?`}
                    onSuccess={(changed) => { setFeedback(`Restored ${changed} leads.`); state.reload(); }} />
                )}
                {canArchive && Boolean(item.deletable) && (
                  <ArchiveAction request={request} operation="delete_import" id={item.id}
                    label={`Delete permanently (${item.deletable})`}
                    expectedCount={item.deletable}
                    prompt={`Permanently delete the ${item.deletable} eligible leads created by this import? Protected leads will stay.`}
                    onSuccess={(changed, protectedCount) => {
                      setFeedback(`Permanently deleted ${changed} leads.${protectedCount ? ` Kept ${protectedCount} protected leads.` : ""}`);
                      state.reload();
                    }} />
                )}
              </div>
            </Card>
          ))}
        </div>
      ) : (
        message(state.error || (state.pending ? "Loading imports…" : "No imports recorded."))
      )}
    </>
  );
}

function Duplicates({ request }: { request: Request }) {
  const state = useLoad<
    {
      id: string;
      created_at: string;
      matches: number;
      candidate_ids?: string[];
      proposed_name?: string;
      names?: Record<string, string>;
      resolution?: string;
    }[]
  >(request, "conflicts");
  const [feedback, setFeedback] = useState("");
  return (
    <>
      <Title title="Duplicate Review" />
      <p className="mb-3 text-sm text-slate-600">The same phone or email was uploaded with another name. Calls to the lead go on while it waits here, unless it matches several leads, a website account or Do Not Call.</p>
      {feedback && message(feedback)}
      {state.data?.length ? (
        <div className="grid gap-3">
          {state.data.map((item) => (
            <Card key={item.id} className="p-4">
              <h2 className="font-bold">
                {item.proposed_name || "Submitted candidate"} · {item.matches} matching records
              </h2>
              <p className={textStyle}>{date(item.created_at)}</p>
              {item.candidate_ids?.map((id) => (
                <a
                  className="mt-2 block break-all text-sm text-blue-700"
                  key={id}
                  href={"/crm/candidates/" + id}
                >
                  In the CRM as: {item.names?.[id] ?? id}
                </a>
              ))}
              {item.resolution ? (
                message(item.resolution)
              ) : (
                <form
                  className="mt-3 flex flex-wrap gap-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    const values = new FormData(event.currentTarget);
                    const candidate = values.get("candidate");
                    void request("resolve", {
                      id: item.id,
                      candidate,
                      resolution: candidate ? "source link" : "dismissed",
                    })
                      .then(() => {
                        setFeedback("Review saved.");
                        state.reload();
                      })
                      .catch((error: unknown) => setFeedback(errorText(error)));
                  }}
                >
                  {Boolean(item.candidate_ids?.length) && (
                    <select className={selectStyle} aria-label="Link to candidate" name="candidate">
                      <option value="">Dismiss conflict</option>
                      {item.candidate_ids?.map((id) => (
                        <option key={id} value={id}>
                          Same person as {item.names?.[id] ?? id}
                        </option>
                      ))}
                    </select>
                  )}
                  <Button variant="outline">
                    {item.candidate_ids?.length ? "Save resolution" : "Dismiss conflict"}
                  </Button>
                </form>
              )}
            </Card>
          ))}
        </div>
      ) : (
        message(state.error || (state.pending ? "Loading conflicts…" : "No conflicts recorded."))
      )}
    </>
  );
}
function ProcessManager({ request, person, path }: { request: Request; person: Session; path: string }) {
  const [page, setPage] = useState(0);
  const scope = useLoad<{
    process: string;
    employees: { uid: string; label: string; designation: string }[];
    leads: { id: string; name: string; status: string }[];
    more: boolean;
  }>(request, "manager_process", JSON.stringify({ page }));
  const data = scope.data;
  return (
    <main className="mx-auto min-h-screen max-w-6xl px-5 py-8">
      <header className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">{data?.process ?? "Process dashboard"}</h1>
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <span>{person.label} · Manager</span>
          {callingPilot && <a className="font-semibold text-blue-700 hover:underline" href="/crm/real-time">Real Time Panel</a>}
          <a className="font-semibold text-blue-700 hover:underline" href="/crm/account">Change password</a>
          <EmployeeSignOut />
        </div>
      </header>
      {path === "/crm/account" ? <EmployeePassword /> : callingPilot && path === "/crm/real-time" ? <RealTimePanel request={request} /> : (
        <>
          {scope.error && <p role="alert">{scope.error}</p>}
          {scope.pending && message("Loading process…")}
          {data && <div className="grid gap-4 md:grid-cols-2">
            <Card className="p-5">
              <h2 className="mb-3 font-semibold">Employees</h2>
              {data.employees.length === 0 && message("No active employees in this process.")}
              <ul className="space-y-2">{data.employees.map((employee) => (
                <li key={employee.uid}>{employee.label} · {designation(employee.designation)}</li>
              ))}</ul>
            </Card>
            <Card className="p-5">
              <h2 className="mb-3 font-semibold">Leads</h2>
              {data.leads.length === 0 && message("No active leads in this process.")}
              <ul className="space-y-2">{data.leads.map((item) => (
                <li key={item.id}>{item.name} · {item.status}</li>
              ))}</ul>
              <div className="mt-4 flex gap-2">
                <Button variant="outline" disabled={page === 0 || scope.pending} onClick={() => setPage(page - 1)}>Previous</Button>
                <Button variant="outline" disabled={!data.more || scope.pending} onClick={() => setPage(page + 1)}>Next</Button>
              </div>
            </Card>
          </div>}
        </>
      )}
    </main>
  );
}

function Settings({ request }: { request: Request }) {
  const members = useLoad<(Recruiter & { role: string; designation?: string; active: boolean })[]>(request, "members");
  const [feedback, setFeedback] = useState("");
  const [showDisabled, setShowDisabled] = useState(false);
  const canEditNames = stagingHandoffs || hostedStaging;
  const audit = useLoad<{ id: number; action: string; actor: string; created_at: string }[]>(
    request,
    "audit",
  );
  return (
    <>
      <Title title="Settings & Audit" />
      {callingPilot && <WhatsAppSettings request={request} />}
      {hostedStaging && <BackupStatus request={request} />}
      {canEditNames && (
        <AccessRequests
          request={request}
          onDecision={() => {
            members.reload();
            audit.reload();
          }}
        />
      )}
      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="p-5">
          <h2 className="font-bold">Access Management</h2>
          <label className="mt-2 flex items-center gap-2 text-sm">
            <input type="checkbox" checked={showDisabled} onChange={(event) => setShowDisabled(event.target.checked)} />
            Show removed employees
          </label>
          {feedback && message(feedback)}
          <div className="overflow-x-auto">
            <table className="mt-3 w-full text-left text-sm">
              <AccountColumns />
              <tbody>
                {members.data?.filter((member) => !member.uid.startsWith("system:") && (member.active || showDisabled)).map((member) => (
                  <tr className="border-t" key={member.uid}>
                    <td className="p-2">
                      {canEditNames && !member.uid.startsWith("system:") ? (
                        <AccountName key={member.label} name={member.label} request={request} target={{ uid: member.uid }}
                          onSave={() => { members.reload(); audit.reload(); }} />
                      ) : member.label}
                    </td>
                    <td className="p-2">{member.team}</td>
                    <td className="p-2">{designation(member.designation ?? member.role)}</td>
                    <td className="p-2">
                      <span>{member.active ? "Active" : "Disabled"}</span>
                      {member.role !== "management" && (
                        <Button className="mt-2" size="sm" variant="outline" onClick={() => {
                          if (member.active && !window.confirm(`Remove CRM access for ${member.label}? Assignment and audit history will be kept.`)) return;
                          void request("member_state", { uid: member.uid, active: !member.active })
                            .then(() => { setFeedback(member.active ? "Employee access removed." : "Employee access restored."); members.reload(); audit.reload(); })
                            .catch((error: unknown) => setFeedback(errorText(error)));
                        }}>
                          {member.active ? "Remove access" : "Restore access"}
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {members.error && message(members.error)}
        </Card>
        <Card className="p-5">
          <h2 className="font-bold">Audit History</h2>
          {audit.data?.length
            ? audit.data.map((row) => (
                <div className="mt-3 border-t pt-2 text-sm" key={row.id}>
                  <strong>{row.action}</strong>
                  <p>
                    {row.actor} · {date(row.created_at)}
                  </p>
                </div>
              ))
            : message(audit.error || (audit.pending ? "Loading audit…" : "No activity recorded."))}
        </Card>
      </div>
    </>
  );
}

type AccessRequest = {
  profile_id: string;
  label: string;
  email: string;
  role: Session["role"];
  designation?: "manager";
  team: string;
  decision: "approved" | "rejected" | null;
};

function designation(role: string) {
  const labels: Record<string, string> = {
    management: "Management",
    leader: "Team Leader",
    manager: "Manager",
    recruiter: "Recruiter",
    marketing: "Marketing",
  };
  return labels[role] ?? role;
}

function AccountColumns() {
  return (
    <thead>
      <tr>
        {["Name", "Process", "Designation", "Access"].map((label) => (
          <th className="p-2 font-semibold" key={label} scope="col">{label}</th>
        ))}
      </tr>
    </thead>
  );
}

function AccountName({ name, request, target, onSave }: {
  name: string;
  request: Request;
  target: { id: string } | { uid: string };
  onSave: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  if (!editing) return (
    <>
      <strong>{name}</strong>
      <Button className="ml-1" size="sm" variant="ghost" type="button" onClick={() => setEditing(true)}>Edit name</Button>
    </>
  );
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = String(new FormData(event.currentTarget).get("name") ?? "").trim();
    if (!value) { setError("Enter a name."); return; }
    setSaving(true);
    setError("");
    try {
      await request("access_rename", { ...target, name: value });
      setEditing(false);
      onSave();
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setSaving(false);
    }
  }
  return (
    <form className="grid gap-2" onSubmit={(event) => void save(event)}>
      <Input autoFocus aria-label="Display name" name="name" defaultValue={name} maxLength={120} required />
      <div className="flex gap-2">
        <Button size="sm" type="submit" disabled={saving}>Save</Button>
        <Button size="sm" type="button" variant="outline" disabled={saving} onClick={() => { setEditing(false); setError(""); }}>Cancel</Button>
      </div>
      {error && <p role="alert" className="text-red-700">{error}</p>}
    </form>
  );
}

function AccessRequests({ request, onDecision }: { request: Request; onDecision: () => void }) {
  const state = useLoad<AccessRequest[]>(request, "access_requests");
  const [feedback, setFeedback] = useState("");
  const [busy, setBusy] = useState(false);
  if (state.status === 403) return null;

  async function decide(item: AccessRequest, decision: "approved" | "rejected") {
    const verb = decision === "approved" ? "Approve" : "Reject";
    if (!window.confirm(`${verb} ${item.email} for ${item.role} access on ${item.team}?`)) return;
    setBusy(true);
    setFeedback("");
    try {
      await request("access_decide", { id: item.profile_id, decision });
      setFeedback(`Request ${decision}.`);
      state.reload();
      onDecision();
    } catch (error) {
      setFeedback(errorText(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="mb-4 p-5">
      <h2 className="font-bold">Access Requests</h2>
      {state.data && (
        <CreateEmployee request={request} onCreate={() => { state.reload(); onDecision(); }} />
      )}
      {feedback && message(feedback)}
      {state.error && message(state.error)}
      {state.pending && message("Loading access requests…")}
      {!state.pending && state.data?.length === 0 && message("No access requests.")}
      {Boolean(state.data?.length) && (
        <div className="overflow-x-auto">
          <table className="mt-3 w-full text-left text-sm">
            <AccountColumns />
            <tbody>
              {state.data?.map((item) => (
                <tr key={item.profile_id} className="border-t">
                  <td className="p-2">
                    <AccountName key={item.label} name={item.label} request={request} target={{ id: item.profile_id }}
                      onSave={() => { state.reload(); onDecision(); }} />
                    <p className={textStyle}>{item.email}</p>
                  </td>
                  <td className="p-2">{item.team}</td>
                  <td className="p-2">{designation(item.designation ?? item.role)}</td>
                  <td className="p-2">
                    {item.decision ? <span className="capitalize">{item.decision}</span> : (
                      <div className="flex gap-2">
                        <Button size="sm" disabled={busy || state.pending} onClick={() => void decide(item, "approved")}>Approve</Button>
                        <Button size="sm" variant="outline" disabled={busy || state.pending} onClick={() => void decide(item, "rejected")}>Reject</Button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

function CreateEmployee({ request, onCreate }: { request: Request; onCreate: () => void }) {
  const processes = useLoad<string[]>(request, "access_employee_options");
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState("");
  const [error, setError] = useState("");
  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = Object.fromEntries(new FormData(form));
    if (fields.role === "manager") {
      fields.role = "leader";
      fields.designation = "manager";
    }
    setPending(true);
    setResult("");
    setError("");
    try {
      const employee = await request<{ name: string; role: string; team: string }>("access_employee_create", fields);
      form.reset();
      setResult(`${employee.name} can now sign in as ${designation(String(fields.designation ?? employee.role))} in ${employee.team}.`);
      onCreate();
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setPending(false);
    }
  }
  return (
    <details className="my-4 rounded-md border p-3">
      <summary className="cursor-pointer font-semibold">Create employee account</summary>
      <form className="mt-4 grid gap-3 sm:grid-cols-2" onSubmit={(event) => void create(event)}>
        <label className="grid gap-1 text-sm font-medium">
          Name
          <Input name="name" maxLength={120} required />
        </label>
        <label className="grid gap-1 text-sm font-medium">
          Employee email
          <Input name="email" type="email" placeholder="name@example.invalid" maxLength={254} required />
        </label>
        <label className="grid gap-1 text-sm font-medium">
          Process
          <select className={selectStyle} name="team" defaultValue="" required>
            <option value="" disabled>Select a process</option>
            {processes.data?.map((process) => <option key={process}>{process}</option>)}
          </select>
        </label>
        <label className="grid gap-1 text-sm font-medium">
          Designation
          <select className={selectStyle} name="role" defaultValue="" required>
            <option value="" disabled>Select a designation</option>
            {(hostedStaging ? ["leader", "manager", "recruiter", "marketing"] : ["leader", "recruiter", "marketing"]).map((role) => (
              <option key={role} value={role}>{designation(role)}</option>
            ))}
          </select>
        </label>
        <label className="grid gap-1 text-sm font-medium">
          Initial password
          <Input name="password" type="password" autoComplete="new-password" minLength={12} maxLength={128} required />
        </label>
        <p className={textStyle}>Use a synthetic staging email. Share the initial password privately with the employee.</p>
        <Button type="submit" disabled={pending || !processes.data?.length}>
          {pending ? "Creating…" : "Create and approve"}
        </Button>
      </form>
      {processes.error && message(processes.error)}
      {result && message(result)}
      {error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
    </details>
  );
}

function CandidateResumes({ id, request, canUpload }: { id: string; request: Request; canUpload: boolean }) {
  const state = useLoad<{ object_path: string; created_at: string }[]>(
    request,
    "resume_list",
    JSON.stringify({ id }),
  );
  const [feedback, setFeedback] = useState("");
  const [saving, setSaving] = useState(false);
  async function upload(pdf?: File) {
    setSaving(true);
    setFeedback("");
    try {
      const result = await uploadCrmResume(id, pdf);
      const website = result.website === "sent" ? " Also saved on the BechNaSeekho website."
        : result.website === "pending" ? " Website copy pending; the CRM will retry automatically." : "";
      setFeedback((result.sheet === "updated"
        ? "Google Sheet updated. Resume is stored privately."
        : `Resume is stored privately. Google Sheet update pending (${result.sheet}).`) + website);
      if (pdf) state.reload();
      return true;
    } catch (error) {
      setFeedback(errorText(error));
      return false;
    } finally {
      setSaving(false);
    }
  }
  async function open(path: string, download: boolean) {
    try {
      setFeedback("");
      const signed = await request<{ url: string }>("resume_download", { id, path, download });
      const destination = new URL(signed.url);
      if (!["http:", "https:"].includes(destination.protocol))
        throw new Error("Invalid resume URL.");
      window.location.assign(destination.href);
    } catch (error) {
      setFeedback(errorText(error));
    }
  }
  return (
    <Card className="p-5">
      <h2 className="font-bold">Resumes</h2>
      {canUpload && (
        <form className="mt-3 space-y-3" onSubmit={async (event) => {
          event.preventDefault();
          const form = event.currentTarget;
          const pdf = new FormData(form).get("resume");
          if (pdf instanceof File && await upload(pdf)) form.reset();
        }}>
          <label className="block text-sm">
            Resume PDF (up to 3 MB)
            <input className="mt-1 block w-full" name="resume" type="file" accept="application/pdf,.pdf" required />
          </label>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" required />
            The candidate agreed to share this resume for recruitment.
          </label>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={saving}>{saving ? "Working…" : "Upload resume"}</Button>
            {state.data?.some((file) => file.object_path.startsWith("crm-recruiter/")) && (
              <Button type="button" size="sm" variant="outline" disabled={saving} onClick={() => void upload()}>
                Retry Google Sheet update
              </Button>
            )}
          </div>
        </form>
      )}
      {feedback && message(feedback)}
      {state.data?.length
        ? state.data.map((file) => (
            <div key={file.object_path} className="mt-3 flex flex-wrap items-center gap-2 text-sm">
              <span className="mr-auto">{date(file.created_at)}</span>
              <Button
                size="sm"
                variant="outline"
                onClick={() => void open(file.object_path, false)}
              >
                View
              </Button>
              <Button size="sm" variant="outline" onClick={() => void open(file.object_path, true)}>
                Download
              </Button>
            </div>
          ))
        : message(state.error || (state.pending ? "Loading resumes…" : "No linked resumes."))}
    </Card>
  );
}
