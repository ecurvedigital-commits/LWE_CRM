/**
 * Deterministic prices for AI-drafted treatment plans. The model never sees or produces a price.
 *
 * Base price, in order:
 *  1. an approved, active KnowledgeItem in the PRICE category whose title names the treatment and whose content
 *     holds an INR amount ("₹3,50,000", "INR 350000", "Rs. 3.5 lakh") – the first amount is used;
 *  2. Treatment.avgCostInr.
 * The tier multiplier (Automations › Settings › AI) is then applied and the total rounded to the nearest ₹1,000.
 * With no base price the plan is drafted with the cost left empty ("to be confirmed by the hospital").
 */

export const PLAN_TIERS = ["STANDARD", "PREMIUM", "SUPER_SPECIALTY"] as const;
export type PlanTier = (typeof PLAN_TIERS)[number];
export const TIER_LABELS: Record<PlanTier, string> = { STANDARD: "Standard", PREMIUM: "Premium", SUPER_SPECIALTY: "Super-specialty" };

export type PriceSource = { kind: "KNOWLEDGE"; knowledgeId: string; title: string } | { kind: "TREATMENT_AVERAGE"; treatmentId: string } | { kind: "NONE" };
export type CostBreakdown = { base: number | null; source: PriceSource; tier: PlanTier; multiplier: number; total: number | null; currency: "INR"; note: string };

const UNIT: Record<string, number> = { lakh: 100_000, lakhs: 100_000, lac: 100_000, lacs: 100_000, l: 100_000, crore: 10_000_000, cr: 10_000_000, k: 1_000 };

/** First INR amount in a text, or null. Accepts ₹ / INR / Rs prefixes, Indian or Western digit grouping, and lakh/crore/k units. */
export function parseInrAmount(text: string): number | null {
  const re = /(?:₹|\bINR\b|\bRs\.?)\s*([\d][\d,]*(?:\.\d+)?)\s*(lakhs?|lacs?|crore|cr|k|l)?\b/i;
  const m = re.exec(text);
  if (!m) return null;
  const n = Number(m[1].replace(/,/g, ""));
  if (!Number.isFinite(n) || n <= 0) return null;
  const unit = m[2] ? UNIT[m[2].toLowerCase()] ?? 1 : 1;
  const value = Math.round(n * unit);
  return value >= 100 ? value : null;
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

export function basePrice(
  treatment: { id: string; name: string; avgCostInr: number | null },
  priceItems: { id: string; title: string; content: string }[],
): { base: number | null; source: PriceSource } {
  const name = norm(treatment.name);
  for (const item of priceItems) {
    if (!norm(item.title).includes(name)) continue;
    const amount = parseInrAmount(item.content);
    if (amount) return { base: amount, source: { kind: "KNOWLEDGE", knowledgeId: item.id, title: item.title } };
  }
  if (treatment.avgCostInr && treatment.avgCostInr > 0) return { base: treatment.avgCostInr, source: { kind: "TREATMENT_AVERAGE", treatmentId: treatment.id } };
  return { base: null, source: { kind: "NONE" } };
}

export function priceForTier(base: { base: number | null; source: PriceSource }, tier: PlanTier, multipliers: Record<PlanTier, number>): CostBreakdown {
  const multiplier = multipliers[tier] ?? 1;
  const total = base.base === null ? null : Math.round((base.base * multiplier) / 1000) * 1000;
  const note = base.source.kind === "KNOWLEDGE" ? `From approved price "${base.source.title}" × ${multiplier}`
    : base.source.kind === "TREATMENT_AVERAGE" ? `From the treatment's average cost × ${multiplier}`
    : "No approved price: to be confirmed by the hospital";
  return { base: base.base, source: base.source, tier, multiplier, total, currency: "INR", note };
}
