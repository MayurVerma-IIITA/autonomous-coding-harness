import { createHash } from 'node:crypto';

/** Advisory metadata only. This module cannot install, connect to, or invoke tools. */
const categories = ['documentation', 'design-reference', 'repository-metadata', 'test-report', 'build-report'] as const;
type Category = typeof categories[number];
type Entry = { id: string; provider: string; version: string; category: Category; access: 'read-only' | 'write' | 'unknown'; source: string };
type Recommendation = { id: string; fingerprint: string; category: Category; status: 'recommended-for-review' | 'approved-metadata' | 'not-recommended'; reason: string };

function exact(input: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Expected metadata object');
  const r = input as Record<string, unknown>;
  if (Object.keys(r).length !== keys.length || keys.some(k => !Object.hasOwn(r, k))) throw new Error('Unexpected metadata fields');
  return r;
}
function label(v: unknown): string {
  if (typeof v !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(v)) throw new Error('Invalid label');
  return v;
}
function category(v: unknown): Category {
  if (!categories.includes(v as Category)) throw new Error('Unsupported category');
  return v as Category;
}
function array(v: unknown): unknown[] {
  if (!Array.isArray(v) || v.length > 200) throw new Error('Expected bounded metadata array');
  return v;
}
function parseEntry(input: unknown): Entry {
  const e = exact(input, ['id', 'provider', 'version', 'category', 'access', 'source']);
  if (e.access !== 'read-only' && e.access !== 'write' && e.access !== 'unknown') throw new Error('Invalid access label');
  if (typeof e.source !== 'string' || e.source.length > 500) throw new Error('Invalid source reference');
  const url = new URL(e.source);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) throw new Error('Invalid documentation reference');
  return { id: label(e.id), provider: label(e.provider), version: label(e.version), category: category(e.category), access: e.access, source: url.href };
}

export function discoveryReport(input: unknown) {
  const r = exact(input, ['needs', 'catalog', 'approvals']);
  const needs = array(r.needs).map(category);
  if (new Set(needs).size !== needs.length) throw new Error('Duplicate category');
  const catalog = array(r.catalog).map(parseEntry);
  if (new Set(catalog.map(c => c.id)).size !== catalog.length) throw new Error('Duplicate catalog ID');
  const approvals = new Map<string, string>();
  for (const raw of array(r.approvals)) {
    const a = exact(raw, ['id', 'fingerprint']);
    const id = label(a.id);
    if (typeof a.fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(a.fingerprint) || approvals.has(id)) throw new Error('Invalid approval');
    approvals.set(id, a.fingerprint);
  }
  const recommendations: Recommendation[] = catalog.map(e => {
    const fingerprint = createHash('sha256').update(JSON.stringify(e)).digest('hex');
    const base = { id: e.id, fingerprint, category: e.category };
    if (!needs.includes(e.category)) return { ...base, status: 'not-recommended', reason: 'Not relevant to declared project needs' };
    if (e.access !== 'read-only') return { ...base, status: 'not-recommended', reason: 'Only read-only advisory categories are supported' };
    if (approvals.get(e.id) === fingerprint) return { ...base, status: 'approved-metadata', reason: 'Matches operator-reviewed metadata snapshot; not an execution grant' };
    return { ...base, status: 'recommended-for-review', reason: 'Relevant metadata; independently confirm provider, scope and provenance' };
  });
  const missing = needs.filter(n => !recommendations.some(e => e.category === n && e.status !== 'not-recommended'));
  return { recommendations, missing, executionEnabled: false as const };
}
