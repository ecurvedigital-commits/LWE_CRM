const PREVIEW_KEY = "lwe_crm_preview_mode";

export const PREVIEW_ADMIN_USER = {
  id: "preview-admin-1",
  name: "Admin User",
  email: "admin",
  phone: "+91 98000 00000",
  isActive: true,
  role: { key: "SUPER_ADMIN", name: "Super Admin", level: 100 },
  permissions: [
    "dashboard.read", "leads.read.all", "leads.create", "leads.update", "leads.assign",
    "leads.delete", "leads.export", "patients.read", "patients.write", "documents.read",
    "documents.write", "inbox.read", "inbox.reply", "inbox.assign", "followups.manage",
    "arrivals.read", "arrivals.write", "hospitals.read", "hospitals.write", "reports.read",
    "users.read", "users.manage", "channels.manage", "settings.manage", "audit.read",
  ],
};

export function isPreviewMode() {
  try { return sessionStorage.getItem(PREVIEW_KEY) === "1"; } catch { return false; }
}

export function enablePreviewMode() {
  try { sessionStorage.setItem(PREVIEW_KEY, "1"); } catch { /* ignore */ }
}

export function disablePreviewMode() {
  try { sessionStorage.removeItem(PREVIEW_KEY); } catch { /* ignore */ }
}

export function isPreviewCredentials(email, password) {
  const e = String(email || "").trim().toLowerCase();
  return (e === "admin" && password === "123456") || (e === "admin@demo.lwecrm.local" && password === "Demo@12345");
}

const nowIso = (minsAgo = 0) => new Date(Date.now() - minsAgo * 60000).toISOString();
const dayIso = (daysOffset = 0) => new Date(Date.now() + daysOffset * 86400000).toISOString();

const META_FIELDS = (idLabel, idEnv, tokenEnv) => [
  { key: "accountId", label: idLabel, secret: false, hasValue: true, source: "db", envVar: idEnv, value: "preview-123456" },
  { key: "accessToken", label: "Access token", secret: true, hasValue: true, source: "db", envVar: tokenEnv },
];
const CHANNELS = [
  { channel: "WHATSAPP", label: "WhatsApp Cloud API", status: "CONNECTED", configured: true, displayName: "WhatsApp Business", lastVerifiedAt: nowIso(12), lastError: null, webhookUrl: "https://preview.local/api/webhooks/whatsapp", warnings: [], fields: META_FIELDS("Phone number ID", "WHATSAPP_PHONE_NUMBER_ID", "WHATSAPP_ACCESS_TOKEN") },
  { channel: "INSTAGRAM", label: "Instagram Messaging", status: "CONNECTED", configured: true, displayName: "Instagram DM", lastVerifiedAt: nowIso(18), lastError: null, webhookUrl: "https://preview.local/api/webhooks/instagram", warnings: [], fields: META_FIELDS("Business account ID", "INSTAGRAM_BUSINESS_ACCOUNT_ID", "INSTAGRAM_ACCESS_TOKEN") },
  { channel: "FACEBOOK", label: "Facebook Messenger & Lead Ads", status: "CONNECTED", configured: true, displayName: "Meta Lead Ads", lastVerifiedAt: nowIso(25), lastError: null, webhookUrl: "https://preview.local/api/webhooks/facebook", warnings: [], fields: META_FIELDS("Page ID", "FACEBOOK_PAGE_ID", "FACEBOOK_PAGE_ACCESS_TOKEN") },
  { channel: "GMAIL", label: "Gmail", status: "NOT_CONFIGURED", configured: false, displayName: "Gmail Support", lastVerifiedAt: null, lastError: null, webhookUrl: "https://preview.local/api/webhooks/gmail", warnings: ["Preview mode – connect the backend to configure Gmail."], fields: [
    { key: "clientId", label: "OAuth client ID", secret: false, hasValue: false, envVar: "GMAIL_CLIENT_ID" },
    { key: "clientSecret", label: "OAuth client secret", secret: true, hasValue: false, envVar: "GMAIL_CLIENT_SECRET" },
    { key: "refreshToken", label: "Refresh token", secret: true, hasValue: false, envVar: "GMAIL_REFRESH_TOKEN" },
    { key: "address", label: "Inbox address", secret: false, hasValue: false, envVar: "GMAIL_ADDRESS" },
  ] },
  { channel: "PHONE", label: "Phone / IVR", status: "CONNECTED", configured: true, displayName: "Cloud Telephony", lastVerifiedAt: nowIso(40), lastError: null, webhookUrl: "https://preview.local/api/webhooks/phone", warnings: [], fields: [
    { key: "webhookSecret", label: "Webhook secret", secret: true, hasValue: true, source: "db", envVar: "PHONE_WEBHOOK_SECRET" },
  ] },
];

