import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { profileWording } from "@/lib/crm-profile-wording";

// The public page behind a candidate's own confirm link.

type Answer = { state: string; name?: string; email?: string; answer?: "confirmed" | "denied" | null; email_offers?: boolean; whatsapp_offers?: boolean; whatsapp_stopped?: boolean };
type Press = keyof typeof profileWording;

export function ConfirmProfile({ code }: { code: string }) {
  const [data, setData] = useState<Answer>();
  const [choice, setChoice] = useState({ email_offers: false, whatsapp_offers: false });
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [problem, setProblem] = useState("");
  function show(next: Answer) {
    setData(next);
    setChoice({ email_offers: Boolean(next.email_offers), whatsapp_offers: Boolean(next.whatsapp_offers) });
  }
  useEffect(() => {
    let active = true;
    setData(undefined);
    fetch("/api/public/confirm?code=" + encodeURIComponent(code)).then((reply) => reply.json())
      .then((next) => { if (active) show(next); }, () => { if (active) setData({ state: "error" }); });
    return () => { active = false; };
  }, [code, attempt]);

  async function press(button: Press) {
    if (busy) return;
    setBusy(true);
    setNote("");
    setProblem("");
    try {
      const reply = await fetch("/api/public/confirm", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code, button, ...(button === "save" ? choice : {}) }) });
      const next = await reply.json() as Answer;
      if (next.state === "open") { show(next); if (button === "save") setNote("Your choices are saved."); }
      else if (next.state === "closed") setData(next);
      else setProblem(next.state === "busy" ? "You have changed this many times today. Please try again tomorrow." : "Your answer was not saved. Please try again.");
    } catch {
      setProblem("Your answer was not saved. Check your internet and try again.");
    }
    setBusy(false);
  }

  const heading = "text-xl font-bold";
  const words = "mt-2 text-sm text-slate-600";
  const wide = "h-auto w-full whitespace-normal py-3";
  return <main className="min-h-screen bg-slate-50 px-4 py-8 text-slate-900">
    <div className="mx-auto max-w-md">
      <div className="mb-5 flex items-center gap-3">
        <img src="/crm-logo.png" alt="" width={44} height={44} />
        <span className="text-lg font-bold">Team Bechnaseekho</span>
      </div>
      <Card className="p-5">
        {!data ? <p className="text-sm text-slate-600" role="status">Loading…</p>
          : data.state === "closed" ? <><h1 className={heading}>This link is not open</h1><p className={words}>Ask your recruiter for a new link.</p></>
          : data.state !== "open" ? <div className="grid justify-items-start gap-3 text-sm" role="alert"><p>This page did not load.</p>
            <Button type="button" variant="outline" onClick={() => setAttempt(attempt + 1)}>Try again</Button></div>
          : data.answer === "denied" ? <div role="status"><h1 className={heading}>Thank you for telling us</h1>
            <p className={words}>We have noted that you did not ask for this profile, and we won't send you job offers. To have the profile deleted, write to us from the{" "}
              <a className="text-blue-700 underline" href="https://www.bechnaseekho.com/contact">contact page</a>.</p>
            <Button type="button" variant="outline" className="mt-4" disabled={busy} onClick={() => void press("only")}>That was a mistake. {profileWording.only}</Button></div>
          : data.answer === "confirmed" ? <>
            <h1 className={heading}>Your profile is confirmed</h1>
            <p className={words}>Log in with {data.email} to add your resume and apply for jobs.</p>
            <Button asChild className="mt-4 w-full"><a href="https://www.bechnaseekho.com/login">Log in</a></Button>
            <fieldset className="mt-5 grid gap-3 border-t pt-4 text-sm" disabled={busy}>
              <legend className="sr-only">Job offers</legend>
              <p className="font-semibold">Send me job offers by</p>
              {([["email_offers", "Email"], ["whatsapp_offers", "WhatsApp"]] as const).map(([key, label]) => <label key={key} className="flex items-center gap-2">
                <input type="checkbox" checked={choice[key]} onChange={(event) => { setChoice({ ...choice, [key]: event.target.checked }); setNote(""); }} />{label}</label>)}
              <Button type="button" variant="outline" className="w-fit" onClick={() => void press("save")}>Save my choices</Button>
            </fieldset>
            {data.whatsapp_offers && data.whatsapp_stopped && <p className="mt-3 text-sm text-amber-900">You sent STOP to us on WhatsApp earlier. To get WhatsApp messages again, send START to the same number.</p>}
          </> : <>
            <h1 className={heading}>Hello {data.name}, confirm your profile</h1>
            <p className={words}>Our recruiter created a CareerSync and BechNaSeekho profile for you with the email <b className="text-slate-900">{data.email}</b>. Did you ask for it?</p>
            <div className="mt-4 grid gap-3">
              <Button type="button" className={wide} disabled={busy} onClick={() => void press("all")}>{profileWording.all}</Button>
              <Button type="button" variant="outline" className={wide} disabled={busy} onClick={() => void press("only")}>{profileWording.only}</Button>
              <button type="button" className="w-fit py-2 text-sm text-slate-600 underline" disabled={busy} onClick={() => void press("denied")}>{profileWording.denied}</button>
            </div>
          </>}
        {note && <p className="mt-3 text-sm text-emerald-800" role="status">{note}</p>}
        {problem && <p className="mt-3 text-sm text-red-700" role="alert">{problem}</p>}
        {data?.state === "open" && data.answer !== "denied" && <p className="mt-4 text-xs text-slate-600">You can change this anytime with this same link. You can also send STOP on WhatsApp.
          {" "}<a className="text-blue-700 underline" href="https://www.bechnaseekho.com/privacy" target="_blank" rel="noreferrer">Privacy policy</a></p>}
      </Card>
    </div>
  </main>;
}
