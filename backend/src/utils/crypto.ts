import crypto from "node:crypto";
import { env } from "../config/env.js";

const key = () => Buffer.from(env.CREDENTIALS_ENCRYPTION_KEY, "hex");

/** AES-256-GCM. Output: base64(iv|tag|ciphertext). */
export function encryptJson(value: unknown): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key(), iv);
  const enc = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), enc]).toString("base64");
}

export function decryptJson<T = Record<string, string>>(payload?: string | null): T | null {
  if (!payload) return null;
  try {
    const raw = Buffer.from(payload, "base64");
    const decipher = crypto.createDecipheriv("aes-256-gcm", key(), raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    return JSON.parse(Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8"));
  } catch {
    return null;
  }
}

export const sha256 = (s: string) => crypto.createHash("sha256").update(s).digest("hex");

export function hmacSha256Hex(secret: string, body: Buffer | string) {
  return crypto.createHmac("sha256", secret).update(body).digest("hex");
}

export function safeEqual(a: string, b: string) {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}
