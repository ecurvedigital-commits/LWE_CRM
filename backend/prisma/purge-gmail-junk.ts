/**
 * Hides Gmail conversations that automated mail opened before the inbox filter existed (Google alerts,
 * newsletters, no-reply notifications, auto-acknowledgements). Only threads nobody on the team has replied to
 * are touched. Nothing is deleted: the thread is unlinked from its lead (the inbox hides Gmail threads that are
 * not leads), and a NEW_LEAD lead opened by such a thread (with no other conversation) is moved to the bin.
 *
 *   npm run db:purge-gmail-junk            – list what would be hidden (nothing is changed)
 *   npm run db:purge-gmail-junk -- --apply – hide it
 */
import "dotenv/config";
import { PrismaClient } from "@prisma/client";
import { automatedReason } from "../src/integrations/email-filter.js";

const prisma = new PrismaClient();
const apply = process.argv.includes("--apply");

async function main() {
  const convs = await prisma.conversation.findMany({
    where: { channel: "GMAIL", isDemo: false, NOT: { externalThreadId: { startsWith: "new:" } } },
    select: {
      id: true, contactName: true, contactHandle: true, subject: true, leadId: true,
      messages: { orderBy: { createdAt: "asc" }, select: { direction: true, kind: true, body: true, senderUserId: true } },
    },
  });
  const junk: { id: string; leadId: string | null; label: string; reason: string }[] = [];
  for (const c of convs) {
    // A thread the team answered, or wrote in, is a real conversation.
    if (c.messages.some((m) => m.direction === "OUTBOUND" && m.kind !== "INTERNAL_NOTE")) continue;
    if (c.messages.some((m) => m.kind === "INTERNAL_NOTE")) continue;
    const first = c.messages.find((m) => m.direction === "INBOUND");
    const reason = automatedReason({ fromEmail: c.contactHandle ?? "", fromName: c.contactName, subject: c.subject, body: first?.body });
    if (reason) junk.push({ id: c.id, leadId: c.leadId, label: `${c.contactName} <${c.contactHandle}> – ${c.subject ?? ""}`.slice(0, 140), reason });
  }

  const junkIds = new Set(junk.map((j) => j.id));
  const leadIds = [...new Set(junk.map((j) => j.leadId).filter((id): id is string => !!id))];
  const leads = await prisma.lead.findMany({
    where: { id: { in: leadIds }, deletedAt: null, status: "NEW_LEAD", channel: "GMAIL" },
    select: { id: true, code: true, conversations: { select: { id: true } } },
  });
  const binLeads = leads.filter((l) => l.conversations.every((c) => junkIds.has(c.id)));

  for (const j of junk) console.log(`  ✗ ${j.label}  [${j.reason}]`);
  console.log(`\n${junk.length} of ${convs.length} Gmail conversations are automated mail; ${binLeads.length} lead(s) they opened: ${binLeads.map((l) => l.code).join(", ") || "none"}`);
  if (!apply) {
    console.log("Nothing changed. Run again with --apply to hide them.");
    return;
  }
  await prisma.$transaction([
    prisma.conversation.updateMany({ where: { id: { in: [...junkIds] } }, data: { leadId: null, lastInboundAt: null, unreadCount: 0, status: "RESOLVED" } }),
    prisma.lead.updateMany({ where: { id: { in: binLeads.map((l) => l.id) } }, data: { deletedAt: new Date() } }),
  ]);
  console.log(`✔ Hid ${junk.length} conversations (none deleted) and moved ${binLeads.length} leads to the bin.`);
}

main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
