import { Router } from "express";
import * as d from "../controllers/dashboard.controller.js";
import * as r from "../controllers/report.controller.js";
import { requirePermission } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";

export const dashboardRoutes = Router();
dashboardRoutes.use(requirePermission("dashboard.read"));
dashboardRoutes.get("/overview", validate({ query: d.monthQuery }), d.overview);
dashboardRoutes.get("/monthly-leads", validate({ query: d.monthQuery }), d.monthlyLeads);
dashboardRoutes.get("/channel-attribution", validate({ query: d.monthQuery }), d.channelAttribution);
dashboardRoutes.get("/pipeline-revenue", validate({ query: d.monthQuery }), d.pipelineRevenue);

export const reportRoutes = Router();
reportRoutes.use(requirePermission("reports.read"));
reportRoutes.get("/overview", validate({ query: r.rangeQuery }), r.overview);
reportRoutes.get("/channels", validate({ query: r.rangeQuery }), r.channels);
reportRoutes.get("/countries", validate({ query: r.rangeQuery }), r.countries);
reportRoutes.get("/treatments", validate({ query: r.rangeQuery }), r.treatments);
reportRoutes.get("/employees", validate({ query: r.rangeQuery }), r.employees);
reportRoutes.get("/campaigns", validate({ query: r.rangeQuery }), r.campaigns);
reportRoutes.get("/monthly", validate({ query: r.rangeQuery }), r.monthly);
