import type { Prisma, PrismaClient } from "@prisma/client";

type Tx = PrismaClient | Prisma.TransactionClient;

/** Atomically increments a named counter and returns a padded code, e.g. LD-000042. */
export async function nextCode(tx: Tx, key: "lead" | "patient"): Promise<string> {
  const rows = await tx.$queryRaw<{ value: number }[]>`
    INSERT INTO "Sequence" ("key", "value") VALUES (${key}, 1)
    ON CONFLICT ("key") DO UPDATE SET "value" = "Sequence"."value" + 1
    RETURNING "value"`;
  const prefix = key === "lead" ? "LD" : "PT";
  return `${prefix}-${String(rows[0].value).padStart(6, "0")}`;
}
