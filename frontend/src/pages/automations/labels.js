export const humanize = (s) => (s ? String(s).charAt(0) + String(s).slice(1).toLowerCase().replace(/_/g, " ") : "");

/** Plain names for automation job types shown in the queue. */
export const JOB_LABELS = {
  welcome: "Welcome message", off_hours: "Off-hours morning task", contact_ask: "Ask for WhatsApp number", tp_followup: "Treatment plan follow-up",
  tp_expiry: "Plan expiry reminder", tp_viewed_prompt: "Plan opened – check-in", escalate: "Untouched lead escalation", rule_action: "Custom rule action",
  ai_extract: "AI details extraction", ai_score: "AI lead score", visit_checklist: "Visit checklist", pre_visit: "Pre-visit reminder",
  in_treatment_checkin: "In-treatment check-in", post_discharge: "Post-discharge check-in", payment_reminder: "Payment reminder",
  payment_receipt: "Payment receipt", invoice: "Invoice", refund_notice: "Refund notice", partner_alert: "Partner payment alert",
  feedback: "Feedback request", referral: "Referral offer", wish: "Greeting", advisory: "Patient advisory", digest: "Team digest", lead_alert: "New-lead alert",
  hospital_request: "Hospital request",
};
export const jobLabel = (t) => JOB_LABELS[t] ?? humanize(t);

export const TRIGGER_LABELS = {
  LEAD_CREATED: "New lead", MESSAGE_RECEIVED: "Patient message received", LEAD_STATUS_CHANGED: "Lead status changed", PLAN_SHARED: "Treatment plan shared",
  PLAN_DECIDED: "Treatment plan decided", PLAN_VIEWED: "Treatment plan opened", PLAN_EXPIRING: "Treatment plan expiring", LEAD_UNTOUCHED: "Lead not answered",
  ARRIVAL_CONFIRMED: "Visit confirmed", ARRIVAL_STATUS_CHANGED: "Visit status changed", VISIT_UPCOMING: "Visit coming up", DISCHARGED: "Patient discharged",
  PAYMENT_DUE: "Payment due", PAYMENT_RECEIVED: "Payment received", REFUND_PROCESSED: "Refund processed", FEEDBACK_SUBMITTED: "Feedback submitted",
  SCHEDULED: "Scheduled", MANUAL: "Run by staff",
};
export const triggerLabel = (t) => TRIGGER_LABELS[t] ?? humanize(t);

export const CONDITION_LABELS = {
  channel: "Channel", status: "Lead status", statusFrom: "Status changed from", statusTo: "Status changed to", sourceId: "Lead source", treatmentCategory: "Treatment category",
  treatmentId: "Treatment", hospitalId: "Hospital", patientCountry: "Patient country", estimatedValueInr: "Estimated value (INR)", priority: "Priority",
  leadTier: "AI lead tier", consent: "Messaging consent", hasPhone: "Has a phone number", hasEmail: "Has an email", insideOfficeHours: "Inside office hours",
  rating: "Feedback rating", arrivalStatus: "Visit status", createdByStaff: "Created by staff",
};
export const OPERATORS = [
  { key: "eq", label: "is" }, { key: "neq", label: "is not" }, { key: "in", label: "is one of" }, { key: "nin", label: "is none of" },
  { key: "gte", label: "is at least" }, { key: "lte", label: "is at most" }, { key: "exists", label: "is filled in" }, { key: "contains", label: "contains" },
];

export const TASK_CATEGORIES = ["COLLECT_REPORTS", "SEND_QUOTE", "VISA_LETTER", "COLLECT_PASSPORT", "TRAVEL_DETAILS", "AIRPORT_PICKUP", "ASSIGN_HOSPITAL", "CALL_PATIENT", "POST_CARE_CHECKIN", "OTHER"];
export const PRIORITIES = ["LOW", "MEDIUM", "HIGH", "URGENT"];

export const TIER_TONES = { HOT: "rose", WARM: "amber", COLD: "sky" };
export const PLAN_TIER_LABELS = { STANDARD: "Standard", PREMIUM: "Premium", SUPER_SPECIALTY: "Super-specialty" };
