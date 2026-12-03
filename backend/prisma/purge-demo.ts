/**
 * Removes everything created by seed-demo.ts: demo patients/leads/conversations (isDemo = true),
 * demo users (@demo.lwecrm.local), "[Demo]" campaigns and the demo hospitals (only if unused).
 */
import "dotenv/config";
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();
const DEMO_HOSPITALS = ["Apex Multispeciality Hospital", "Sunrise Heart Institute", "Lotus Cancer & Research Centre", "Riverside Transplant Hospital", "Greenfield Women & Fertility Clinic", "Northstar Spine & Neuro Centre"];

async function main() {
  const conv = await prisma.conversation.deleteMany({ where: { isDemo: true } });
  const leads = await prisma.lead.deleteMany({ where: { isDemo: true } });
  const patients = await prisma.patient.deleteMany({ where: { isDemo: true, leads: { none: {} } } });
  await prisma.campaign.deleteMany({ where: { name: { startsWith: "[Demo]" }, leads: { none: {} } } });
  for (const name of DEMO_HOSPITALS) {
    const h = await prisma.hospital.findUnique({ where: { name }, include: { _count: { select: { arrivals: true, treatmentPlans: true, visaLetters: true } } } });
    if (h && !h._count.arrivals && !h._count.treatmentPlans && !h._count.visaLetters) {
      await prisma.doctor.deleteMany({ where: { hospitalId: h.id } });
      await prisma.hospital.delete({ where: { id: h.id } });
    }
  }
  const users = await prisma.user.deleteMany({ where: { email: { endsWith: "@demo.lwecrm.local" } } });
  console.log(`✔ Removed demo data: ${leads.count} leads, ${patients.count} patients, ${conv.count} conversations, ${users.count} users`);
}

main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
