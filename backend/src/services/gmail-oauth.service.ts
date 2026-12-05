import crypto from "node:crypto";
import { env } from "../config/env.js";
import { prisma } from "../config/prisma.js";
import { getCredentials, verifyConnection } from "./integration.service.js";
import { decryptJson, encryptJson, sha256 } from "../utils/crypto.js";
import { ApiError } from "../utils/errors.js";
import { providerFetch } from "../integrations/http.js";
import { gmailAdapter } from "../integrations/gmail.js";

const gmailCallbackUrl = () => `${env.PUBLIC_API_URL.replace(/\/$/, "")}/api/channels/gmail/oauth/callback`;

export async function beginGmailOAuth(userId: string) {
  const { creds } = await getCredentials("GMAIL");
  if (!creds.clientId || !creds.clientSecret) {
    throw ApiError.badRequest("Save your Google OAuth client ID and secret before connecting Gmail");
  }
  const state = crypto.randomBytes(32).toString("base64url");
  const codeVerifier = crypto.randomBytes(48).toString("base64url");
  await prisma.oAuthState.deleteMany({ where: { expiresAt: { lte: new Date() } } });
  await prisma.oAuthState.create({
    data: {
      stateHash: sha256(state),
      codeVerifierEncrypted: encryptJson({ codeVerifier }),
      userId,
      expiresAt: new Date(Date.now() + 10 * 60_000),
    },
  });

  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.search = new URLSearchParams({
    client_id: creds.clientId,
    redirect_uri: gmailCallbackUrl(),
    response_type: "code",
    scope: "https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.send",
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
    state,
    code_challenge: crypto.createHash("sha256").update(codeVerifier).digest("base64url"),
    code_challenge_method: "S256",
  }).toString();
  return url.toString();
}

async function consumeState(state: string) {
  return prisma.$transaction(async (tx) => {
    const row = await tx.oAuthState.findUnique({ where: { stateHash: sha256(state) } });
    if (!row || row.expiresAt <= new Date()) return null;
    const deleted = await tx.oAuthState.deleteMany({ where: { id: row.id, expiresAt: { gt: new Date() } } });
    return deleted.count === 1 ? row : null;
  });
}

export async function completeGmailOAuth(code: string, state: string) {
  const oauthState = await consumeState(state);
  if (!oauthState) throw ApiError.badRequest("Gmail authorization state is invalid or expired. Start the connection again.");
  const { codeVerifier } = decryptJson<{ codeVerifier: string }>(oauthState.codeVerifierEncrypted) ?? {};
  if (!codeVerifier) throw ApiError.badRequest("Gmail authorization could not be completed. Start the connection again.");
  const { creds } = await getCredentials("GMAIL");
  if (!creds.clientId || !creds.clientSecret) throw ApiError.badRequest("Google OAuth client credentials are no longer configured");

  let token: { access_token?: string; refresh_token?: string };
  try {
    token = await providerFetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: creds.clientId,
        client_secret: creds.clientSecret,
        redirect_uri: gmailCallbackUrl(),
        grant_type: "authorization_code",
        code_verifier: codeVerifier,
      }),
    }, { retries: 0 });
  } catch {
    throw ApiError.badRequest("Google rejected the authorization. Check the OAuth callback URL and retry Gmail connection.");
  }

  const refreshToken = token.refresh_token || creds.refreshToken;
  if (!token.access_token || !refreshToken) {
    throw ApiError.badRequest("Google did not return a refresh token. Reconnect and approve offline Gmail access.");
  }
  const nextCreds = { ...creds, refreshToken };
  const profile = await gmailAdapter.verify(nextCreds);
  if (!profile.ok) throw ApiError.badRequest(profile.error ?? "Gmail authorization could not be verified");
  await prisma.channelConnection.update({
    where: { channel: "GMAIL" },
    data: {
      credentialsEncrypted: encryptJson({ ...nextCreds, address: profile.displayName ?? creds.address ?? "" }),
      status: "PENDING",
    },
  });
  return verifyConnection("GMAIL");
}

export function gmailOAuthReturnUrl(result: "connected" | "failed", reason?: string) {
  const origin = env.corsOrigins.find((value) => value.startsWith("https://")) ?? env.corsOrigins[0] ?? env.PUBLIC_API_URL;
  const url = new URL("/settings", origin);
  url.searchParams.set("tab", "channels");
  url.searchParams.set("gmail", result);
  if (reason) url.searchParams.set("reason", reason);
  return url.toString();
}

