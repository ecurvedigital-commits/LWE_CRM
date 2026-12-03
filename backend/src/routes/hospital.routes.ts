import { Router } from "express";
import * as h from "../controllers/hospital.controller.js";
import * as a from "../controllers/arrival.controller.js";
import { requirePermission } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";
import { idParam } from "../validators/common.js";

export const hospitalRoutes = Router();
hospitalRoutes.get("/", requirePermission("hospitals.read"), validate({ query: h.listSchema }), h.listHospitals);
hospitalRoutes.get("/:id", requirePermission("hospitals.read"), validate({ params: idParam }), h.getHospital);
hospitalRoutes.post("/", requirePermission("hospitals.write"), validate({ body: h.hospitalSchema }), h.createHospital);
hospitalRoutes.put("/:id", requirePermission("hospitals.write"), validate({ params: idParam, body: h.hospitalSchema.partial() }), h.updateHospital);

export const doctorRoutes = Router();
doctorRoutes.get("/", requirePermission("hospitals.read"), validate({ query: h.listSchema }), h.listDoctors);
doctorRoutes.post("/", requirePermission("hospitals.write"), validate({ body: h.doctorSchema }), h.createDoctor);
doctorRoutes.put("/:id", requirePermission("hospitals.write"), validate({ params: idParam, body: h.doctorSchema.partial() }), h.updateDoctor);

export const arrivalRoutes = Router();
arrivalRoutes.get("/", requirePermission("arrivals.read"), validate({ query: a.listArrivalsSchema }), a.list);
arrivalRoutes.post("/", requirePermission("arrivals.write"), validate({ body: a.createArrivalSchema }), a.create);
arrivalRoutes.put("/:id", requirePermission("arrivals.write"), validate({ params: idParam, body: a.updateArrivalSchema }), a.update);

export const journeyRoutes = Router();
journeyRoutes.post("/leads/:id/treatment-plans", requirePermission("leads.update"), validate({ params: idParam, body: a.treatmentPlanSchema }), a.createTreatmentPlan);
journeyRoutes.patch("/treatment-plans/:id", requirePermission("leads.update"), validate({ params: idParam, body: a.treatmentPlanSchema }), a.updateTreatmentPlan);
journeyRoutes.post("/leads/:id/visa-letters", requirePermission("leads.update"), validate({ params: idParam, body: a.visaLetterSchema }), a.createVisaLetter);
journeyRoutes.patch("/visa-letters/:id", requirePermission("leads.update"), validate({ params: idParam, body: a.visaLetterSchema }), a.updateVisaLetter);
