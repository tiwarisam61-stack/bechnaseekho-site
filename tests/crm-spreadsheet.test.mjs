import assert from "node:assert/strict";
import { test } from "node:test";
import { candidateImportRow, csvCell, markSpreadsheetDuplicates, parseCsv, safeSpreadsheetResumeLink, spreadsheetColumnIndex } from "../src/lib/crm-spreadsheet.ts";

test("phone-only imports use NA for the name and omit optional placeholders", () => {
  assert.deepEqual(candidateImportRow(["9876543210", "N/A", "—", "Do Not Call"], {
    phone: "0", email: "1", preferred_location: "2", contact_status: "3",
  }), { name: "NA", phone: "9876543210", contact_status: "Do Not Call" });
  assert.deepEqual(candidateImportRow(["NA", " "], { phone: "0", name: "1" }), {});
  assert.deepEqual(candidateImportRow(["Candidate", "Delhi"], {
    name: "0", preferred_location: "1", selection_status: "",
  }), { name: "Candidate", preferred_location: "Delhi" });
});

test("CSV supports BOM, embedded separators and line breaks, and rejects malformed input", () => {
  assert.deepEqual(
    parseCsv(
      '\ufeffFull name,Remarks\r\n"Example, Candidate","Line one\nLine two with ""quotes"""',
    ),
    [
      ["Full name", "Remarks"],
      ["Example, Candidate", 'Line one\nLine two with "quotes"'],
    ],
  );
  assert.throws(() => parseCsv('Name\n"Unclosed'), /unclosed/);
  assert.equal(csvCell(" =1+2"), '"\' =1+2"');
});

test("spreadsheet preview catches normalized duplicate phone and email keys among rows", () => {
  const rows = [
    { phone: "9876543210", email: "test@example.invalid" },
    { alternate_phone: "+91 98765 43210" },
    { email: " TEST@EXAMPLE.INVALID " },
    { email: "next@example.invalid" },
  ];
  assert.deepEqual(markSpreadsheetDuplicates(rows, ["valid", "valid", "review", "valid"]), [
    "valid",
    "duplicate in file",
    "duplicate in file",
    "valid",
  ]);
});

test("Google Sheets mobile headers map to the correct mobile fields", () => {
  const headers = ["Name", "City", "Mobile No.", "Alternate Phone Number"];
  assert.equal(spreadsheetColumnIndex(headers, "phone", "Primary mobile"), 2);
  assert.equal(spreadsheetColumnIndex(headers, "alternate_phone", "Alternate mobile"), 3);
  assert.equal(spreadsheetColumnIndex(["Mobile", "Primary Mobile"], "phone", "Primary mobile"), 1);
  assert.equal(spreadsheetColumnIndex(["City", "Office phone"], "phone", "Primary mobile"), -1);
});

test("Candidate sheet headers map in the requested order and source links require HTTPS", () => {
  const headers = ["Candidate ID", "Name", "Number", "City", "State", "mail ID", "experience", "Skills", "resume link"];
  const fields = ["external_candidate_id", "name", "phone", "city", "state", "email", "experience", "skills", "source_resume_url"];
  const labels = ["Candidate ID", "Name", "Number", "City", "State", "Mail ID", "Experience", "Skills", "Resume Link"];
  assert.deepEqual(fields.map((field, index) => spreadsheetColumnIndex(headers, field, labels[index])), [0,1,2,3,4,5,6,7,8]);
  assert.equal(spreadsheetColumnIndex(["Full name"], "name", "Name"), 0);
  assert.equal(spreadsheetColumnIndex(["Customer ID"], "external_candidate_id", "Candidate ID"), 0);
  assert.equal(spreadsheetColumnIndex(["Primary mobile"], "phone", "Number"), 0);
  assert.equal(safeSpreadsheetResumeLink("https://example.invalid/resume.pdf"), "https://example.invalid/resume.pdf");
  assert.equal(safeSpreadsheetResumeLink("javascript:alert(1)"), undefined);
  assert.equal(safeSpreadsheetResumeLink("https://example.invalid@localhost/resume.pdf"), undefined);
});
