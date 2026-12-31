const nf = new Intl.NumberFormat("en-IN");
export const fmtNum = (n) => (n === null || n === undefined ? "—" : nf.format(n));

/** ₹84.2L / ₹3.1Cr style. */
export function fmtInr(v, { compact = true } = {}) {
  const n = Number(v ?? 0);
  if (!compact) return `₹${nf.format(Math.round(n))}`;
  if (Math.abs(n) >= 1e7) return `₹${(n / 1e7).toFixed(n >= 1e9 ? 0 : 2).replace(/\.?0+$/, "")}Cr`;
  if (Math.abs(n) >= 1e5) return `₹${(n / 1e5).toFixed(1).replace(/\.0$/, "")}L`;
  if (Math.abs(n) >= 1e3) return `₹${(n / 1e3).toFixed(1).replace(/\.0$/, "")}K`;
  return `₹${nf.format(Math.round(n))}`;
}

export function fmtDuration(seconds) {
  if (seconds === null || seconds === undefined) return "—";
  const s = Math.round(seconds);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
  return `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h`;
}

export const fmtPct = (v) => (v === null || v === undefined ? "—" : `${v > 0 ? "+" : ""}${v}%`);

export function fmtDate(d, opts = {}) {
  if (!d) return "—";
  return new Date(d).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", ...opts });
}
export function fmtDateTime(d) {
  if (!d) return "—";
  const x = new Date(d);
  return `${x.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" })}, ${x.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" })}`;
}
export const fmtTime = (d) => (d ? new Date(d).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" }) : "");

export function timeAgo(d) {
  if (!d) return "";
  const s = Math.round((Date.now() - new Date(d).getTime()) / 1000);
  if (s < -45) {
    // Future time (e.g. an upcoming follow-up).
    const f = -s;
    if (f < 3600) return `in ${Math.round(f / 60)}m`;
    if (f < 86400) return `in ${Math.round(f / 3600)}h`;
    if (f < 604800) return `in ${Math.round(f / 86400)}d`;
    return fmtDate(d);
  }
  if (s < 45) return "Just now";
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  if (s < 604800) return `${Math.round(s / 86400)}d ago`;
  return fmtDate(d);
}

/** Names channels and forms put in when they do not know the person. */
const PLACEHOLDER_NAMES = new Set(["whatsapp contact", "instagram contact", "facebook contact", "messenger contact", "website visitor", "unknown", "unknown contact", "customer", "guest", "lead", "no name", "-", "–", "—"]);
export function isPlaceholderName(name) {
  const n = (name ?? "").trim().replace(/\s+/g, " ").toLowerCase();
  return !n || PLACEHOLDER_NAMES.has(n) || /^whatsapp user \w{1,4}$/.test(n);
}
/** What to call a patient on screen: their name, or how to reach them when no real name is known. */
export function customerDisplayName(customer, fallback = "Unknown") {
  const name = customer?.name ?? customer?.fullName;
  if (!isPlaceholderName(name)) return name.trim();
  return customer?.whatsapp || customer?.whatsappNumber || customer?.phone || customer?.email || fallback;
}

/** "SR" for Sushmita Rao, "#" for a phone number. */
export function initials(name) {
  const n = (name ?? "").trim();
  if (/^[+\d]/.test(n) && !/\p{L}/u.test(n)) return "#";
  return n.replace(/^Dr\.?\s*/i, "").split(/\s+/).filter(Boolean).slice(0, 2).map((p) => [...p][0]).join("").toUpperCase() || "?";
}

export const monthKey = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
export function monthLabel(key) {
  const [y, m] = key.split("-").map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString("en-US", { month: "short", year: "numeric" });
}
export function monthBounds(key) {
  const [y, m] = key.split("-").map(Number);
  const last = new Date(y, m, 0).getDate();
  return { from: `${key}-01`, to: `${key}-${String(last).padStart(2, "0")}` };
}
/** Local yyyy-mm-dd */
export const isoDate = (d) => { const x = new Date(d); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`; };
/** Value for <input type="datetime-local"> */
export const toLocalInput = (d) => { if (!d) return ""; const x = new Date(d); x.setMinutes(x.getMinutes() - x.getTimezoneOffset()); return x.toISOString().slice(0, 16); };
export const fileSize = (b) => (b < 1024 ? `${b} B` : b < 1048576 ? `${(b / 1024).toFixed(0)} KB` : `${(b / 1048576).toFixed(1)} MB`);

export function datePreset(preset) {
  const now = new Date();
  const d = (y, m, day) => isoDate(new Date(y, m, day));
  const y = now.getFullYear(); const m = now.getMonth();
  switch (preset) {
    case "today": return { from: isoDate(now), to: isoDate(now) };
    case "7d": return { from: isoDate(new Date(now.getTime() - 6 * 86400000)), to: isoDate(now) };
    case "30d": return { from: isoDate(new Date(now.getTime() - 29 * 86400000)), to: isoDate(now) };
    case "thisMonth": return { from: d(y, m, 1), to: d(y, m + 1, 0) };
    case "lastMonth": return { from: d(y, m - 1, 1), to: d(y, m, 0) };
    case "thisQuarter": { const q = Math.floor(m / 3) * 3; return { from: d(y, q, 1), to: d(y, q + 3, 0) }; }
    case "thisYear": return { from: d(y, 0, 1), to: d(y, 11, 31) };
    case "all": return { from: "", to: "" };
    default: return null;
  }
}
export const DATE_PRESETS = [
  { key: "today", label: "Today" }, { key: "7d", label: "Last 7 days" }, { key: "30d", label: "Last 30 days" },
  { key: "thisMonth", label: "This Month" }, { key: "lastMonth", label: "Last Month" }, { key: "thisQuarter", label: "This Quarter" },
  { key: "thisYear", label: "This Year" }, { key: "all", label: "All time" }, { key: "custom", label: "Custom range" },
];
