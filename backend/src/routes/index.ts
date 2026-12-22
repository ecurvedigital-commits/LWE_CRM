import { Router } from "express";
import { authenticate } from "../middleware/auth.js";
import { prisma } from "../config/prisma.js";
import { requirePermission } from "../middleware/auth.js";
import { retryEvent } from "../controllers/webhook.controller.js";
import * as gmailOAuth from "../controllers/gmail-oauth.controller.js";
import * as channelMedia from "../controllers/channel-media.controller.js";
import * as waSignup from "../controllers/whatsapp-signup.controller.js";
import { publicLinkLimiter } from "../middleware/rateLimit.js";
import { validate } from "../middleware/validate.js";
import { adminRoutes } from "./admin.routes.js";
import { aiRoutes } from "./ai.routes.js";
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
apiRouter.post("/integrations/logs/:id/retry", requirePermission("channels.manage"), retryEvent);
apiRouter.get("/channels/gmail/oauth/start", requirePermission("channels.manage"), gmailOAuth.start);
apiRouter.get("/channels/whatsapp/embedded-signup/config", requirePermission("channels.manage"), waSignup.config);
apiRouter.post("/channels/whatsapp/embedded-signup/complete", requirePermission("channels.manage"), validate({ body: waSignup.completeSchema }), waSignup.complete);
apiRouter.post("/channels/whatsapp/signup-links", requirePermission("channels.manage"), waSignup.createLink);
apiRouter.get("/channels/gmail/messages/:messageId/attachments/:attachmentId", requirePermission("inbox.read"), channelMedia.gmailAttachment);
apiRouter.get("/channels/whatsapp/messages/:messageId/media/:mediaId", requirePermission("inbox.read"), channelMedia.whatsAppAttachment);
apiRouter.use("/", journeyRoutes);
apiRouter.use("/", adminRoutes);
