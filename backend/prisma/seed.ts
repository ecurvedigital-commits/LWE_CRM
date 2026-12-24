/**
 * Base seed – safe for production. Idempotent.
 * Creates roles, permissions, default lead sources, the treatment catalogue,
 * channel connection rows, and the first Super Admin (from SEED_ADMIN_* env vars).
 * It creates NO patients, leads or conversations.
 */
import "dotenv/config";
import bcrypt from "bcryptjs";
import { PrismaClient, type Channel } from "@prisma/client";
import { PERMISSIONS, ROLES } from "../src/config/permissions.js";

const prisma = new PrismaClient();

export const LEAD_SOURCES: { name: string; channel: Channel }[] = [
  { name: "WhatsApp", channel: "WHATSAPP" },
  { name: "Instagram", channel: "INSTAGRAM" },
  { name: "Facebook / Meta Ads", channel: "FACEBOOK" },
  { name: "Instagram Ads", channel: "INSTAGRAM" },
  { name: "Gmail", channel: "GMAIL" },
  { name: "Phone", channel: "PHONE" },
  { name: "Website", channel: "WEBSITE" },
  { name: "Referral", channel: "REFERRAL" },
  { name: "Walk-in", channel: "WALK_IN" },
];

export const TREATMENTS: { name: string; category: string; avgCostInr: number }[] = [
  { name: "Total Knee Replacement", category: "Orthopaedics", avgCostInr: 450000 },
  { name: "Hip Replacement", category: "Orthopaedics", avgCostInr: 520000 },
  { name: "Spine Surgery", category: "Neurosurgery", avgCostInr: 650000 },
  { name: "Brain Tumour Surgery", category: "Neurosurgery", avgCostInr: 900000 },
  { name: "Cancer Chemotherapy", category: "Oncology", avgCostInr: 600000 },
  { name: "Radiation Therapy", category: "Oncology", avgCostInr: 550000 },
  { name: "Coronary Bypass (CABG)", category: "Cardiac", avgCostInr: 480000 },
  { name: "Angioplasty", category: "Cardiac", avgCostInr: 300000 },
  { name: "Valve Replacement", category: "Cardiac", avgCostInr: 700000 },
  { name: "IVF", category: "Gynaecology", avgCostInr: 250000 },
  { name: "Hysterectomy", category: "Gynaecology", avgCostInr: 200000 },
  { name: "Kidney Transplant", category: "Transplant", avgCostInr: 1400000 },
  { name: "Liver Transplant", category: "Transplant", avgCostInr: 2800000 },
  { name: "Bone Marrow Transplant", category: "Haematology", avgCostInr: 2200000 },
  { name: "Bariatric Surgery", category: "General Surgery", avgCostInr: 400000 },
  { name: "Gallbladder Removal", category: "General Surgery", avgCostInr: 150000 },
  { name: "Cataract Surgery", category: "Ophthalmology", avgCostInr: 60000 },
  { name: "Dialysis", category: "Nephrology", avgCostInr: 120000 },
];

async function main() {
  for (const [key, description] of Object.entries(PERMISSIONS)) {
    await prisma.permission.upsert({ where: { key }, update: { description }, create: { key, description } });
  }
  const perms = await prisma.permission.findMany();
  for (const [key, def] of Object.entries(ROLES)) {
    const role = await prisma.role.upsert({ where: { key }, update: { name: def.name, level: def.level, description: def.description }, create: { key, name: def.name, level: def.level, description: def.description } });
    await prisma.rolePermission.deleteMany({ where: { roleId: role.id } });
    await prisma.rolePermission.createMany({ data: def.permissions.map((p) => ({ roleId: role.id, permissionId: perms.find((x) => x.key === p)!.id })) });
  }
  for (const s of LEAD_SOURCES) await prisma.leadSource.upsert({ where: { name: s.name }, update: {}, create: s });
  for (const t of TREATMENTS) await prisma.treatment.upsert({ where: { name: t.name }, update: {}, create: t });
  for (const channel of ["WHATSAPP", "INSTAGRAM", "FACEBOOK", "GMAIL", "PHONE"] as Channel[]) {
    await prisma.channelConnection.upsert({ where: { channel }, update: {}, create: { channel } });
  }

  // Default follow-up schedule (editable in Settings › AI Assistant). Only when no rules exist yet.
  if ((await prisma.followUpRule.count()) === 0) {
    await prisma.followUpRule.createMany({
      data: [
        ...[1, 3, 7, 14].map((dayOffset) => ({ kind: "NO_REPLY" as const, dayOffset, templatePurpose: "FOLLOW_UP" as const })),
        { kind: "MARK_DORMANT" as const, dayOffset: 15 },
        { kind: "MARK_DEAD" as const, dayOffset: 30 },
        ...[30, 60, 90].map((dayOffset) => ({ kind: "RE_ENGAGE" as const, dayOffset, templatePurpose: "RE_ENGAGEMENT" as const })),
      ],
    });
  }
  await prisma.aiSettings.upsert({ where: { id: "default" }, update: {}, create: { id: "default" } });

  const email = (process.env.SEED_ADMIN_EMAIL ?? "").trim().toLowerCase();
  const password = process.env.SEED_ADMIN_PASSWORD ?? "";
  if (email && password) {
    if (password.length < 6) throw new Error("SEED_ADMIN_PASSWORD must be at least 6 characters");
    const role = await prisma.role.findUniqueOrThrow({ where: { key: "SUPER_ADMIN" } });
    const existing = await prisma.user.findUnique({ where: { email } });
    if (!existing) {
      const passwordHash = await bcrypt.hash(password, 12);
      await prisma.user.create({ data: { email, name: process.env.SEED_ADMIN_NAME ?? "Admin User", roleId: role.id, passwordHash } });
      console.log(`✔ Super Admin created: ${email}`);
    } else if (process.env.SEED_ADMIN_RESET_PASSWORD === "true") {
      const passwordHash = await bcrypt.hash(password, 12);
      await prisma.user.update({ where: { email }, data: { passwordHash } });
      console.log(`✔ Super Admin password reset: ${email}`);
    } else {
      console.log(`• Super Admin already exists: ${email} (password unchanged; set SEED_ADMIN_RESET_PASSWORD=true to reset)`);
    }
  } else {
    console.log("• SEED_ADMIN_EMAIL / SEED_ADMIN_PASSWORD not set – no admin user created");
  }
  // Built-in automation rules and their message templates (idempotent; the server also runs this at boot).
  const automation = await import("../src/services/automation/rules.js");
  const shared = await import("../src/config/prisma.js");
  try {
    await automation.ensureAutomationDefaults();
    console.log("✔ Automation rules and templates ensured");
  } finally {
    await shared.prisma.$disconnect();
  }
  console.log("✔ Base seed complete (roles, permissions, sources, treatments, channels, automations)");
}

main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
