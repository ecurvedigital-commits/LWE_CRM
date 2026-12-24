import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { Prisma, type AssistantFile } from "@prisma/client";
import { z } from "zod";
import { env } from "../config/env.js";
import { prisma } from "../config/prisma.js";
import { removeFile, sniffMatches, uploadDir } from "../middleware/upload.js";
import type { AuthUser } from "../models/types.js";
import type { OutboundAttachment } from "../integrations/types.js";
import { ApiError } from "../utils/errors.js";
import { hmacSha256Hex, safeEqual } from "../utils/crypto.js";

/**
 * Files a user gives the CRM Assistant (images, PDFs, documents) and the branded designs it makes.
 * They belong to that user only. When one is sent to a patient, a copy is filed in the patient's documents,
 * so the inbox and the patient record keep it even after the chat is deleted.
 */

/** Claude can look at these. Other files can still be attached to messages. */
const READABLE_IMAGES = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"]);
const MAX_READ_IMAGE = 5 * 1024 * 1024;
const MAX_READ_PDF = 10 * 1024 * 1024;
const MAX_DESIGN_PNG = 8 * 1024 * 1024;

export const DESIGN_TEMPLATES = ["festival_greeting", "advisory", "health_camp", "doctor_visit", "offer", "announcement", "custom_background"] as const;
export const DESIGN_SIZES = ["square", "portrait", "story", "landscape"] as const;
export const DESIGN_PALETTES = ["indigo", "teal", "rose", "amber", "emerald", "slate"] as const;

const line = (max: number) => z.string().trim().min(1).max(max);
export const designSpecSchema = z.object({
  template: z.enum(DESIGN_TEMPLATES),
  size: z.enum(DESIGN_SIZES).default("square"),
  palette: z.enum(DESIGN_PALETTES).default("indigo"),
  headline: line(80),
  subheadline: line(140).optional(),
  body: line(420).optional(),
  details: z.array(line(90)).max(5).optional(),
  footer: line(140).optional(),
  /** custom_background: an image the user uploaded in this chat (their own poster or photo). */
  backgroundFile: z.string().trim().min(1).max(40).optional(),
  textPosition: z.enum(["top", "center", "bottom"]).default("center"),
  textColor: z.enum(["light", "dark"]).optional(),
}).strict().refine((s) => s.template !== "custom_background" || s.backgroundFile, "custom_background needs backgroundFile (an image uploaded in this chat)");
export type DesignSpec = z.infer<typeof designSpecSchema> & { brand?: string };

export const isReadable = (f: Pick<AssistantFile, "mimeType" | "sizeBytes" | "storageKey">) =>
  !!f.storageKey && ((READABLE_IMAGES.has(f.mimeType) && f.sizeBytes <= MAX_READ_IMAGE) || (f.mimeType === "application/pdf" && f.sizeBytes <= MAX_READ_PDF));

export function fileView(f: AssistantFile) {
  return {
    id: f.id, kind: f.kind, name: f.fileName, mimeType: f.mimeType, size: f.sizeBytes,
    ready: !!f.storageKey, readable: isReadable(f), ...(f.kind === "DESIGN" ? { spec: f.spec } : {}),
  };
}

export const assistantFilePath = (f: Pick<AssistantFile, "storageKey">) => {
  if (!f.storageKey) throw ApiError.badRequest("This design has not been created yet. Open the chat so it can finish, then try again.");
  return path.join(uploadDir, path.basename(f.storageKey));
};

/** Stores the files uploaded in the chat. Anything that is not what its name says is rejected and removed. */
export async function registerUploads(user: AuthUser, files: Express.Multer.File[], chatId?: string) {
  if (!files.length) throw ApiError.badRequest("Choose a file to upload");
  if (chatId && !(await prisma.copilotChat.findFirst({ where: { id: chatId, userId: user.id }, select: { id: true } }))) {
    files.forEach((f) => removeFile(f.filename));
    throw ApiError.notFound("Chat");
  }
  const bad = files.find((f) => !sniffMatches(f.path, f.mimetype));
  if (bad) {
    files.forEach((f) => removeFile(f.filename));
    throw ApiError.badRequest(`${bad.originalname} is not a valid ${bad.mimetype} file`);
  }
  const rows = [];
  for (const f of files) {
    rows.push(await prisma.assistantFile.create({
      data: { userId: user.id, chatId: chatId ?? null, kind: "UPLOAD", fileName: f.originalname.slice(0, 200), mimeType: f.mimetype, sizeBytes: f.size, storageKey: f.filename },
    }));
  }
  return rows.map(fileView);
}

export async function ownFile(user: Pick<AuthUser, "id">, id: string) {
  const f = await prisma.assistantFile.findFirst({ where: { id, userId: user.id } });
  if (!f) throw ApiError.notFound("File");
  return f;
}

/** Several of the user's files, in the order asked. Unknown or other users' ids are an error. */
export async function ownFiles(user: Pick<AuthUser, "id">, ids: string[]) {
  const unique = [...new Set(ids)];
  const rows = await prisma.assistantFile.findMany({ where: { id: { in: unique }, userId: user.id } });
  const missing = unique.filter((id) => !rows.some((r) => r.id === id));
  if (missing.length) throw ApiError.badRequest(`Unknown file: ${missing.join(", ")}. Use the file id shown in the chat.`);
  return unique.map((id) => rows.find((r) => r.id === id)!);
}

