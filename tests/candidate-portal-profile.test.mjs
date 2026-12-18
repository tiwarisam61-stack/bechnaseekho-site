import assert from "node:assert/strict";
import test from "node:test";
import { candidateProfileCompletion, isFresher, portalProfilePatch } from "../src/lib/candidate-portal-profile.ts";

test("the shared stage calculator preserves website weights and lists missing fields", () => {
  const result = candidateProfileCompletion({ fullName: "Synthetic Candidate", city: "Not shared", experience: "Fresher" }, true, 0);
  assert.equal(result.profileCompletion, 40);
  assert.equal(result.hasExperience, true);
  assert.equal(result.hasCity, false);
  assert.equal(result.hasResume, true);
  assert.ok(result.pending.includes("Job application"));
});

test("fully populated profiles retain the website's 100 percent cap", () => {
  const result = candidateProfileCompletion({
    fullName: "Synthetic Candidate", phone: "+919000000000", email: "test@example.invalid",
    city: "Test city", experience: "1 year", currentlyWorking: "Yes", noticePeriod: "15 days",
    preferredCities: "Test city", languages: "English", skills: "Testing",
  }, true, 1);
  assert.equal(result.profileCompletion, 100);
  assert.deepEqual(result.pending, []);
});

test("fresher recognition and shared patch exclude authentication and recruiter data", () => {
  assert.equal(isFresher(" 0 years "), true);
  assert.equal(isFresher("10 years"), false);
  assert.deepEqual(portalProfilePatch({
    qualification: " BSc ", skills: " Testing ", email: "test@example.invalid", phone: "123",
    password: "secret", consent: true, verified: true, recruiterNotes: "internal",
  }), { qualification: "BSc", skills: "Testing" });
});
