/**
 * Pure helpers (no database): office hours, local calendar dates and rule conditions.
 * All time maths uses Intl.DateTimeFormat with an explicit time zone, never the server's local time.
 */

export type OfficeHours = { timezone: string; days: number[]; start: string; end: string; holidays: string[] };

const WEEKDAY: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** Calendar date, weekday and minutes since midnight of `date` in `tz`. */
export function zonedParts(date: Date, tz: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(date);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const hour = Number(get("hour")) % 24;
  return {
    dateKey: `${get("year")}-${get("month")}-${get("day")}`,
    year: Number(get("year")), month: Number(get("month")), day: Number(get("day")),
    weekday: WEEKDAY[get("weekday")] ?? 0,
    minutes: hour * 60 + Number(get("minute")),
  };
}

/** YYYY-MM-DD of `date` in `tz`. */
export const localDateKey = (date: Date, tz: string) => zonedParts(date, tz).dateKey;

const toMinutes = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
};

/** The moment a wall-clock time (YYYY-MM-DD, minutes after midnight) happens in `tz`. */
export function zonedToUtc(dateKey: string, minutes: number, tz: string) {
  const want = Date.parse(`${dateKey}T00:00:00Z`) + minutes * 60_000;
  let t = want;
  for (let i = 0; i < 2; i++) {
    const p = zonedParts(new Date(t), tz);
    t += want - (Date.UTC(p.year, p.month - 1, p.day) + p.minutes * 60_000);
  }
  return new Date(t);
}

/** Whole calendar days from `from` to `to` in `tz` (e.g. today → visit date). Negative when `to` is earlier. */
export function calendarDaysBetween(from: Date, to: Date, tz: string) {
  const a = zonedParts(from, tz);
  const b = zonedParts(to, tz);
  return Math.round((Date.UTC(b.year, b.month - 1, b.day) - Date.UTC(a.year, a.month - 1, a.day)) / 86_400_000);
}

/** Calendar days for a date-only value (stored as UTC midnight) relative to today in `tz`. */
export function daysUntilDate(dateOnly: Date, now: Date, tz: string) {
  const today = zonedParts(now, tz);
  const target = Date.UTC(dateOnly.getUTCFullYear(), dateOnly.getUTCMonth(), dateOnly.getUTCDate());
  return Math.round((target - Date.UTC(today.year, today.month - 1, today.day)) / 86_400_000);
}

export function isOfficeOpen(date: Date, oh: OfficeHours) {
  const p = zonedParts(date, oh.timezone);
  if (!oh.days.includes(p.weekday) || oh.holidays.includes(p.dateKey)) return false;
  return p.minutes >= toMinutes(oh.start) && p.minutes < toMinutes(oh.end);
}

const STEP_MS = 15 * 60_000;

/** The next moment the office opens (or `from` itself when it is open). Looks ahead up to 30 days. */
export function nextOfficeOpening(from: Date, oh: OfficeHours) {
  if (isOfficeOpen(from, oh)) return from;
  let t = new Date(Math.ceil(from.getTime() / STEP_MS) * STEP_MS);
  for (let i = 0; i < 4 * 24 * 30; i++, t = new Date(t.getTime() + STEP_MS)) {
    if (isOfficeOpen(t, oh)) {
      // Step back to the exact opening minute (start may not be on a quarter hour).
      const back = new Date(t.getTime() - STEP_MS);
      for (let m = back.getTime(); m <= t.getTime(); m += 60_000) if (isOfficeOpen(new Date(m), oh)) return new Date(m);
      return t;
    }
  }
  return from;
}

/** Office time (in hours) between two moments, counted in 15-minute steps, capped at 14 days of scanning. */
export function officeHoursBetween(from: Date, to: Date, oh: OfficeHours) {
  if (to <= from) return 0;
  const end = Math.min(to.getTime(), from.getTime() + 14 * 86_400_000);
  let open = 0;
  for (let t = from.getTime(); t < end; t += STEP_MS) if (isOfficeOpen(new Date(t), oh)) open += Math.min(STEP_MS, end - t);
  return open / 3_600_000;
}

/** Did `to` come within `hours` of office time after `from`? Stops as soon as the answer is known. */
export function officeTimeWithin(from: Date, to: Date, hours: number, oh: OfficeHours) {
  const limit = hours * 3_600_000;
  if (to.getTime() - from.getTime() <= limit) return true;
  const end = Math.min(to.getTime(), from.getTime() + 30 * 86_400_000);
  let open = 0;
  for (let t = from.getTime(); t < end; t += STEP_MS) {
    if (isOfficeOpen(new Date(t), oh)) open += Math.min(STEP_MS, end - t);
    if (open > limit) return false;
  }
  return true;
}