/** A design is stored first as its spec; the user's browser draws it and uploads the PNG (saveDesignRender). */
export async function createDesign(user: AuthUser, chatId: string, spec: DesignSpec) {
  if (spec.backgroundFile) {
    const bg = await ownFile(user, spec.backgroundFile);
    if (bg.kind !== "UPLOAD" || !READABLE_IMAGES.has(bg.mimeType)) throw ApiError.badRequest("The background must be an image (JPG, PNG or WEBP) uploaded in this chat");
  }
  const slug = spec.headline.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "").slice(0, 40) || "design";
  return prisma.assistantFile.create({
    data: { userId: user.id, chatId, kind: "DESIGN", fileName: `${slug}.png`, mimeType: "image/png", spec: spec as object },
  });
}

export async function saveDesignRender(user: AuthUser, id: string, file: Express.Multer.File | undefined) {
  if (!file) throw ApiError.badRequest("Upload the PNG image of the design");
  try {
    const row = await ownFile(user, id);
    if (row.kind !== "DESIGN") throw ApiError.badRequest("Only designs can be rendered");
    if (file.mimetype !== "image/png" || !sniffMatches(file.path, "image/png")) throw ApiError.badRequest("The design must be a PNG image");
    if (file.size > MAX_DESIGN_PNG) throw ApiError.badRequest("The design image is too large");
    const saved = await prisma.assistantFile.update({ where: { id: row.id }, data: { storageKey: file.filename, sizeBytes: file.size } });
    if (row.storageKey) removeFile(row.storageKey);
    return fileView(saved);
  } catch (e) {
    removeFile(file.filename);
    throw e;
  }
}

/** A copy of the file for sending: filed in the patient's documents (so the inbox can show and download it). */
export async function copyToPatientDocuments(f: AssistantFile, target: { patientId: string; leadId: string | null; userId: string | null }) {
  const source = assistantFilePath(f);
  const storageKey = `${crypto.randomUUID()}${path.extname(f.storageKey ?? "").toLowerCase().replace(/[^.a-z0-9]/g, "")}`;
  await fs.copyFile(source, path.join(uploadDir, storageKey));
  const doc = await prisma.patientDocument.create({
    data: { patientId: target.patientId, leadId: target.leadId, type: "OTHER", fileName: f.fileName, storageKey, mimeType: f.mimeType, sizeBytes: f.sizeBytes, uploadedById: target.userId },
  });
  const outbound: OutboundAttachment = { path: path.join(uploadDir, storageKey), name: f.fileName, mimeType: f.mimeType, size: f.sizeBytes };
  return { doc, outbound, ref: { name: doc.fileName, mimeType: doc.mimeType, size: doc.sizeBytes, documentId: doc.id } };
}

// ───────── Short-lived public links (Instagram fetches attachments from a URL; it cannot take an upload) ─────────

const linkSecret = () => `${env.JWT_ACCESS_SECRET}:attachment-link`;
const b64 = (s: string) => Buffer.from(s).toString("base64url");

export function signedFileUrl(file: OutboundAttachment, ttlMs = 24 * 3600_000) {
  const payload = b64(JSON.stringify({ k: path.basename(file.path), m: file.mimeType, e: Date.now() + ttlMs }));
  const sig = hmacSha256Hex(linkSecret(), payload).slice(0, 32);
  return `${env.PUBLIC_API_URL.replace(/\/$/, "")}/api/public/files/${payload}.${sig}`;
}

export function verifyFileToken(token: string): { path: string; mimeType: string } {
  const [payload, sig] = token.split(".");
  if (!payload || !sig || !safeEqual(sig, hmacSha256Hex(linkSecret(), payload).slice(0, 32))) throw ApiError.notFound("File");
  let data: { k?: string; m?: string; e?: number };
  try { data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")); } catch { throw ApiError.notFound("File"); }
  if (!data.k || !data.m || !data.e || data.e < Date.now()) throw ApiError.notFound("File");
  return { path: path.join(uploadDir, path.basename(data.k)), mimeType: data.m };
}

// ───────── Clean-up ─────────

/** Removes the files of deleted chats, except ones a scheduled message still has to send. */
export async function deleteChatFiles(userId: string, chatIds: string[] | "all") {
  const where = { userId, ...(chatIds === "all" ? {} : { chatId: { in: chatIds } }) };
  const files = await prisma.assistantFile.findMany({ where, select: { id: true, storageKey: true } });
  if (!files.length) return 0;
  const pending = await prisma.followUp.findMany({ where: { status: "PENDING", attachments: { not: Prisma.AnyNull } }, select: { attachments: true } }).catch(() => []);
  const keep = new Set(pending.flatMap((p) => (Array.isArray(p.attachments) ? (p.attachments as { assistantFileId?: string }[]).map((a) => a?.assistantFileId) : [])));
  const doomed = files.filter((f) => !keep.has(f.id));
  await prisma.assistantFile.deleteMany({ where: { id: { in: doomed.map((f) => f.id) } } });
  doomed.forEach((f) => f.storageKey && removeFile(f.storageKey));
  return doomed.length;
}
