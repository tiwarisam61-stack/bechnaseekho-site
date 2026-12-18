import { createRoot } from "react-dom/client";
import { HiringGroups } from "@/components/crm/hiring-groups";
import "@/styles.css";

async function request<T>(operation: string, input = {}): Promise<T> {
  const response = await fetch("/__hiring-fixture", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ operation, input }),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result as T;
}

createRoot(document.getElementById("root")!).render(
  <main className="min-h-screen bg-slate-50 px-5 py-6 text-slate-950">
    <div className="mx-auto max-w-7xl">
      <p className="mb-4 text-sm font-semibold text-blue-800">CareerSync CRM · Synthetic staging</p>
      <HiringGroups request={request} management />
    </div>
  </main>,
);
