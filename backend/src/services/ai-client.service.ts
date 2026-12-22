import Anthropic from "@anthropic-ai/sdk";
import { env } from "../config/env.js";
import { prisma } from "../config/prisma.js";
import { decryptJson, encryptJson } from "../utils/crypto.js";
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

/** USD per million tokens (input, output). Unknown models are priced like Sonnet so cost is never under-reported. */
const PRICES: Record<string, [number, number]> = {
  "claude-haiku-5-5": [0.1, 0.5],
  "claude-sonnet-5-5": [2, 10],
  "claude-opus-5-5": [4, 20],
};
export function costUsd(model: string, usage: { input_tokens?: number | null; output_tokens?: number | null; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null }) {
  const [inP, outP] = PRICES[model] ?? PRICES["claude-sonnet-5-5"];
  const input = (usage.input_tokens ?? 0) + 1.25 * (usage.cache_creation_input_tokens ?? 0) + 0.1 * (usage.cache_read_input_tokens ?? 0);
  return (input * inP + (usage.output_tokens ?? 0) * outP) / 1_000_000;
}

/** Models with server-side refusal fallbacks ("default" routes a declined request to a suitable model). */
const FALLBACK_MODELS = new Set(["claude-sonnet-5-5", "claude-opus-5-5", "claude-fable-5-2"]);

export class AiRefusalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AiRefusalError";
  }
}

export type ClaudeCall = {
  model: string;
  system: string;
  messages: Anthropic.Beta.BetaMessageParam[];
  tools?: Anthropic.Beta.BetaToolUnion[];
  /** JSON schema for structured output (from zodOutputFormat). */
  format?: { type: "json_schema"; schema: Record<string, unknown> };
  effort?: "low" | "medium" | "high";
  maxTokens?: number;
};

export async function callClaude(call: ClaudeCall) {
  const client = await anthropic();
  const outputConfig = { ...(call.format ? { format: call.format } : {}), ...(call.effort ? { effort: call.effort } : {}) };
  const response = await client.beta.messages.create({
    model: call.model,
    max_tokens: call.maxTokens ?? 4000,
    // The system prompt is identical for every call of a kind, so it is cached.
    system: [{ type: "text", text: call.system, cache_control: { type: "ephemeral" } }],
    messages: call.messages,
    ...(call.tools ? { tools: call.tools } : {}),
    ...(Object.keys(outputConfig).length ? { output_config: outputConfig } : {}),
    ...(FALLBACK_MODELS.has(call.model) ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
  });
  if (response.stop_reason === "refusal") throw new AiRefusalError("Claude declined this request; a person should handle it");
  return { response, usage: { inputTokens: response.usage.input_tokens ?? 0, outputTokens: response.usage.output_tokens ?? 0, costUsd: costUsd(response.model ?? call.model, response.usage) } };
}

export function textOf(response: Anthropic.Beta.BetaMessage) {
  return response.content.filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text").map((b) => b.text).join("");
}
