import http from "node:http";
import { createApp } from "./app.js";
import { env } from "./config/env.js";
import { logger } from "./config/logger.js";
import { prisma } from "./config/prisma.js";
import { startRedis, stopRedis } from "./config/redis.js";
import { initSocket } from "./realtime/socket.js";
import { ensureConnectionRows } from "./services/integration.service.js";
import { registerAiJobs } from "./services/ai-assistant.service.js";
import { ensureDefaultRules, registerFollowUpJobs } from "./services/followup-engine.service.js";
import { startJobWorker } from "./services/job-queue.service.js";
import { syncNewPermissions } from "./services/permission-sync.service.js";
import { startReminderScheduler } from "./services/reminder.service.js";
import { flushAutomationEvents, startAutomationScanners } from "./services/automation/index.js";
import { ensureAutomationDefaults } from "./services/automation/rules.js";

async function main() {
  await prisma.$connect();
  await ensureConnectionRows();
  const addedPermissions = await syncNewPermissions();
  if (addedPermissions.length) logger.info({ permissions: addedPermissions }, "Added new permissions to the default roles");
  await ensureDefaultRules();
  await ensureAutomationDefaults();
  registerAiJobs();
  registerFollowUpJobs();
  startRedis();
  const app = createApp();
  const server = http.createServer(app);
  initSocket(server);
  const reminders = startReminderScheduler();
  const jobs = startJobWorker();
  const scanners = startAutomationScanners();
  server.listen(env.PORT, () => logger.info(`LWE CRM API listening on :${env.PORT} (docs: /api/docs)`));

  const shutdown = (signal: string) => {
    logger.info(`${signal} received, shutting down`);
    clearInterval(reminders);
    clearInterval(jobs);
    clearInterval(scanners);
    void flushAutomationEvents();
    stopRedis();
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
