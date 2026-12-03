/**
 * ⚠️  DEMO DATA – for local development and demos only. Never run against production.
 *
 * Generates fictitious patients, leads, conversations, follow-ups and arrivals so the
 * dashboards have something to show. Every generated patient/lead/conversation has
 * isDemo = true, demo users use the @demo.lwecrm.local domain, and the UI shows a
 * "Demo data" banner while such records exist. Remove it all with `npm run db:purge-demo`.
 *
 * Run `npm run db:seed` first (roles, sources, treatments).
 */
import "dotenv/config";
import bcrypt from "bcryptjs";
import { PrismaClient, type Channel, type LeadStatus, type Prisma } from "@prisma/client";

const prisma = new PrismaClient();
if (process.env.NODE_ENV === "production" && process.env.ALLOW_DEMO_SEED !== "1") {
  console.error("Refusing to load demo data with NODE_ENV=production (set ALLOW_DEMO_SEED=1 to override).");
  process.exit(1);
}

// Deterministic PRNG so every run produces the same data set.
let seed = 20261202;
const rand = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
const pick = <T>(arr: T[]) => arr[Math.floor(rand() * arr.length)];
const weighted = <T>(items: [T, number][]) => { const t = items.reduce((s, [, w]) => s + w, 0); let r = rand() * t; for (const [v, w] of items) { if ((r -= w) <= 0) return v; } return items[0][0]; };
const between = (a: number, b: number) => a + Math.floor(rand() * (b - a + 1));

export const DEMO_EMAIL_DOMAIN = "demo.lwecrm.local";
export const DEMO_HOSPITALS = [
  { name: "Apex Multispeciality Hospital", city: "New Delhi", state: "Delhi", departments: ["Orthopaedics", "Cardiac", "Oncology", "Neurosurgery"], accreditations: ["JCI", "NABH"] },
  { name: "Sunrise Heart Institute", city: "Gurugram", state: "Haryana", departments: ["Cardiac", "Cardiothoracic Surgery"], accreditations: ["NABH"] },
  { name: "Lotus Cancer & Research Centre", city: "Mumbai", state: "Maharashtra", departments: ["Oncology", "Haematology", "Radiation"], accreditations: ["JCI"] },
  { name: "Riverside Transplant Hospital", city: "Chennai", state: "Tamil Nadu", departments: ["Transplant", "Nephrology", "Hepatology"], accreditations: ["JCI", "NABH"] },
  { name: "Greenfield Women & Fertility Clinic", city: "Hyderabad", state: "Telangana", departments: ["Gynaecology", "IVF"], accreditations: ["NABH"] },
  { name: "Northstar Spine & Neuro Centre", city: "Bengaluru", state: "Karnataka", departments: ["Neurosurgery", "Orthopaedics"], accreditations: [] },
];

const COUNTRIES: [string, string, number][] = [
  ["Mozambique", "+258", 18], ["Ethiopia", "+251", 12], ["Ghana", "+233", 10], ["Cameroon", "+237", 7], ["Kenya", "+254", 12],
  ["Liberia", "+231", 4], ["Zambia", "+260", 7], ["Nigeria", "+234", 16], ["Tanzania", "+255", 8], ["Uganda", "+256", 6],
];
const FIRST = ["Maria", "Abel", "Grace", "Jean", "Fatima", "Daniel", "Sarah", "Peter", "John", "Ana", "Joseph", "Esther", "Samuel", "Ruth", "David", "Mercy", "Kwame", "Amina", "Tendai", "Chipo", "Ibrahim", "Halima", "Moses", "Faith", "Paulo", "Lucia", "Emmanuel", "Blessing", "Yohannes", "Selam"];
const LAST = ["Mabunda", "Kebede", "Asante", "Mbarga", "Okafor", "Kamau", "Banda", "Mwale", "Tembo", "Nkosi", "Mensah", "Bekele", "Otieno", "Phiri", "Moyo", "Adeyemi", "Kariuki", "Sitoe", "Chanda", "Wanjiru"];
// Monthly volume for 2026 (Jan → Dec), growing like a real acquisition ramp.
const MONTHLY = [150, 168, 196, 224, 252, 276, 296, 324, 362, 413, 489, 40];
const CHANNEL_MIX: [Channel, number][] = [["WHATSAPP", 38], ["INSTAGRAM", 25], ["FACEBOOK", 20], ["GMAIL", 11], ["PHONE", 6]];
const DROP_REASONS = ["Chose another provider", "Cost too high", "Not reachable", "Treatment available locally", "Visa issues", "Medical condition not suitable"];

