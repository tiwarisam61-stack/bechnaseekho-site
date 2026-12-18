type FirebaseSettings = {
  apiKey: string;
  authDomain: string;
  projectId: string;
  storageBucket: string;
  messagingSenderId: string;
  appId: string;
};

export function selectFirebaseSettings(defaults: FirebaseSettings): FirebaseSettings {
  const hosted = import.meta.env.VITE_CRM_HOSTED_STAGING === "true";
  const local = import.meta.env.DEV && import.meta.env.VITE_CRM_ISOLATED_AUTH === "true";
  if (!hosted && !local) return defaults;
  const configured = {
    apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
    authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
    projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
    storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
    messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
    appId: import.meta.env.VITE_FIREBASE_APP_ID,
  };
  if (Object.values(configured).some((value) => typeof value !== "string" || !value.trim())) {
    throw new Error("Complete the isolated Firebase configuration before signing in.");
  }
  if (configured.projectId === defaults.projectId || configured.apiKey === defaults.apiKey) {
    throw new Error("Use a separate authorized Firebase project for isolated CRM sign-in.");
  }
  if (hosted && (configured.projectId !== "careersync-crm-staging" ||
    configured.authDomain !== "careersync-crm-staging.firebaseapp.com")) {
    throw new Error("Use the CareerSync staging Firebase project for hosted CRM sign-in.");
  }
  return configured;
}
