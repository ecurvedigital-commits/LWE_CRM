import type { Request, Response } from "express";
import { z } from "zod";
import * as copilot from "../services/copilot.service.js";
import { audit } from "../services/audit.service.js";
import { ok } from "../utils/response.js";

export const sendSchema = z.object({ message: z.string().trim().min(1, "Type a message").max(4000), chatId: z.string().trim().min(1).max(40).optional() });
export const resolveSchema = z.object({ approve: z.boolean() });
export const listSchema = z.object({ cursor: z.string().trim().min(1).max(40).optional(), limit: z.coerce.number().int().min(1).max(50).default(20) });

export async function send(req: Request, res: Response) {
  const b = res.locals.body as z.infer<typeof sendSchema>;
  ok(res, await copilot.sendMessage(req.user!, b.message, b.chatId));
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
