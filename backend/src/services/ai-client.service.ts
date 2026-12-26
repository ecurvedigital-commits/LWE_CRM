import Anthropic from "@anthropic-ai/sdk";
import { env } from "../config/env.js";
import { logger } from "../config/logger.js";
import { prisma } from "../config/prisma.js";
import { cacheGet, cacheSet } from "../config/redis.js";
import { decryptJson, encryptJson, sha256 } from "../utils/crypto.js";
import { ApiError } from "../utils/errors.js";

/**
 * The only place the Claude API client is created.
 *
 * The key comes from Settings › AI Assistant (stored AES-256-GCM encrypted with CREDENTIALS_ENCRYPTION_KEY)
 * or, if none is saved there, from ANTHROPIC_API_KEY in the server environment. It is passed explicitly, so no
 * other credential on the host is used. It is never returned by the API, sent to the browser or logged.
 */

type KeySource = "settings" | "env" | null;
let cached: { key: string; client: Anthropic } | null = null;

async function storedKey(): Promise<string | null> {
  const row = await prisma.aiSettings.findUnique({ where: { id: "default" }, select: { apiKeyEncrypted: true } });
  return decryptJson<{ key: string }>(row?.apiKeyEncrypted)?.key ?? null;
}

export async function resolveApiKey(): Promise<{ key: string | null; source: KeySource }> {
  const fromSettings = await storedKey();
  if (fromSettings) return { key: fromSettings, source: "settings" };
  const fromEnv = env.blank(env.ANTHROPIC_API_KEY);
  return fromEnv ? { key: fromEnv, source: "env" } : { key: null, source: null };
}

export const aiConfigured = async () => !!(await resolveApiKey()).key;

function clientFor(key: string) {
  if (cached?.key !== key) cached = { key, client: new Anthropic({ apiKey: key, maxRetries: 2, timeout: 90_000 }) };
  return cached.client;
}

export async function anthropic() {
  const { key } = await resolveApiKey();
  if (!key) throw new ApiError(503, "The AI assistant is not connected: add the Claude API key in Settings › AI Assistant", "AI_NOT_CONFIGURED");
  return clientFor(key);
}

export async function aiModels() {
  const row = await prisma.aiSettings.findUnique({ where: { id: "default" }, select: { replyModel: true, classifyModel: true } });
  return { reply: row?.replyModel || env.AI_REPLY_MODEL, classify: row?.classifyModel || env.AI_CLASSIFY_MODEL };
}

/** Saves (or, with null, removes) the key entered in the CRM. Only the last 4 characters are kept readable. */
export async function saveApiKey(key: string | null, actorUserId: string) {
  const data = key
    ? { apiKeyEncrypted: encryptJson({ key }), apiKeyLast4: key.slice(-4), apiKeyUpdatedAt: new Date(), updatedById: actorUserId }
    : { apiKeyEncrypted: null, apiKeyLast4: null, apiKeyUpdatedAt: new Date(), updatedById: actorUserId };
  await prisma.aiSettings.upsert({ where: { id: "default" }, update: data, create: { id: "default", ...data } });
  cached = null;
}

/** Turns an SDK error into a message an admin can act on. Never includes the key. */
export function describeAiError(e: unknown): string {
  if (e instanceof Anthropic.AuthenticationError) return "The Claude API key was rejected (401). Check the key in Settings › AI Assistant.";
  if (e instanceof Anthropic.PermissionDeniedError) return "This Claude API key is not allowed to use the selected model (403).";
  if (e instanceof Anthropic.NotFoundError) return `Model not found (404): check the model names in Settings › AI Assistant. ${e.message}`;
  if (e instanceof Anthropic.RateLimitError) return "Claude API rate limit reached (429). Try again shortly.";
  if (e instanceof Anthropic.APIUserAbortError) return "Claude took too long to answer. Please try again.";
  if (e instanceof Anthropic.APIConnectionError) return "Cannot reach the Claude API (network error or timeout).";
  if (e instanceof Anthropic.APIError) return `Claude API error ${e.status ?? ""}: ${e.message}`.trim();
  return e instanceof Error ? e.message : "Unknown error";
}

/** Checks a key (the saved one by default) and both models without generating text, so it costs no tokens. */
export async function checkAiConnection(candidateKey?: string) {
  const models = await aiModels();
  const resolved = candidateKey ? { key: candidateKey, source: "settings" as KeySource } : await resolveApiKey();
  if (!resolved.key) return { configured: false, connected: false, keySource: null as KeySource, models, error: "No Claude API key: add it in Settings › AI Assistant" };
  try {
    const c = candidateKey ? new Anthropic({ apiKey: candidateKey, maxRetries: 0, timeout: 20_000 }) : clientFor(resolved.key);
    await Promise.all([c.models.retrieve(models.reply), c.models.retrieve(models.classify)]);
    return { configured: true, connected: true, keySource: resolved.source, models };
  } catch (e) {
    return { configured: true, connected: false, keySource: resolved.source, models, error: describeAiError(e) };
  }
}

// ───────────────────────── Calls and cost ─────────────────────────

