import { env } from "../config/env.js";
import { prisma } from "../config/prisma.js";
import { ApiError } from "../utils/errors.js";

/** Dry-run is forced on by AI_DRY_RUN=true in the server environment, whatever the admin setting says. */
export const dryRunForcedByEnv = () => env.AI_DRY_RUN === "true";

async function row() {
  return prisma.aiSettings.upsert({ where: { id: "default" }, update: {}, create: { id: "default" } });
}

/** Settings as the API returns them. The encrypted key never leaves the server; only its last 4 characters do. */
export async function getAiSettings() {
  const r = await row();
  return {
    globalPause: r.globalPause,
    dryRun: r.dryRun || dryRunForcedByEnv(),
    dryRunForcedByEnv: dryRunForcedByEnv(),
    apiKeySaved: !!r.apiKeyEncrypted,
    apiKeyLast4: r.apiKeyEncrypted ? r.apiKeyLast4 : null,
    apiKeyUpdatedAt: r.apiKeyUpdatedAt,
    envKeyPresent: !!env.blank(env.ANTHROPIC_API_KEY),
    replyModel: r.replyModel || env.AI_REPLY_MODEL,
    classifyModel: r.classifyModel || env.AI_CLASSIFY_MODEL,
    sendWindowStart: r.sendWindowStart,
    sendWindowEnd: r.sendWindowEnd,
    updatedAt: r.updatedAt,
  };
}

export type AiSettingsPatch = {
  globalPause?: boolean;
  dryRun?: boolean;
  replyModel?: string | null;
  classifyModel?: string | null;
  sendWindowStart?: number;
  sendWindowEnd?: number;
};

export async function updateAiSettings(patch: AiSettingsPatch, actorUserId: string) {
  if (patch.dryRun === false && dryRunForcedByEnv()) {
    throw ApiError.badRequest("Dry-run is forced on by AI_DRY_RUN=true in the server environment. Change it there to send real messages.");
  }
  const current = await row();
  const start = patch.sendWindowStart ?? current.sendWindowStart;
  const end = patch.sendWindowEnd ?? current.sendWindowEnd;
  if (start >= end) throw ApiError.badRequest("The send window must end after it starts");
  await prisma.aiSettings.update({ where: { id: "default" }, data: { ...patch, updatedById: actorUserId } });
  return getAiSettings();
}

/** What automated sending may do right now. Every AI send and automatic follow-up checks this first. */
export async function automationState() {
  const s = await getAiSettings();
  return { paused: s.globalPause, dryRun: s.dryRun, window: { start: s.sendWindowStart, end: s.sendWindowEnd } };
}
