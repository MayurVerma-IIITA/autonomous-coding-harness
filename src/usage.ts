function exact(input: unknown, keys: string[]): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid usage input');
  const r = input as Record<string, unknown>;
  if (Object.keys(r).length !== keys.length || keys.some(k => !Object.hasOwn(r, k))) throw new Error('Unexpected usage fields');
  return r;
}
function count(v: unknown): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) throw new Error('Invalid count or cost');
  return v;
}
function label(v: unknown): string {
  if (typeof v !== 'string' || !/^[a-zA-Z0-9_.:/-]{1,100}$/.test(v)) throw new Error('Invalid label');
  return v;
}

/** Operator-imported usage, not an invoice or a provider API response verifier. */
export function validateUsage(input: unknown) {
  const r = exact(input, ['provider','model','inputTokens','cachedInputTokens','outputTokens','actualMicros']);
  const inputTokens = count(r.inputTokens), cachedInputTokens = count(r.cachedInputTokens);
  if (cachedInputTokens > inputTokens) throw new Error('Cached tokens exceed input tokens');
  return { provider: label(r.provider), model: label(r.model), inputTokens, cachedInputTokens, outputTokens: count(r.outputTokens), actualMicros: count(r.actualMicros) };
}

/** Compare complete paired, operator-supplied outcomes including unsuccessful tasks. */
export function compareBenchmark(input: unknown) {
  const r = exact(input, ['currency','pairs']);
  const currency = label(r.currency);
  if (!/^[A-Z]{3}$/.test(currency) || !Array.isArray(r.pairs) || !r.pairs.length || r.pairs.length > 1000) throw new Error('Invalid benchmark');
  const ids = new Set<string>(), savings: number[] = [];
  let baselinePass = 0, optimizedPass = 0, regressions = 0, baselineCost = 0n, optimizedCost = 0n;
  const outcome = (v: unknown) => {
    const o = exact(v, ['passed','costMicros']);
    if (typeof o.passed !== 'boolean') throw new Error('Invalid quality outcome');
    return { passed: o.passed, costMicros: count(o.costMicros) };
  };
  for (const raw of r.pairs) {
    const pair = exact(raw, ['taskId','criteriaFingerprint','baseline','optimized']);
    const id = label(pair.taskId);
    if (ids.has(id) || typeof pair.criteriaFingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(pair.criteriaFingerprint)) throw new Error('Invalid or duplicate matched task');
    ids.add(id);
    const b = outcome(pair.baseline), o = outcome(pair.optimized);
    baselineCost += BigInt(b.costMicros); optimizedCost += BigInt(o.costMicros);
    if (b.passed) baselinePass++;
    if (o.passed) optimizedPass++;
    if (b.passed && !o.passed) regressions++;
    if (b.passed && o.passed && b.costMicros > 0) savings.push(100 * (b.costMicros - o.costMicros) / b.costMicros);
  }
  savings.sort((a,b) => a-b);
  const mid = Math.floor(savings.length/2);
  const median = !savings.length ? null : savings.length % 2 ? savings[mid] : (savings[mid-1]+savings[mid])/2;
  return { currency, pairs: ids.size, baselinePass, optimizedPass, regressions, baselineCostMicros: baselineCost.toString(), optimizedCostMicros: optimizedCost.toString(), comparableSuccessfulPairs: savings.length, medianSavingsPercent: median, targetMet: ids.size >= 20 && savings.length === ids.size && regressions === 0 && median !== null && median >= 30 };
}
