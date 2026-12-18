import assert from "node:assert/strict";
import { test } from "node:test";
import { createIntegrationDatabase, operation } from "../scripts/crm-integration/database.mjs";

const account = "50000000-0000-4000-8000-000000000001";
const androidAccount = "50000000-0000-4000-8000-000000000002";
const application = "50000000-0000-4000-8000-000000000003";
const path = "synthetic-folder/resume.pdf";

test("intake links verified registration, existing application and resume, with isolation, deduplication and role permissions", async () => {
  const db = await createIntegrationDatabase();
  try {
    const call = (...args) => operation(db, ...args);
    const intake = async (kind, id, uid, fields, path = null) =>
      (
        await db.query("select public.careersync_web_intake($1,$2,$3,$4::jsonb,$5) candidate", [
          kind,
          id,
          uid,
          JSON.stringify(fields),
          path,
        ])
      ).rows[0].candidate;
    await db.query(
      "insert into auth.users values ($1,jsonb_build_object('careersync_firebase_uid','verified-fixture')),($2,'{}')",
      [account, androidAccount],
    );
    assert.equal(
      await intake("registration", "verified-fixture", "verified-fixture", {
        name: "Synthetic Candidate",
        email: "fixture@example.invalid",
      }),
      null,
    );
    await db.exec("update crm.intake_config set enabled=true,team='North'");
    await db.exec("set role authenticated");
    await assert.rejects(() => intake("registration", "verified-fixture", "verified-fixture", {}), {
      code: "42501",
    });
    await db.exec("set role service_role");
    const id = await intake("registration", "verified-fixture", "verified-fixture", {
      name: "Synthetic Candidate",
    });
    assert.ok(id);
    assert.equal(
      await intake(
        "resume",
        path,
        "verified-fixture",
        {
          name: "Unverified overwrite",
          email: "fixture@example.invalid",
          verified_email: "fixture@example.invalid",
        },
        path,
      ),
      id,
    );
    assert.equal(await intake("resume", path, "verified-fixture", { name: "Retry" }, path), id);
    assert.equal(
      await intake(
        "resume",
        "duplicate-path",
        null,
        { name: "Other Person", email: "fixture@example.invalid" },
        "duplicate-path",
      ),
      null,
    );
    assert.equal(await intake("resume", "unidentified-path", null, {}, "unidentified-path"), null);
    assert.equal(
      await call("leader", "create", { name: "CRM Duplicate", email: "Fixture@Example.Invalid" }),
      "review",
    );
    const resumes = (uid) =>
      db.query("select * from public.careersync_crm_resumes($1,$2)", [uid, id]);
    for (const denied of [
      "anonymous",
      "recruiter",
      "recruiter2",
      "disabled",
      "other",
      "marketing",
    ]) {
      await assert.rejects(() => resumes(denied), { code: "42501" });
    }
    assert.deepEqual(
      (await resumes("leader")).rows.map((row) => row.object_path),
      [path],
    );
    await call("leader", "assign", { id, recruiter: "recruiter", reason: "Synthetic test" });
    assert.equal((await resumes("recruiter")).rows.length, 1);
    await assert.rejects(() => call("recruiter", "export"), { code: "42501" });
    await assert.rejects(() => resumes("recruiter2"), { code: "42501" });
    await call("recruiter", "status", { id, status: "Do Not Call" });
    await db.exec("reset role");
    await db.query(
      "insert into public.applications(id,user_id,full_name,email,resume_path) values($1,$2,$3,$4,$5)",
      [application, account, "Application Name", "fixture@example.invalid", path],
    );
    await db.query(
      "insert into public.applications(user_id,id,full_name,email) values($1,gen_random_uuid(),'Synthetic Android','android@example.invalid')",
      [androidAccount],
    );
    await db.exec("set role service_role");
    const detail = await call("management", "detail", { id });
    assert.equal(detail.name, "Synthetic Candidate");
    assert.equal(detail.contact_status, "Do Not Call");
    assert.equal(detail.restriction, "Do Not Call");
    assert.equal(detail.applications[0].application_id, application);
    const summary = await call("management", "dashboard");
    assert.equal(summary.total, 2);
    assert.equal(summary.conflicts, 2);
    assert.equal(summary.fresh, 0);
    assert.equal(summary.restricted, 1);
    const review = (await call("management", "conflicts")).find(
      (item) => item.proposed_name === "Other Person",
    );
    await call("management", "resolve", {
      id: review.id,
      candidate: id,
      resolution: "source link",
    });
    assert.equal(await intake("resume", "duplicate-path", null, {}, "duplicate-path"), id);
    await db.exec("reset role");
    assert.equal(
      (await db.query("select count(*)::int count from crm.resume_references")).rows[0].count,
      2,
    );
    await db.exec("update crm.intake_config set enabled=false");
    await db.query(
      "insert into public.applications(id,user_id,full_name,email) values(gen_random_uuid(),$1,'Disabled Test','disabled-intake@example.invalid')",
      [account],
    );
    assert.equal(
      (await db.query("select count(*)::int count from crm.application_status")).rows[0].count,
      2,
    );
  } finally {
    await db.close();
  }
});

