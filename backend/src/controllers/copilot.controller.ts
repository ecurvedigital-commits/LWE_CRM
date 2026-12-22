import type { Request, Response } from "express";
import { z } from "zod";
import * as copilot from "../services/copilot.service.js";
import { ok } from "../utils/response.js";

export const sendSchema = z.object({ message: z.string().trim().min(1, "Type a message").max(4000), chatId: z.string().trim().min(1).max(40).optional() });
export const resolveSchema = z.object({ approve: z.boolean() });

export async function send(req: Request, res: Response) {
  const b = res.locals.body as z.infer<typeof sendSchema>;
  ok(res, await copilot.sendMessage(req.user!, b.message, b.chatId));
}

export async function resolve(req: Request, res: Response) {
  ok(res, await copilot.resolvePending(req.user!, res.locals.params.id, (res.locals.body as z.infer<typeof resolveSchema>).approve));
}

export async function list(req: Request, res: Response) {
  ok(res, await copilot.listChats(req.user!));
}

export async function getOne(req: Request, res: Response) {
  ok(res, await copilot.getChat(req.user!, res.locals.params.id));
}

export async function remove(req: Request, res: Response) {
  await copilot.deleteChat(req.user!, res.locals.params.id);
  ok(res, { deleted: true });
}