const USERS = [
  { id: "u-1", name: "Admin User", email: "admin", isActive: true, role: { key: "SUPER_ADMIN", name: "Super Admin" } },
  { id: "u-2", name: "Dr. Sushmita", email: "sushmita@demo.lwecrm.local", isActive: true, role: { key: "SALES_EXECUTIVE", name: "Sales Executive" } },
  { id: "u-3", name: "Arjun Mehta", email: "manager@demo.lwecrm.local", isActive: true, role: { key: "SALES_MANAGER", name: "Sales Manager" } },
  { id: "u-4", name: "Priya Nair", email: "coordinator@demo.lwecrm.local", isActive: true, role: { key: "PATIENT_COORDINATOR", name: "Patient Coordinator" } },
];

const ROLES = [
  { id: "r-1", key: "SUPER_ADMIN", name: "Super Admin", level: 100, description: "Full access", permissions: [], _count: { users: 1 } },
  { id: "r-2", key: "ADMIN", name: "Admin", level: 90 },
  { id: "r-3", key: "SALES_DIRECTOR", name: "Sales Director", level: 80 },
  { id: "r-4", key: "SALES_MANAGER", name: "Sales Manager", level: 60 },
  { id: "r-5", key: "SALES_EXECUTIVE", name: "Sales Executive", level: 40 },
  { id: "r-6", key: "PATIENT_COORDINATOR", name: "Patient Coordinator", level: 40 },
];

const SOURCES = [
  { id: "s-1", name: "WhatsApp", channel: "WHATSAPP", isActive: true },
  { id: "s-2", name: "Instagram", channel: "INSTAGRAM", isActive: true },
  { id: "s-3", name: "Facebook / Meta Ads", channel: "FACEBOOK", isActive: true },
  { id: "s-4", name: "Gmail", channel: "GMAIL", isActive: true },
  { id: "s-5", name: "Phone", channel: "PHONE", isActive: true },
];

const TREATMENTS = [
  { id: "t-1", name: "Total Knee Replacement", category: "Orthopaedics", avgCostInr: 450000 },
  { id: "t-2", name: "Coronary Bypass (CABG)", category: "Cardiac", avgCostInr: 480000 },
  { id: "t-3", name: "Kidney Transplant", category: "Transplant", avgCostInr: 1400000 },
  { id: "t-4", name: "Spine Surgery", category: "Neurosurgery", avgCostInr: 650000 },
  { id: "t-5", name: "IVF", category: "Gynaecology", avgCostInr: 250000 },
];

const HOSPITALS = [
  { id: "h-1", name: "Apex Multispeciality Hospital", city: "New Delhi", state: "Delhi", country: "India", status: "ACTIVE", accreditations: ["JCI", "NABH"], departments: ["Orthopaedics", "Cardiac", "Oncology"] },
  { id: "h-2", name: "Sunrise Heart Institute", city: "Gurugram", state: "Haryana", country: "India", status: "ACTIVE", accreditations: ["NABH"], departments: ["Cardiac", "Cardiothoracic Surgery"] },
  { id: "h-3", name: "Riverside Transplant Hospital", city: "Chennai", state: "Tamil Nadu", country: "India", status: "ACTIVE", accreditations: ["JCI", "NABH"], departments: ["Transplant", "Nephrology"] },
];

const DOCTORS = [
  { id: "d-1", name: "Dr. A. Kapoor", hospitalId: "h-1", hospital: HOSPITALS[0], specialization: "Orthopaedic Surgeon", experienceYears: 18, status: "ACTIVE" },
  { id: "d-2", name: "Dr. R. Iyer", hospitalId: "h-2", hospital: HOSPITALS[1], specialization: "Cardiothoracic Surgeon", experienceYears: 22, status: "ACTIVE" },
  { id: "d-3", name: "Dr. S. Menon", hospitalId: "h-3", hospital: HOSPITALS[2], specialization: "Transplant Surgeon", experienceYears: 15, status: "ACTIVE" },
];

