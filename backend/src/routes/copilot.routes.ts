import { Router } from "express";
import rateLimit from "express-rate-limit";
import * as c from "../controllers/copilot.controller.js";
import { requirePermission } from "../middleware/auth.js";
import { upload } from "../middleware/upload.js";
import { validate } from "../middleware/validate.js";
import { idParam } from "../validators/common.js";

/** Each message can make several Claude calls, so a user is limited to a steady chat pace. */
const chatLimiter = rateLimit({
  windowMs: 5 * 60_000,
  limit: 40,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  keyGenerator: (req) => req.user?.id ?? "anonymous",
  message: { success: false, error: { code: "RATE_LIMITED", message: "Too many assistant messages. Wait a few minutes." } },
});

export const copilotRoutes = Router();
copilotRoutes.use(requirePermission("ai.chat"));
copilotRoutes.get("/chats", validate({ query: c.listSchema }), c.list);
copilotRoutes.delete("/chats", c.clear);
copilotRoutes.post("/chat", chatLimiter, validate({ body: c.sendSchema }), c.send);
copilotRoutes.get("/chats/:id", validate({ params: idParam }), c.getOne);
copilotRoutes.post("/chats/:id/confirm", chatLimiter, validate({ params: idParam, body: c.resolveSchema }), c.resolve);
copilotRoutes.delete("/chats/:id", validate({ params: idParam }), c.remove);
copilotRoutes.post("/files", chatLimiter, upload.array("files", 5), c.upload);
copilotRoutes.get("/files/:id", validate({ params: idParam }), c.file);
copilotRoutes.post("/files/:id/render", validate({ params: idParam }), upload.single("file"), c.renderDesign);
