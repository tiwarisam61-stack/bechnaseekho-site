import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { crmRequest } from "@/lib/crm-api";
import { firebaseSignInForCrm, firebaseSignOut, getFirebaseSession } from "@/lib/firebase-auth";

const encode = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function returnLink(challenge: { key: string; state: string }, token: string) {
  const spki = Uint8Array.from(atob(challenge.key.replace(/-/g, "+").replace(/_/g, "/")), (char) => char.charCodeAt(0));
  const recipient = await crypto.subtle.importKey("spki", spki, { name: "RSA-OAEP", hash: "SHA-256" }, false, ["wrapKey"]);
  const aes = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const text = new TextEncoder();
  const [wrapped, sealed] = await Promise.all([
    crypto.subtle.wrapKey("raw", aes, recipient, "RSA-OAEP"),
    crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: text.encode(challenge.state) }, aes, text.encode(token)),
  ]);
  const params = new URLSearchParams({ state: challenge.state, key: encode(new Uint8Array(wrapped)), iv: encode(iv), data: encode(new Uint8Array(sealed)) });
  return `intent://signin?${params}#Intent;scheme=careersync-dialer;package=com.careersync.dialer.staging;end`;
}

export function DialerBrowserSignIn() {
  const [challenge, setChallenge] = useState<{ key: string; state: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [account, setAccount] = useState("");
  const [link, setLink] = useState("");
  const initialized = useRef(false);
  useEffect(() => {
    if (initialized.current) return;
    initialized.current = true;
    const params = new URLSearchParams(location.hash.slice(1));
    const key = params.get("key") ?? "";
    const state = params.get("state") ?? "";
    if (/^[A-Za-z0-9_-]{350,500}$/.test(key) && /^[A-Za-z0-9_-]{43}$/.test(state)) {
      setChallenge({ key, state });
    } else setError("Open CareerSync Dialer and tap Sign in with browser to start again.");
    // Keep the public challenge out of later navigation and referrers.
    history.replaceState(history.state, "", location.pathname);
    void getFirebaseSession().then(({ data }) => setAccount(data.session?.user.email ?? "")).catch(() => undefined);
  }, []);

  async function authorize(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!challenge || busy) return;
    const form = event.currentTarget;
    setBusy(true);
    setError("");
    try {
      if (!account) {
        const fields = new FormData(form);
        await firebaseSignInForCrm(String(fields.get("email") ?? "").trim(), String(fields.get("password") ?? ""));
        form.reset();
      }
      const { role } = await crmRequest<{ role: string }>("session");
      if (role !== "recruiter") throw new Error("Use an approved CRM Recruiter account.");
      const { data } = await getFirebaseSession();
      if (!data.session) throw new Error("Sign in again to continue.");
      setAccount(data.session.user.email ?? "");
      setLink(await returnLink(challenge, data.session.access_token));
    } catch {
      const { data } = await getFirebaseSession().catch(() => ({ data: { session: null } }));
      setAccount(data.session?.user.email ?? "");
      setError(data.session ? "This account could not authorize the Dialer. Check that it has an approved Recruiter role." : "Sign-in failed. Check your recruiter credentials and try again.");
    } finally {
      setBusy(false);
    }
  }

  return <main className="mx-auto max-w-lg p-6">
    <Card className="grid gap-4 p-6">
      <h1 className="text-xl font-bold">CareerSync Dialer sign-in</h1>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {challenge && (link ? <>
        <p className="text-sm">Signed in as {account}. Return to the Dialer to enter your pairing code.</p>
        <Button asChild><a href={link} referrerPolicy="no-referrer">Open CareerSync Dialer</a></Button>
      </> : <form className="grid gap-4" onSubmit={(event) => void authorize(event)}>
        {account ? <p className="text-sm">Continue as {account}.</p> : <>
          <label className="grid gap-1">Recruiter email<Input name="email" type="email" autoComplete="username" required /></label>
          <label className="grid gap-1">Password<Input name="password" type="password" autoComplete="current-password" required /></label>
        </>}
        <Button disabled={busy}>{busy ? "Checking access…" : account ? "Continue" : "Sign in"}</Button>
        {account && <Button type="button" variant="outline" disabled={busy} onClick={() => void firebaseSignOut().then((result) => {
          if (result.error) setError("Could not sign out. Try again.");
          else { setAccount(""); setError(""); }
        })}>Use another account</Button>}
      </form>)}
    </Card>
  </main>;
}
