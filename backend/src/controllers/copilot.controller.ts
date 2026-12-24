import type { Request, Response } from "express";
import { z } from "zod";
import * as copilot from "../services/copilot.service.js";
import * as files from "../services/assistant-files.service.js";
import { audit } from "../services/audit.service.js";
import { ok } from "../utils/response.js";

export const sendSchema = z.object({
  message: z.string().trim().max(4000).default(""),
  chatId: z.string().trim().min(1).max(40).optional(),
  fileIds: z.array(z.string().trim().min(1).max(40)).max(5).default([]),
}).refine((v) => v.message || v.fileIds.length, { message: "Type a message", path: ["message"] });
export const uploadSchema = z.object({ chatId: z.string().trim().min(1).max(40).optional() });
export const resolveSchema = z.object({ approve: z.boolean() });
export const listSchema = z.object({ cursor: z.string().trim().min(1).max(40).optional(), limit: z.coerce.number().int().min(1).max(50).default(20) });

export async function send(req: Request, res: Response) {
  const b = res.locals.body as z.infer<typeof sendSchema>;
  ok(res, await copilot.sendMessage(req.user!, b.message, b.chatId, b.fileIds));
}

export async function resolve(req: Request, res: Response) {
  ok(res, await copilot.resolvePending(req.user!, res.locals.params.id, (res.locals.body as z.infer<typeof resolveSchema>).approve));
}

export async function list(req: Request, res: Response) {
  const q = res.locals.query as z.infer<typeof listSchema>;
  const { chats, nextCursor } = await copilot.listChats(req.user!, q);
  ok(res, chats, { nextCursor });
}

export async function clear(req: Request, res: Response) {
  const deleted = await copilot.clearChats(req.user!);
  await audit(req, "copilot.history_clear", "CopilotChat", req.user!.id, { deleted });
  ok(res, { deleted });
}

export async function getOne(req: Request, res: Response) {
  ok(res, await copilot.getChat(req.user!, res.locals.params.id));
}

export async function remove(req: Request, res: Response) {
  await copilot.deleteChat(req.user!, res.locals.params.id);
  ok(res, { deleted: true });
}

/** Files for the next chat message (images and PDFs are read by the assistant; any file can be sent to patients). */
export async function upload(req: Request, res: Response) {
  const list = (req.files as Express.Multer.File[] | undefined) ?? [];
  const chatId = (res.locals.body as z.infer<typeof uploadSchema> | undefined)?.chatId ?? (typeof req.body?.chatId === "string" && req.body.chatId ? req.body.chatId : undefined);
  ok(res, await files.registerUploads(req.user!, list, chatId));
}

/** The browser draws a design and uploads the PNG here. */
export async function renderDesign(req: Request, res: Response) {
  ok(res, await files.saveDesignRender(req.user!, res.locals.params.id, req.file));
}

/** One of the user's own chat files or designs (preview, background for a design, download). */
export async function file(req: Request, res: Response) {
  const f = await files.ownFile(req.user!, res.locals.params.id);
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("Content-Disposition", `${req.query.download ? "attachment" : "inline"}; filename="${encodeURIComponent(f.fileName)}"`);
  res.type(f.mimeType);
  res.sendFile(files.assistantFilePath(f));
}
