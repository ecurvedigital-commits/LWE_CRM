import type { Channel, MessageKind } from "@prisma/client";

export type Credentials = Record<string, string>;

export interface CredentialField {
  key: string;
  label: string;
  secret: boolean;
  envVar: string;
  help?: string;
  type?: "text" | "boolean";
  defaultValue?: string;
  /** Not needed to send/receive through the provider API (e.g. webhook secrets, Gmail address). */
  optional?: boolean;
}

/** A message received from any provider, normalised for the inbox. */
export interface InboundMessage {
  channel: Channel;
  direction?: "INBOUND" | "OUTBOUND";
  externalEventId: string; // provider message id – used for dedupe
  threadId: string; // provider conversation key
  contactName: string;
  contactHandle?: string;
  phone?: string;
  email?: string;
  instagramHandle?: string;
  facebookPsid?: string;
  body: string;
  kind?: MessageKind;
  subject?: string;
  attachments?: { name: string; mimeType?: string; url?: string; providerMediaId?: string; providerMessageId?: string }[];
  timestamp: Date;
  /** Shown in the chat but not something to answer (a reaction, a deleted message, a number change). */
  noReply?: boolean;
  /** Why WhatsApp sent no content (Meta error code and message type); kept in the webhook log. */
  withheld?: { code?: number; type?: string };
  /** Imported chat history (WhatsApp coexistence): stored without creating leads, unread counts or notifications. */
  historical?: boolean;
}

/** A lead form submission (Meta Lead Ads, website forms…). */
export interface InboundLead {
  channel: Channel;
  externalRef: string;
  fullName: string;
  email?: string;
  phone?: string;
  country?: string;
  campaignExternalId?: string;
  campaignName?: string;
  enquiry?: string;
  /** When the person submitted the form (imported earlier leads keep their original date). */
  submittedAt?: Date;
}

export interface StatusUpdate {
  externalId?: string;
  status: "SENT" | "DELIVERED" | "READ" | "FAILED";
  error?: string;
  channel?: Channel;
  threadId?: string;
  timestamp?: Date;
}

export interface VerifyResult {
  ok: boolean;
  accountId?: string;
  displayName?: string;
  error?: string;
}

export interface OutboundTarget {
  threadId: string;
  contactHandle?: string | null;
  subject?: string | null;
  /** Send the subject exactly as given (no "Re:"): the user typed it, or this email starts a new thread. */
  exactSubject?: boolean;
  /** Ready-made HTML for an email (reports). Without it the HTML part is made from the text. */
  html?: string;
  /** Pictures shown inside the HTML (cid:…), never listed as attachments. */
  inlineImages?: InlineImage[];
  /** Marks a report sent by the system, so no mailbox (ours included) answers it automatically. */
  autoSubmitted?: boolean;
}
export const AUTO_SUBMITTED_HEADER = { "Auto-Submitted": "auto-replied" };

export interface InlineImage { cid: string; filename: string; contentType: string; content: Buffer }
/** File name of our logo inside emails. Patients' replies quote it, so incoming files with this name are ignored. */
export const BRAND_LOGO_NAME = "lwe-brand-logo.png";

export interface OutboundAttachment {
  path: string;
  name: string;
  mimeType: string;
  size: number;
  /** Instagram only: a short-lived public link Meta downloads the file from (Instagram has no upload API). */
  url?: string;
}

export interface ChannelAdapter {
  channel: Channel;
  label: string;
  credentialFields: CredentialField[];
  webhookPath: string;
  docsUrl: string;
  /** Overrides "every required field is set" when a channel accepts alternative sets of credentials. */
  isComplete?(creds: Credentials): boolean;
  /** Calls the real provider API with the credentials. Never fakes success. */
  verify(creds: Credentials): Promise<VerifyResult>;
  /** Sends an outbound message. Throws IntegrationError on failure. */
  send?(creds: Credentials, to: OutboundTarget, body: string, attachments?: OutboundAttachment[]): Promise<{ externalId: string }>;
}

export class IntegrationError extends Error {
  constructor(message: string, public retryable = false, public status?: number) {
    super(message);
  }
}
