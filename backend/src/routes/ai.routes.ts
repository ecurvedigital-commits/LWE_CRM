import { Router } from "express";
import * as c from "../controllers/ai.controller.js";
import { requirePermission } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";
import { idParam } from "../validators/common.js";

export const aiRoutes = Router();
aiRoutes.get("/status", requirePermission("ai.manage"), c.status);
aiRoutes.get("/settings", requirePermission("ai.read"), c.getSettings);
aiRoutes.patch("/settings", requirePermission("ai.manage"), validate({ body: c.updateSettingsSchema }), c.updateSettings);
aiRoutes.post("/settings/apply-lead-mode", requirePermission("ai.manage"), validate({ body: c.applyLeadModeSchema }), c.applyLeadMode);
aiRoutes.get("/jobs", requirePermission("ai.manage"), validate({ query: c.listJobsSchema }), c.listJobs);
aiRoutes.post("/jobs/:id/resolve", requirePermission("ai.manage"), validate({ params: idParam, body: c.resolveJobSchema }), c.resolve);

// Claude API key: entered in Settings › AI Assistant, stored encrypted on the server, never returned.
aiRoutes.put("/api-key", requirePermission("ai.manage"), validate({ body: c.apiKeySchema }), c.saveKey);
aiRoutes.delete("/api-key", requirePermission("ai.manage"), c.removeKey);

aiRoutes.get("/dashboard", requirePermission("ai.read"), validate({ query: c.dashboardSchema }), c.dashboard);

aiRoutes.get("/drafts", requirePermission("ai.read"), validate({ query: c.listDraftsSchema }), c.listDrafts);
aiRoutes.post("/drafts/:id/approve", requirePermission("ai.review"), validate({ params: idParam, body: c.approveDraftSchema }), c.approveDraft);
aiRoutes.post("/drafts/:id/reject", requirePermission("ai.review"), validate({ params: idParam, body: c.rejectDraftSchema }), c.rejectDraft);

aiRoutes.get("/leads/:id", requirePermission("ai.read"), validate({ params: idParam }), c.leadAi);
aiRoutes.patch("/leads/:id", requirePermission("ai.review"), validate({ params: idParam, body: c.leadAiSchema }), c.updateLeadAi);
aiRoutes.post("/leads/:id/draft", requirePermission("ai.review"), validate({ params: idParam, body: c.manualDraftSchema }), c.requestDraft);

aiRoutes.get("/knowledge", requirePermission("ai.read"), c.listKnowledge);
aiRoutes.post("/knowledge", requirePermission("ai.manage"), validate({ body: c.knowledgeSchema }), c.createKnowledge);
aiRoutes.patch("/knowledge/:id", requirePermission("ai.manage"), validate({ params: idParam, body: c.knowledgeUpdateSchema }), c.updateKnowledge);
aiRoutes.post("/knowledge/:id/approve", requirePermission("ai.manage"), validate({ params: idParam, body: c.approveKnowledgeSchema }), c.approveKnowledge);

aiRoutes.get("/templates", requirePermission("ai.read"), c.listTemplatesHandler);
aiRoutes.post("/templates", requirePermission("ai.manage"), validate({ body: c.templateSchema }), c.createTemplateHandler);
aiRoutes.post("/templates/generate", requirePermission("ai.manage"), validate({ body: c.generateTemplateSchema }), c.generateTemplateHandler);
aiRoutes.patch("/templates/:id", requirePermission("ai.manage"), validate({ params: idParam, body: c.templateUpdateSchema }), c.updateTemplateHandler);

aiRoutes.get("/rules", requirePermission("ai.read"), c.getRules);
aiRoutes.put("/rules", requirePermission("ai.manage"), validate({ body: c.rulesSchema }), c.putRules);

aiRoutes.get("/tasks", requirePermission("ai.read"), validate({ query: c.listTasksSchema }), c.listTasks);
aiRoutes.patch("/tasks/:id", requirePermission("ai.review"), validate({ params: idParam, body: c.updateTaskSchema }), c.updateTask);

aiRoutes.get("/onboarded", requirePermission("ai.read"), c.onboarded);
aiRoutes.post("/onboarded/:id/plan", requirePermission("ai.review"), validate({ params: idParam }), c.onboardingPlan);
