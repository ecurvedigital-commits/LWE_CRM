/**
 * OpenAPI 3.1 description of the LWE CRM API, served at /api/docs (Swagger UI) and /api/openapi.json.
 * Endpoints are declared in a compact table and expanded below.
 */
type P = { name: string; in: "query" | "path"; desc?: string; schema?: Record<string, unknown> };
type E = [method: string, path: string, tag: string, summary: string, opts?: { perm?: string; params?: P[]; body?: Record<string, unknown>; public?: boolean; multipart?: boolean }];

const page: P[] = [{ name: "page", in: "query", schema: { type: "integer", default: 1 } }, { name: "pageSize", in: "query", schema: { type: "integer" } }];
const id: P[] = [{ name: "id", in: "path" }];
const range: P[] = [{ name: "from", in: "query", desc: "YYYY-MM-DD (inclusive)" }, { name: "to", in: "query", desc: "YYYY-MM-DD (inclusive)" }, { name: "format", in: "query", desc: "csv | xlsx to download", schema: { type: "string", enum: ["csv", "xlsx"] } }];
const month: P[] = [{ name: "month", in: "query", desc: "YYYY-MM (defaults to current month)" }, { name: "months", in: "query", schema: { type: "integer", default: 6 } }, { name: "year", in: "query", schema: { type: "integer" } }];
const obj = (props: Record<string, string>, required: string[] = []) => ({
  type: "object",
  required,
  properties: Object.fromEntries(Object.entries(props).map(([k, t]) => [k, t.endsWith("[]") ? { type: "array", items: { type: t.slice(0, -2) } } : { type: t }])),
});

const patient = obj({ fullName: "string", email: "string", phone: "string", whatsappNumber: "string", country: "string", city: "string", gender: "string", dateOfBirth: "string", passportNumber: "string", notes: "string" }, ["fullName"]);

