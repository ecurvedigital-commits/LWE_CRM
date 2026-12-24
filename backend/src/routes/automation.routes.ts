import { Router } from "express";
import * as c from "../controllers/automation.controller.js";
import { requirePermission } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";
import { ruleInputSchema, rulePatchSchema } from "../services/automation/rules.js";
import { idParam } from "../validators/common.js";

export const automationRoutes = Router();
const read = requirePermission("automation.read");
const manage = requirePermission("automation.manage");

automationRoutes.get("/overview", read, c.overview);
automationRoutes.get("/meta", read, c.meta);
automationRoutes.get("/settings", read, c.getSettings);
automationRoutes.patch("/settings", manage, validate({ body: c.settingsPatchSchema }), c.patchSettings);

automationRoutes.get("/rules", read, c.listRules);
automationRoutes.post("/rules", manage, validate({ body: ruleInputSchema }), c.createRuleHandler);
automationRoutes.patch("/rules/:id", manage, validate({ params: idParam, body: rulePatchSchema }), c.updateRuleHandler);
automationRoutes.delete("/rules/:id", manage, validate({ params: idParam }), c.deleteRuleHandler);
automationRoutes.post("/rules/:id/test", read, validate({ params: idParam, body: c.testRuleSchema }), c.testRule);

automationRoutes.get("/runs", read, validate({ query: c.listRunsSchema }), c.listRuns);
automationRoutes.post("/runs/:id/retry", manage, validate({ params: idParam }), c.retryRun);

automationRoutes.get("/queue", read, validate({ query: c.listQueueSchema }), c.listQueue);
automationRoutes.post("/queue/:id/cancel", manage, validate({ params: idParam }), c.cancelQueued);
automationRoutes.post("/queue/:id/run-now", manage, validate({ params: idParam }), c.runNow);

automationRoutes.get("/approvals", read, validate({ query: c.listApprovalsSchema }), c.listApprovals);
automationRoutes.post("/approvals/:id/approve", requirePermission("automation.approve"), validate({ params: idParam, body: c.decideSchema }), c.approveHandler);
automationRoutes.post("/approvals/:id/reject", requirePermission("automation.approve"), validate({ params: idParam, body: c.decideSchema }), c.rejectHandler);
