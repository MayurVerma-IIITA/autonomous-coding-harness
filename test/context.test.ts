import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildContextPacket } from '../src/context.ts';
import { validatePlan } from '../src/planning.ts';

const plan = validatePlan({ requirements: [{ id: 'R1', description: 'Show title', mandatory: true }, { id: 'R2', description: 'Show subtitle', mandatory: true }], tasks: [{ id: 'T1', description: 'Implement title', requirements: ['R1'], dependsOn: [] }, { id: 'T2', description: 'Implement subtitle', requirements: ['R2'], dependsOn: [] }] });
const revision = 'a'.repeat(40);
const snippet = { id: 'a', revision, requirementIds: ['R1'], required: false, content: 'Title component design' };
const input = { taskId: 'T1', revision, maxBytes: 1024, snippets: [snippet] };

test('context separates relevant, current, deduplicated data', () => {
  const r = buildContextPacket(plan, { ...input, snippets: [snippet, { ...snippet, id: 'b' }, { ...snippet, id: 'c', requirementIds: ['R2'] }, { ...snippet, id: 'd', revision: 'b'.repeat(40) }] });
  assert.equal(r.packet.references.length, 1);
  assert.deepEqual(r.excluded, { irrelevant: 1, stale: 1, duplicate: 1, budget: 0 });
  assert.equal(r.packet.requirements[0].id, 'R1');
  assert.equal(r.serializedBytes, Buffer.byteLength(JSON.stringify(r.packet)));
});
test('mandatory context fails closed while optional content respects budget', () => {
  const large = { ...snippet, content: 'x'.repeat(2000) };
  const r = buildContextPacket(plan, { ...input, snippets: [large] });
  assert.equal(r.excluded.budget, 1);
  assert.ok(r.serializedBytes <= r.maxBytes);
  assert.throws(() => buildContextPacket(plan, { ...input, snippets: [{ ...large, required: true }] }), /Required context exceeds/);
  assert.throws(() => buildContextPacket(plan, { ...input, snippets: [{ ...snippet, required: true, revision: 'b'.repeat(40) }] }), /stale/);
});
test('selection is deterministic and requires known requirement references', () => {
  const b = { ...snippet, id: 'b', content: 'Another reference', required: true };
  assert.deepEqual(buildContextPacket(plan, { ...input, snippets: [b, snippet] }), buildContextPacket(plan, { ...input, snippets: [snippet, b] }));
  assert.throws(() => buildContextPacket(plan, { ...input, snippets: [{ ...snippet, requirementIds: ['unknown'] }] }));
  assert.throws(() => buildContextPacket(plan, { ...input, taskId: 'unknown' }));
});
