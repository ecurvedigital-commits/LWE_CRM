import { Router } from "express";
import * as c from "../controllers/admin.controller.js";
import { requirePermission } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";
import { idParam } from "../validators/common.js";

export const adminRoutes = Router();
// Team
adminRoutes.get("/users", requirePermission("users.read", "users.manage", "leads.assign"), c.listUsers);
adminRoutes.post("/users", requirePermission("users.manage"), validate({ body: c.createUserSchema }), c.createUser);
adminRoutes.put("/users/:id", requirePermission("users.manage"), validate({ params: idParam, body: c.updateUserSchema }), c.updateUser);
adminRoutes.get("/roles", requirePermission("users.manage", "users.read"), c.listRoles);
// Catalogues – readable by any signed-in user (needed for forms & filters)
adminRoutes.get("/lead-sources", c.catalog.sources);
adminRoutes.post("/lead-sources", requirePermission("settings.manage"), validate({ body: c.sourceSchema }), c.catalog.createSource);
adminRoutes.put("/lead-sources/:id", requirePermission("settings.manage"), validate({ params: idParam, body: c.sourceSchema.partial() }), c.catalog.updateSource);
adminRoutes.get("/treatments", c.catalog.treatments);
adminRoutes.post("/treatments", requirePermission("settings.manage"), validate({ body: c.treatmentSchema }), c.catalog.createTreatment);
adminRoutes.put("/treatments/:id", requirePermission("settings.manage"), validate({ params: idParam, body: c.treatmentSchema.partial() }), c.catalog.updateTreatment);
adminRoutes.get("/campaigns", c.catalog.campaigns);
adminRoutes.post("/campaigns", requirePermission("settings.manage"), validate({ body: c.campaignSchema }), c.catalog.createCampaign);
adminRoutes.put("/campaigns/:id", requirePermission("settings.manage"), validate({ params: idParam, body: c.campaignSchema.partial() }), c.catalog.updateCampaign);
adminRoutes.get("/countries", c.catalog.countries);
// Channels & integrations
adminRoutes.get("/channels", c.listChannels);
adminRoutes.put("/channels/:channel", requirePermission("channels.manage"), c.saveChannel);
adminRoutes.post("/channels/:channel/verify", requirePermission("channels.manage"), c.verifyChannel);
adminRoutes.post("/channels/gmail/create-leads", requirePermission("channels.manage"), c.createGmailLeads);
adminRoutes.post("/channels/facebook/import-leads", requirePermission("channels.manage"), c.importFacebookLeads);
adminRoutes.post("/channels/:channel/import-history", requirePermission("channels.manage"), c.importChannelHistory);
adminRoutes.get("/channels/:channel/import-history", requirePermission("channels.manage"), c.latestChannelImports);
adminRoutes.get("/channels/:channel/import-history/:logId", requirePermission("channels.manage"), c.channelHistoryImportStatus);
adminRoutes.delete("/channels/:channel", requirePermission("channels.manage"), c.disconnectChannel);
adminRoutes.get("/integration-logs", requirePermission("channels.manage"), c.integrationLogs);
adminRoutes.delete("/integration-logs", requirePermission("channels.manage"), c.clearIntegrationLogs);
adminRoutes.delete("/integration-logs/:id", requirePermission("channels.manage"), c.deleteIntegrationLog);
// Personal
adminRoutes.get("/notifications", c.notifications);
adminRoutes.post("/notifications/read", c.markNotificationsRead);
adminRoutes.get("/saved-filters", c.listSavedFilters);
adminRoutes.post("/saved-filters", validate({ body: c.savedFilterSchema }), c.saveFilter);
adminRoutes.delete("/saved-filters/:id", c.deleteSavedFilter);
adminRoutes.get("/search", c.globalSearch);
adminRoutes.get("/audit-logs", requirePermission("audit.read"), c.auditLogs);
adminRoutes.delete("/audit-logs", requirePermission("audit.delete"), validate({ body: c.auditLogDeleteSchema }), c.deleteAuditLogs);