/** USD per million tokens: input, output, cached input. Unknown models are priced like Sonnet. */
const PRICES: Record<string, [number, number, number]> = {
  "claude-haiku-5-5": [0.1, 0.5, 0.01],
  "claude-sonnet-5-5": [2, 10, 0.1],
  "claude-sonnet-5-6": [2, 10, 0.1],
  "claude-opus-5-5": [4, 20, 0.2],
  "claude-opus-5-6": [4, 20, 0.2],
  "claude-fable-5-2": [8, 40, 0.2],
};
export function costUsd(model: string, usage: { input_tokens?: number | null; output_tokens?: number | null; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null; cache_creation?: { ephemeral_1h_input_tokens?: number | null } | null }) {
  const [inP, outP, cachedP] = PRICES[model] ?? PRICES["claude-sonnet-5-5"];
  // Writing to the cache costs 1.25x the input price for 5 minutes and 2x for an hour.
  const hour = usage.cache_creation?.ephemeral_1h_input_tokens ?? 0;
  const input = (usage.input_tokens ?? 0) + 1.25 * ((usage.cache_creation_input_tokens ?? 0) - hour) + 2 * hour;
  return (input * inP + (usage.cache_read_input_tokens ?? 0) * cachedP + (usage.output_tokens ?? 0) * outP) / 1_000_000;
}

/** Models with server-side refusal fallbacks ("default" routes a declined request to a suitable model). */
const FALLBACK_MODELS = new Set(["claude-sonnet-5-5", "claude-opus-5-5", "claude-fable-5-2"]);

export class AiRefusalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AiRefusalError";
  }
}

/** What a call is for, so the AI dashboard can show where tokens go. */
export type AiFeature =
  | "message_reading" | "reply" | "enquiry_details" | "reply_suggestions" | "treatment_plan"
  | "document_reading" | "contact_name" | "crm_assistant" | "template";

export type ClaudeCall = {
  feature: AiFeature;
  model: string;
  system: string;
  messages: Anthropic.Beta.BetaMessageParam[];
  tools?: Anthropic.Beta.BetaToolUnion[];
  /** JSON schema for structured output (from zodOutputFormat). */
  format?: { type: "json_schema"; schema: Record<string, unknown> };
  effort?: "low" | "medium" | "high";
  maxTokens?: number;
  /** How long the system prompt stays cached at Anthropic. "1h" suits calls that repeat a few times an hour. */
  systemTtl?: "1h";
  /** A conversation that is sent again and again with new turns at the end: caches the turns already sent. */
  growing?: boolean;
  /** Longest wait for this call in total, retries included. */
  deadlineMs?: number;
  /**
   * The same request always deserves the same answer: keep it in Redis (encrypted) and reuse it. Receives the answer
   * and says whether it is usable, so a bad one is never kept.
   */
  reuse?: (text: string) => boolean;
};

const REUSE_SECONDS = 30 * 24 * 3600;

type CallUsage = { inputTokens: number; outputTokens: number; costUsd: number };
async function recordUsage(call: ClaudeCall, model: string, u: CallUsage & { cachedTokens: number }, reused = false) {
  await prisma.aiUsage.create({ data: { feature: call.feature, model, inputTokens: u.inputTokens, cachedTokens: u.cachedTokens, outputTokens: u.outputTokens, costUsd: u.costUsd.toFixed(6), reused } })
    .catch((e: Error) => logger.warn({ error: e.message }, "AI usage not recorded"));
}

export async function callClaude(call: ClaudeCall): Promise<{ response: Anthropic.Beta.BetaMessage; usage: CallUsage }> {
  const reuseKey = call.reuse ? `ai:${sha256(JSON.stringify([call.model, call.system, call.messages, call.format, call.effort]))}` : null;
  if (reuseKey) {
    const known = decryptJson<Anthropic.Beta.BetaMessage>(await cacheGet(reuseKey)) as Anthropic.Beta.BetaMessage | null;
    if (known) {
      const usage = { inputTokens: 0, outputTokens: 0, costUsd: 0 };
      await recordUsage(call, known.model, { ...usage, cachedTokens: 0 }, true);
      return { response: known, usage };
    }
  }
  const client = await anthropic();
  const outputConfig = { ...(call.format ? { format: call.format } : {}), ...(call.effort ? { effort: call.effort } : {}) };
  const response = await client.beta.messages.create({
    model: call.model,
    max_tokens: call.maxTokens ?? 4000,
    // The system prompt is identical for every call of a kind, so it is cached.
    system: [{ type: "text", text: call.system, cache_control: { type: "ephemeral", ...(call.systemTtl ? { ttl: call.systemTtl } : {}) } }],
    ...(call.growing ? { cache_control: { type: "ephemeral" as const } } : {}),
    messages: call.messages,
    ...(call.tools ? { tools: call.tools } : {}),
    ...(Object.keys(outputConfig).length ? { output_config: outputConfig } : {}),
    ...(FALLBACK_MODELS.has(call.model) ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
  }, call.deadlineMs ? { signal: AbortSignal.timeout(call.deadlineMs) } : undefined);
  const u = response.usage;
  const model = response.model ?? call.model;
  const cachedTokens = u.cache_read_input_tokens ?? 0;
  const usage = { inputTokens: (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + cachedTokens, outputTokens: u.output_tokens ?? 0, costUsd: costUsd(model, u) };
  await recordUsage(call, model, { ...usage, cachedTokens });
  if (response.stop_reason === "refusal") throw new AiRefusalError("Claude declined this request; a person should handle it");
  if (reuseKey && response.stop_reason === "end_turn" && call.reuse!(textOf(response))) await cacheSet(reuseKey, encryptJson(response), REUSE_SECONDS);
  return { response, usage };
}

export function textOf(response: Anthropic.Beta.BetaMessage) {
  return response.content.filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text").map((b) => b.text).join("");
}

/** True when an answer is JSON that fits the schema. */
export function matches(schema: { safeParse(v: unknown): { success: boolean } }, text: string) {
  try { return schema.safeParse(JSON.parse(text)).success; } catch { return false; }
}
