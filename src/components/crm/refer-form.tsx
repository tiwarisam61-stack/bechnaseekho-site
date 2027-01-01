import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";

// The public page behind a candidate's referral link. It shows nothing about the candidate or the CRM.

type Page = "loading" | "open" | "closed" | "done" | "error";
const experiences = ["Fresher", "Less than 1 year", "1 to 2 years", "3 to 5 years", "More than 5 years"];
const field = "grid gap-1 text-sm font-medium";

export function ReferForm({ code }: { code: string }) {
  const [page, setPage] = useState<Page>("loading");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setPage("loading");
    fetch("/api/public/refer?code=" + encodeURIComponent(code)).then((reply) => reply.json())
      .then(({ state }) => active && setPage(state === "open" || state === "closed" ? state : "error"))
      .catch(() => active && setPage("error"));
    return () => { active = false; };
  }, [code, attempt]);

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const { agreed, ...fields } = Object.fromEntries(new FormData(event.currentTarget));
    setBusy(true);
    setProblem("");
    try {
      const reply = await fetch("/api/public/refer", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code, ...fields, agreed: agreed === "on" }) });
      const { state } = await reply.json();
      if (state === "ok") setPage("done");
      else if (state === "closed") setPage("closed");
      else setProblem(state === "invalid" ? "Check your name and your 10-digit mobile number."
        : state === "busy" ? "This form has had many entries today. Please try again tomorrow." : "Your details were not sent. Please try again.");
    } catch {
      setProblem("Your details were not sent. Check your internet and try again.");
    }
    setBusy(false);
  }

  return <main className="min-h-screen bg-slate-50 px-4 py-8 text-slate-900">
    <div className="mx-auto max-w-md">
      <div className="mb-5 flex items-center gap-3">
        <img src="/crm-logo.png" alt="" width={44} height={44} />
        <span className="text-lg font-bold">Team Bechnaseekho</span>
      </div>
      <Card className="p-5">
        {page === "loading" ? <p className="text-sm text-slate-600" role="status">Loading…</p>
          : page === "error" ? <div className="grid justify-items-start gap-3 text-sm" role="alert"><p>This page did not load.</p>
            <Button type="button" variant="outline" onClick={() => setAttempt(attempt + 1)}>Try again</Button></div>
          : page === "closed" ? <><h1 className="text-xl font-bold">This link is no longer open</h1>
            <p className="mt-2 text-sm text-slate-600">Ask your friend for a new link.</p></>
          : page === "done" ? <div role="status"><h1 className="text-xl font-bold">Thank you</h1>
            <p className="mt-2 text-sm text-slate-600">We have your details. Our team will call you if we have a suitable job. We never ask candidates for money.</p></div>
          : <>
            <h1 className="text-xl font-bold">Looking for a job?</h1>
            <p className="mt-1 text-sm text-slate-600">Your friend shared this link with you. Fill in your details and our team will call you.</p>
            <form className="mt-4 grid gap-4" onSubmit={(event) => void send(event)}>
              <label className={field}>Your name<Input name="name" autoComplete="name" minLength={2} maxLength={100} required /></label>
              <label className={field}>Mobile number<Input name="phone" type="tel" inputMode="tel" autoComplete="tel" maxLength={16} required
                pattern="(\+?91[ \-]?|0)?[6-9][0-9]{4}[ \-]?[0-9]{5}" title="10-digit Indian mobile number" /></label>
              <label className={field}>City<Input name="city" autoComplete="address-level2" maxLength={80} required /></label>
              <label className={field}>Job you want (optional)<Input name="preferred_role" maxLength={100} placeholder="Telesales, delivery, office work" /></label>
              <label className={field}>Experience
                <select name="experience" required defaultValue="" className="h-9 w-full rounded-md border border-input bg-white px-3 text-sm">
                  <option value="" disabled>Select</option>{experiences.map((item) => <option key={item}>{item}</option>)}
                </select></label>
              <input name="leave_empty" tabIndex={-1} autoComplete="off" aria-hidden="true" style={{ display: "none" }} />
              <label className="flex items-start gap-2 text-sm"><input type="checkbox" name="agreed" required className="mt-1" />
                <span>This is my own number. Team Bechnaseekho may save these details and call me about jobs. <a className="text-blue-700 underline"
                  href="https://www.bechnaseekho.com/privacy" target="_blank" rel="noreferrer">Privacy policy</a></span></label>
              {problem && <p className="text-sm text-red-700" role="alert">{problem}</p>}
              <Button type="submit" disabled={busy}>{busy ? "Sending…" : "Send my details"}</Button>
            </form>
          </>}
      </Card>
    </div>
  </main>;
}