test("only the verified staff binding can activate a reviewed membership", async () => {
  const { readFile } = await import("node:fs/promises");
  const db = await createIntegrationDatabase();
  try {
    const file = new URL(
      "../supabase/migrations/20261128000500_careersync_membership_reviews.sql",
      import.meta.url,
    );
    await db.exec(await readFile(file, "utf8"));
    const profiles = [
      ["management", "admin"],
      ["leader", "employee"],
      ["recruiter", "employee"],
      ["marketing", "employee"],
      ["company", "company"],
    ];
    for (const [name, legacyRole] of profiles) {
      const uid = "reviewed-" + name;
      const id = (
        await db.query(
          "insert into auth.users values (gen_random_uuid(),jsonb_build_object('careersync_firebase_uid',$1::text,'careersync_authorized_role',$2::text)) returning id",
          [uid, legacyRole],
        )
      ).rows[0].id;
      await db.query("insert into public.user_roles values($1,$2)", [id, legacyRole]);
      const permission = name === "company" ? "recruiter" : name;
      await db.query(
        "insert into crm.membership_reviews(profile_id,firebase_uid,permission,team,label,reviewer,approver,evidence_ref) values($1,$2,$3,'North','Synthetic approval','reviewer','approver','fixture')",
        [id, uid, permission],
      );
      await db.exec("set role service_role");
      await assert.rejects(() => db.query("select crm.apply_reviewed_membership($1)", [id]), {
        code: "42501",
      });
      await db.exec("reset role");
      if (name === "company") {
        await assert.rejects(() => db.query("select crm.apply_reviewed_membership($1)", [id]), {
          code: "42501",
        });
        await assert.rejects(() => operation(db, uid, "session"), { code: "42501" });
        continue;
      }
      await db.query("select crm.apply_reviewed_membership($1)", [id]);
      await db.query("select crm.apply_reviewed_membership($1)", [id]);
      assert.equal((await operation(db, uid, "session")).role, name);
    }
  } finally {
    await db.close();
  }
});

test("reviewed historical linking preserves application IDs, private files and opt-outs across retries", async () => {
  const { readFile } = await import("node:fs/promises");
  const db = await createIntegrationDatabase();
  try {
    await db.exec("create schema storage; create table storage.objects(bucket_id text,name text)");
    await db.exec(
      await readFile(
        new URL(
          "../supabase/migrations/20261128000600_careersync_history_reviews.sql",
          import.meta.url,
        ),
        "utf8",
      ),
    );
    await operation(db, "leader", "create", {
      name: "Synthetic Historical",
      email: "history@example.invalid",
    });
    const [candidate] = await operation(db, "management", "list");
    await db.query("insert into auth.users values($1,'{}')", [account]);
    await db.query(
      "insert into public.applications(id,user_id,full_name,status) values($1,$2,'History','submitted')",
      [application, account],
    );
    await db.query("insert into storage.objects values('careersync-resumes',$1)", [path]);
    await db.query(
      `insert into crm.history_reviews(plan_row,candidate_id,account_id,application_states,resume_paths,contact_status,recruiter,reviewer,approver,evidence_ref)
      values('fixture:1',$1,$2,jsonb_build_object($3::text,'Joined'),array[$4::text],'Do Not Call','recruiter','reviewer','approver','synthetic')`,
      [candidate.id, account, application, path],
    );
    await db.exec("set role authenticated");
    await assert.rejects(() => db.query("select crm.apply_reviewed_history('fixture:1')"), {
      code: "42501",
    });
    await db.exec("reset role");
    await db.query("select crm.apply_reviewed_history('fixture:1')");
    await db.query("select crm.apply_reviewed_history('fixture:1')");
    const detail = await operation(db, "management", "detail", { id: candidate.id });
    assert.equal(detail.restriction, "Do Not Call");
    assert.equal(detail.assignments.length, 0);
    assert.equal(detail.applications[0].application_id, application);
    assert.equal(detail.applications[0].status, "Joined");
    assert.equal(
      (await db.query("select status from public.applications where id=$1", [application])).rows[0]
        .status,
      "submitted",
    );
    assert.equal(
      (await db.query("select count(*)::int count from crm.resume_references")).rows[0].count,
      1,
    );
    assert.equal((await db.query("select count(*)::int count from crm.opt_out")).rows[0].count, 1);
  } finally {
    await db.close();
  }
});
