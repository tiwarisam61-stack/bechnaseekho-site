import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createRequire } from "node:module";
import vm from "node:vm";
import ts from "typescript";

const require = createRequire(import.meta.url);

function loadModule(path, dependencies, window) {
  const source = readFileSync(new URL(path, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    fileName: path,
  });
  const module = { exports: {} };
  vm.compileFunction(outputText, ["module", "exports", "require", "window"], { filename: path })(
    module,
    module.exports,
    (name) => dependencies[name] ?? require(name),
    window,
  );
  return module.exports;
}

class IdentityError extends Error {
  constructor(status) {
    super("Access denied.");
    this.name = "IdentityError";
    this.status = status;
  }
}

const routeUrl = "http://localhost/api/careersync-jobs";
const candidate = { uid: "synthetic-candidate", email: "candidate@example.invalid" };
const employee = { uid: "synthetic-employee", email: "employee@example.invalid" };
const company = { uid: "synthetic-company", email: "company@example.invalid" };

function setup(database = {}) {
  const actors = {
    candidate,
    employee,
    company,
    unapproved: { uid: "synthetic-unapproved-company", email: "pending@example.invalid" },
  };
  const records = {
    [candidate.uid]: {
      profile_id: "50000000-0000-4000-8000-000000000001",
      actor_role: "candidate",
    },
    [employee.uid]: { profile_id: "synthetic-employee-profile", actor_role: "employee" },
    [company.uid]: { profile_id: "synthetic-company-profile", actor_role: "company" },
  };
  const supabaseAdmin = {
    async rpc(name, args) {
      assert.equal(name, "careersync_actor");
      assert.deepEqual(args, { firebase_uid: args.firebase_uid });
      return { data: records[args.firebase_uid] ? [records[args.firebase_uid]] : [] };
    },
    ...database,
  };
  const identity = {
    IdentityError,
    async firebaseIdentity(request) {
      const token = request.headers.get("Authorization")?.replace("Bearer ", "");
      if (!Object.hasOwn(actors, token)) throw new IdentityError(401);
      return actors[token];
    },
  };
  const { sharedActor } = loadModule("../src/lib/shared-actor.server.ts", {
    "@/lib/firebase-identity.server": identity,
    "@/integrations/supabase/client.server": { supabaseAdmin },
  });
  const { Route } = loadModule("../src/routes/api/careersync-jobs.ts", {
    "@tanstack/react-router": { createFileRoute: () => (config) => config },
    "@/lib/shared-actor.server": { sharedActor },
    "@/lib/firebase-identity.server": identity,
    "@/integrations/supabase/client.server": { supabaseAdmin },
  });
  return Route.server.handlers;
}

test("legacy privileged reads and writes cannot use a claimed admin role", async () => {
  const handlers = setup({
    from() {
      assert.fail("unauthorized request reached a table");
    },
    storage: {
      from() {
        assert.fail("unauthorized request reached storage");
      },
    },
  });
  const read = new Request(routeUrl + "?resource=applications&role=admin&userId=someone");
  assert.equal((await handlers.GET({ request: read })).status, 401);
  const file = new Request(
    routeUrl + "?resource=resume-download&role=admin&path=example/test.pdf",
    { headers: { Authorization: "Bearer employee" } },
  );
  assert.equal((await handlers.GET({ request: file })).status, 403);
  const review = new Request(routeUrl, {
    method: "PATCH",
    headers: { Authorization: "Bearer candidate", "Content-Type": "application/json" },
    body: JSON.stringify({
      type: "application-status",
      role: "admin",
      applicationId: "00000000-0000-4000-8000-000000000001",
    }),
  });
  assert.equal((await handlers.PATCH({ request: review })).status, 403);
});

test("anonymous job browsing retains the approved, active and verified filters", async () => {
  const filters = [];
  const query = {
    select() {
      return this;
    },
    order() {
      return this;
    },
    limit() {
      return this;
    },
    eq(...args) {
      filters.push(args);
      return this;
    },
    then(resolve) {
      resolve({ data: [], error: null });
    },
  };
  const handlers = setup({
    from(table) {
      assert.equal(table, "jobs");
      return query;
    },
  });
  const response = await handlers.GET({ request: new Request(routeUrl + "?role=public") });
  assert.equal(response.status, 200);
  assert.deepEqual(filters, [
    ["status", "approved"],
    ["is_active", true],
    ["is_verified", true],
  ]);
});

test("company account cannot update a job owned by another verified address", async () => {
  const handlers = setup({
    from(table) {
      assert.equal(table, "jobs");
      return {
        select() {
          return this;
        },
        eq() {
          return this;
        },
        maybeSingle() {
          return { data: { recruiter_email: "other@example.invalid" }, error: null };
        },
      };
    },
  });
  const response = await handlers.PUT({
    request: new Request(routeUrl, {
      method: "PUT",
      headers: { Authorization: "Bearer company", "Content-Type": "application/json" },
      body: JSON.stringify({
        jobId: "00000000-0000-4000-8000-000000000001",
        role: "admin",
        recruiterEmail: "other@example.invalid",
      }),
    }),
  });
  assert.equal(response.status, 403);
});

