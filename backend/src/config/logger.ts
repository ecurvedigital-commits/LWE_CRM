import pino from "pino";
import { env } from "./env.js";

export const logger = pino({
  level: env.isTest ? "silent" : env.LOG_LEVEL,
  redact: {
    paths: [
      "req.headers.authorization", "req.headers.cookie", "req.headers.x-twilio-signature", "req.headers.x-hub-signature-256",
      "*.password", "*.passwordHash", "*.accessToken", "*.authToken", "*.appSecret", "*.clientSecret", "*.refreshToken",
      "*.webhookSecret", "*.token", "*.code", "*.state",
    ],
    censor: "[redacted]",
  },
  transport: env.isProd || env.isTest ? undefined : { target: "pino-pretty", options: { colorize: true, translateTime: "SYS:HH:MM:ss" } },
});
