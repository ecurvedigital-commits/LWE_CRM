import "dotenv/config";
import { isIP } from "node:net";
import { z } from "zod";

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().default(4000),
  PUBLIC_API_URL: z.string().url().default("http://localhost:4000"),
  CORS_ORIGINS: z.string().default("http://localhost:5173"),
  TRUST_PROXY: z.coerce.number().default(0),
  LOG_LEVEL: z.string().default("info"),
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  JWT_ACCESS_SECRET: z.string().min(32, "JWT_ACCESS_SECRET must be at least 32 characters"),
  JWT_REFRESH_SECRET: z.string().min(32, "JWT_REFRESH_SECRET must be at least 32 characters"),
  JWT_ACCESS_TTL: z.string().default("15m"),
  JWT_REFRESH_TTL_DAYS: z.coerce.number().default(7),
  CREDENTIALS_ENCRYPTION_KEY: z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/, "CREDENTIALS_ENCRYPTION_KEY must be 64 hex characters"),
  UPLOAD_DIR: z.string().default("./uploads"),
  MAX_UPLOAD_MB: z.coerce.number().default(15),
  META_APP_SECRET: z.string().optional(),
  META_WEBHOOK_VERIFY_TOKEN: z.string().optional(),
  META_GRAPH_VERSION: z.string().default("v27.0"),
  META_APP_ID: z.string().optional(),
  WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID: z.string().optional(),
  /**
   * Comma-separated numbers Connect with Meta must not connect or replace. The clinic's main number stays
   * locked until coexistence is tested with another number; set the variable to an empty value to unlock it.
   */
  WHATSAPP_PROTECTED_NUMBERS: z.string().default("+91 99533 71400"),
  /**
   * "true" on a second copy of the CRM (staging) that shares the Meta app with the live one: WhatsApp webhooks
   * of the account connected here go to this copy's PUBLIC_API_URL instead of the app's callback URL.
   */
  WHATSAPP_WEBHOOK_OVERRIDE: z.enum(["true", "false"]).default("false"),
  WHATSAPP_BUSINESS_ACCOUNT_ID: z.string().optional(),
  WHATSAPP_PHONE_NUMBER_ID: z.string().optional(),
  WHATSAPP_ACCESS_TOKEN: z.string().optional(),
  INSTAGRAM_BUSINESS_ACCOUNT_ID: z.string().optional(),
  INSTAGRAM_ACCESS_TOKEN: z.string().optional(),
  FACEBOOK_PAGE_ID: z.string().optional(),
  FACEBOOK_PAGE_ACCESS_TOKEN: z.string().optional(),
  GMAIL_CLIENT_ID: z.string().optional(),
  GMAIL_CLIENT_SECRET: z.string().optional(),
  GMAIL_REFRESH_TOKEN: z.string().optional(),
  GMAIL_ADDRESS: z.string().optional(),
  GMAIL_PUBSUB_TOPIC: z.string().optional(),
  GMAIL_PUBSUB_SERVICE_ACCOUNT_EMAIL: z.string().email().optional(),
  TWILIO_ACCOUNT_SID: z.string().optional(),
  TWILIO_AUTH_TOKEN: z.string().optional(),
  TWILIO_PHONE_NUMBER: z.string().optional(),
  TWILIO_FORWARD_TO_NUMBER: z.string().optional(),
  TWILIO_IVR_GREETING: z.string().optional(),
  TWILIO_RECORD_CALLS: z.enum(["true", "false"]).optional(),
  PHONE_WEBHOOK_SECRET: z.string().optional(),
  /** The AI answers a chat once the patient has written nothing for this many seconds, so several messages get one reply. */
  AI_REPLY_WAIT_SECONDS: z.coerce.number().int().min(0).max(600).default(45),
  WEBSITE_WEBHOOK_SECRET: z.string().optional(),
  /** The "Key" entered in Google Ads › lead form › Webhook integration. */
  GOOGLE_ADS_WEBHOOK_KEY: z.string().optional(),
  /** Claude API key: backend only, never sent to the browser or written to logs. */
  ANTHROPIC_API_KEY: z.string().optional(),
  /** Optional, e.g. redis://127.0.0.1:6379: remembers answers Claude already gave. */
  REDIS_URL: z.string().optional(),
  /** Drafts replies and templates. */
  AI_REPLY_MODEL: z.string().default("claude-sonnet-5-5"),
  /** Reads chats: language, intent, urgency, stage, summary. */
  AI_CLASSIFY_MODEL: z.string().default("claude-haiku-5-5"),
  /** "true" forces dry-run on: the AI runs but nothing is sent to patients, whatever the admin setting says. */
  AI_DRY_RUN: z.enum(["true", "false"]).optional(),
}).superRefine((config, ctx) => {
  if (config.NODE_ENV !== "production") return;
  const url = new URL(config.PUBLIC_API_URL);
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    url.protocol !== "https:" ||
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal") ||
    isIP(hostname) !== 0 ||
    url.username !== "" ||
    url.password !== "" ||
    url.search !== "" ||
    url.hash !== "" ||
    (url.pathname !== "" && url.pathname !== "/")
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["PUBLIC_API_URL"],
      message: "Production PUBLIC_API_URL must be a public HTTPS URL, not a local address",
    });
  }
  if (config.CORS_ORIGINS.split(",").some((origin) => origin.trim() && !origin.trim().startsWith("https://"))) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["CORS_ORIGINS"],
      message: "Production browser origins must use HTTPS",
    });
  }
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  // eslint-disable-next-line no-console
  console.error("❌ Invalid environment configuration:\n" + parsed.error.issues.map((i) => ` - ${i.path.join(".")}: ${i.message}`).join("\n"));
  process.exit(1);
}

const blank = (v?: string) => (v && v.trim() ? v.trim() : undefined);

const corsOrigins = parsed.data.CORS_ORIGINS.split(",").map((s) => s.trim()).filter(Boolean);
const LOCAL_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;

/**
 * CORS origin check shared by Express and Socket.IO. Allows the configured origins;
 * outside production also any localhost port (Vite moves to 5174, 5175… when 5173 is busy).
 */
const corsOrigin = (origin: string | undefined, cb: (err: Error | null, allow?: boolean) => void) => {
  if (!origin) return cb(null, true); // same-origin, curl, server-to-server
  if (corsOrigins.includes(origin)) return cb(null, true);
  if (parsed.data.NODE_ENV !== "production" && LOCAL_ORIGIN.test(origin)) return cb(null, true);
  return cb(null, false);
};

export const env = {
  ...parsed.data,
  corsOrigins,
  corsOrigin,
  isProd: parsed.data.NODE_ENV === "production",
  isTest: parsed.data.NODE_ENV === "test",
  blank,
};
