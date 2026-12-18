import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseEnv } from "node:util";

const required = [
  "FIREBASE_PROJECT_ID",
  "FIREBASE_ACCOUNT_LOOKUP_API_KEY",
  "VITE_FIREBASE_API_KEY",
  "VITE_FIREBASE_AUTH_DOMAIN",
  "VITE_FIREBASE_STORAGE_BUCKET",
  "VITE_FIREBASE_MESSAGING_SENDER_ID",
  "VITE_FIREBASE_APP_ID",
  "SUPABASE_URL",
  "SUPABASE_PUBLISHABLE_KEY",
  "SUPABASE_SERVICE_ROLE_KEY",
];
const systemKeys = [
  "PATH",
  "PATHEXT",
  "SYSTEMROOT",
  "WINDIR",
  "COMSPEC",
  "TEMP",
  "TMP",
  "HOME",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
];

export function stagingEnvironment(settings, system = {}) {
  for (const key of required) {
    if (typeof settings[key] !== "string" || !settings[key].trim())
      throw new Error("Missing staging setting " + key);
  }
  if (settings.FIREBASE_ACCOUNT_LOOKUP_API_KEY.trim() !== settings.VITE_FIREBASE_API_KEY.trim()) {
    throw new Error("Use the same approved staging Firebase Web API key for the browser and account lookup.");
  }
  const project = settings.FIREBASE_PROJECT_ID.trim();
  if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project) || project === "bechnaseekho") {
    throw new Error("Select an approved isolated Firebase project.");
  }
  if (settings.VITE_FIREBASE_AUTH_DOMAIN.trim() !== project + ".firebaseapp.com") {
    throw new Error("The staging Firebase auth domain must match the staging project.");
  }
  const bucket = settings.VITE_FIREBASE_STORAGE_BUCKET.trim();
  if (![project + ".firebasestorage.app", project + ".appspot.com"].includes(bucket)) {
    throw new Error("Use the staging Firebase project’s default bucket identifier.");
  }
  let backend;
  try {
    backend = new URL(settings.SUPABASE_URL);
  } catch {
    throw new Error("Invalid local Supabase URL.");
  }
  if (
    backend.protocol !== "http:" ||
    backend.hostname !== "127.0.0.1" ||
    !backend.port ||
    backend.pathname !== "/" ||
    backend.username ||
    backend.password ||
    backend.search ||
    backend.hash
  ) {
    throw new Error("Supabase must use an explicit HTTP 127.0.0.1 port.");
  }
  const allowedSystem = Object.fromEntries(
    Object.entries(system).filter(([key]) => systemKeys.includes(key.toUpperCase())),
  );
  const allowedSettings = Object.fromEntries(required.map((key) => [key, settings[key].trim()]));
  return {
    ...allowedSystem,
    ...allowedSettings,
    ...(settings.CRM_DIALER_FCM_CREDENTIALS_FILE?.trim() && {
      CRM_DIALER_FCM_CREDENTIALS_FILE: settings.CRM_DIALER_FCM_CREDENTIALS_FILE.trim(),
    }),
    NODE_ENV: "development",
    CRM_LOCAL_ENABLED: "true",
    CRM_FIREBASE_CHECK_ACCOUNT: "true",
    CRM_STAGING_LOCAL: "true",
    SUPABASE_RESUME_BUCKET: "careersync-staging-resumes",
    VITE_CRM_STAGING_LOCAL: "true",
    VITE_CRM_ISOLATED_AUTH: "true",
    VITE_FIREBASE_PROJECT_ID: project,
    VITE_USE_LOCAL_DEMO: "false",
    VITE_SUPABASE_URL: backend.origin,
    VITE_SUPABASE_PUBLISHABLE_KEY: allowedSettings.SUPABASE_PUBLISHABLE_KEY,
    SUPABASE_URL: backend.origin,
  };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    if (process.argv.length !== 3)
      throw new Error("Pass the path to the isolated staging settings file.");
    const settings = parseEnv(await readFile(resolve(process.argv[2]), "utf8"));
    const env = stagingEnvironment(settings, process.env);
    const root = fileURLToPath(new URL("../../", import.meta.url));
    const child = spawn(
      process.execPath,
      [
        "--input-type=module",
        "--eval",
        'import { createServer } from "vite"; const app = await createServer({ envDir: false, server: { host: "127.0.0.1", port: 5194, strictPort: true } }); await app.listen(); console.log("Isolated staging: http://127.0.0.1:5194/crm");',
      ],
      { cwd: root, env, stdio: "inherit", windowsHide: true },
    );
    child.on("error", () => {
      console.error("Could not launch isolated staging.");
      process.exitCode = 1;
    });
    child.on("exit", (code) => {
      process.exitCode = code ?? 1;
    });
    process.once("SIGINT", () => child.kill("SIGINT"));
    process.once("SIGTERM", () => child.kill("SIGTERM"));
  } catch (error) {
    console.error(error.code ? "Could not read isolated staging settings." : error.message);
    process.exitCode = 1;
  }
}
