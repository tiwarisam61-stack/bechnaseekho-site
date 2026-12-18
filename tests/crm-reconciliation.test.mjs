import assert from "node:assert/strict";
import { test } from "node:test";
import { reconcile } from "../scripts/crm-integration/reconcile.mjs";

test("offline candidate reconciliation detects overlaps and preserves legacy restrictions and references", () => {
  const result = reconcile(
    [
      {
        label: "backend",
        kind: "backend",
        rows: [
          {
            name: "Synthetic Alpha",
            account_id: "verified-account",
            phone: "09876543210",
            application_ids: ["synthetic-application"],
            resume_path: "synthetic-resume",
          },
        ],
      },
      {
        label: "external",
        kind: "external",
        rows: [
          {
            name: "Synthetic Overlap",
            phone: "+91 98765 43210",
            email: "ALPHA@EXAMPLE.INVALID",
            contact_status: "Do Not Call",
          },
          { name: "Synthetic Invalid", phone: "0000" },
        ],
      },
      {
        label: "sheet",
        kind: "sheet",
        rows: [
          {
            name: "Synthetic Transitively Linked",
            email: "alpha@example.invalid",
            recruiter: "Unmapped",
          },
          {
            name: "Synthetic Separate",
            email: "unlinked@example.invalid",
            contact_status: "Fresh",
            recruiter: "Mapped",
          },
        ],
      },
    ],
    { mapped: "synthetic-recruiter" },
  );
  assert.equal(result.source_rows, 5);
  assert.equal(result.manual_review[0].rows.length, 3);
  assert.equal(result.manual_review[0].preserve_do_not_call, true);
  assert.equal(result.manual_review[0].application_references, 1);
  assert.equal(result.manual_review[0].resume_references, 1);
  assert.equal(result.ready[0].status, "Status Unknown");
  assert.equal(result.ready[0].ownership_mapped, true);
  assert.equal(result.invalid.length, 1);
  assert.equal(result.unmapped_ownership.length, 1);
  assert.doesNotMatch(JSON.stringify(result), /9876543210|@example\.invalid|verified-account/i);
});
