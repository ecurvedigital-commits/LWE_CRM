import type { Prisma, PrismaClient } from "@prisma/client";

type Tx = PrismaClient | Prisma.TransactionClient;

const PREFIX = { lead: "LD", patient: "PT", receipt: "RC", invoice: "INV" } as const;

/** Atomically increments a named counter and returns a padded code, e.g. LD-000042, RC-000007, INV-000003. */
export async function nextCode(tx: Tx, key: keyof typeof PREFIX): Promise<string> {
  const rows = await tx.$queryRaw<{ value: number }[]>`
    INSERT INTO "Sequence" ("key", "value") VALUES (${key}, 1)
    ON CONFLICT ("key") DO UPDATE SET "value" = "Sequence"."value" + 1
    RETURNING "value"`;
  return `${PREFIX[key]}-${String(rows[0].value).padStart(6, "0")}`;
}