function statusForAge(days: number): LeadStatus {
  if (days < 3) return weighted<LeadStatus>([["NEW_LEAD", 60], ["CONTACTED", 30], ["REPORTS_PENDING", 10]]);
  if (days < 14) return weighted<LeadStatus>([["NEW_LEAD", 8], ["CONTACTED", 22], ["REPORTS_PENDING", 30], ["REPORTS_RECEIVED", 12], ["TP_PENDING", 12], ["TP_SHARED", 6], ["DROPPED", 4], ["INVALID", 6]]);
  if (days < 45) return weighted<LeadStatus>([["CONTACTED", 6], ["REPORTS_PENDING", 16], ["REPORTS_RECEIVED", 6], ["TP_PENDING", 14], ["TP_SHARED", 16], ["VIL_PENDING", 9], ["VIL_SHARED", 6], ["ARRIVAL", 3], ["DROPPED", 14], ["INVALID", 10]]);
  return weighted<LeadStatus>([["REPORTS_PENDING", 6], ["TP_SHARED", 10], ["VIL_PENDING", 4], ["VIL_SHARED", 5], ["ARRIVAL", 3], ["TREATMENT_IN_PROGRESS", 3], ["TREATMENT_DONE", 18], ["DROPPED", 33], ["INVALID", 18]]);
}

