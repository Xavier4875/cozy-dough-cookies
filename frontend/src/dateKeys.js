// Days named as "YYYY-MM-DD", in the browser's own time zone: how the Sales page tells the
// server which day it means, and what it compares against to tell a past day from today.
// Plain strings in this form sort and compare correctly as they are ("2026-12-09" < "2026-12-14").

function pad2(n) {
  return String(n).padStart(2, '0');
}

export function toDateKey(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

// 'YYYY-MM-DD' -> that day's midnight.
export function parseDateKey(key) {
  const [year, month, day] = key.split('-').map(Number);
  return new Date(year, month - 1, day);
}

export function todayKey() {
  return toDateKey(new Date());
}

// The day `count` days after the given one (before it, if count is negative). Done through a
// Date so the ends of months and years, and the clocks changing, are handled for us.
export function shiftDateKey(key, count) {
  const date = parseDateKey(key);
  date.setDate(date.getDate() + count);
  return toDateKey(date);
}

// "Monday, December 14, 2026"
export function formatDateKeyLong(key) {
  return parseDateKey(key).toLocaleDateString(undefined, {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  });
}
