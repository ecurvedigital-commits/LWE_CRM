import express from "express";
import cors from "cors";
import helmet from "helmet";
import compression from "compression";
import cookieParser from "cookie-parser";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { pinoHttp } from "pino-http";
import swaggerUi from "swagger-ui-express";
import { env } from "./config/env.js";
import { logger } from "./config/logger.js";
import { openApiSpec } from "./docs/openapi.js";
import { errorHandler, notFoundHandler } from "./middleware/error.js";
import { apiLimiter } from "./middleware/rateLimit.js";
import { apiRouter } from "./routes/index.js";
import { registerAutomations } from "./services/automation/index.js";
import { ok } from "./utils/response.js";
import "./models/types.js";

export function createApp() {
  registerAutomations();
  const app = express();
  app.disable("x-powered-by");
  if (env.TRUST_PROXY) app.set("trust proxy", env.TRUST_PROXY);

  app.use(helmet({
    crossOriginResourcePolicy: { policy: "same-site" },
    // Meta's login popup (WhatsApp Embedded Signup) reports back to the opener window.
    crossOriginOpenerPolicy: { policy: "same-origin-allow-popups" },
    contentSecurityPolicy: {
      directives: {
        scriptSrc: ["'self'", "https://connect.facebook.net"],
        frameSrc: ["'self'", "https://www.facebook.com", "https://web.facebook.com", "https://business.facebook.com"],
        connectSrc: ["'self'", "https://graph.facebook.com", "https://www.facebook.com", "https://connect.facebook.net"],
        // Emails in the inbox show their own pictures, which can be on any https site.
        // blob: is a protected chat photo, voice note or video the browser has already downloaded.
        imgSrc: ["'self'", "data:", "blob:", "https:"],
        mediaSrc: ["'self'", "blob:", "https:"],
      },
    },
  }));
  app.use(cors({ origin: env.corsOrigin, credentials: true }));
  app.use(compression());
  // Keep the raw body: webhook signatures are computed over the exact bytes received.
  app.use(express.json({ limit: "2mb", verify: (req, _res, buf) => { (req as express.Request).rawBody = buf; } }));
  app.use(express.urlencoded({ extended: false, limit: "1mb" }));
  app.use(cookieParser());
  if (!env.isTest) app.use(pinoHttp({
    logger,
    autoLogging: {
      ignore: (req) => req.url === "/api/health" || req.url?.startsWith("/api/webhooks/") === true || req.url?.startsWith("/api/channels/gmail/oauth/callback") === true,
    },
  }));

  app.use("/api/docs", swaggerUi.serve, swaggerUi.setup(openApiSpec, { customSiteTitle: "LWE CRM API" }));
  app.get("/api/openapi.json", (_req, res) => res.json(openApiSpec));
  app.use("/api", apiLimiter, apiRouter);

  const frontendDir = resolve(dirname(fileURLToPath(import.meta.url)), "../public");
  const frontendIndex = resolve(frontendDir, "index.html");
  if (existsSync(frontendIndex)) {
    app.use(express.static(frontendDir));
    app.get("/{*path}", (req, res, next) => {
      if (
        req.path === "/api" ||
        req.path.startsWith("/api/") ||
        req.path === "/socket.io" ||
        req.path.startsWith("/socket.io/")
      ) {
        return next();
      }
      res.sendFile(frontendIndex, (err) => {
        if (err) next(err);
      });
    });
  }

  if (!existsSync(frontendIndex)) {
    app.get("/", (_req, res) => ok(res, {
      service: "LWE CRM API",
      health: "/api/health",
      docs: "/api/docs",
    }));
  }

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
