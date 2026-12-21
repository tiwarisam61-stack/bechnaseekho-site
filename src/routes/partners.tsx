import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowRight, BadgeCheck, BriefcaseBusiness, CircleDollarSign, FileCheck2, Handshake, UsersRound } from "lucide-react";
import { PageShell } from "@/components/pages/page-shell";
import { breadcrumbSchema, canonicalLink, jsonLdScript } from "@/lib/seo";

export const Route = createFileRoute("/partners")({
  component: PartnersPage,
  head: () => ({
    meta: [
      { title: "Become a CareerSync Partner | BechNaSeekho" },
      { name: "description", content: "Join BechNaSeekho as a freelancer recruiter or sub-vendor. Get verified assignments, track candidates and see your partner earnings." },
    ],
    links: canonicalLink("/partners"),
    scripts: jsonLdScript("partners-breadcrumb", breadcrumbSchema([{ name: "Home", path: "/" }, { name: "Partners", path: "/partners" }])),
  }),
});

const benefits = [
  { icon: BriefcaseBusiness, title: "Work on verified roles", text: "Get access to active hiring assignments matched to your recruiter network." },
  { icon: UsersRound, title: "Manage your candidates", text: "Submit candidates, follow interview stages and keep every referral organised." },
  { icon: CircleDollarSign, title: "Track your earnings", text: "See commission milestones, approved amounts and payout status transparently." },
];

function PartnersPage() {
  return (
    <PageShell
      eyebrow="🤝 CareerSync Partner Network"
      title="Turn your hiring network into"
      highlight="a growth engine."
      subtitle="Join as a freelancer recruiter or sub-vendor. Work with verified opportunities, submit quality candidates and build a transparent earning relationship with BechNaSeekho."
    >
      <div className="grid gap-8 lg:grid-cols-[1.05fr_.95fr]">
        <div>
          <div className="grid gap-4 sm:grid-cols-3">
            {benefits.map(({ icon: Icon, title, text }) => (
              <div key={title} className="rounded-3xl bg-white p-5 ring-1 ring-line">
                <div className="grid h-10 w-10 place-items-center rounded-2xl bg-brand/10 text-brand"><Icon className="h-5 w-5" /></div>
                <h2 className="mt-4 font-display text-base font-bold text-ink">{title}</h2>
                <p className="mt-2 text-sm leading-6 text-ink-soft">{text}</p>
              </div>
            ))}
          </div>
          <div className="mt-8 rounded-3xl bg-ink p-7 text-white sm:p-9">
            <p className="text-xs font-bold uppercase tracking-[.18em] text-white/60">How it works</p>
            <div className="mt-6 grid gap-6 sm:grid-cols-4">
              {["Apply", "Get verified", "Accept assignments", "Earn & grow"].map((step, index) => (
                <div key={step} className="relative">
                  <div className="text-2xl font-extrabold text-brand-2">0{index + 1}</div>
                  <p className="mt-2 text-sm font-semibold">{step}</p>
                </div>
              ))}
            </div>
            <p className="mt-7 max-w-xl text-sm leading-6 text-white/70">Partners are reviewed before receiving assignments. Candidate consent, duplicate protection and milestone-based commission approvals help keep the network fair for everyone.</p>
          </div>
        </div>

        <div className="rounded-3xl bg-white p-6 shadow-[0_24px_60px_-30px_oklch(0.35_0.18_264/0.28)] ring-1 ring-line sm:p-8">
          <div className="flex items-start justify-between gap-4">
            <div><p className="text-sm font-semibold text-brand">Partner registration</p><h2 className="mt-2 font-display text-2xl font-extrabold text-ink">Start your application</h2></div>
            <BadgeCheck className="h-7 w-7 text-emerald" />
          </div>
          <p className="mt-3 text-sm leading-6 text-ink-soft">Tell us about your network. Our partnerships team will review your details and contact you for verification.</p>
          <form className="mt-7 grid gap-4" onSubmit={(event) => event.preventDefault()}>
            <label className="grid gap-2 text-sm font-semibold text-ink">I am joining as
              <select className="rounded-xl border border-line bg-white px-3 py-3 text-sm font-normal outline-none focus:border-brand">
                <option>Freelancer recruiter</option><option>Sub-vendor / staffing agency</option><option>Referral partner</option>
              </select>
            </label>
            <label className="grid gap-2 text-sm font-semibold text-ink">Full name<input required className="rounded-xl border border-line px-3 py-3 text-sm font-normal outline-none focus:border-brand" placeholder="Your name" /></label>
            <label className="grid gap-2 text-sm font-semibold text-ink">Business or agency name<input className="rounded-xl border border-line px-3 py-3 text-sm font-normal outline-none focus:border-brand" placeholder="Optional for independent recruiters" /></label>
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="grid gap-2 text-sm font-semibold text-ink">Work email<input required type="email" className="rounded-xl border border-line px-3 py-3 text-sm font-normal outline-none focus:border-brand" placeholder="you@example.com" /></label>
              <label className="grid gap-2 text-sm font-semibold text-ink">Phone number<input required className="rounded-xl border border-line px-3 py-3 text-sm font-normal outline-none focus:border-brand" placeholder="+91 98765 43210" /></label>
            </div>
            <label className="grid gap-2 text-sm font-semibold text-ink">Primary hiring markets<input className="rounded-xl border border-line px-3 py-3 text-sm font-normal outline-none focus:border-brand" placeholder="e.g. Delhi NCR, sales and BFSI" /></label>
            <label className="flex items-start gap-3 text-sm text-ink-soft"><input required type="checkbox" className="mt-1 accent-brand" />I agree to be contacted about partner verification and assignments.</label>
            <button type="submit" className="inline-flex items-center justify-center gap-2 rounded-xl bg-brand px-5 py-3.5 text-sm font-bold text-white transition hover:bg-brand/90">Submit partner application <ArrowRight className="h-4 w-4" /></button>
          </form>
          <div className="mt-6 grid gap-3 border-t border-line pt-5 text-sm text-ink-soft"><div className="flex gap-2"><FileCheck2 className="h-4 w-4 shrink-0 text-emerald" />Candidate consent and duplicate checks built into the workflow.</div><div className="flex gap-2"><Handshake className="h-4 w-4 shrink-0 text-brand" />Already registered? <Link className="font-bold text-brand" to="/login">Sign in to your workspace</Link></div></div>
        </div>
      </div>
    </PageShell>
  );
}