async function main() {
  const sources = await prisma.leadSource.findMany();
  const treatments = await prisma.treatment.findMany();
  if (!sources.length || !treatments.length) throw new Error("Run `npm run db:seed` first.");
  if (await prisma.lead.count({ where: { isDemo: true } })) {
    console.log("Demo data already present – run `npm run db:purge-demo` first to regenerate.");
    return;
  }

  // ── Demo team (one user per role) ──
  const roles = await prisma.role.findMany();
  const password = await bcrypt.hash(process.env.DEMO_USER_PASSWORD ?? "Demo@12345", 12);
  const team: { name: string; email: string; role: string }[] = [
    { name: "Admin User", email: "admin", role: "ADMIN" },
    { name: "Ritika Sharma", email: "director", role: "SALES_DIRECTOR" },
    { name: "Arjun Mehta", email: "manager", role: "SALES_MANAGER" },
    { name: "Dr. Sushmita", email: "sushmita", role: "SALES_EXECUTIVE" },
    { name: "Executive 1", email: "exec1", role: "SALES_EXECUTIVE" },
    { name: "Executive 2", email: "exec2", role: "SALES_EXECUTIVE" },
    { name: "Priya Nair", email: "coordinator", role: "PATIENT_COORDINATOR" },
  ];
  const users: Awaited<ReturnType<typeof prisma.user.upsert>>[] = [];
  for (const t of team) {
    users.push(await prisma.user.upsert({
      where: { email: `${t.email}@${DEMO_EMAIL_DOMAIN}` },
      update: {},
      create: { name: t.name, email: `${t.email}@${DEMO_EMAIL_DOMAIN}`, passwordHash: password, roleId: roles.find((r) => r.key === t.role)!.id },
    }));
  }
  const sellers = users.filter((_, i) => [3, 4, 5].includes(i));
  const coordinator = users[6];

  // ── Hospitals & doctors ──
  const hospitals: Awaited<ReturnType<typeof prisma.hospital.upsert>>[] = [];
  for (const h of DEMO_HOSPITALS) {
    const tIds = treatments.filter((t) => h.departments.some((d) => t.category.includes(d) || d.includes(t.category))).map((t) => ({ id: t.id }));
    hospitals.push(await prisma.hospital.upsert({ where: { name: h.name }, update: {}, create: { ...h, country: "India", address: `${h.city}, India`, phone: "+91 11 0000 0000", status: "ACTIVE", treatments: { connect: tIds } } }));
  }
  const specs = ["Orthopaedic Surgeon", "Cardiothoracic Surgeon", "Medical Oncologist", "Neurosurgeon", "Transplant Surgeon", "Fertility Specialist", "Interventional Cardiologist", "Nephrologist"];
  for (const [i, h] of hospitals.entries()) {
    for (let j = 0; j < 3; j++) {
      const name = `Dr. ${pick(["A.", "R.", "S.", "K.", "M.", "P."])} ${pick(["Kapoor", "Iyer", "Reddy", "Gupta", "Menon", "Singh", "Rao", "Das"])}`;
      await prisma.doctor.upsert({ where: { hospitalId_name: { hospitalId: h.id, name } }, update: {}, create: { name, hospitalId: h.id, specialization: specs[(i * 3 + j) % specs.length], experienceYears: between(8, 30), availability: "Mon–Sat, 10:00–17:00", qualifications: "MBBS, MS" } });
    }
  }

  // ── Campaigns ──
  const campaigns: Awaited<ReturnType<typeof prisma.campaign.upsert>>[] = [];
  for (const c of [
    { name: "[Demo] Meta – Knee Replacement Africa", channel: "FACEBOOK" as Channel, budgetInr: 350000 },
    { name: "[Demo] Meta – Cancer Care East Africa", channel: "FACEBOOK" as Channel, budgetInr: 420000 },
    { name: "[Demo] Instagram – IVF Awareness", channel: "INSTAGRAM" as Channel, budgetInr: 180000 },
    { name: "[Demo] Instagram – Cardiac Second Opinion", channel: "INSTAGRAM" as Channel, budgetInr: 220000 },
  ]) campaigns.push(await prisma.campaign.upsert({ where: { name: c.name }, update: {}, create: { ...c, status: "ACTIVE", startDate: new Date("2026-01-01") } }));

  // ── Patients & leads ──
  const now = new Date("2026-12-02T10:00:00Z");
  const realNow = new Date();
  const anchor = realNow > now ? realNow : now;
  let leadSeq = (await prisma.sequence.findUnique({ where: { key: "lead" } }))?.value ?? 0;
  let patientSeq = (await prisma.sequence.findUnique({ where: { key: "patient" } }))?.value ?? 0;
  const usedPhones = new Set<string>();
  const patients: Prisma.PatientCreateManyInput[] = [];
  const leads: Prisma.LeadCreateManyInput[] = [];
  const activities: Prisma.LeadActivityCreateManyInput[] = [];

  MONTHLY.forEach((count, mi) => {
    for (let i = 0; i < count; i++) {
      const day = mi === 11 ? between(1, 2) : between(1, new Date(Date.UTC(2026, mi + 1, 0)).getUTCDate());
      const createdAt = new Date(Date.UTC(2026, mi, day, between(5, 19), between(0, 59)));
      if (createdAt > anchor) continue;
      const [country, cc] = weighted(COUNTRIES.map((c) => [c, c[2]] as [[string, string, number], number]));
      let phone: string;
      do { phone = `${cc}${between(600000000, 999999999)}`; } while (usedPhones.has(phone));
      usedPhones.add(phone);
      const first = pick(FIRST); const last = pick(LAST);
      const patientId = `demo_p_${patients.length + 1}`;
      const channel = weighted(CHANNEL_MIX);
      patients.push({
        id: patientId, code: `PT-${String(++patientSeq).padStart(6, "0")}`, fullName: `${first} ${last}`, phone, whatsappNumber: channel === "WHATSAPP" ? phone : null,
        email: channel === "GMAIL" || rand() < 0.4 ? `${first}.${last}.${patients.length + 1}@example.com`.toLowerCase() : null,
        country, city: null, gender: rand() < 0.5 ? "MALE" : "FEMALE", isDemo: true, createdAt,
      });
      const ageDays = (anchor.getTime() - createdAt.getTime()) / 86400000;
      const status = statusForAge(ageDays);
      const treatment = rand() < 0.92 ? pick(treatments) : null;
      const owner = rand() < 0.93 ? pick(sellers) : null;
      const responded = status !== "NEW_LEAD" || rand() < 0.3;
      const firstResponseAt = responded ? new Date(createdAt.getTime() + between(25, rand() < 0.85 ? 180 : 1800) * 1000) : null;
      const statusChangedAt = new Date(Math.min(anchor.getTime(), createdAt.getTime() + ageDays * 0.6 * 86400000));
      const campaign = channel === "FACEBOOK" || (channel === "INSTAGRAM" && rand() < 0.6) ? pick(campaigns.filter((c) => c.channel === channel)) : null;
      const id = `demo_l_${leads.length + 1}`;
      leads.push({
        id, code: `LD-${String(++leadSeq).padStart(6, "0")}`, patientId, channel, sourceId: sources.find((s) => s.channel === channel)!.id,
        campaignId: campaign?.id ?? null, treatmentId: treatment?.id ?? null, ownerId: owner?.id ?? null, status,
        priority: weighted([["LOW", 2], ["MEDIUM", 5], ["HIGH", 2], ["URGENT", 1]]),
        estimatedValueInr: treatment ? Math.round((Number(treatment.avgCostInr) * (0.8 + rand() * 0.5)) / 1000) * 1000 : null,
        enquiry: treatment ? `Enquiry about ${treatment.name.toLowerCase()} – wants cost estimate and hospital options.` : "General enquiry about treatment in India.",
        lostReason: status === "DROPPED" ? pick(DROP_REASONS) : null, isDemo: true, isStarred: rand() < 0.05,
        firstResponseAt, statusChangedAt, lastActivityAt: statusChangedAt, createdAt, updatedAt: statusChangedAt,
        convertedAt: ["ARRIVAL", "TREATMENT_IN_PROGRESS", "TREATMENT_DONE"].includes(status) ? statusChangedAt : null,
      });
      activities.push({ leadId: id, type: "CREATED", description: "Lead created", toStatus: "NEW_LEAD", createdAt });
      if (status !== "NEW_LEAD") activities.push({ leadId: id, userId: owner?.id, type: "STATUS_CHANGED", fromStatus: "NEW_LEAD", toStatus: status, description: `Status changed to ${status.replace(/_/g, " ").toLowerCase()}`, createdAt: statusChangedAt });
    }
  });

  for (let i = 0; i < patients.length; i += 1000) await prisma.patient.createMany({ data: patients.slice(i, i + 1000) });
  for (let i = 0; i < leads.length; i += 1000) await prisma.lead.createMany({ data: leads.slice(i, i + 1000) });
  for (let i = 0; i < activities.length; i += 2000) await prisma.leadActivity.createMany({ data: activities.slice(i, i + 2000) });
  await prisma.sequence.upsert({ where: { key: "lead" }, update: { value: leadSeq }, create: { key: "lead", value: leadSeq } });
  await prisma.sequence.upsert({ where: { key: "patient" }, update: { value: patientSeq }, create: { key: "patient", value: patientSeq } });

  // ── Follow-ups for open leads ──
  const open = leads.filter((l) => !["DROPPED", "INVALID", "TREATMENT_DONE", "NEW_LEAD"].includes(l.status as string) && l.ownerId);
  const followUps: Prisma.FollowUpCreateManyInput[] = [];
  for (const l of open.slice(-420)) {
    const offsetH = weighted<[number, number]>([[[-72, -2], 2], [[0, 10], 3], [[12, 240], 5]]);
    const due = new Date(anchor.getTime() + between(offsetH[0], offsetH[1]) * 3600000);
    followUps.push({ leadId: l.id!, assignedToId: l.ownerId, createdById: l.ownerId, type: weighted([["CALL", 4], ["WHATSAPP", 4], ["EMAIL", 1], ["VIDEO_CALL", 1]]), dueAt: due, notes: pick(["Check if reports are ready", "Share treatment plan options", "Confirm budget and travel dates", "Follow up on visa documents", "Discuss hospital preference"]) });
  }
  for (const l of leads.filter((x) => x.status === "TREATMENT_DONE").slice(-150)) {
    const due = new Date((l.createdAt as Date).getTime() + 5 * 86400000);
    followUps.push({ leadId: l.id!, assignedToId: l.ownerId, type: "CALL", dueAt: due, status: "COMPLETED", completedAt: new Date(due.getTime() + between(-30, 240) * 60000), outcome: "Patient confirmed interest" });
  }
  await prisma.followUp.createMany({ data: followUps });
  await prisma.$executeRaw`UPDATE "Lead" l SET "nextFollowUpAt" = f.due FROM (SELECT "leadId", MIN("dueAt") AS due FROM "FollowUp" WHERE status = 'PENDING' GROUP BY "leadId") f WHERE f."leadId" = l.id`;

  // ── Arrivals ──
  const arrivalStatus: Record<string, Prisma.PatientArrivalCreateManyInput["status"]> = { VIL_SHARED: "EXPECTED", ARRIVAL: "ARRIVED", TREATMENT_IN_PROGRESS: "IN_TREATMENT", TREATMENT_DONE: "DEPARTED" };
  const arrivals: Prisma.PatientArrivalCreateManyInput[] = [];
  for (const l of leads.filter((x) => arrivalStatus[x.status as string])) {
    const st = arrivalStatus[l.status as string];
    if (st === "DEPARTED" && rand() < 0.6) continue;
    const exp = st === "EXPECTED" ? new Date(anchor.getTime() + between(2, 30) * 86400000) : new Date((l.statusChangedAt as Date).getTime() - between(1, 10) * 86400000);
    const h = pick(hospitals);
    arrivals.push({
      leadId: l.id!, patientId: l.patientId, hospitalId: h.id, coordinatorId: coordinator.id, status: st === "EXPECTED" && rand() < 0.4 ? "CONFIRMED" : st, expectedArrivalDate: exp,
      arrivedAt: st === "EXPECTED" ? null : exp, flightDetails: `${pick(["ET", "KQ", "EK", "QR", "AI"])} ${between(100, 999)} · ${h.city}`, pickupArranged: rand() < 0.7,
      accommodation: pick(["Hospital guest house", "Serviced apartment near hospital", "Partner hotel"]), attendants: between(0, 2),
      admissionDate: ["IN_TREATMENT", "DEPARTED"].includes(st as string) ? new Date(exp.getTime() + 86400000) : null,
      treatmentProgress: st === "IN_TREATMENT" ? between(20, 80) : st === "DEPARTED" ? 100 : 0,
      departureDate: st === "DEPARTED" ? new Date(exp.getTime() + between(7, 21) * 86400000) : null,
    });
  }
  await prisma.patientArrival.createMany({ data: arrivals });

  // ── Conversations for the most recent leads ──
  const recent = leads.filter((l) => l.channel !== "PHONE").slice(-60);
  const msgs: Record<string, [string, string][]> = {
    WHATSAPP: [["in", "Hello, I need information about treatment in India for my mother."], ["out", "Hello! Thank you for contacting LWE. Could you share her latest medical reports?"], ["in", "Yes, I will send the reports today. How much will it cost approximately?"]],
    INSTAGRAM: [["in", "Hi, saw your post. Do you help with visas for patients from Africa?"], ["out", "Yes, we arrange the visa invitation letter with the hospital. Which treatment are you looking for?"], ["in", "Knee replacement for my father"]],
    FACEBOOK: [["in", "I filled the form on your ad. Please call me."], ["out", "Thank you! Our team will call you shortly. What is a good time?"]],
    GMAIL: [["in", "Dear team, please find attached the MRI report. Kindly advise the treatment options and cost."], ["out", "Dear patient, thank you. Our medical team is reviewing the report and will share a treatment plan within 48 hours."]],
  };
  let ci = 0;
  for (const l of recent) {
    const p = patients.find((x) => x.id === l.patientId)!;
    const created = l.createdAt as Date;
    const script = msgs[l.channel as string];
    const unread = ci++ % 3 === 0 ? 1 : 0;
    const thread = l.channel === "GMAIL" ? `demo-thread-${l.id}` : l.channel === "WHATSAPP" ? String(p.phone).slice(1) : `demo-psid-${l.id}`;
    const conv = await prisma.conversation.create({
      data: {
        channel: l.channel as Channel, externalThreadId: thread, patientId: p.id!, leadId: l.id!, contactName: p.fullName, isDemo: true,
        contactHandle: l.channel === "GMAIL" ? p.email ?? `${p.fullName.split(" ")[0].toLowerCase()}@example.com` : l.channel === "WHATSAPP" ? p.phone : `@${p.fullName.toLowerCase().replace(/\s/g, ".")}`,
        subject: l.channel === "GMAIL" ? "Medical reports and treatment enquiry" : null, assignedToId: l.ownerId, unreadCount: unread,
        lastMessageAt: new Date(created.getTime() + script.length * 600000), lastMessagePreview: script[script.length - 1][1].slice(0, 160),
        status: rand() < 0.15 ? "RESOLVED" : "OPEN",
      },
    });
    await prisma.message.createMany({
      data: script.map(([dir, body], k) => ({
        conversationId: conv.id, direction: dir === "in" ? "INBOUND" : "OUTBOUND", body, kind: l.channel === "GMAIL" ? "EMAIL" : "TEXT",
        status: dir === "in" ? "RECEIVED" : "READ", senderUserId: dir === "out" ? l.ownerId : null, externalId: `demo-${conv.id}-${k}`,
        createdAt: new Date(created.getTime() + (k + 1) * 600000), readAt: dir === "in" && !(unread && k === script.length - 1) ? new Date(created.getTime() + (k + 1) * 600000) : null,
      })) as Prisma.MessageCreateManyInput[],
    });
  }

  console.log(`✔ Demo data loaded: ${patients.length} patients, ${leads.length} leads, ${followUps.length} follow-ups, ${arrivals.length} arrivals, ${recent.length} conversations`);
  console.log(`  Demo logins: <role>@${DEMO_EMAIL_DOMAIN} (admin, director, manager, sushmita, exec1, exec2, coordinator) / password: ${process.env.DEMO_USER_PASSWORD ? "(DEMO_USER_PASSWORD)" : "Demo@12345"}`);
}

main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
