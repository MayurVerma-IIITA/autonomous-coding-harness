import { createHash, createPublicKey, verify } from 'node:crypto';
import { evaluateGates } from './planning.ts';
import type { Plan } from './planning.ts';

export function normalizeReviewerKey(pem: string): string {
  if (typeof pem !== 'string' || pem.length > 2048 || !pem.startsWith('-----BEGIN PUBLIC KEY-----')) throw new Error('Expected reviewer public key');
  const key = createPublicKey(pem);
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('Expected Ed25519 reviewer key');
  return key.export({ type: 'spki', format: 'pem' }).toString();
}

function exactRecord(value: unknown, fields: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid signed review');
  const r = value as Record<string, unknown>;
  if (Object.keys(r).length !== fields.length || fields.some(f => !Object.hasOwn(r, f))) throw new Error('Invalid signed review fields');
  return r;
}

/** Offline, operator-supplied review bundle. No commands or external targets are evaluated. */
export function verifyReview(plan: Plan, runId: string, nonce: string, pem: string, input: unknown) {
  const envelope = exactRecord(input, ['payload', 'signature']);
  if (typeof envelope.payload !== 'string' || Buffer.byteLength(envelope.payload) > 1024 * 1024 || typeof envelope.signature !== 'string' || !/^[a-f0-9]{128}$/.test(envelope.signature)) throw new Error('Invalid signed review envelope');
  if (!verify(null, Buffer.from(envelope.payload), createPublicKey(normalizeReviewerKey(pem)), Buffer.from(envelope.signature, 'hex'))) throw new Error('Invalid review signature');
  const body = exactRecord(JSON.parse(envelope.payload), ['runId', 'nonce', 'revision', 'planFingerprint', 'artifacts']);
  if (body.runId !== runId || body.nonce !== nonce || body.planFingerprint !== plan.fingerprint || typeof body.revision !== 'string') throw new Error('Review is not bound to current run');
  if (!Array.isArray(body.artifacts) || body.artifacts.length > 1000) throw new Error('Invalid artifacts');
  const evidence = body.artifacts.map(value => {
    const a = exactRecord(value, ['requirementId', 'result', 'artifactBase64', 'artifactDigest']);
    if (typeof a.artifactBase64 !== 'string' || !a.artifactBase64.length || a.artifactBase64.length > 1024 * 1024) throw new Error('Invalid artifact');
    const bytes = Buffer.from(a.artifactBase64, 'base64');
    if (bytes.toString('base64') !== a.artifactBase64 || createHash('sha256').update(bytes).digest('hex') !== a.artifactDigest) throw new Error('Artifact digest mismatch');
    return { requirementId: a.requirementId, result: a.result, artifactDigest: a.artifactDigest, revision: body.revision, planFingerprint: body.planFingerprint };
  });
  return evaluateGates(plan, body.revision, evidence);
}
