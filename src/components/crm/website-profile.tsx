import { useEffect, useState, type FormEvent } from "react";
import { UserRoundPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { blockText, type SendReply } from "@/components/crm/whatsapp";
import type { crmRequest } from "@/lib/crm-api";

// The candidate's CareerSync and BechNaSeekho profile: one account for both websites.

type Profile = {
  state: "none" | "creating" | "created" | "email_exists" | "phone_exists" | "failed";
  email?: string | null;
  password_email?: boolean | null;
  by?: string | null;
  at?: string | null;
  blocked?: string | null;
  confirm_code?: string | null;
  answer?: { answer: "confirmed" | "denied"; email_offers: boolean; whatsapp_offers: boolean; at: string } | null;
  start: Partial<Record<"fullName" | "phone" | "email" | "city" | "experience" | "currentCompany" | "preferredRole" |
    "preferredCities" | "expectedSalary" | "skills", string | null>>;
};

const dateTime = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });
const blockedText: Record<string, string> = {
  do_not_call: "This person asked not to be contacted, so a profile can't be created.",
  inactive: "This lead is archived or rejected, so a profile can't be created.",
  not_assigned: "Only the recruiter this lead is assigned to can create the profile.",
  no_phone: "Add a mobile number to this lead first.",
};
const resultText: Record<string, string> = {
  email_exists: "This email already has a CareerSync account. Ask the candidate to log in with it.",
  phone_exists: "A CareerSync profile with this mobile number already exists. Ask the candidate to log in with the email they used before.",
  failed: "The profile was not created. Please try again.",
  invalid: "Enter the candidate's full name and a valid email.",
  email_in_use: "This email belongs to another lead in the CRM. Check it with the candidate.",
  exists: "This candidate's profile is already created.",
  busy: "This profile is being created. Wait a minute and reload the page.",
  limit: "You have reached today's limit of 60 profiles.",
  off: "The website is not connected to the CRM yet.",
};
const details = [
  ["city", "Current city", 120], ["currentCompany", "Current company", 160], ["currentRole", "Current job role", 160],
  ["preferredRole", "Preferred job role", 160], ["preferredCities", "Preferred cities (up to 3, separated by commas)", 240],
  ["expectedSalary", "Expected salary", 120], ["skills", "Skills (separated by commas)", 600],
] as const;
const fresher = (value?: string | null) => /^(fresher|no experience|0\b)/i.test(value?.trim() ?? "");

const loginMessage = (name: string, email: string, code?: string | null) => `Hello ${name.slice(0, 60)}, your CareerSync and BechNaSeekho profile is ready.
${code ? `
Please confirm it here with one tap: ${window.location.origin}/confirm/${code}

Then log in:` : ""}
1. Open https://www.bechnaseekho.com/login
2. Your email: ${email}
3. First time? Choose "Forgot password" to get a link by email and set your password. Check the Spam folder too.
4. If this is a Gmail address, you can also choose "Continue with Google".

Please don't share your password with anyone, including our team.

Team Bechnaseekho`;

