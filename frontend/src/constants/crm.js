export const LEAD_STATUSES = [
  { key: "NEW_LEAD", label: "New Lead", short: "New Lead", tone: "slate" },
  { key: "CONTACTED", label: "Contacted", short: "Contacted", tone: "sky" },
  { key: "REPORTS_PENDING", label: "Reports Pending", short: "Reports Pending", tone: "amber" },
  { key: "REPORTS_RECEIVED", label: "Reports Received", short: "Reports Received", tone: "yellow" },
  { key: "TP_PENDING", label: "Treatment Plan Pending", short: "TP Pending", tone: "orange" },
  { key: "TP_SHARED", label: "Treatment Plan Shared", short: "TP Shared", tone: "blue" },
  { key: "VIL_PENDING", label: "Visa Invitation Letter Pending", short: "VIL Pending", tone: "violet" },
  { key: "VIL_SHARED", label: "Visa Invitation Letter Shared", short: "VIL Shared", tone: "cyan" },
  { key: "ARRIVAL", label: "Arrival", short: "Arrival", tone: "lime" },
  { key: "TREATMENT_IN_PROGRESS", label: "Treatment in Progress", short: "In Treatment", tone: "teal" },
  { key: "TREATMENT_DONE", label: "Treatment Done", short: "Treatment Done", tone: "emerald" },
  { key: "DROPPED", label: "Dropped", short: "Dropped", tone: "rose" },
  { key: "INVALID", label: "Invalid", short: "Invalid", tone: "gray" },
  { key: "DORMANT", label: "Dormant", short: "Dormant", tone: "indigo" },
  { key: "DEAD", label: "Dead", short: "Dead", tone: "gray" },
  { key: "OPTED_OUT", label: "Opted Out", short: "Opted Out", tone: "rose" },
];
export const STATUS_MAP = Object.fromEntries(LEAD_STATUSES.map((s) => [s.key, s]));

/** Tailwind classes per tone: chip (pill), soft (card bg), dot. */
export const TONES = {
  slate: { chip: "bg-slate-100 text-slate-700 border-slate-200", dot: "bg-slate-400" },
  gray: { chip: "bg-gray-100 text-gray-600 border-gray-200", dot: "bg-gray-400" },
  sky: { chip: "bg-sky-50 text-sky-700 border-sky-200", dot: "bg-sky-500" },
  amber: { chip: "bg-amber-50 text-amber-700 border-amber-200", dot: "bg-amber-500" },
  yellow: { chip: "bg-yellow-50 text-yellow-700 border-yellow-200", dot: "bg-yellow-500" },
  orange: { chip: "bg-orange-50 text-orange-700 border-orange-200", dot: "bg-orange-500" },
  blue: { chip: "bg-blue-50 text-blue-700 border-blue-200", dot: "bg-blue-500" },
  violet: { chip: "bg-violet-50 text-violet-700 border-violet-200", dot: "bg-violet-500" },
  cyan: { chip: "bg-cyan-50 text-cyan-700 border-cyan-200", dot: "bg-cyan-500" },
  lime: { chip: "bg-lime-50 text-lime-700 border-lime-200", dot: "bg-lime-500" },
  teal: { chip: "bg-teal-50 text-teal-700 border-teal-200", dot: "bg-teal-500" },
  emerald: { chip: "bg-emerald-50 text-emerald-700 border-emerald-200", dot: "bg-emerald-500" },
  rose: { chip: "bg-rose-50 text-rose-700 border-rose-200", dot: "bg-rose-500" },
  indigo: { chip: "bg-indigo-50 text-indigo-700 border-indigo-200", dot: "bg-indigo-500" },
};

export const CHANNELS = {
  WHATSAPP: { label: "WhatsApp", color: "#22C55E", path: "/whatsapp" },
  INSTAGRAM: { label: "Instagram", color: "#EC4899", path: "/instagram" },
  FACEBOOK: { label: "Meta Ads", longLabel: "Meta / Facebook", color: "#2563EB", path: "/facebook" },
  GMAIL: { label: "Gmail", color: "#EF4444", path: "/gmail" },
  PHONE: { label: "Phone", color: "#8B5CF6", path: "/phone-leads" },
  WEBSITE: { label: "Website", color: "#0EA5E9" },
  REFERRAL: { label: "Referral", color: "#F59E0B" },
  WALK_IN: { label: "Walk-in", color: "#64748B" },
  OTHER: { label: "Other", color: "#94A3B8" },
};
export const DASHBOARD_CHANNELS = ["WHATSAPP", "INSTAGRAM", "FACEBOOK", "GMAIL", "PHONE"];

export const FOLLOWUP_TYPES = [
  { key: "CALL", label: "Call" }, { key: "WHATSAPP", label: "WhatsApp" }, { key: "EMAIL", label: "Email" },
  { key: "MEETING", label: "Meeting" }, { key: "VIDEO_CALL", label: "Video call" }, { key: "OTHER", label: "Other" },
];
/** Channels a follow-up message can be sent through automatically (matches the API). */
export const AUTO_SEND_CHANNELS = [
  { key: "WHATSAPP", label: "WhatsApp" },
  { key: "GMAIL", label: "Email (Gmail)" },
  { key: "INSTAGRAM", label: "Instagram (patient must have messaged you)" },
  { key: "FACEBOOK", label: "Facebook Messenger (patient must have messaged you)" },
];
export const PRIORITIES = [
  { key: "LOW", label: "Low", tone: "slate" }, { key: "MEDIUM", label: "Medium", tone: "sky" },
  { key: "HIGH", label: "High", tone: "orange" }, { key: "URGENT", label: "Urgent", tone: "rose" },
];
export const ARRIVAL_STATUSES = [
  { key: "EXPECTED", label: "Expected", tone: "slate" }, { key: "CONFIRMED", label: "Confirmed", tone: "blue" },
  { key: "ARRIVED", label: "Arrived", tone: "lime" }, { key: "ADMITTED", label: "Admitted", tone: "violet" },
  { key: "IN_TREATMENT", label: "In Treatment", tone: "teal" }, { key: "DISCHARGED", label: "Discharged", tone: "emerald" },
  { key: "DEPARTED", label: "Departed", tone: "gray" }, { key: "CANCELLED", label: "Cancelled", tone: "rose" },
];
export const DOCUMENT_TYPES = [
  { key: "MEDICAL_REPORT", label: "Medical report" }, { key: "PASSPORT", label: "Passport" }, { key: "VISA", label: "Visa" },
  { key: "TREATMENT_PLAN", label: "Treatment plan" }, { key: "INVITATION_LETTER", label: "Invitation letter" },
  { key: "TRAVEL", label: "Travel" }, { key: "INVOICE", label: "Invoice" }, { key: "OTHER", label: "Other" },
];
export const CONNECTION_STATUS = {
  CONNECTED: { label: "Connected", tone: "emerald" },
  PENDING: { label: "Verifying", tone: "amber" },
  ERROR: { label: "Connection failed", tone: "rose" },
  DISCONNECTED: { label: "Disconnected", tone: "gray" },
  NOT_CONFIGURED: { label: "Not connected", tone: "gray" },
};
