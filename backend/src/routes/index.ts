import { Router } from "express";
import { z } from "zod";
import { authenticate } from "../middleware/auth.js";
import { prisma } from "../config/prisma.js";
import { requirePermission } from "../middleware/auth.js";
import { retryEvent } from "../controllers/webhook.controller.js";
import * as gmailOAuth from "../controllers/gmail-oauth.controller.js";
import * as channelMedia from "../controllers/channel-media.controller.js";
import * as waSignup from "../controllers/whatsapp-signup.controller.js";
import { publicLinkLimiter } from "../middleware/rateLimit.js";
import { validate } from "../middleware/validate.js";
import { idParam } from "../validators/common.js";
import { adminRoutes } from "./admin.routes.js";
import { aiRoutes } from "./ai.routes.js";
import { automationRoutes } from "./automation.routes.js";
import * as automation from "../controllers/automation.controller.js";
import * as accounts from "../controllers/accounts.controller.js";
import * as care from "../controllers/care.controller.js";
import * as publicPages from "../controllers/public.controller.js";
import { copilotRoutes } from "./copilot.routes.js";
import { authRoutes } from "./auth.routes.js";
import { conversationRoutes } from "./conversation.routes.js";
import { dashboardRoutes, reportRoutes } from "./dashboard.routes.js";
import { followUpRoutes } from "./followup.routes.js";
import { arrivalRoutes, doctorRoutes, hospitalRoutes, journeyRoutes } from "./hospital.routes.js";
import { leadRoutes } from "./lead.routes.js";
import { documentRoutes, patientRoutes } from "./patient.routes.js";
import { webhookRoutes } from "./webhook.routes.js";

export const apiRouter = Router();

apiRouter.get("/health", async (_req, res) => {
  let db = "ok";
  try { await prisma.$queryRaw`SELECT 1`; } catch { db = "unreachable"; }
  res.status(db === "ok" ? 200 : 503).json({ status: db === "ok" ? "ok" : "degraded", db, uptime: Math.round(process.uptime()), time: new Date().toISOString() });
});

apiRouter.use("/auth", authRoutes);
apiRouter.use("/webhooks", webhookRoutes);
apiRouter.get("/channels/gmail/oauth/callback", gmailOAuth.callback);
// One-time client link for WhatsApp onboarding (no CRM login; the link token is sent in the body, never in the URL).
apiRouter.post("/public/whatsapp-signup/check", publicLinkLimiter, validate({ body: waSignup.linkCheckSchema }), waSignup.checkLink);
apiRouter.post("/public/whatsapp-signup/complete", publicLinkLimiter, validate({ body: waSignup.linkCompleteSchema }), waSignup.completeLink);
// Patient's read-only treatment plan link (token in the path, stored only as a hash).
apiRouter.get("/public/plans/:token", publicLinkLimiter, validate({ params: publicPages.tokenParam }), publicPages.viewPlan);
// Patient feedback after the visit (token in the path, stored only as a hash; one answer per link).
apiRouter.get("/public/files/:token", publicLinkLimiter, validate({ params: publicPages.fileTokenParam }), publicPages.attachmentFile);
apiRouter.get("/public/feedback/:token", publicLinkLimiter, validate({ params: publicPages.tokenParam }), publicPages.viewFeedback);
apiRouter.post("/public/feedback/:token", publicLinkLimiter, validate({ params: publicPages.tokenParam, body: publicPages.feedbackSchema }), publicPages.postFeedback);

