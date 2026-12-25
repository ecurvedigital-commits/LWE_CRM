import type { Message, Prisma } from "@prisma/client";
import { prisma } from "../config/prisma.js";
import { parseEmailSource, type EmailContent } from "../integrations/email-content.js";
import { fetchEmailSource } from "../integrations/gmail.js";
import { getCredentials, isConnected } from "./integration.service.js";

/** Larger emails (big embedded pictures) are read from the mailbox each time instead of filling the database. */
const MAX_STORED_BYTES = 1_000_000;

// One mailbox connection at a time: mail servers limit how many may be open.
let queue: Promise<unknown> = Promise.resolve();
function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const run = queue.then(work, work);
  queue = run.catch(() => undefined);
  return run;
}

/** The original message from the mailbox; null when it is no longer there or the inbox is not connected. */
export async function emailSource(m: Pick<Message, "externalId">): Promise<Buffer | null> {
  const id = m.externalId;
  if (!id || !(await isConnected("GMAIL"))) return null;
  const { creds } = await getCredentials("GMAIL");
  return inTurn(() => fetchEmailSource(creds, id));
}

/** The email as it was sent. Kept after the first read, so it opens instantly and survives deletion from the mailbox. */
export async function emailContent(m: Pick<Message, "id" | "externalId" | "email">): Promise<EmailContent | null> {
  if (m.email) return m.email as unknown as EmailContent;
  const source = await emailSource(m);
  if (!source) return null;
  const content = await parseEmailSource(source);
  if (Buffer.byteLength(JSON.stringify(content)) <= MAX_STORED_BYTES) {
    // PostgreSQL JSON cannot hold NUL characters.
    const clean = JSON.parse(JSON.stringify(content).replace(/\\u0000/g, "")) as Prisma.InputJsonValue;
    await prisma.message.update({ where: { id: m.id }, data: { email: clean } });
  }
  return content;
}
