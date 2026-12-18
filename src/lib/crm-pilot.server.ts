import { isolatedCrmEnabled } from "./crm-intake.server";
import { hostedCrmStagingEnabled } from "./crm-hosted-staging.server";

export function crmPilotTransportEnabled() {
  if (process.env.CRM_HOSTED_STAGING === "true") return hostedCrmStagingEnabled();
  if (process.env.NODE_ENV === "production") {
    return (
      process.env.CRM_PILOT_ENABLED === "true" &&
      Boolean(
        process.env.FIREBASE_PROJECT_ID?.trim() &&
        process.env.FIREBASE_ACCOUNT_LOOKUP_API_KEY?.trim(),
      )
    );
  }
  return isolatedCrmEnabled();
}