const LEADS = [
  {
    id: "lead-1", code: "LWE-1042", status: "TP_SHARED", channel: "WHATSAPP", isStarred: true, isDemo: true,
    estimatedValueInr: 480000, createdAt: dayIso(-4), lastActivityAt: nowIso(15), nextFollowUpAt: dayIso(1),
    patientId: "pat-1",
    patient: { id: "pat-1", name: "Abel Kebede", phone: "+251 91 123 4567", email: "abel.kebede@example.com", country: "Ethiopia", age: 54, gender: "MALE" },
    ownerId: "u-2", owner: USERS[1], source: SOURCES[0], treatment: TREATMENTS[1], hospital: HOSPITALS[1],
    treatmentPlans: [], visaLetters: [], documents: [],
  },
  {
    id: "lead-2", code: "LWE-1041", status: "NEW_LEAD", channel: "INSTAGRAM", isStarred: false, isDemo: true,
    estimatedValueInr: 450000, createdAt: dayIso(-1), lastActivityAt: nowIso(42), nextFollowUpAt: dayIso(0),
    patientId: "pat-2",
    patient: { id: "pat-2", name: "Maria Mabunda", phone: "+258 84 555 0192", email: "maria.m@example.com", country: "Mozambique", age: 47, gender: "FEMALE" },
    ownerId: "u-2", owner: USERS[1], source: SOURCES[1], treatment: TREATMENTS[0], hospital: HOSPITALS[0],
    treatmentPlans: [], visaLetters: [], documents: [],
  },
  {
    id: "lead-3", code: "LWE-1040", status: "VIL_SHARED", channel: "FACEBOOK", isStarred: true, isDemo: true,
    estimatedValueInr: 1400000, createdAt: dayIso(-12), lastActivityAt: nowIso(120), nextFollowUpAt: dayIso(2),
    patientId: "pat-3",
    patient: { id: "pat-3", name: "Kwame Asante", phone: "+233 24 812 9044", email: "kwame.a@example.com", country: "Ghana", age: 39, gender: "MALE" },
    ownerId: "u-3", owner: USERS[2], source: SOURCES[2], treatment: TREATMENTS[2], hospital: HOSPITALS[2],
    treatmentPlans: [], visaLetters: [], documents: [],
  },
  {
    id: "lead-4", code: "LWE-1039", status: "ARRIVAL", channel: "WHATSAPP", isStarred: false, isDemo: true,
    estimatedValueInr: 650000, createdAt: dayIso(-18), lastActivityAt: nowIso(240), nextFollowUpAt: dayIso(0),
    patientId: "pat-4",
    patient: { id: "pat-4", name: "Fatima Okafor", phone: "+234 80 345 7890", email: "fatima.o@example.com", country: "Nigeria", age: 44, gender: "FEMALE" },
    ownerId: "u-4", owner: USERS[3], source: SOURCES[0], treatment: TREATMENTS[3], hospital: HOSPITALS[0],
    treatmentPlans: [], visaLetters: [], documents: [],
  },
];

const CONVERSATIONS = [
  {
    id: "conv-1", channel: "WHATSAPP", status: "OPEN", unreadCount: 2, lastMessageAt: nowIso(15),
    lastMessagePreview: "Doctor reviewed the angiogram report. Sharing cost estimate.",
    leadId: "lead-1", lead: LEADS[0], patient: LEADS[0].patient, assignedTo: USERS[1],
  },
  {
    id: "conv-2", channel: "INSTAGRAM", status: "OPEN", unreadCount: 1, lastMessageAt: nowIso(42),
    lastMessagePreview: "Hello, I need knee replacement cost in New Delhi.",
    leadId: "lead-2", lead: LEADS[1], patient: LEADS[1].patient, assignedTo: USERS[1],
  },
  {
    id: "conv-3", channel: "FACEBOOK", status: "OPEN", unreadCount: 0, lastMessageAt: nowIso(120),
    lastMessagePreview: "Visa invitation letter sent to your email.",
    leadId: "lead-3", lead: LEADS[2], patient: LEADS[2].patient, assignedTo: USERS[2],
  },
];