// Everything below requires a valid access token.
apiRouter.use(authenticate);
apiRouter.use("/dashboard", dashboardRoutes);
apiRouter.use("/reports", reportRoutes);
apiRouter.use("/leads", leadRoutes);
apiRouter.use("/conversations", conversationRoutes);
apiRouter.use("/followups", followUpRoutes);
apiRouter.use("/patients", patientRoutes);
apiRouter.use("/documents", documentRoutes);
apiRouter.use("/hospitals", hospitalRoutes);
apiRouter.use("/doctors", doctorRoutes);
apiRouter.use("/arrivals", arrivalRoutes);
apiRouter.use("/ai", aiRoutes);
apiRouter.use("/copilot", copilotRoutes);
apiRouter.use("/automations", automationRoutes);
apiRouter.get("/leads/:id/automations", requirePermission("leads.read.all", "leads.read.own"), validate({ params: idParam }), automation.leadAutomations);
apiRouter.patch("/leads/:id/sensitive-case", requirePermission("leads.update"), validate({ params: idParam, body: automation.sensitiveSchema }), automation.setSensitiveCase);
apiRouter.post("/leads/:id/ai-analyze", requirePermission("ai.review"), validate({ params: idParam }), automation.aiAnalyzeLead);
apiRouter.post("/leads/:id/treatment-plans/ai-draft", requirePermission("leads.update"), requirePermission("ai.review"), validate({ params: idParam, body: automation.planDraftSchema }), automation.aiPlanDraft);
apiRouter.post("/conversations/:id/ai-suggestions", requirePermission("inbox.reply"), requirePermission("ai.review"), validate({ params: idParam, body: automation.suggestionsSchema }), automation.aiSuggestions);
apiRouter.post("/treatment-plans/:id/public-link", requirePermission("leads.update"), validate({ params: idParam }), automation.planPublicLink);
// Visits & care: hospital requests and patient advisories.
apiRouter.get("/leads/:id/hospital-requests", requirePermission("leads.read.all", "leads.read.own"), validate({ params: idParam }), care.listHospitalRequests);
apiRouter.post("/leads/:id/hospital-requests", requirePermission("leads.update"), validate({ params: idParam, body: care.hospitalRequestSchema }), care.postHospitalRequest);
apiRouter.patch("/hospital-requests/:id", requirePermission("leads.update"), validate({ params: idParam, body: care.hospitalRequestPatchSchema }), care.patchHospitalRequest);
apiRouter.post("/hospital-requests/:id/send", requirePermission("leads.update"), validate({ params: idParam }), care.sendHospitalRequestHandler);
apiRouter.post("/hospital-requests/:id/cancel", requirePermission("leads.update"), validate({ params: idParam }), care.cancelHospitalRequest);
apiRouter.post("/automations/digest/send-now", requirePermission("automation.manage"), validate({ body: automation.digestSchema }), automation.digestSendNow);
apiRouter.post("/automations/monthly-report/send-now", requirePermission("automation.manage"), validate({ body: automation.monthlyReportSchema }), automation.monthlyReportSendNow);
apiRouter.post("/automations/lead-alert/test", requirePermission("automation.manage"), automation.leadAlertTest);
apiRouter.post("/documents/:id/ai-parse", requirePermission("documents.read"), requirePermission("ai.review"), validate({ params: idParam }), automation.aiParseDocument);
apiRouter.post("/conversations/:id/messages/:messageId/ai-parse", requirePermission("inbox.reply"), requirePermission("ai.review"), validate({ params: z.object({ id: z.string().min(1), messageId: z.string().min(1) }), body: automation.messageParseSchema }), automation.aiParseMessage);
apiRouter.get("/leads/:id/feedback", requirePermission("leads.read.all", "leads.read.own"), validate({ params: idParam }), automation.leadFeedback);
apiRouter.post("/automations/broadcast", requirePermission("automation.broadcast"), validate({ body: care.broadcastSchema }), care.broadcast);
// Accounts.
const accountsRead = requirePermission("accounts.read");
const accountsManage = requirePermission("accounts.manage");
apiRouter.get("/accounts/overview", accountsRead, accounts.overview);
apiRouter.get("/leads/:id/payment-dues", accountsRead, validate({ params: idParam }), accounts.getDues);
apiRouter.post("/leads/:id/payment-dues", accountsManage, validate({ params: idParam, body: accounts.dueSchema }), accounts.postDue);
apiRouter.patch("/payment-dues/:id", accountsManage, validate({ params: idParam, body: accounts.duePatchSchema }), accounts.patchDue);
apiRouter.get("/leads/:id/payments", accountsRead, validate({ params: idParam }), accounts.getPayments);
apiRouter.post("/leads/:id/payments", accountsManage, validate({ params: idParam, body: accounts.paymentSchema }), accounts.postPayment);
apiRouter.patch("/payments/:id", accountsManage, validate({ params: idParam, body: accounts.paymentPatchSchema }), accounts.patchPayment);
apiRouter.get("/payments/:id/receipt", accountsRead, validate({ params: idParam }), accounts.receipt);
apiRouter.get("/leads/:id/invoices", accountsRead, validate({ params: idParam }), accounts.getInvoices);
apiRouter.post("/leads/:id/invoices", accountsManage, validate({ params: idParam, body: accounts.invoiceSchema }), accounts.postInvoice);
apiRouter.post("/invoices/:id/issue", accountsManage, validate({ params: idParam }), accounts.issue);
apiRouter.get("/invoices/:id/pdf", accountsRead, validate({ params: idParam }), accounts.invoiceFile);
apiRouter.get("/partner-ledger", accountsRead, validate({ query: accounts.partnerListSchema }), accounts.getPartnerLedger);
apiRouter.post("/partner-ledger", accountsManage, validate({ body: accounts.partnerSchema }), accounts.postPartnerEntry);
apiRouter.patch("/partner-ledger/:id", accountsManage, validate({ params: idParam, body: accounts.partnerPatchSchema }), accounts.patchPartnerEntry);
apiRouter.post("/integrations/logs/:id/retry", requirePermission("channels.manage"), retryEvent);
apiRouter.get("/channels/gmail/oauth/start", requirePermission("channels.manage"), gmailOAuth.start);
apiRouter.get("/channels/whatsapp/embedded-signup/config", requirePermission("channels.manage"), waSignup.config);
apiRouter.post("/channels/whatsapp/embedded-signup/complete", requirePermission("channels.manage"), validate({ body: waSignup.adminCompleteSchema }), waSignup.complete);
apiRouter.post("/channels/whatsapp/signup-links", requirePermission("channels.manage"), validate({ body: waSignup.createLinkSchema }), waSignup.createLink);
apiRouter.get("/channels/gmail/messages/:messageId/attachments/:attachmentId", requirePermission("inbox.read"), channelMedia.gmailAttachment);
apiRouter.get("/channels/whatsapp/messages/:messageId/media/:mediaId", requirePermission("inbox.read"), channelMedia.whatsAppAttachment);
apiRouter.use("/", journeyRoutes);
apiRouter.use("/", adminRoutes);
