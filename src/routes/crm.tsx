import { createFileRoute, useRouterState } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { CrmWorkspace } from "@/components/crm/workspace";

const crmAvailable = createServerFn({ method: "GET" }).handler(async () => {
  const { crmPilotTransportEnabled } = await import("@/lib/crm-pilot.server");
  return crmPilotTransportEnabled();
});

export const Route = createFileRoute("/crm")({
  head: () => ({
    meta: [{ name: "robots", content: "noindex, nofollow" }, { title: "CareerSync CRM" }],
  }),
  loader: () => import.meta.env.VITE_CRM_HOSTED_STAGING === "true" ? true : crmAvailable(),
  component: CrmRoute,
});

function CrmRoute() {
  const path = useRouterState({ select: (state) => state.location.pathname });
  if (!Route.useLoaderData()) return <main className="p-8">CareerSync CRM is unavailable.</main>;
  return <CrmWorkspace path={path} />;
}
