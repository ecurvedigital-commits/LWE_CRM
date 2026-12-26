/**
 * Permission catalogue and default role matrix.
 * The backend enforces these on every route (see middleware/auth.ts).
 * "*.own" permissions restrict a user to records they own / are assigned to.
 */
export const PERMISSIONS = {
  "dashboard.read": "View dashboards",
  "leads.read.all": "View every lead",
  "leads.read.own": "View own leads only",
  "leads.create": "Create leads",
  "leads.update": "Edit leads and change status",
  "leads.assign": "Assign leads to employees",
  "leads.delete": "Delete leads",
  "leads.export": "Export lead data",
  "patients.read": "View patient records",
  "patients.write": "Create / edit patient records",
  "documents.read": "Download patient documents",
  "documents.write": "Upload / delete patient documents",
  "inbox.read": "View inbox conversations",
  "inbox.reply": "Reply to conversations and add notes",
  "inbox.assign": "Assign conversations",
  "followups.manage": "Create and update follow-ups",
  "arrivals.read": "View patient arrivals",
  "arrivals.write": "Manage patient arrivals",
  "hospitals.read": "View hospitals & doctors",
  "hospitals.write": "Manage hospitals & doctors",
  "reports.read": "View reports & analytics",
  "users.read": "View team members",
  "users.manage": "Create / edit users",
  "channels.manage": "Configure channel integrations",
  "settings.manage": "Manage catalogues (sources, treatments, campaigns)",
  "audit.read": "View audit logs",
  "audit.delete": "Delete selected audit log entries",
  "ai.read": "View AI analysis, drafts and activity",
  "ai.review": "Approve, edit or reject AI-drafted replies",
  "ai.manage": "Configure the AI assistant (pause, dry-run, rules, knowledge base)",
  "templates.manage": "Create and edit message templates, also through the CRM Assistant",
  "ai.chat": "Use the CRM Assistant chat (it acts only within the user's own permissions)",
  "automation.read": "View automations, their queue and logs",
  "automation.manage": "Configure automation rules and settings, run or cancel queued automations",
  "automation.approve": "Approve or reject automation suggestions (documents read by AI, patient merges, hospital requests)",
  "automation.broadcast": "Send patient advisories to upcoming and current visits",
  "accounts.read": "View payments, invoices and the partner ledger",
  "accounts.manage": "Record payments and refunds, issue invoices, manage the partner ledger",
} as const;

export type PermissionKey = keyof typeof PERMISSIONS;
const ALL = Object.keys(PERMISSIONS) as PermissionKey[];

export const ROLES: Record<string, { name: string; level: number; description: string; permissions: PermissionKey[] }> = {
  SUPER_ADMIN: { name: "Super Admin", level: 100, description: "Full system access", permissions: ALL.filter((p) => p !== "leads.read.own") },
  ADMIN: { name: "Admin", level: 90, description: "Administers users, channels and data", permissions: ALL.filter((p) => p !== "leads.read.own") },
  SALES_DIRECTOR: {
    name: "Sales Director", level: 80, description: "Oversees all sales and reporting",
    permissions: ["dashboard.read", "leads.read.all", "leads.create", "leads.update", "leads.assign", "leads.delete", "leads.export", "patients.read", "patients.write", "documents.read", "documents.write", "inbox.read", "inbox.reply", "inbox.assign", "followups.manage", "arrivals.read", "arrivals.write", "hospitals.read", "reports.read", "users.read", "settings.manage", "audit.read", "ai.read", "ai.review", "ai.chat", "templates.manage", "automation.read", "automation.manage", "automation.approve", "automation.broadcast", "accounts.read", "accounts.manage"],
  },
  SALES_MANAGER: {
    name: "Sales Manager", level: 60, description: "Manages the sales team and lead distribution",
    permissions: ["dashboard.read", "leads.read.all", "leads.create", "leads.update", "leads.assign", "leads.export", "patients.read", "patients.write", "documents.read", "documents.write", "inbox.read", "inbox.reply", "inbox.assign", "followups.manage", "arrivals.read", "hospitals.read", "reports.read", "users.read", "ai.read", "ai.review", "ai.chat", "templates.manage", "automation.read", "automation.approve", "accounts.read"],
  },
  SALES_EXECUTIVE: {
    name: "Sales Executive", level: 40, description: "Works on leads assigned to them",
    permissions: ["dashboard.read", "leads.read.own", "leads.create", "leads.update", "patients.read", "patients.write", "documents.read", "documents.write", "inbox.read", "inbox.reply", "followups.manage", "arrivals.read", "hospitals.read", "users.read", "ai.read", "ai.review", "ai.chat", "templates.manage"],
  },
  PATIENT_COORDINATOR: {
    name: "Patient Coordinator", level: 40, description: "Handles arrivals, hospitals and in-country care",
    permissions: ["dashboard.read", "leads.read.all", "leads.update", "patients.read", "patients.write", "documents.read", "documents.write", "inbox.read", "inbox.reply", "followups.manage", "arrivals.read", "arrivals.write", "hospitals.read", "hospitals.write", "users.read", "ai.read", "ai.chat", "templates.manage", "automation.read", "automation.approve", "automation.broadcast"],
  },
};
