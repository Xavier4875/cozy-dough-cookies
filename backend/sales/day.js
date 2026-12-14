// Single days on the Sales page. Staff can look at a past day's sales and add an outside sale
// to it later ("I forgot to enter it that evening"). The page names the day as "YYYY-MM-DD".
// Every time here is the server's own clock (America/Chicago in production), the same one
// /api/sales uses for "today", this week, and so on.

const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

// A real calendar day written as YYYY-MM-DD, as that day's midnight. Anything else gives null.
export function parseDay(text) {
  if (typeof text !== 'string') return null;
  const match = DAY_RE.exec(text);
  if (!match) return null;
  const [year, month, day] = match.slice(1).map(Number);
  if (year < 2000 || year > 2100) return null;
  const start = new Date(year, month - 1, day);
  // 2026-02-30 would quietly roll over into March, so it only counts if it came back unchanged.
  if (start.getFullYear() !== year || start.getMonth() !== month - 1 || start.getDate() !== day) return null;
  return start;
}

// The midnight that ends the day starting at `start`.
export function endOfDay(start) {
  return new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1);
}

export function startOfToday(now = new Date()) {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

// A sale added later for an earlier day is stamped at noon of that day: well inside the day
// whatever the clocks do around midnight.
export function middayOf(start) {
  return new Date(start.getFullYear(), start.getMonth(), start.getDate(), 12);
}
