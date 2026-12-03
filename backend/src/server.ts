import http from "node:http";
import { createApp } from "./app.js";
import { env } from "./config/env.js";
import { logger } from "./config/logger.js";
import { prisma } from "./config/prisma.js";
import { initSocket } from "./realtime/socket.js";
import { ensureConnectionRows } from "./services/integration.service.js";
import { startReminderScheduler } from "./services/reminder.service.js";

async function main() {
  await prisma.$connect();
  await ensureConnectionRows();
  const app = createApp();
  const server = http.createServer(app);
  initSocket(server);
  const reminders = startReminderScheduler();
  server.listen(env.PORT, () => logger.info(`LWE CRM API listening on :${env.PORT} (docs: /api/docs)`));

  const shutdown = (signal: string) => {
    logger.info(`${signal} received, shutting down`);
    clearInterval(reminders);
    server.close(() => prisma.$disconnect().finally(() => process.exit(0)));
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

main().catch((err) => {
  logger.fatal({ err }, "Failed to start server");
  process.exit(1);
});
