import type { Request, Response } from "express";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../config/prisma.js";
import { audit } from "../services/audit.service.js";
import { ApiError } from "../utils/errors.js";
import { skipTake } from "../utils/pagination.js";
import { created, ok, paginationMeta } from "../utils/response.js";
import { nullableString, optionalString } from "../validators/common.js";

const strList = z.array(z.string().trim().min(1)).default([]);
export const hospitalSchema = z.object({
  name: z.string().trim().min(2, "Hospital name is required"),
  city: z.string().trim().min(1, "City is required"),
  state: nullableString, country: z.string().trim().default("India"), address: nullableString,
  phone: nullableString, email: z.preprocess((v) => (v === "" ? null : v), z.string().email().nullable().optional()),
  website: nullableString, contactPerson: nullableString,
  departments: strList, accreditations: strList,
  status: z.enum(["ACTIVE", "INACTIVE"]).default("ACTIVE"),
  tier: z.preprocess((v) => (v === "" ? null : v), z.enum(["STANDARD", "PREMIUM", "SUPER_SPECIALTY"]).nullable().optional()),
  treatmentIds: z.array(z.string()).optional(),
});
export const doctorSchema = z.object({
  name: z.string().trim().min(2, "Doctor name is required"),
  specialization: z.string().trim().min(2, "Specialization is required"),
  qualifications: nullableString,
  hospitalId: z.string().min(1, "Hospital is required"),
  experienceYears: z.preprocess((v) => (v === "" || v === null ? null : v), z.coerce.number().int().min(0).max(70).nullable().optional()),
  imageUrl: z.preprocess((v) => (v === "" ? null : v), z.string().url("Image must be a valid URL").nullable().optional()),
  phone: nullableString, email: z.preprocess((v) => (v === "" ? null : v), z.string().email().nullable().optional()),
  availability: nullableString,
  status: z.enum(["ACTIVE", "INACTIVE"]).default("ACTIVE"),
});
export const listSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
  search: optionalString, status: z.enum(["ACTIVE", "INACTIVE"]).optional(), city: optionalString,
  hospitalId: optionalString, specialization: optionalString,
});

export async function listHospitals(req: Request, res: Response) {
  const q = res.locals.query;
  const where: Prisma.HospitalWhereInput = {
    ...(q.status ? { status: q.status } : {}),
    ...(q.city ? { city: { equals: q.city, mode: "insensitive" } } : {}),
    ...(q.search ? { OR: [{ name: { contains: q.search, mode: "insensitive" } }, { city: { contains: q.search, mode: "insensitive" } }, { departments: { has: q.search } }] } : {}),
  };
  const [total, rows] = await Promise.all([
    prisma.hospital.count({ where }),
    prisma.hospital.findMany({ where, orderBy: { name: "asc" }, ...skipTake(q.page, q.pageSize), include: { treatments: { select: { id: true, name: true } }, _count: { select: { doctors: true, arrivals: true } } } }),
  ]);
  ok(res, rows, paginationMeta(q.page, q.pageSize, total));
}

export async function getHospital(req: Request, res: Response) {
  const h = await prisma.hospital.findUnique({ where: { id: req.params.id as string }, include: { treatments: { select: { id: true, name: true, category: true } }, doctors: { orderBy: { name: "asc" } }, _count: { select: { arrivals: true, treatmentPlans: true } } } });
  if (!h) throw ApiError.notFound("Hospital");
  ok(res, h);
}

export async function createHospital(req: Request, res: Response) {
  const { treatmentIds, ...data } = res.locals.body;
  const h = await prisma.hospital.create({ data: { ...data, treatments: treatmentIds ? { connect: treatmentIds.map((id: string) => ({ id })) } : undefined } });
  await audit(req, "hospital.create", "Hospital", h.id);
  created(res, h);
}

export async function updateHospital(req: Request, res: Response) {
  const { treatmentIds, ...data } = res.locals.body;
  const h = await prisma.hospital.update({ where: { id: req.params.id as string }, data: { ...data, ...(treatmentIds ? { treatments: { set: treatmentIds.map((id: string) => ({ id })) } } : {}) } });
  await audit(req, "hospital.update", "Hospital", h.id, data);
  ok(res, h);
}

export async function listDoctors(req: Request, res: Response) {
  const q = res.locals.query;
  const where: Prisma.DoctorWhereInput = {
    ...(q.status ? { status: q.status } : {}),
    ...(q.hospitalId ? { hospitalId: q.hospitalId } : {}),
    ...(q.specialization ? { specialization: { contains: q.specialization, mode: "insensitive" } } : {}),
    ...(q.search ? { OR: [{ name: { contains: q.search, mode: "insensitive" } }, { specialization: { contains: q.search, mode: "insensitive" } }] } : {}),
  };
  const [total, rows] = await Promise.all([
    prisma.doctor.count({ where }),
    prisma.doctor.findMany({ where, orderBy: { name: "asc" }, ...skipTake(q.page, q.pageSize), include: { hospital: { select: { id: true, name: true, city: true } } } }),
  ]);
  ok(res, rows, paginationMeta(q.page, q.pageSize, total));
}

export async function createDoctor(req: Request, res: Response) {
  const d = await prisma.doctor.create({ data: res.locals.body });
  await audit(req, "doctor.create", "Doctor", d.id);
  created(res, d);
}

export async function updateDoctor(req: Request, res: Response) {
  const d = await prisma.doctor.update({ where: { id: req.params.id as string }, data: res.locals.body });
  await audit(req, "doctor.update", "Doctor", d.id, res.locals.body);
  ok(res, d);
}
