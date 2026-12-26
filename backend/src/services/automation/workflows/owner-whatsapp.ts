import { prisma } from "../../../config/prisma.js";
import { getAdapter } from "../../../integrations/registry.js";
import { sendWhatsAppTemplate } from "../../../integrations/whatsapp.js";
import { getCredentials, isConnected } from "../../integration.service.js";
import { PermanentJobError } from "../../job-queue.service.js";

/** WhatsApp messages from the connected business number to the owner (lead alerts, daily report). */

const WINDOW_MS = 24 * 3_600_000;
export const digits = (v?: string | null) => (v ?? "").replace(/\D/g, "");

/** One line without the characters Meta refuses in template values (line breaks, tabs, long runs of spaces). */
export const oneLine = (v: string, max: number) => {
  const s = v.replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
};

/** WhatsApp accepts free text only within 24 hours of the recipient's last message to the business number. */
async function windowOpen(to: string) {
  const last = await prisma.message.findFirst({
    where: { direction: "INBOUND", createdAt: { gt: new Date(Date.now() - WINDOW_MS) }, conversation: { channel: "WHATSAPP", externalThreadId: { in: [digits(to), `+${digits(to)}`] } } },
    select: { id: true },
  });
  return !!last;
}

/**
 * Sends `text`, or the approved template outside the 24-hour window. `preferText`: use the full text whenever the
 * window allows it, because the template holds only a summary.
 */
export async function sendOwnerWhatsApp(to: string, text: string, template: { name: string; language: string; params: string[] }, preferText = false) {
  if (!(await isConnected("WHATSAPP"))) throw new PermanentJobError("WhatsApp is not connected in Settings › Channels");
  const { creds } = await getCredentials("WHATSAPP");
  const useTemplate = !!template.name && !(preferText && (await windowOpen(to)));
  if (useTemplate) return void (await sendWhatsAppTemplate(creds, to, template));
  if (!(await windowOpen(to))) {
    throw new PermanentJobError("WhatsApp needs an approved template: this number has not messaged the business number in the last 24 hours");
  }
  await getAdapter("WHATSAPP")!.send!(creds, { threadId: digits(to), contactHandle: to }, text);
}