export type MonthWindow = { key: string; label: string; startKey: string; endKey: string; from: Date; to: Date };

/** The previous complete calendar month in `tz`, or the month given as "YYYY-MM". `from` is included, `to` is not. */
export function resolveMonthWindow(now: Date, tz: string, monthOverride?: string): MonthWindow {
  if (monthOverride !== undefined && !/^\d{4}-(0[1-9]|1[0-2])$/.test(monthOverride)) throw new RangeError("Use YYYY-MM");
  const today = zonedParts(now, tz);
  // Months are counted from year 0, so stepping over a year end needs no special case.
  const index = monthOverride ? Number(monthOverride.slice(0, 4)) * 12 + Number(monthOverride.slice(5)) - 1 : today.year * 12 + today.month - 2;
  const keyOf = (i: number) => `${String(Math.floor(i / 12)).padStart(4, "0")}-${String((i % 12) + 1).padStart(2, "0")}`;
  const key = keyOf(index);
  const lastDay = new Date(Date.parse(`${keyOf(index + 1)}-01T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  return {
    key, startKey: `${key}-01`, endKey: lastDay,
    label: new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", month: "long", year: "numeric" }).format(new Date(`${key}-15T00:00:00Z`)),
    from: zonedToUtc(`${key}-01`, 0, tz), to: zonedToUtc(`${keyOf(index + 1)}-01`, 0, tz),
  };
}

/** "Mon 09:30" style text for messages (e.g. when the team will reply). */
export function describeOpening(date: Date, tz: string) {
  return new Intl.DateTimeFormat("en-GB", { timeZone: tz, weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(date);
}

// ───────────────────────── Rule conditions ─────────────────────────

export type Condition = { field: string; op: "eq" | "neq" | "in" | "nin" | "gte" | "lte" | "exists" | "contains"; value?: unknown };
export type Conditions = { all?: Condition[]; any?: Condition[] };

export const CONDITION_FIELDS = [
  "channel", "status", "statusFrom", "statusTo", "sourceId", "treatmentCategory", "treatmentId", "hospitalId", "patientCountry",
  "estimatedValueInr", "priority", "leadTier", "consent", "hasPhone", "hasEmail", "insideOfficeHours", "rating", "arrivalStatus", "createdByStaff",
] as const;

const norm = (v: unknown) => (typeof v === "string" ? v.trim().toLowerCase() : v);

export function evaluateCondition(c: Condition, facts: Record<string, unknown>): boolean {
  const actual = facts[c.field];
  switch (c.op) {
    case "exists": return c.value === false ? actual === null || actual === undefined || actual === "" : actual !== null && actual !== undefined && actual !== "";
    case "eq": return norm(actual) === norm(c.value);
    case "neq": return norm(actual) !== norm(c.value);
    case "in": return Array.isArray(c.value) && c.value.map(norm).includes(norm(actual));
    case "nin": return Array.isArray(c.value) && !c.value.map(norm).includes(norm(actual));
    case "gte": return typeof actual === "number" && typeof c.value === "number" && actual >= c.value;
    case "lte": return typeof actual === "number" && typeof c.value === "number" && actual <= c.value;
    case "contains": return typeof actual === "string" && typeof c.value === "string" && actual.toLowerCase().includes(c.value.toLowerCase());
    default: return false;
  }
}

/** True when every `all` condition holds and (if any are given) at least one `any` condition holds. Empty = always true. */
export function evaluateConditions(conditions: Conditions | null | undefined, facts: Record<string, unknown>) {
  const all = conditions?.all ?? [];
  const any = conditions?.any ?? [];
  if (!all.every((c) => evaluateCondition(c, facts))) return false;
  return any.length === 0 || any.some((c) => evaluateCondition(c, facts));
}

/** Plain-language description of conditions for the rules list. */
export function describeConditions(conditions: Conditions | null | undefined) {
  const text = (c: Condition) => `${c.field} ${({ eq: "is", neq: "is not", in: "is one of", nin: "is not one of", gte: "≥", lte: "≤", exists: c.value === false ? "is empty" : "is set", contains: "contains" })[c.op]}${c.op === "exists" ? "" : ` ${Array.isArray(c.value) ? c.value.join(", ") : String(c.value)}`}`;
  const parts: string[] = [];
  if (conditions?.all?.length) parts.push(conditions.all.map(text).join(" and "));
  if (conditions?.any?.length) parts.push(`(${conditions.any.map(text).join(" or ")})`);
  return parts.join(" and ") || "always";
}
