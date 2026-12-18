const stagingProject = "careersync-crm-staging";

export function hostedCrmStagingEnabled(env = process.env) {
  const ref = env.CRM_HOSTED_STAGING_SUPABASE_REF?.trim();
  return env.CRM_HOSTED_STAGING === "true" &&
    env.FIREBASE_PROJECT_ID === stagingProject &&
    env.CRM_FIREBASE_CHECK_ACCOUNT === "true" &&
    typeof ref === "string" && /^[a-z0-9]{20}$/.test(ref) &&
    env.SUPABASE_URL?.replace(/\/$/, "") === `https://${ref}.supabase.co` &&
    Boolean(env.FIREBASE_ACCOUNT_LOOKUP_API_KEY?.trim());
}
