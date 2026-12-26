import type { Channel } from "@prisma/client";
import { facebookAdapter } from "./facebook.js";
import { gmailAdapter } from "./gmail.js";
import { instagramAdapter } from "./instagram.js";
import { phoneAdapter } from "./phone.js";
import type { ChannelAdapter } from "./types.js";
import { websiteAdapter } from "./website.js";
import { whatsappAdapter } from "./whatsapp.js";

export const adapters: Partial<Record<Channel, ChannelAdapter>> = {
  WHATSAPP: whatsappAdapter,
  INSTAGRAM: instagramAdapter,
  FACEBOOK: facebookAdapter,
  GMAIL: gmailAdapter,
  PHONE: phoneAdapter,
  WEBSITE: websiteAdapter,
};

export const INTEGRATED_CHANNELS = Object.keys(adapters) as Channel[];
export const getAdapter = (c: Channel) => adapters[c];