const endpoints: E[] = [
  ["get", "/health", "System", "Health check (database connectivity)", { public: true }],
  ["post", "/auth/login", "Auth", "Sign in – returns access token, sets httpOnly refresh cookie", { public: true, body: obj({ email: "string", password: "string" }, ["email", "password"]) }],
  ["post", "/auth/refresh", "Auth", "Rotate refresh token and issue a new access token", { public: true }],
  ["post", "/auth/logout", "Auth", "Revoke the current refresh token", { public: true }],
  ["get", "/auth/me", "Auth", "Current user, role and permissions"],
  ["put", "/auth/password", "Auth", "Change own password", { body: obj({ currentPassword: "string", newPassword: "string" }, ["currentPassword", "newPassword"]) }],

  ["get", "/dashboard/overview", "Dashboard", "KPI cards for a month (totals, channel groups, revenue, SLA, conversion, sparklines)", { perm: "dashboard.read", params: month }],
  ["get", "/dashboard/monthly-leads", "Dashboard", "Monthly stacked lead counts by channel", { perm: "dashboard.read", params: month }],
  ["get", "/dashboard/channel-attribution", "Dashboard", "Leads, share and conversion per channel", { perm: "dashboard.read", params: [...month, ...range.slice(0, 2)] }],
  ["get", "/dashboard/pipeline-revenue", "Dashboard", "Estimated pipeline value by lead status", { perm: "dashboard.read", params: month }],

  ["get", "/leads", "Leads", "List / filter / sort / export leads", { perm: "leads.read.*", params: [...page, ...["search", "status", "channel", "sourceId", "ownerId", "treatmentId", "hospitalId", "category", "campaignId", "country", "from", "to", "followUp", "sortBy", "sortDir", "format"].map((n) => ({ name: n, in: "query" as const }))] }],
  ["get", "/leads/summary", "Leads", "Status counts for the current filters", { perm: "leads.read.*" }],
  ["get", "/leads/pipeline", "Leads", "Kanban columns (leads grouped by status)", { perm: "leads.read.*" }],
  ["post", "/leads", "Leads", "Create lead (reuses existing patient by phone/email; 409 if an open lead exists)", { perm: "leads.create", body: { type: "object", properties: { patient, patientId: { type: "string" }, sourceId: { type: "string" }, channel: { type: "string" }, treatmentId: { type: "string" }, hospitalId: { type: "string" }, campaignId: { type: "string" }, ownerId: { type: "string" }, priority: { type: "string" }, estimatedValueInr: { type: "number" }, enquiry: { type: "string" }, nextFollowUpAt: { type: "string", format: "date-time" }, allowDuplicate: { type: "boolean" } } } }],
  ["get", "/leads/{id}", "Leads", "Lead detail incl. follow-ups, documents, plans, visa letters, arrival", { perm: "leads.read.*", params: id }],
  ["put", "/leads/{id}", "Leads", "Update lead and patient details, including the primary hospital assignment", { perm: "leads.update", params: id, body: { type: "object", properties: { hospitalId: { type: "string", nullable: true } } } }],
  ["patch", "/leads/{id}/status", "Leads", "Change status (history recorded)", { perm: "leads.update", params: id, body: obj({ status: "string", note: "string", lostReason: "string" }, ["status"]) }],
  ["post", "/leads/{id}/assign", "Leads", "Assign lead owner", { perm: "leads.assign", params: id, body: obj({ ownerId: "string" }) }],
  ["delete", "/leads/{id}", "Leads", "Soft-delete lead", { perm: "leads.delete", params: id }],
  ["get", "/leads/{id}/activities", "Leads", "Lead activity timeline", { perm: "leads.read.*", params: id }],
  ["post", "/leads/{id}/notes", "Leads", "Add a note to the timeline", { perm: "leads.update", params: id, body: obj({ note: "string" }, ["note"]) }],
  ["post", "/leads/{id}/treatment-plans", "Leads", "Create treatment plan", { perm: "leads.update", params: id }],
  ["patch", "/treatment-plans/{id}", "Leads", "Update treatment plan (SHARED advances lead to TP Shared)", { perm: "leads.update", params: id }],
  ["post", "/leads/{id}/visa-letters", "Leads", "Create visa invitation letter", { perm: "leads.update", params: id }],
  ["patch", "/visa-letters/{id}", "Leads", "Update visa invitation letter", { perm: "leads.update", params: id }],

  ["get", "/conversations", "Inbox", "List conversations", { perm: "inbox.read", params: [...page, ...["channel", "status", "unread", "assigned", "search"].map((n) => ({ name: n, in: "query" as const }))] }],
  ["get", "/conversations/counts", "Inbox", "Unread / per-channel counts", { perm: "inbox.read" }],
  ["post", "/conversations", "Inbox", "Start a conversation with a lead's patient (WhatsApp, Gmail, Phone)", { perm: "inbox.reply", body: obj({ leadId: "string", channel: "string" }, ["leadId", "channel"]) }],
  ["get", "/conversations/{id}", "Inbox", "Conversation detail incl. channel connection state", { perm: "inbox.read", params: id }],
  ["get", "/conversations/{id}/messages", "Inbox", "Messages (marks conversation read)", { perm: "inbox.read", params: id }],
  ["post", "/conversations/{id}/messages", "Inbox", "Send reply via channel, log a call, or add an internal note (multipart, optional files[])", { perm: "inbox.reply", params: id, multipart: true, body: obj({ body: "string", kind: "string" }) }],
  ["post", "/conversations/{id}/messages/{messageId}/retry", "Inbox", "Retry a failed outbound message", { perm: "inbox.reply", params: [...id, { name: "messageId", in: "path" }] }],
  ["patch", "/conversations/{id}/status", "Inbox", "Set OPEN / PENDING / RESOLVED / CLOSED", { perm: "inbox.reply", params: id, body: obj({ status: "string" }, ["status"]) }],
  ["post", "/conversations/{id}/assign", "Inbox", "Assign conversation", { perm: "inbox.assign", params: id, body: obj({ assignedToId: "string" }) }],
  ["post", "/conversations/{id}/link-lead", "Inbox", "Link conversation to a lead", { perm: "inbox.reply", params: id, body: obj({ leadId: "string" }, ["leadId"]) }],

  ["get", "/followups", "Follow-ups", "List follow-ups by bucket (today, upcoming, overdue, completed…)", { perm: "followups.manage", params: [...page, { name: "bucket", in: "query" }, { name: "assignedToId", in: "query" }, { name: "leadId", in: "query" }, { name: "search", in: "query" }] }],
  ["get", "/followups/counts", "Follow-ups", "Bucket counts", { perm: "followups.manage" }],
  ["post", "/followups", "Follow-ups", "Schedule one follow-up (dueAt) or several (schedule[]); optionally auto-send a message to the patient at each time", { perm: "followups.manage", body: obj({ leadId: "string", dueAt: "string", schedule: "object[]", type: "string", notes: "string", assignedToId: "string", autoSend: "boolean", sendChannel: "string", message: "string" }, ["leadId"]) }],
  ["put", "/followups/{id}", "Follow-ups", "Update / reschedule follow-up", { perm: "followups.manage", params: id }],
  ["patch", "/followups/{id}/complete", "Follow-ups", "Complete follow-up (optionally schedule the next one)", { perm: "followups.manage", params: id }],
  ["patch", "/followups/{id}/cancel", "Follow-ups", "Cancel follow-up", { perm: "followups.manage", params: id }],
  ["post", "/followups/{id}/send-now", "Follow-ups", "Send the follow-up's message to the patient now", { perm: "followups.manage", params: id }],

  ["get", "/patients", "Patients", "List patients", { perm: "patients.read", params: [...page, { name: "search", in: "query" }, { name: "country", in: "query" }] }],
  ["get", "/patients/check-duplicate", "Patients", "Find an existing patient by phone / email", { perm: "patients.read", params: [{ name: "phone", in: "query" }, { name: "email", in: "query" }] }],
  ["post", "/patients", "Patients", "Create patient (409 on duplicate phone/email)", { perm: "patients.write", body: patient }],
  ["get", "/patients/{id}", "Patients", "Patient detail with leads, documents, arrivals", { perm: "patients.read", params: id }],
  ["put", "/patients/{id}", "Patients", "Update patient", { perm: "patients.write", params: id }],
  ["get", "/patients/{id}/documents", "Patients", "List documents", { perm: "documents.read", params: id }],
  ["post", "/patients/{id}/documents", "Patients", "Upload documents (multipart files[], type, leadId)", { perm: "documents.write", params: id, multipart: true }],
  ["get", "/documents/{id}/download", "Patients", "Download a document (authorised, audited)", { perm: "documents.read", params: id }],
  ["delete", "/documents/{id}", "Patients", "Delete a document", { perm: "documents.write", params: id }],

  ["get", "/hospitals", "Hospitals & Doctors", "List hospitals", { perm: "hospitals.read", params: [...page, { name: "search", in: "query" }, { name: "status", in: "query" }] }],
  ["get", "/hospitals/{id}", "Hospitals & Doctors", "Hospital detail with doctors", { perm: "hospitals.read", params: id }],
  ["post", "/hospitals", "Hospitals & Doctors", "Create hospital", { perm: "hospitals.write" }],
  ["put", "/hospitals/{id}", "Hospitals & Doctors", "Update hospital", { perm: "hospitals.write", params: id }],
  ["get", "/doctors", "Hospitals & Doctors", "List doctors", { perm: "hospitals.read", params: [...page, { name: "hospitalId", in: "query" }, { name: "search", in: "query" }] }],
  ["post", "/doctors", "Hospitals & Doctors", "Create doctor", { perm: "hospitals.write" }],
  ["put", "/doctors/{id}", "Hospitals & Doctors", "Update doctor", { perm: "hospitals.write", params: id }],

  ["get", "/arrivals", "Arrivals", "List patient arrivals", { perm: "arrivals.read", params: [...page, ...["status", "search", "from", "to", "coordinatorId", "hospitalId"].map((n) => ({ name: n, in: "query" as const }))] }],
  ["post", "/arrivals", "Arrivals", "Create arrival for a lead", { perm: "arrivals.write" }],
  ["put", "/arrivals/{id}", "Arrivals", "Update arrival (status changes advance the lead pipeline)", { perm: "arrivals.write", params: id }],

  ["get", "/reports/overview", "Reports", "Summary KPIs, follow-up performance, drop reasons, campaigns", { perm: "reports.read", params: range }],
  ["get", "/reports/channels", "Reports", "Leads by channel", { perm: "reports.read", params: range }],
  ["get", "/reports/countries", "Reports", "Leads by country", { perm: "reports.read", params: range }],
  ["get", "/reports/treatments", "Reports", "Leads by treatment", { perm: "reports.read", params: range }],
  ["get", "/reports/employees", "Reports", "Employee performance", { perm: "reports.read", params: range }],
  ["get", "/reports/campaigns", "Reports", "Campaign performance", { perm: "reports.read", params: range }],
  ["get", "/reports/monthly", "Reports", "Monthly growth for a year", { perm: "reports.read", params: [{ name: "year", in: "query" }, range[2]] }],

  ["get", "/users", "Admin", "List team members", { perm: "users.read" }],
  ["post", "/users", "Admin", "Create user", { perm: "users.manage" }],
  ["put", "/users/{id}", "Admin", "Update user / role / password / active", { perm: "users.manage", params: id }],
  ["get", "/roles", "Admin", "Roles and permissions", { perm: "users.read" }],
  ["get", "/lead-sources", "Catalogues", "Lead sources"], ["post", "/lead-sources", "Catalogues", "Create lead source", { perm: "settings.manage" }],
  ["get", "/treatments", "Catalogues", "Treatments"], ["post", "/treatments", "Catalogues", "Create treatment", { perm: "settings.manage" }],
  ["get", "/campaigns", "Catalogues", "Campaigns"], ["post", "/campaigns", "Catalogues", "Create campaign", { perm: "settings.manage" }],
  ["get", "/countries", "Catalogues", "Countries present in patient records"],
  ["get", "/channels", "Integrations", "Channel connection status (credential metadata for channel admins)"],
  ["put", "/channels/{channel}", "Integrations", "Save credentials (encrypted) and verify against the provider API", { perm: "channels.manage", params: [{ name: "channel", in: "path" }], body: obj({ credentials: "object" }) }],
  ["post", "/channels/{channel}/verify", "Integrations", "Re-verify credentials with the provider", { perm: "channels.manage", params: [{ name: "channel", in: "path" }] }],
  ["delete", "/channels/{channel}", "Integrations", "Remove stored credentials", { perm: "channels.manage", params: [{ name: "channel", in: "path" }] }],
  ["get", "/integration-logs", "Integrations", "Webhook / API call log", { perm: "channels.manage" }],
  ["delete", "/integration-logs", "Integrations", "Clear the log (optionally ?status=FAILED or ?channel=WHATSAPP)", { perm: "channels.manage" }],
  ["delete", "/integration-logs/{id}", "Integrations", "Delete one log entry", { perm: "channels.manage", params: id }],
  ["post", "/integrations/logs/{id}/retry", "Integrations", "Retry a failed inbound event", { perm: "channels.manage", params: id }],
  ["get", "/webhooks/meta", "Webhooks", "Meta verification handshake (hub.challenge)", { public: true }],
  ["post", "/webhooks/whatsapp", "Webhooks", "WhatsApp Cloud API events (X-Hub-Signature-256)", { public: true }],
  ["post", "/webhooks/instagram", "Webhooks", "Instagram messaging events (X-Hub-Signature-256)", { public: true }],
  ["post", "/webhooks/facebook", "Webhooks", "Messenger + Lead Ads events (X-Hub-Signature-256)", { public: true }],
  ["post", "/webhooks/gmail", "Webhooks", "Gmail Pub/Sub push (?token=)", { public: true }],
  ["post", "/webhooks/phone", "Webhooks", "Telephony call events (X-LWE-Signature HMAC)", { public: true }],
  ["get", "/notifications", "Me", "My notifications"], ["post", "/notifications/read", "Me", "Mark notifications read"],
  ["get", "/saved-filters", "Me", "My saved filters"], ["post", "/saved-filters", "Me", "Save a filter"], ["delete", "/saved-filters/{id}", "Me", "Delete saved filter", { params: id }],
  ["get", "/search", "Me", "Global search across leads and conversations", { params: [{ name: "q", in: "query" }] }],
  ["get", "/audit-logs", "Admin", "Audit trail", { perm: "audit.read" }],
  ["delete", "/audit-logs", "Admin", "Delete selected audit entries; deletion events are retained", { perm: "audit.delete" }],
];

