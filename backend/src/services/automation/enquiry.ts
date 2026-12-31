import { prisma } from "../../config/prisma.js";
import { detectQueryTopic, isPersonalGreeting, type QueryTopic } from "./message-topic.js";

const latestMessages = (leadId: string) => prisma.message.findMany({
  where: { direction: "INBOUND", kind: { not: "CALL_LOG" }, conversation: { leadId } },
  orderBy: { createdAt: "desc" }, take: 20, select: { body: true, kind: true, attachments: true },
});

/** A chat message that only greets. Emails and messages with files always say more than that. */
export const isBareGreeting = (m: { body: string; kind: string; attachments: unknown }) =>
  m.kind === "TEXT" && !(Array.isArray(m.attachments) && m.attachments.length) && isPersonalGreeting(m.body);

/** What the patient has asked so far: nothing but greetings (left for a person), or the topic an acknowledgement must match. */
export async function enquirySoFar(leadId: string): Promise<{ onlyGreeting: boolean; topic: QueryTopic }> {
  const [lead, messages] = await Promise.all([
    prisma.lead.findUnique({ where: { id: leadId }, select: { enquiry: true, notes: true, treatmentId: true } }),
    latestMessages(leadId),
  ]);
  const onlyGreeting = messages.length ? messages.every(isBareGreeting) : isPersonalGreeting(lead?.enquiry);
  // What they wrote decides; the enquiry details only help when the messages do not say.
  const said = messages.map((m) => m.body).join("\n");
  let topic = detectQueryTopic(said);
  if (topic === "general") topic = detectQueryTopic([said, lead?.enquiry, lead?.notes].filter(Boolean).join("\n"));
  const nothingSaid = !said.trim() && !lead?.enquiry?.trim();
  if (topic === "general" && (lead?.treatmentId || nothingSaid)) topic = "treatment";
  return { onlyGreeting, topic };
}
