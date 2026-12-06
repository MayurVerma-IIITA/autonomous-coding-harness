import { createHash } from 'node:crypto';
import type { Plan } from './planning.ts';

type Snippet = { id: string; revision: string; requirementIds: string[]; required: boolean; content: string };
function exact(input: unknown, fields: string[]): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid context input');
  const r = input as Record<string, unknown>;
  if (Object.keys(r).length !== fields.length || fields.some(f => !Object.hasOwn(r, f))) throw new Error('Unexpected context fields');
  return r;
}
function revision(v: unknown): string {
  if (typeof v !== 'string' || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(v)) throw new Error('Invalid revision');
  return v;
}
const bytes = (v: unknown) => Buffer.byteLength(JSON.stringify(v), 'utf8');
const hash = (v: string) => createHash('sha256').update(v).digest('hex');

/** Assemble a bounded, offline packet from operator-selected reference snippets. No retrieval or model calls. */
export function buildContextPacket(plan: Plan, input: unknown) {
  const r = exact(input, ['taskId', 'revision', 'maxBytes', 'snippets']);
  const task = plan.tasks.find(t => t.id === r.taskId);
  if (!task) throw new Error('Unknown task');
  const targetRevision = revision(r.revision);
  if (typeof r.maxBytes !== 'number' || !Number.isSafeInteger(r.maxBytes) || r.maxBytes < 256 || r.maxBytes > 65536) throw new Error('Invalid packet byte budget');
  const maxBytes = r.maxBytes;
  if (!Array.isArray(r.snippets) || r.snippets.length > 200) throw new Error('Invalid snippets');
  const known = new Set(plan.requirements.map(x => x.id));
  const ids = new Set<string>();
  const snippets: Snippet[] = r.snippets.map(v => {
    const s = exact(v, ['id','revision','requirementIds','required','content']);
    if (typeof s.id !== 'string' || !/^[a-zA-Z0-9_.-]{1,64}$/.test(s.id) || ids.has(s.id)) throw new Error('Invalid or duplicate snippet ID');
    ids.add(s.id);
    if (!Array.isArray(s.requirementIds) || !s.requirementIds.length || s.requirementIds.some(x => typeof x !== 'string' || !known.has(x)) || new Set(s.requirementIds).size !== s.requirementIds.length || typeof s.required !== 'boolean' || typeof s.content !== 'string' || !s.content.trim() || Buffer.byteLength(s.content) > 32768) throw new Error('Invalid snippet');
    return { id: s.id, revision: revision(s.revision), requirementIds: s.requirementIds as string[], required: s.required, content: s.content };
  });
  const packet = { revision: targetRevision, planFingerprint: plan.fingerprint, task, requirements: plan.requirements.filter(x => task.requirements.includes(x.id)), references: [] as { id: string; digest: string; untrustedReferenceText: string }[] };
  if (bytes(packet) > maxBytes) throw new Error('Mandatory task context exceeds byte budget');
  const excluded = { irrelevant: 0, stale: 0, duplicate: 0, budget: 0 };
  const relevant = snippets.filter(s => {
    if (!s.requirementIds.some(id => task.requirements.includes(id))) { excluded.irrelevant++; return false; }
    if (s.revision !== targetRevision) {
      if (s.required) throw new Error('Required context is stale');
      excluded.stale++; return false;
    }
    return true;
  });
  relevant.sort((a,b) => Number(b.required)-Number(a.required) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const seen = new Set<string>();
  for (const item of relevant) {
    const digest = hash(item.content);
    if (seen.has(digest)) { excluded.duplicate++; continue; }
    const next = { id: item.id, digest, untrustedReferenceText: item.content };
    packet.references.push(next);
    if (bytes(packet) > maxBytes) {
      packet.references.pop();
      if (item.required) throw new Error('Required context exceeds byte budget');
      excluded.budget++; continue;
    }
    seen.add(digest);
  }
  return { packet, serializedBytes: bytes(packet), maxBytes, excluded };
}
