import { createRoot } from "react-dom/client";
import { CrmWorkspace } from "@/components/crm/workspace";
import "@/styles.css";

const actors = [
  "management",
  "leader",
  "recruiter",
  "marketing",
  "approved-company",
  "unapproved-company",
  "candidate",
  "disabled",
  "anonymous",
];
const actor = new URLSearchParams(location.search).get("actor");
if (actor && actors.includes(actor)) sessionStorage.setItem("crm-fixture", actor);
const current = sessionStorage.getItem("crm-fixture") ?? "management";

async function request<T>(operation: string, input = {}): Promise<T> {
  const response = await fetch("/__synthetic-crm", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ actor: current, operation, input }),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result as T;
}

createRoot(document.getElementById("root")!).render(
  <>
    <div className="flex items-center justify-between gap-3 bg-blue-100 px-5 py-2 text-sm text-blue-950">
      <span>Local preview · Synthetic records</span>
      <label>
        Fixture account{" "}
        <select
          className="ml-2 rounded border bg-white p-1"
          defaultValue={current}
          onChange={(event) => {
            sessionStorage.setItem("crm-fixture", event.target.value);
            location.assign("/crm");
          }}
        >
          {actors.map((name) => (
            <option key={name}>{name}</option>
          ))}
        </select>
      </label>
    </div>
    <CrmWorkspace path={location.pathname} request={request} />
  </>,
);