const MESSAGES_BY_CONV = {
  "conv-1": [
    { id: "m-1", direction: "INBOUND", type: "TEXT", body: "Hi, I am sending my father's angiogram report for CABG opinion.", status: "DELIVERED", createdAt: nowIso(90) },
    { id: "m-2", direction: "OUTBOUND", type: "TEXT", body: "Thank you Abel. Dr. Iyer is reviewing the report today.", status: "DELIVERED", createdAt: nowIso(60), sender: USERS[1] },
    { id: "m-3", direction: "OUTBOUND", type: "TEXT", body: "Doctor reviewed the angiogram report. Sharing cost estimate.", status: "DELIVERED", createdAt: nowIso(15), sender: USERS[1] },
  ],
  "conv-2": [
    { id: "m-4", direction: "INBOUND", type: "TEXT", body: "Hello, I need knee replacement cost in New Delhi.", status: "DELIVERED", createdAt: nowIso(42) },
  ],
  "conv-3": [
    { id: "m-5", direction: "OUTBOUND", type: "TEXT", body: "Visa invitation letter sent to your email.", status: "DELIVERED", createdAt: nowIso(120), sender: USERS[2] },
  ],
};

const FOLLOWUPS = [
  { id: "fu-1", type: "CALL", status: "PENDING", dueAt: dayIso(0), notes: "Confirm flight details & airport pickup", leadId: "lead-4", lead: LEADS[3], assignedTo: USERS[3] },
  { id: "fu-2", type: "WHATSAPP", status: "PENDING", dueAt: dayIso(1), notes: "Follow up on treatment plan approval", leadId: "lead-1", lead: LEADS[0], assignedTo: USERS[1] },
];

const ARRIVALS = [
  { id: "arr-1", status: "CONFIRMED", arrivalDate: dayIso(3), flightNumber: "ET 686", airport: "DEL", hotelName: "Aero City Suites", leadId: "lead-4", lead: LEADS[3], hospital: HOSPITALS[0], coordinator: USERS[3] },
];

const MONTHLY_DATA = [
  { key: "2026-07", year: 2026, label: "Jul", total: 296, revenueInr: 4850000, channels: { WHATSAPP: 112, INSTAGRAM: 74, FACEBOOK: 59, GMAIL: 33, PHONE: 18 } },
  { key: "2026-08", year: 2026, label: "Aug", total: 324, revenueInr: 5420000, channels: { WHATSAPP: 123, INSTAGRAM: 81, FACEBOOK: 65, GMAIL: 36, PHONE: 19 } },
  { key: "2026-09", year: 2026, label: "Sep", total: 362, revenueInr: 6180000, channels: { WHATSAPP: 138, INSTAGRAM: 90, FACEBOOK: 72, GMAIL: 40, PHONE: 22 } },
  { key: "2026-10", year: 2026, label: "Oct", total: 413, revenueInr: 7340000, channels: { WHATSAPP: 157, INSTAGRAM: 103, FACEBOOK: 83, GMAIL: 45, PHONE: 25 } },
  { key: "2026-11", year: 2026, label: "Nov", total: 489, revenueInr: 8910000, channels: { WHATSAPP: 186, INSTAGRAM: 122, FACEBOOK: 98, GMAIL: 54, PHONE: 29 } },
  { key: "2026-12", year: 2026, label: "Dec", total: 142, revenueInr: 11160000, channels: { WHATSAPP: 54, INSTAGRAM: 36, FACEBOOK: 28, GMAIL: 15, PHONE: 9 } },
];

const CHANNEL_ATTR = {
  total: 142,
  topChannel: { channel: "WHATSAPP", leads: 54 },
  channels: [
    { channel: "WHATSAPP", leads: 54, sharePct: 38, converted: 11, conversionPct: 20, revenueInr: 4850000 },
    { channel: "INSTAGRAM", leads: 36, sharePct: 25, converted: 6, conversionPct: 17, revenueInr: 2640000 },
    { channel: "FACEBOOK", leads: 28, sharePct: 20, converted: 4, conversionPct: 14, revenueInr: 2150000 },
    { channel: "GMAIL", leads: 15, sharePct: 11, converted: 2, conversionPct: 13, revenueInr: 980000 },
    { channel: "PHONE", leads: 9, sharePct: 6, converted: 1, conversionPct: 11, revenueInr: 540000 },
  ],
};

