import assert from "node:assert/strict";
import { test } from "node:test";
import { callbackTimes, callbackIndiaDateTime, callbackCalendarDate, callbackBookingWindow } from "../src/lib/crm-callback.ts";

test("callback hours contain every minute from 9:30 AM through 7:00 PM", () => {
  assert.equal(callbackTimes.length, 571);
  assert.deepEqual(callbackTimes[0], { value: "09:30", label: "9:30 AM" });
  assert.deepEqual(callbackTimes[150], { value: "12:00", label: "12:00 PM" });
  assert.deepEqual(callbackTimes.at(-1), { value: "19:00", label: "7:00 PM" });
  const minutes = callbackTimes.map(({ value }) => {
    const [hour, minute] = value.split(":").map(Number);
    return hour * 60 + minute;
  });
  assert.ok(minutes.every((value, index) => value === 570 + index));
});

test("callback booking ends on the Indian calendar anniversary and clamps leap day", () => {
  const ordinary = callbackBookingWindow(new Date("2026-12-12T18:30:00Z"));
  assert.equal(ordinary.day, "2026-12-13");
  assert.equal(ordinary.lastDay, "2027-12-13");
  const leap = callbackBookingWindow(new Date("2028-02-29T06:00:00Z"));
  assert.equal(leap.lastDay, "2029-02-28");
});

test("the callback calendar uses the date in India across UTC midnight boundaries", () => {
  const result = callbackIndiaDateTime(new Date("2026-12-04T18:30:00Z"));
  assert.equal(result.day, "2026-12-05");
  assert.equal(result.time, "00:00");
  assert.equal(callbackCalendarDate(result.calendarDay), "2026-12-05");
});
