/** Month helpers. All periods are computed in UTC; "YYYY-MM" strings identify months. */
export function parseMonth(month?: string): { year: number; month: number } {
  if (month && /^\d{4}-\d{2}$/.test(month)) {
    const [y, m] = month.split("-").map(Number);
    if (m >= 1 && m <= 12) return { year: y, month: m };
  }
  const now = new Date();
  return { year: now.getUTCFullYear(), month: now.getUTCMonth() + 1 };
}

export function monthRange(year: number, month: number) {
  const start = new Date(Date.UTC(year, month - 1, 1));
  const end = new Date(Date.UTC(year, month, 1));
  return { start, end };
}

export function shiftMonth(year: number, month: number, delta: number) {
  const d = new Date(Date.UTC(year, month - 1 + delta, 1));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1 };
}

export const monthKey = (year: number, month: number) => `${year}-${String(month).padStart(2, "0")}`;
export const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Parses from/to query strings into a [start, end) range. Defaults to the current month. */
export function parseRange(from?: string, to?: string) {
  const { year, month } = parseMonth();
  const def = monthRange(year, month);
  const start = from ? new Date(from) : def.start;
  let end = to ? new Date(to) : def.end;
  // A bare date "to" is inclusive: move to the start of the following day.
  if (to && /^\d{4}-\d{2}-\d{2}$/.test(to)) end = new Date(end.getTime() + 86400000);
  if (isNaN(start.getTime()) || isNaN(end.getTime())) return def;
  return { start, end };
}

export const startOfDay = (d = new Date()) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
export const endOfDay = (d = new Date()) => { const x = startOfDay(d); x.setDate(x.getDate() + 1); return x; };
