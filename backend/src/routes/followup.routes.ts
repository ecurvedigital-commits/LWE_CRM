import { Router } from "express";
import * as c from "../controllers/followup.controller.js";
import { requirePermission } from "../middleware/auth.js";
import { upload } from "../middleware/upload.js";
import { validate } from "../middleware/validate.js";
import { idParam } from "../validators/common.js";
import { completeFollowUpSchema, createFollowUpSchema, listFollowUpsSchema, updateFollowUpSchema } from "../validators/followup.validators.js";

export const followUpRoutes = Router();
followUpRoutes.use(requirePermission("followups.manage"));
followUpRoutes.get("/", validate({ query: listFollowUpsSchema }), c.list);
followUpRoutes.get("/counts", c.counts);
followUpRoutes.post("/", validate({ body: createFollowUpSchema }), c.create);
followUpRoutes.post("/files", upload.array("files", 5), c.uploadFiles);
followUpRoutes.put("/:id", validate({ params: idParam, body: updateFollowUpSchema }), c.update);
followUpRoutes.patch("/:id/complete", validate({ params: idParam, body: completeFollowUpSchema }), c.complete);
followUpRoutes.patch("/:id/cancel", validate({ params: idParam }), c.cancel);
followUpRoutes.post("/:id/send-now", validate({ params: idParam }), c.sendNow);