const paths: Record<string, Record<string, unknown>> = {};
for (const [method, path, tag, summary, o = {}] of endpoints) {
  paths[path] ??= {};
  paths[path][method] = {
    tags: [tag],
    summary,
    description: o.perm ? `Requires permission: \`${o.perm}\`` : undefined,
    security: o.public ? [] : [{ bearerAuth: [] }],
    parameters: (o.params ?? []).map((p) => ({ name: p.name, in: p.in, required: p.in === "path", description: p.desc, schema: p.schema ?? { type: "string" } })),
    ...(o.body || o.multipart ? { requestBody: { content: { [o.multipart ? "multipart/form-data" : "application/json"]: { schema: o.body ?? { type: "object" } } } } } : {}),
    responses: {
      200: { description: "Success", content: { "application/json": { schema: { $ref: "#/components/schemas/Success" } } } },
      401: { description: "Not authenticated", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
      403: { description: "Missing permission" },
      422: { description: "Validation error" },
    },
  };
}

export const openApiSpec = {
  openapi: "3.1.0",
  info: {
    title: "LWE CRM API",
    version: "1.0.0",
    description: "Omnichannel Medical Tourism CRM. All responses use the envelope `{ success, data, meta? }` or `{ success: false, error: { code, message, details? } }`. Authenticate with `POST /api/auth/login` and send `Authorization: Bearer <accessToken>`.",
  },
  servers: [{ url: "/api" }],
  components: {
    securitySchemes: { bearerAuth: { type: "http", scheme: "bearer", bearerFormat: "JWT" } },
    schemas: {
      Success: { type: "object", properties: { success: { type: "boolean", const: true }, data: {}, meta: { type: "object" } } },
      Error: { type: "object", properties: { success: { type: "boolean", const: false }, error: { type: "object", properties: { code: { type: "string" }, message: { type: "string" }, details: {} } } } },
    },
  },
  security: [{ bearerAuth: [] }],
  paths,
};
