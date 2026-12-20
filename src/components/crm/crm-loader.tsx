// Animated BechNaSeekho logo shown while a CRM page or panel is loading.
// The logo gently rises and falls with a soft pulse behind it; both stop for
// people who ask their device for reduced motion.
export function CrmLoader({ label, size = "medium" }: { label: string; size?: "medium" | "large" }) {
  const box = size === "large" ? "h-16 w-16" : "h-11 w-11";
  return (
    <div role="status" aria-live="polite"
      className={`flex flex-col items-center justify-center gap-3 ${size === "large" ? "py-10" : "py-6"}`}>
      <span className={`relative inline-flex ${box}`}>
        <span aria-hidden="true"
          className="absolute inset-0 rounded-2xl bg-blue-500/25 animate-ping motion-reduce:animate-none" />
        <img src="/crm-logo.png" alt="" width={64} height={64}
          className={`relative ${box} rounded-2xl bg-white object-contain p-1 shadow-md ring-1 ring-slate-200 crm-logo-rise motion-reduce:animate-none`} />
      </span>
      <span className="text-sm text-slate-600">{label}</span>
    </div>
  );
}