function paginate(items) {
  return { data: items, meta: { page: 1, pageSize: items.length || 25, total: items.length, totalPages: 1 } };
}

export async function mockApiRequest(method, path, { body, params } = {}) {
  const clean = path.split("?")[0];

  if (method === "GET") {
    if (clean === "/auth/me") return PREVIEW_ADMIN_USER;
    if (clean === "/channels") return CHANNELS;
    if (clean === "/conversations/counts") return { open: 3, unread: 3, mine: 2 };
    if (clean === "/conversations") return paginate(CONVERSATIONS);
    if (clean.match(/^\/conversations\/[^/]+\/messages$/)) {
      const id = clean.split("/")[2];
      return MESSAGES_BY_CONV[id] ?? [];
    }
    if (clean.match(/^\/conversations\/[^/]+$/)) {
      const id = clean.split("/")[2];
      return CONVERSATIONS.find((c) => c.id === id) ?? CONVERSATIONS[0];
    }
    if (clean === "/notifications") return { data: [], meta: { unread: 0 } };
    if (clean === "/dashboard/overview") {
      return {
        totalLeads: { value: 142, growthPct: 12.4, trend: [95, 110, 125, 130, 138, 142] },
        metaInstagram: { value: 64, meta: 28, instagram: 36, trend: [40, 46, 51, 55, 60, 64] },
        whatsappGmailPhone: { value: 78, whatsapp: 54, gmail: 15, phone: 9, trend: [55, 60, 64, 70, 74, 78] },
        pipelineRevenue: { valueInr: 11160000, avgResponseSeconds: 420, conversionPct: 16.9, trend: [62, 70, 78, 85, 92, 100] },
        demoLeads: 0,
        live: { unreadConversations: 3, followUpsToday: 2, followUpsOverdue: 0, openLeads: 48, openPipelineInr: 11160000 },
      };
    }
    if (clean === "/dashboard/monthly-leads") return MONTHLY_DATA;
    if (clean === "/dashboard/channel-attribution") return CHANNEL_ATTR;
    if (clean === "/leads/summary") return { total: LEADS.length, new: 1, active: 3, converted: 0, dropped: 0 };
    if (clean === "/leads/pipeline") {
      return [
        { status: "NEW_LEAD", leads: [LEADS[1]], count: 1 },
        { status: "CONTACTED", leads: [], count: 0 },
        { status: "REPORTS_PENDING", leads: [], count: 0 },
        { status: "TP_SHARED", leads: [LEADS[0]], count: 1 },
        { status: "VIL_SHARED", leads: [LEADS[2]], count: 1 },
        { status: "ARRIVAL", leads: [LEADS[3]], count: 1 },
        { status: "TREATMENT_DONE", leads: [], count: 0 },
      ];
    }
    if (clean === "/leads") {
      const q = (params?.search || "").toLowerCase();
      const filtered = q ? LEADS.filter((l) => l.patient.name.toLowerCase().includes(q) || l.code.toLowerCase().includes(q)) : LEADS;
      return paginate(filtered);
    }
    if (clean.match(/^\/leads\/[^/]+\/activities$/)) return [];
    if (clean.match(/^\/leads\/[^/]+$/)) {
      const id = clean.split("/")[2];
      return LEADS.find((l) => l.id === id) ?? LEADS[0];
    }
    if (clean === "/followups/counts") return { today: 1, overdue: 0, upcoming: 1, completed: 4 };
    if (clean === "/followups") return paginate(FOLLOWUPS);
    if (clean === "/arrivals") return paginate(ARRIVALS);
    if (clean === "/hospitals") return paginate(HOSPITALS);
    if (clean.match(/^\/hospitals\/[^/]+$/)) return HOSPITALS[0];
    if (clean === "/doctors") return paginate(DOCTORS);
    if (clean === "/users") return USERS;
    if (clean === "/roles") return ROLES;
    if (clean === "/lead-sources") return SOURCES;
    if (clean === "/treatments") return TREATMENTS;
    if (clean === "/campaigns") return [];
    if (clean === "/countries") return ["Ethiopia", "Mozambique", "Ghana", "Nigeria", "Kenya"];
    if (clean === "/saved-filters") return [];
    if (clean === "/integrations/logs") return paginate([]);
    if (clean === "/patients/check-duplicate") return { matches: [] };
    if (clean === "/search") {
      const q = (params?.q || "").toLowerCase();
      return { leads: LEADS.filter((l) => l.patient.name.toLowerCase().includes(q)), patients: [] };
    }
    if (clean === "/reports/overview") {
      return {
        totalLeads: 142, growthPct: 12.4, conversionPct: 16.9, converted: 24,
        treatmentDone: 18, treatmentCompletionPct: 75, pipelineRevenueInr: 11160000,
        avgResponseSeconds: 420, dropped: 11, dropRatePct: 7.7, invalid: 4,
        followUps: {
          total: 42, completed: 34, completionPct: 81, overdue: 2, onTime: 30, late: 4,
          byType: [{ type: "CALL", count: 18 }, { type: "WHATSAPP", count: 16 }, { type: "EMAIL", count: 8 }],
        },
        dropReasons: [
          { reason: "Cost too high", count: 5 },
          { reason: "Not reachable", count: 4 },
          { reason: "Treatment available locally", count: 2 },
        ],
        campaigns: [
          { campaignId: "camp-1", channel: "FACEBOOK", name: "Cardiac Care Africa", budgetInr: 120000, leads: 42, costPerLeadInr: 2857, converted: 8, conversionPct: 19, revenueInr: 3840000 },
        ],
      };
    }
    if (clean === "/reports/channels") return CHANNEL_ATTR.channels;
    if (clean === "/reports/countries") return [
      { country: "Ethiopia", leads: 34, converted: 7 },
      { country: "Mozambique", leads: 29, converted: 5 },
      { country: "Nigeria", leads: 26, converted: 4 },
      { country: "Ghana", leads: 21, converted: 4 },
    ];
    if (clean === "/reports/treatments") {
      return TREATMENTS.map((t, i) => ({
        treatment: t.name, category: t.category, leads: 25 - i * 4,
        converted: 5 - Math.min(i, 4), conversionPct: 20 - i * 2,
        treatmentDone: 4 - Math.min(i, 3), revenueInr: t.avgCostInr * (4 - Math.min(i, 3)),
      }));
    }
    if (clean === "/reports/employees") {
      return USERS.map((u, i) => ({
        userId: u.id, name: u.name, role: u.role.name, leads: 35 - i * 6,
        contacted: 28 - i * 4, converted: 8 - i, conversionPct: 22 - i * 2,
        treatmentDone: 6 - i, dropped: 2, avgResponseSeconds: 360 + i * 60,
        followUpsCompleted: 14 - i * 2, followUpsOverdue: i === 2 ? 1 : 0,
        messagesSent: 65 - i * 10, revenueInr: (8 - i) * 450000,
      }));
    }
    if (clean === "/reports/monthly") {
      return MONTHLY_DATA.map((m) => ({ month: `${m.label} ${m.year}`, ...m.channels, converted: Math.round(m.total * 0.17) }));
    }
    return [];
  }

  // Handle write actions cleanly in preview mode
  if (clean.match(/^\/leads\/[^/]+\/status$/) && body?.status) {
    const lead = LEADS.find((l) => l.id === clean.split("/")[2]);
    if (lead) lead.status = body.status;
    return lead ?? { ok: true };
  }
  if (clean.match(/^\/conversations\/[^/]+\/messages$/)) {
    const id = clean.split("/")[2];
    const msg = { id: `m-${Date.now()}`, direction: "OUTBOUND", type: "TEXT", body: body?.get?.("body") || body?.body || "Message sent (preview)", status: "DELIVERED", createdAt: nowIso(0), sender: PREVIEW_ADMIN_USER };
    MESSAGES_BY_CONV[id] = [...(MESSAGES_BY_CONV[id] || []), msg];
    return msg;
  }
  return { ok: true };
}
