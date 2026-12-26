/** How alike two texts are, 0 to 1, by shared three-letter pieces. Works for every script, with or without spaces. */
export function textSimilarity(a: string, b: string) {
  const pieces = (s: string) => {
    const t = [...s.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim()];
    const out = new Set<string>();
    for (let i = 0; i < Math.max(1, t.length - 2); i++) out.add(t.slice(i, i + 3).join(""));
    return out;
  };
  const x = pieces(a);
  const y = pieces(b);
  let shared = 0;
  for (const p of x) if (y.has(p)) shared++;
  return shared / (x.size + y.size - shared);
}
