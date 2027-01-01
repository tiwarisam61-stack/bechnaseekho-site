import { createFileRoute } from "@tanstack/react-router";
import { ReferForm } from "@/components/crm/refer-form";

export const Route = createFileRoute("/refer/$code")({
  head: () => ({
    meta: [{ name: "robots", content: "noindex, nofollow" }, { title: "Job details for you | BechnaSeekho" },
      { name: "description", content: "Share your details and Team Bechnaseekho will call you about suitable jobs." }],
  }),
  component: ReferRoute,
});

function ReferRoute() {
  const { code } = Route.useParams();
  return <ReferForm code={code} />;
}
