const tiers = ['economy', 'standard', 'advanced'] as const;
type Tier = typeof tiers[number];
const kinds = ['documentation', 'routine-feature', 'architecture', 'independent-review'] as const;

function exact(input: unknown, fields: string[]): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid routing input');
  const r = input as Record<string, unknown>;
  if (Object.keys(r).length !== fields.length || fields.some(f => !Object.hasOwn(r, f))) throw new Error('Unexpected routing fields');
  return r;
}
function integer(v: unknown, minimum = 0): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < minimum) throw new Error('Invalid integer budget or capacity');
  return v;
}
function label(v: unknown): string {
  if (typeof v !== 'string' || !/^[a-zA-Z0-9_.:/-]{1,100}$/.test(v)) throw new Error('Invalid model label');
  return v;
}

/** Advisory comparison of operator-supplied model metadata; no provider calls or execution. */
export function recommendModel(input: unknown, remainingMicros: number) {
  const budget = BigInt(integer(remainingMicros));
  const r = exact(input, ['kind','complexity','inputTokens','outputTokens','catalog']);
  if (!kinds.includes(r.kind as typeof kinds[number]) || typeof r.complexity !== 'string' || !['low','medium','high'].includes(r.complexity)) throw new Error('Unsupported task classification');
  const inTokens = integer(r.inputTokens, 1), outTokens = integer(r.outputTokens, 1);
  const requiredTier: Tier = r.kind === 'architecture' || r.kind === 'independent-review' || r.complexity === 'high' ? 'advanced' : r.kind === 'routine-feature' || r.complexity === 'medium' ? 'standard' : 'economy';
  if (!Array.isArray(r.catalog) || r.catalog.length > 100) throw new Error('Invalid model catalog');
  const seen = new Set<string>();
  const excluded = { unapproved: 0, tier: 0, capacity: 0, budget: 0 };
  const candidates: { id: string; tier: Tier; estimatedMicros: string; cost: bigint }[] = [];
  for (const raw of r.catalog) {
    const m = exact(raw, ['id','tier','approved','contextTokens','maxOutputTokens','inputMicrosPerMillion','outputMicrosPerMillion']);
    const id = label(m.id), tier = m.tier as Tier;
    if (seen.has(id) || !tiers.includes(tier) || typeof m.approved !== 'boolean') throw new Error('Invalid or duplicate model entry');
    seen.add(id);
    const context = integer(m.contextTokens, 1), outputLimit = integer(m.maxOutputTokens, 1);
    const cost = (BigInt(inTokens) * BigInt(integer(m.inputMicrosPerMillion)) + BigInt(outTokens) * BigInt(integer(m.outputMicrosPerMillion)) + 999999n) / 1000000n;
    if (!m.approved) { excluded.unapproved++; continue; }
    if (tiers.indexOf(tier) < tiers.indexOf(requiredTier)) { excluded.tier++; continue; }
    if (BigInt(inTokens) + BigInt(outTokens) > BigInt(context) || outTokens > outputLimit) { excluded.capacity++; continue; }
    if (cost > budget) { excluded.budget++; continue; }
    candidates.push({ id, tier, estimatedMicros: cost.toString(), cost });
  }
  candidates.sort((a,b) => a.cost < b.cost ? -1 : a.cost > b.cost ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const best = candidates[0];
  return { requiredTier, recommendation: best ? { id: best.id, tier: best.tier, estimatedMicros: best.estimatedMicros } : null, excluded, remainingMicros, executionEnabled: false as const };
}
