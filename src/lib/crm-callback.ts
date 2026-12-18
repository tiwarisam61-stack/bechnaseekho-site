export const callbackTimeZone = "Asia/Kolkata";

const earliestMinute = 9 * 60 + 30;
const latestMinute = 19 * 60;

export const callbackTimes = Array.from({ length: latestMinute - earliestMinute + 1 }, (_, index) => {
  const minutes = earliestMinute + index;
  const hour = Math.floor(minutes / 60);
  const minute = String(minutes % 60).padStart(2, "0");
  return {
    value: `${String(hour).padStart(2, "0")}:${minute}`,
    label: `${hour % 12 || 12}:${minute} ${hour < 12 ? "AM" : "PM"}`,
  };
});

const callbackClock = new Intl.DateTimeFormat("en-GB", {
  timeZone: callbackTimeZone, year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

export function callbackIndiaDateTime(instant: Date) {
  const parts = Object.fromEntries(callbackClock.formatToParts(instant).map(({ type, value }) => [type, value]));
  return {
    day: `${parts.year}-${parts.month}-${parts.day}`,
    time: `${parts.hour}:${parts.minute}`,
    calendarDay: new Date(Number(parts.year), Number(parts.month) - 1, Number(parts.day)),
  };
}

export function callbackCalendarDate(day: Date) {
  return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
}

export function callbackBookingWindow(instant: Date) {
  const now = callbackIndiaDateTime(instant);
  const year = now.calendarDay.getFullYear() + 1;
  const month = now.calendarDay.getMonth();
  const day = Math.min(now.calendarDay.getDate(), new Date(year, month + 1, 0).getDate());
  const lastCalendarDay = new Date(year, month, day);
  return { ...now, lastCalendarDay, lastDay: callbackCalendarDate(lastCalendarDay) };
}
