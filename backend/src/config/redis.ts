import { createClient } from "redis";
import { env } from "./env.js";
import { logger } from "./logger.js";

/**
 * Optional Redis, used only to remember answers Claude already gave (see ai-client.service.ts). Without REDIS_URL, or
 * while Redis is down, everything works as before and Claude is simply asked again.
 */
const url = env.blank(env.REDIS_URL);
let client: ReturnType<typeof createClient> | null = null;
let warned = false;

function redis() {
  if (!url) return null;
  if (!client) {
    client = createClient({ url, disableOfflineQueue: true, socket: { connectTimeout: 3000, reconnectStrategy: (n) => Math.min(n * 1000, 30_000) } });
    client.on("ready", () => { warned = false; logger.info("Redis connected"); });
    client.on("error", (e: Error) => { if (!warned) logger.warn({ error: e.message }, "Redis unavailable; continuing without it"); warned = true; });
    client.connect().catch(() => {});
  }
  return client.isReady ? client : null;
}

export function redisStatus(): "off" | "connected" | "down" {
  if (!url) return "off";
  return redis() ? "connected" : "down";
}
export async function cacheGet(key: string) {
  return (await redis()?.get(`lwe:${key}`).catch(() => null)) ?? null;
}
export async function cacheSet(key: string, value: string, ttlSeconds: number) {
  await redis()?.set(`lwe:${key}`, value, { expiration: { type: "EX", value: ttlSeconds } }).catch(() => null);
}
/** Connects at startup, so the first request already finds it ready. */
export const startRedis = () => { redis(); };
export const stopRedis = () => { client?.destroy(); client = null; };
