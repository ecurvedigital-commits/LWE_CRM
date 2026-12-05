import crypto from "node:crypto";

type GoogleJwk = { [key: string]: unknown; kid: string; kty: string; n: string; e: string; alg?: string };
type GoogleClaims = {
  iss?: string;
  aud?: string | string[];
  exp?: number;
  iat?: number;
  email?: string;
  email_verified?: boolean | string;
};

let jwksCache: { expiresAt: number; keys: GoogleJwk[] } | undefined;

async function googleKeys(): Promise<GoogleJwk[]> {
  if (jwksCache && jwksCache.expiresAt > Date.now()) return jwksCache.keys;
  const response = await fetch("https://www.googleapis.com/oauth2/v3/certs");
  if (!response.ok) throw new Error(`Google signing-key request failed (${response.status})`);
  const payload = await response.json() as { keys?: GoogleJwk[] };
  if (!Array.isArray(payload.keys)) throw new Error("Google signing keys are unavailable");
  const maxAge = Number(response.headers.get("cache-control")?.match(/max-age=(\d+)/i)?.[1] ?? 300);
  jwksCache = { keys: payload.keys, expiresAt: Date.now() + Math.max(60, maxAge) * 1000 };
  return jwksCache.keys;
}

export async function verifyGooglePubSubToken(token: string, audience: string, serviceAccountEmail: string) {
  const parts = token.split(".");
  if (parts.length !== 3) return false;
  let header: { alg?: string; kid?: string };
  let claims: GoogleClaims;
  try {
    header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8")) as { alg?: string; kid?: string };
    claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as GoogleClaims;
  } catch {
    return false;
  }
  if (header.alg !== "RS256" || !header.kid) return false;
  if (!["https://accounts.google.com", "accounts.google.com"].includes(claims.iss ?? "")) return false;
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!audiences.includes(audience)) return false;
  const now = Math.floor(Date.now() / 1000);
  if (!claims.exp || claims.exp < now - 30 || (claims.iat && claims.iat > now + 30)) return false;
  if (claims.email_verified !== true && claims.email_verified !== "true") return false;
  if (claims.email?.toLowerCase() !== serviceAccountEmail.toLowerCase()) return false;

  const jwk = (await googleKeys()).find((key) => key.kid === header.kid);
  if (!jwk) return false;
  const publicKey = crypto.createPublicKey({ key: jwk, format: "jwk" });
  return crypto.verify("RSA-SHA256", Buffer.from(`${parts[0]}.${parts[1]}`), publicKey, Buffer.from(parts[2], "base64url"));
}