// Copy the login steps, or send them from the company number while the candidate's 24-hour window is open.
function LoginMessage({ id, name, email, code, request }: { id: string; name: string; email: string; code?: string | null; request: typeof crmRequest }) {
  const [whatsApp, setWhatsApp] = useState<{ enabled: boolean; connected: boolean; blocked: string | null; window_open: boolean; agreed: boolean }>();
  const [state, setState] = useState<"" | "sending" | "sent">("");
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const words = loginMessage(name, email, code);
  useEffect(() => {
    let active = true;
    // Only looks, so the candidate's messages stay unread.
    request<NonNullable<typeof whatsApp>>("phase2_whatsapp", { id, peek: true }).then((view) => { if (active) setWhatsApp(view); }, () => {});
    return () => { active = false; };
  }, [id, request]);
  async function copy() {
    setError("");
    try { await navigator.clipboard.writeText(words); setNote("Login message copied."); }
    catch { setError("It could not be copied. Open the message below and copy it yourself."); }
  }
  async function send() {
    setState("sending");
    setNote("");
    setError("");
    try {
      const reply = await request<SendReply>("phase2_whatsapp_send", { id, text: words, agreed: true });
      // An unconfirmed message may have gone, so it is not offered again here.
      if (reply.state === "sent" || reply.state === "unconfirmed") {
        setState("sent");
        setNote(reply.state === "sent" ? "Sent on CRM WhatsApp." : "WhatsApp didn't answer in time. Check CRM WhatsApp before sending again.");
        return;
      }
      setError(reply.error ?? blockText[reply.reason ?? ""] ?? "The message was not sent.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The message was not sent.");
    }
    setState("");
  }
  const ready = whatsApp?.enabled && whatsApp.connected && !whatsApp.blocked && whatsApp.window_open && whatsApp.agreed;
  return <div className="mt-3 border-t pt-3">
    <div className="flex flex-wrap gap-2">
      <Button type="button" size="sm" onClick={() => void copy()}>Copy login message</Button>
      {ready && state !== "sent" && <Button type="button" size="sm" className="bg-emerald-600 text-white hover:bg-emerald-700"
        disabled={state === "sending"} onClick={() => void send()}>{state === "sending" ? "Sending…" : "Send on CRM WhatsApp"}</Button>}
    </div>
    {whatsApp && !ready && <p className="mt-2 text-sm text-slate-600">CRM WhatsApp can send this only when the candidate has agreed to messages and wrote to us in the last 24 hours.</p>}
    <details className="mt-2 text-sm"><summary className="cursor-pointer font-medium">See the message</summary>
      <p className="mt-2 whitespace-pre-wrap break-words rounded-lg border bg-slate-50 p-3">{words}</p></details>
    {note && <p role="status" className="mt-2 text-sm text-emerald-800">{note}</p>}
    {error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
  </div>;
}

export function WebsiteProfile({ id, request }: { id: string; request: typeof crmRequest }) {
  const [profile, setProfile] = useState<Profile>();
  const [attempt, setAttempt] = useState(0);
  const [open, setOpen] = useState(false);
  const [level, setLevel] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    request<Profile>("phase2_website_profile", { id }).then(
      (result) => { if (active) setProfile(result); },
      () => { if (active) setError("The website profile could not be loaded."); },
    );
    return () => { active = false; };
  }, [attempt, id, request]);

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    const values = Object.fromEntries([...form].filter(([key]) => key !== "consent"));
    setBusy(true);
    setError("");
    try {
      const result = await request<{ state: string; reason?: string }>("phase2_website_profile_create",
        { ...values, id, consent: form.get("consent") === "on" });
      if (result.state === "created") setOpen(false);
      else setError(result.state === "blocked" ? blockedText[result.reason ?? ""] ?? "A profile can't be created for this lead."
        : resultText[result.state] ?? "The profile was not created. Please try again.");
      setAttempt((count) => count + 1);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The profile was not created. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  const start = profile?.start ?? {};
  const created = profile?.state === "created";
  return <Card className="mb-4 p-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="font-semibold">CareerSync and BechNaSeekho profile</h2>
      {profile && !created && !open && !profile.blocked && <Button type="button" onClick={() => {
        setLevel(start.experience?.trim() ? (fresher(start.experience) ? "fresher" : "experienced") : "");
        setError("");
        setOpen(true);
      }}><UserRoundPlus aria-hidden="true" className="size-4" /> Create profile</Button>}
      {created && <span className="rounded-full bg-emerald-50 px-3 py-1 text-sm text-emerald-900">Profile created</span>}
    </div>
    {created && profile && <div className="mt-2 grid gap-1 text-sm text-slate-700">
      <p>{profile.email}{profile.by ? ` · by ${profile.by}` : ""}{profile.at ? ` · ${dateTime.format(new Date(profile.at))}` : ""}</p>
      <p>{profile.password_email
        ? "The candidate got an email to set a password. If the link has expired, they can use Forgot password on www.bechnaseekho.com/login."
        : "The password email could not be sent. Ask the candidate to use Forgot password on www.bechnaseekho.com/login."}
        {" "}With a Gmail address they can also choose Continue with Google.</p>
    </div>}
    {created && profile && <div className="mt-3 rounded-lg border bg-slate-50 p-3 text-sm">
      {!profile.answer ? <p><b>Not confirmed by the candidate yet.</b> Send the message below. It has their confirm link.</p>
        : profile.answer.answer === "denied" ? <p className="text-red-800"><b>The candidate says they did not ask for this profile</b> ({dateTime.format(new Date(profile.answer.at))}). Don&apos;t send job offers. Tell Management, so the website account can be removed.</p>
        : <><p className="font-semibold text-emerald-900">Confirmed from the candidate&apos;s link · {dateTime.format(new Date(profile.answer.at))}</p>
          <p className="mt-1">Job offers by email: <b>{profile.answer.email_offers ? "Yes" : "No"}</b> · by WhatsApp: <b>{profile.answer.whatsapp_offers ? "Yes" : "No"}</b></p></>}
      {profile.answer?.answer !== "confirmed" && <p className="mt-1 text-slate-600">Only the candidate may open the link and answer.</p>}
    </div>}
    {created && profile?.email && profile.answer?.answer !== "denied" && <LoginMessage id={id} code={profile.confirm_code} name={profile.start.fullName?.trim() || "there"} email={profile.email} request={request} />}
    {profile && !created && !open && !error && <p className="mt-2 text-sm text-slate-600">
      {profile.blocked ? blockedText[profile.blocked] ?? "A profile can't be created for this lead."
        : resultText[profile.state] ?? "No profile created from the CRM yet. One profile works on both websites."}
    </p>}
    {open && <form className="mt-4 grid gap-3" onSubmit={(event) => void create(event)}>
      <fieldset disabled={busy} className="grid gap-3 sm:grid-cols-2">
        <label className="grid gap-1 text-sm">Full name
          <Input name="fullName" required minLength={2} maxLength={160} defaultValue={start.fullName ?? ""} autoComplete="off" />
        </label>
        <label className="grid gap-1 text-sm">Mobile number
          <Input value={start.phone ?? ""} readOnly className="bg-slate-50" />
        </label>
        <label className="grid gap-1 text-sm">Candidate&apos;s own email
          <Input name="email" type="email" required maxLength={254} defaultValue={start.email ?? ""} autoComplete="off" />
          <span className="text-xs text-slate-600">Read it back to the candidate. They log in with this email.</span>
        </label>
        <label className="grid gap-1 text-sm">Experience
          <select name="experienceLevel" value={level} onChange={(event) => setLevel(event.target.value)}
            className="h-9 rounded-md border border-input bg-white px-3 text-sm">
            <option value="">Not shared</option>
            <option value="fresher">Fresher</option>
            <option value="experienced">Experienced</option>
          </select>
        </label>
        {level === "experienced" && <label className="grid gap-1 text-sm">Total experience
          <Input name="totalExperience" maxLength={120} defaultValue={fresher(start.experience) ? "" : start.experience ?? ""} autoComplete="off" />
        </label>}
        {details.filter(([key]) => level !== "fresher" || (key !== "currentCompany" && key !== "currentRole"))
          .map(([key, label, max]) => <label key={key} className="grid gap-1 text-sm">{label}
            <Input name={key} maxLength={max} defaultValue={key === "currentRole" ? "" : start[key] ?? ""} autoComplete="off" />
          </label>)}
      </fieldset>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" name="consent" required disabled={busy} className="mt-1" />
        The candidate asked me to create this profile and confirmed these details.
      </label>
      <div className="flex gap-2">
        <Button type="submit" disabled={busy}>{busy ? "Creating…" : "Create profile"}</Button>
        <Button type="button" variant="outline" disabled={busy} onClick={() => { setOpen(false); setError(""); }}>Cancel</Button>
      </div>
    </form>}
    {error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
  </Card>;
}
