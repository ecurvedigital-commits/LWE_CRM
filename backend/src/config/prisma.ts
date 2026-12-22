import { PrismaClient } from "@prisma/client";

/**
 * Prisma opens (CPU cores × 2 + 1) connections per process by default. On hosts with many cores (Hostinger)
 * that exhausts a Supabase pooler (session mode allows 15 clients), so every query fails. Cap the pool unless
 * the URL sets its own limit, and mark Supabase's transaction pooler (port 6543) as PgBouncer so Prisma
 * does not use prepared statements there.
 */
function databaseUrl(raw = process.env.DATABASE_URL) {
  if (!raw) return undefined;
  try {
    const url = new URL(raw);
    if (!url.searchParams.has("connection_limit")) url.searchParams.set("connection_limit", "5");
    if (url.port === "6543" && url.hostname.endsWith(".pooler.supabase.com") && !url.searchParams.has("pgbouncer")) {
      url.searchParams.set("pgbouncer", "true");
    }
    return url.toString();
  } catch {
    return raw;
  }
}

const url = databaseUrl();

export const prisma = new PrismaClient({
  log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
  ...(url ? { datasources: { db: { url } } } : {}),
});
