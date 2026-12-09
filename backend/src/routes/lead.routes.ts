import { Router } from "express";
import * as c from "../controllers/lead.controller.js";
import { requirePermission } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";
import { idParam } from "../validators/common.js";
import { assignSchema, createLeadSchema, importLeadsSchema, listLeadsSchema, noteSchema, statusSchema, updateLeadSchema } from "../validators/lead.validators.js";

const read = requirePermission("leads.read.all", "leads.read.own");
export const leadRoutes = Router();

leadRoutes.get("/", read, validate({ query: listLeadsSchema }), c.list);
leadRoutes.get("/summary", read, validate({ query: listLeadsSchema }), c.summary);
leadRoutes.get("/pipeline", read, validate({ query: listLeadsSchema }), c.pipeline);
leadRoutes.post("/", requirePermission("leads.create"), validate({ body: createLeadSchema }), c.create);
leadRoutes.post("/import", requirePermission("leads.create"), validate({ body: importLeadsSchema }), c.importRows);
leadRoutes.get("/:id", read, validate({ params: idParam }), c.getOne);
leadRoutes.put("/:id", requirePermission("leads.update"), validate({ params: idParam, body: updateLeadSchema }), c.update);
leadRoutes.patch("/:id/status", requirePermission("leads.update"), validate({ params: idParam, body: statusSchema }), c.changeStatus);
leadRoutes.post("/:id/assign", requirePermission("leads.assign"), validate({ params: idParam, body: assignSchema }), c.assign);
leadRoutes.delete("/:id", requirePermission("leads.delete"), validate({ params: idParam }), c.remove);
leadRoutes.get("/:id/activities", read, validate({ params: idParam }), c.activities);
leadRoutes.post("/:id/notes", requirePermission("leads.update", "inbox.reply"), validate({ params: idParam, body: noteSchema }), c.addNote);
