import { z } from "zod";
import { boolQuery, channelEnum, csvList, leadStatusEnum, nullableDate, nullableString, optionalString } from "./common.js";

export const patientInput = z.object({
  fullName: z.string().trim().min(2, "Patient name is required").max(120),
  email: z.preprocess((v) => (v === "" ? null : v), z.string().trim().email("Invalid email").nullable().optional()),
  phone: nullableString,
  whatsappNumber: nullableString,
  instagramHandle: nullableString,
  country: nullableString,
  city: nullableString,
  gender: z.preprocess((v) => (v === "" ? null : v), z.enum(["MALE", "FEMALE", "OTHER", "UNDISCLOSED"]).nullable().optional()),
  dateOfBirth: nullableDate,
  passportNumber: nullableString,
  preferredLanguage: nullableString,
  notes: nullableString,
});

export const createLeadSchema = z.object({
  patientId: optionalString,
  patient: patientInput.optional(),
  channel: channelEnum.optional(),
  sourceId: optionalString,
  campaignId: nullableString,
  treatmentId: nullableString,
  hospitalId: nullableString,
  ownerId: nullableString,
  status: leadStatusEnum.optional(),
  priority: z.enum(["LOW", "MEDIUM", "HIGH", "URGENT"]).optional(),
  estimatedValueInr: z.preprocess((v) => (v === "" ? null : v), z.coerce.number().min(0).nullable().optional()),
  enquiry: nullableString,
  notes: nullableString,
  nextFollowUpAt: nullableDate,
  allowDuplicate: z.boolean().optional(),
}).refine((d) => d.patientId || d.patient, { message: "Select an existing patient or enter patient details", path: ["patient"] })
  .refine((d) => d.channel || d.sourceId, { message: "Lead source is required", path: ["sourceId"] });

export const updateLeadSchema = z.object({
  patient: patientInput.partial().optional(),
  channel: channelEnum.optional(),
  sourceId: nullableString,
  campaignId: nullableString,
  treatmentId: nullableString,
  hospitalId: nullableString,
  priority: z.enum(["LOW", "MEDIUM", "HIGH", "URGENT"]).optional(),
  estimatedValueInr: z.preprocess((v) => (v === "" ? null : v), z.coerce.number().min(0).nullable().optional()),
  enquiry: nullableString,
  notes: nullableString,
  lostReason: nullableString,
  isStarred: z.boolean().optional(),
});

export const statusSchema = z.object({
  status: leadStatusEnum,
  note: optionalString,
  lostReason: optionalString,
});

export const assignSchema = z.object({ ownerId: z.string().nullable() });
export const noteSchema = z.object({ note: z.string().trim().min(1, "Note cannot be empty").max(5000) });

export const listLeadsSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(10),
  search: optionalString,
  status: csvList(leadStatusEnum),
  channel: csvList(channelEnum),
  sourceId: optionalString,
  ownerId: optionalString, // user id or "unassigned"
  treatmentId: optionalString,
  hospitalId: optionalString,
  category: optionalString,
  campaignId: optionalString,
  country: optionalString,
  from: optionalString,
  to: optionalString,
  starred: boolQuery,
  followUp: z.enum(["overdue", "today", "upcoming", "none"]).optional(),
  sortBy: z.enum(["createdAt", "nextFollowUpAt", "lastActivityAt", "patientName", "status", "estimatedValueInr", "country"]).default("createdAt"),
  sortDir: z.enum(["asc", "desc"]).default("desc"),
  format: z.enum(["csv", "xlsx"]).optional(),
});
export type ListLeadsQuery = z.infer<typeof listLeadsSchema>;

/** CSV import (Meta Leads Center export or any spreadsheet). The browser parses the file and sends rows in chunks. */
export const importLeadsSchema = z.object({
  rows: z.array(z.object({
    externalId: z.string().trim().max(200).optional(),
    fullName: z.string().trim().max(200).optional(),
    email: z.string().trim().max(200).optional(),
    phone: z.string().trim().max(50).optional(),
    country: z.string().trim().max(100).optional(),
    channel: channelEnum.optional(),
    campaignId: z.string().trim().max(100).optional(),
    campaignName: z.string().trim().max(300).optional(),
    enquiry: z.string().max(4000).optional(),
    createdAt: z.string().trim().max(60).optional(),
  })).min(1).max(500),
  defaultChannel: channelEnum.default("FACEBOOK"),
});
