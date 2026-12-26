// Sets the test configuration first: the seed below needs it where there is no .env file (GitHub Actions).
import "./env.js";
import { execSync } from "node:child_process";
import { PrismaClient } from "@prisma/client";

const TEST_URL = process.env.TEST_DATABASE_URL ?? "postgresql://lwe:lwe_dev_password@localhost:5432/lwe_crm_test?schema=public";

/**
 * Prepares the dedicated test database: applies migrations, empties all CRM tables,
 * then loads the base seed (roles, permissions, sources, treatments).
 * Guarded so it can only ever touch a database whose name contains "test".
 */
export default async function setup() {
  const dbName = new URL(TEST_URL).pathname.slice(1);
  if (!/test/i.test(dbName)) throw new Error(`Refusing to prepare database "${dbName}" – its name must contain "test"`);
  const env = { ...process.env, DATABASE_URL: TEST_URL, SEED_ADMIN_EMAIL: "" };
  execSync("npx prisma migrate deploy", { env, stdio: "ignore" });

  const prisma = new PrismaClient({ datasources: { db: { url: TEST_URL } } });
  const tables = await prisma.$queryRaw<{ tablename: string }[]>`SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  if (tables.length) await prisma.$executeRawUnsafe(`TRUNCATE ${tables.map((t) => `"${t.tablename}"`).join(", ")} RESTART IDENTITY CASCADE`);
  await prisma.$disconnect();

  execSync("npx tsx prisma/seed.ts", { env, stdio: "ignore" });
}
