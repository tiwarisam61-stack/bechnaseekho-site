import { createFileRoute } from "@tanstack/react-router";
import { ConfirmProfile } from "@/components/crm/confirm-profile";

export const Route = createFileRoute("/confirm/$code")({
  head: () => ({
    meta: [{ name: "robots", content: "noindex, nofollow" }, { name: "referrer", content: "no-referrer" },
      { title: "Confirm your profile | BechnaSeekho" }, { name: "description", content: "Confirm your CareerSync and BechNaSeekho profile." }],
  }),
  component: ConfirmRoute,
});

function ConfirmRoute() {
  const { code } = Route.useParams();
  return <ConfirmProfile code={code} />;
}
