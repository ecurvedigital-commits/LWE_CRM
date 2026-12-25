import { Router } from "express";
import * as c from "../controllers/webhook.controller.js";
import { webhookLimiter } from "../middleware/rateLimit.js";

/** Public endpoints called by providers. Authenticity is proven by signatures / verify tokens, not JWTs. */
export const webhookRoutes = Router();
webhookRoutes.use(webhookLimiter);
for (const p of ["/meta", "/whatsapp", "/instagram", "/facebook"]) webhookRoutes.get(p, c.metaVerify);
webhookRoutes.post("/whatsapp", c.whatsapp);
webhookRoutes.post("/instagram", c.messaging("INSTAGRAM"));
webhookRoutes.post("/facebook", c.messaging("FACEBOOK"));
webhookRoutes.post("/gmail", c.gmail);
webhookRoutes.post("/website", c.website);
webhookRoutes.post("/google-ads", c.googleAds);
webhookRoutes.post("/phone", c.phone);
webhookRoutes.post("/phone/twilio/voice", c.twilioVoice);
webhookRoutes.post("/phone/twilio/ivr", c.twilioIvr);
webhookRoutes.post("/phone/twilio/status", c.twilioStatus);
webhookRoutes.post("/phone/twilio/recording", c.twilioRecording);
