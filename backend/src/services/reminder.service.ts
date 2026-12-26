import { logger } from "../config/logger.js";
import { prisma } from "../config/prisma.js";
import { realtime } from "../realtime/socket.js";
import { planFollowUps } from "./followup-engine.service.js";
import { sendDueAutoMessages } from "./followup-message.service.js";
import { pollGmailIfNeeded, renewGmailWatchIfNeeded } from "./integration.service.js";
import { syncMetaIfNeeded } from "./meta-sync.service.js";
import { notify } from "./notification.service.js";

/** Sends one reminder per pending follow-up, 15 minutes before it is due (or immediately if overdue and never reminded). */
export async function sendDueReminders() {
  const soon = new Date(Date.now() + 15 * 60_000);
  const due = await prisma.followUp.findMany({
    where: { status: "PENDING", reminderSentAt: null, autoSend: false, dueAt: { lte: soon }, assignedToId: { not: null }, lead: { deletedAt: null } },
    include: { lead: { select: { id: true, code: true, patient: { select: { fullName: true } } } } },
    take: 200,
  });
  for (const fu of due) {
    await prisma.followUp.update({ where: { id: fu.id }, data: { reminderSentAt: new Date() } });
    const overdue = fu.dueAt < new Date();
    await notify(fu.assignedToId, {
      type: "followup.reminder",
      title: overdue ? "Follow-up overdue" : "Follow-up due soon",
      body: `${fu.lead.patient.fullName} (${fu.lead.code}) – ${fu.type.toLowerCase().replace("_", " ")} at ${fu.dueAt.toISOString()}`,
      link: "/follow-ups",
    });
    realtime.toUser(fu.assignedToId!, "followup:reminder", { id: fu.id, leadId: fu.lead.id, dueAt: fu.dueAt });
  }
  return due.length;
}

export function startReminderScheduler(intervalMs = 60_000) {
  let ticks = 0;
  const tick = () => {
    // Rule-based follow-ups (no reply, dormant, dead, re-engagement) are planned every 5 minutes.
    if (ticks++ % 5 === 0) planFollowUps().catch((err) => logger.error({ error: err instanceof Error ? err.message : "unknown error" }, "Follow-up planning failed"));
    sendDueReminders().catch((err) => logger.error({ err }, "Reminder job failed"));
    sendDueAutoMessages().catch((err) => logger.error({ err }, "Automatic follow-up job failed"));
    renewGmailWatchIfNeeded().catch((err) => logger.error({ error: err instanceof Error ? err.message : "unknown error" }, "Gmail watch renewal failed"));
    pollGmailIfNeeded().catch((err) => logger.error({ error: err instanceof Error ? err.message.slice(0, 300) : "unknown error" }, "Gmail polling failed"));
    syncMetaIfNeeded().catch((err) => logger.error({ error: err instanceof Error ? err.message.slice(0, 300) : "unknown error" }, "Meta auto sync failed"));
  };
  tick();
  return setInterval(tick, intervalMs);
}