test("guest resume upload creates a fresh object namespace and a short-lived link", async () => {
  let objectPath;
  const handlers = setup({
    storage: {
      from() {
        return {
          upload(path) {
            objectPath = path;
            return { data: { path }, error: null };
          },
          createSignedUrl(path, seconds) {
            assert.equal(path, objectPath);
            assert.ok(seconds <= 300);
            return { data: { signedUrl: "https://example.invalid/synthetic-resume" }, error: null };
          },
        };
      },
    },
  });
  const form = new FormData();
  form.set("userId", "spoofed-owner");
  form.set("file", new File(["%PDF-1.4"], "synthetic.pdf", { type: "application/pdf" }));
  const response = await handlers.POST({
    request: new Request(routeUrl, { method: "POST", body: form }),
  });
  assert.equal(response.status, 200);
  assert.match(objectPath, /^[a-f0-9]{64}\//);
  assert.equal((await response.json()).resume.path, objectPath);
});

test("a verified candidate can submit an application and read history using the preserved account ID", async () => {
  const { createHash } = require("node:crypto");
  const accountId = "50000000-0000-4000-8000-000000000001";
  const jobId = "50000000-0000-4000-8000-000000000002";
  const appId = "50000000-0000-4000-8000-000000000003";
  const path = createHash("sha256").update(candidate.uid).digest("hex") + "/synthetic.pdf";
  let stored;
  const handlers = setup({
    from(table) {
      const filters = {};
      return {
        select() {
          return this;
        },
        eq(field, value) {
          filters[field] = value;
          return this;
        },
        order() {
          return this;
        },
        limit() {
          return this;
        },
        maybeSingle() {
          if (table === "jobs") {
            assert.deepEqual(filters, {
              id: jobId,
              status: "approved",
              is_active: true,
              is_verified: true,
            });
            return { data: { id: jobId }, error: null };
          }
          assert.deepEqual(filters, { job_id: jobId, user_id: accountId });
          return { data: null, error: null };
        },
        insert(row) {
          assert.equal(table, "applications");
          assert.equal(row.user_id, accountId);
          assert.equal(row.resume_path, path);
          stored = { ...row, id: appId, created_at: "2026-11-28T00:00:00Z" };
          return this;
        },
        single() {
          return { data: stored, error: null };
        },
        then(resolve) {
          assert.equal(table, "applications");
          assert.deepEqual(filters, { user_id: accountId });
          resolve({
            data: [{ ...stored, resume_url: "https://example.invalid/old-link" }],
            error: null,
          });
        },
      };
    },
  });
  const headers = { Authorization: "Bearer candidate", "Content-Type": "application/json" };
  const reply = await handlers.POST({
    request: new Request(routeUrl, {
      method: "POST",
      headers,
      body: JSON.stringify({
        type: "application",
        userId: "caller-supplied-id",
        jobId,
        resumePath: path,
        fullName: "Synthetic Candidate",
        email: candidate.email,
      }),
    }),
  });
  assert.equal(reply.status, 200);
  assert.equal((await reply.json()).application.user_id, candidate.uid);
  const history = await handlers.GET({
    request: new Request(routeUrl + "?resource=applications&role=admin&userId=untrusted", {
      headers,
    }),
  });
  assert.equal(history.status, 200);
  const applicationHistory = (await history.json()).applications[0];
  assert.equal(applicationHistory.id, appId);
  assert.equal(applicationHistory.resume_url, null);
});

test("Firebase signup and password login retain the UID and session using a synthetic SDK", async () => {
  const storage = new Map();
  const user = {
    uid: "synthetic-new-registration",
    email: "new-candidate@example.invalid",
    displayName: null,
    async getIdToken() {
      return "synthetic-id-token";
    },
  };
  const actions = [];
  const fakeApp = {
    getApps: () => [],
    initializeApp: () => ({}),
  };
  const fakeAuth = {
    getAuth: () => ({ currentUser: user }),
    browserLocalPersistence: {},
    EmailAuthProvider: { credential: (email, password) => ({ email, password }) },
    async setPersistence() {},
    async createUserWithEmailAndPassword(_auth, email) {
      assert.equal(email, user.email);
      actions.push("signup");
      return { user };
    },
    async signInWithEmailAndPassword(_auth, email) {
      assert.equal(email, user.email);
      actions.push("login");
      return { user };
    },
    async updateProfile(account, profile) {
      account.displayName = profile.displayName;
    },
    async reauthenticateWithCredential(account, credential) {
      assert.equal(account, user);
      assert.equal(credential.email, user.email);
      if (credential.password !== "synthetic-password") throw new Error("Wrong password");
      actions.push("reauthenticate");
    },
    async updatePassword(account, password) {
      assert.equal(account, user);
      assert.equal(password, "synthetic-new-password");
      actions.push("update password");
    },
    async signOut() {
      actions.push("sign out");
    },
    onAuthStateChanged(_auth, callback) {
      queueMicrotask(() => callback(user));
      return () => {};
    },
  };
  const fixture = loadModule(
    "../src/lib/firebase-auth.ts",
    {
      "@/lib/firebase-settings": { selectFirebaseSettings: (settings) => settings },
      "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js": fakeApp,
      "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js": fakeAuth,
    },
    {
      localStorage: {
        getItem: (key) => storage.get(key) ?? null,
        setItem: (key, value) => storage.set(key, value),
      },
    },
  );
  const result = await fixture.firebaseSignUpWithPassword({
    email: user.email,
    password: "synthetic-password",
    data: { role: "candidate", full_name: "Synthetic New Candidate" },
  });
  assert.equal(result.error, null);
  assert.equal(result.data.user.id, user.uid);
  assert.equal(result.data.user.user_metadata.full_name, "Synthetic New Candidate");
  const login = await fixture.firebaseSignInWithPassword({
    email: user.email,
    password: "synthetic-password",
  });
  assert.equal(login.data.session.access_token, "synthetic-id-token");
  assert.equal((await fixture.getFirebaseSession()).data.session.user.id, user.uid);
  const beforeCrmSignIn = [...storage];
  await fixture.firebaseSignInForCrm(user.email, "synthetic-password");
  assert.deepEqual([...storage], beforeCrmSignIn);
  await assert.rejects(
    fixture.firebaseChangeCrmPassword("wrong-password", "synthetic-new-password"),
    /Wrong password/,
  );
  assert.deepEqual(actions, ["signup", "login", "login"]);
  const changed = await fixture.firebaseChangeCrmPassword("synthetic-password", "synthetic-new-password");
  assert.equal(changed.error, null);
  assert.deepEqual(actions, ["signup", "login", "login", "reauthenticate", "update password", "sign out"]);
});

test("approved company sees only its own jobs and an unapproved company sees public jobs", async () => {
  const ownJob = {
    id: "owned-job",
    status: "pending",
    company: "Synthetic Company",
    role: "Synthetic role",
    recruiter_email: company.email,
  };
  const otherJob = {
    id: "other-job",
    status: "approved",
    company: "Other Company",
    role: "Synthetic role",
    recruiter_email: "other@example.invalid",
  };
  const handlers = setup({
    from(table) {
      assert.equal(table, "jobs");
      const filters = [];
      return {
        select() {
          return this;
        },
        order() {
          return this;
        },
        limit() {
          return this;
        },
        eq(...args) {
          filters.push(args);
          return this;
        },
        then(resolve) {
          if (filters.length) {
            assert.deepEqual(filters, [
              ["status", "approved"],
              ["is_active", true],
              ["is_verified", true],
            ]);
            resolve({ data: [otherJob], error: null });
          } else {
            resolve({ data: [ownJob, otherJob], error: null });
          }
        },
      };
    },
  });
  for (const [identity, expected] of [
    ["company", "owned-job"],
    ["unapproved", "other-job"],
  ]) {
    const response = await handlers.GET({
      request: new Request(routeUrl + "?role=admin&email=other@example.invalid", {
        headers: { Authorization: "Bearer " + identity },
      }),
    });
    assert.equal(response.status, 200);
    assert.deepEqual(
      (await response.json()).jobs.map((job) => job.id),
      [expected],
    );
  }
});

test("CRM resume signing handles denied and approved candidates without trusting caller paths", async () => {
  const allowed = "70000000-0000-4000-8000-000000000001";
  const storagePath = "fixture-folder/synthetic.pdf";
  let signedCount = 0;
  const { crmResumeRequest } = loadModule("../src/lib/crm-resumes.server.ts", {
    "@/lib/crm-website-resume.server": { async sendQueuedResumesToWebsite() { return new Map(); } },
    "@/integrations/supabase/client.server": {
      supabaseAdmin: {
        async rpc(name, input) {
          assert.equal(name, "careersync_crm_resumes");
          assert.equal(input.target_candidate, allowed);
          if (input.actor_uid !== "assigned-recruiter") return { error: { code: "42501" } };
          return { data: [{ object_path: storagePath, created_at: "2026-11-28T00:00:00Z" }] };
        },
        storage: {
          from() {
            return {
              async createSignedUrl(path, ttl, options) {
                signedCount++;
                assert.equal(path, storagePath);
                assert.equal(ttl, 120);
                assert.equal(options.download, true);
                return { data: { signedUrl: "https://example.invalid/synthetic-download" } };
              },
            };
          },
        },
      },
    },
  });
  assert.equal(
    (
      await crmResumeRequest("other-recruiter", "resume_download", {
        id: allowed,
        path: storagePath,
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await crmResumeRequest("assigned-recruiter", "resume_download", {
        id: allowed,
        path: "arbitrary.pdf",
      })
    ).status,
    404,
  );
  assert.equal(signedCount, 0);
  assert.equal(
    (
      await crmResumeRequest("assigned-recruiter", "resume_download", {
        id: allowed,
        path: storagePath,
        download: true,
      })
    ).status,
    200,
  );
  assert.equal(signedCount, 1);
});
