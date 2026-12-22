import { Router } from "express";
import * as c from "../controllers/patient.controller.js";
import { consentSchema, updateConsent } from "../controllers/ai.controller.js";
import { requirePermission } from "../middleware/auth.js";
import { upload } from "../middleware/upload.js";
import { validate } from "../middleware/validate.js";
import { idParam } from "../validators/common.js";
import { patientInput } from "../validators/lead.validators.js";

export const patientRoutes = Router();
patientRoutes.get("/", requirePermission("patients.read"), validate({ query: c.listPatientsSchema }), c.list);
patientRoutes.get("/check-duplicate", requirePermission("patients.read", "leads.create"), validate({ query: c.duplicateQuery }), c.checkDuplicate);
patientRoutes.post("/", requirePermission("patients.write"), validate({ body: patientInput }), c.create);
patientRoutes.get("/:id", requirePermission("patients.read"), validate({ params: idParam }), c.getOne);
patientRoutes.put("/:id", requirePermission("patients.write"), validate({ params: idParam, body: patientInput.partial() }), c.update);
patientRoutes.patch("/:id/consent", requirePermission("patients.write"), validate({ params: idParam, body: consentSchema }), updateConsent);
patientRoutes.get("/:id/documents", requirePermission("documents.read"), validate({ params: idParam }), c.listDocuments);
patientRoutes.post("/:id/documents", requirePermission("documents.write"), upload.array("files", 5), validate({ params: idParam, body: c.uploadDocSchema }), c.uploadDocuments);

export const documentRoutes = Router();
documentRoutes.get("/:id/download", requirePermission("documents.read"), validate({ params: idParam }), c.downloadDocument);
documentRoutes.delete("/:id", requirePermission("documents.write"), validate({ params: idParam }), c.deleteDocument);
