import { createHash, createPublicKey, verify } from 'node:crypto';
import { normalizeReviewerKey } from './review.ts';

function exact(value: unknown, fields: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid release input');
  const r = value as Record<string, unknown>;
  if (Object.keys(r).length !== fields.length || fields.some(f => !Object.hasOwn(r, f))) throw new Error('Unexpected release fields');
  return r;
}
function digest(v: unknown): string {
  if (typeof v !== 'string' || !/^[a-f0-9]{64}$/.test(v)) throw new Error('Invalid release digest');
  return v;
}
/** Immutable evidence references for an independently reviewed release; not a deployment directive. */
export function releaseManifest(input: unknown, reviewedRevision: string) {
  const r = exact(input, ['revision','artifactDigest','stagingDigest','rollbackDigest','monitoringDigest']);
  if (r.revision !== reviewedRevision || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(reviewedRevision)) throw new Error('Release revision differs from reviewed revision');
  const manifest = { revision: reviewedRevision, artifactDigest: digest(r.artifactDigest), stagingDigest: digest(r.stagingDigest), rollbackDigest: digest(r.rollbackDigest), monitoringDigest: digest(r.monitoringDigest) };
  return { manifest, fingerprint: createHash('sha256').update(JSON.stringify(manifest)).digest('hex') };
}

export function verifyReleaseApproval(input: unknown, key: string, runId: string, candidateFingerprint: string) {
  const envelope = exact(input, ['payload','signature']);
  if (typeof envelope.payload !== 'string' || Buffer.byteLength(envelope.payload) > 4096 || typeof envelope.signature !== 'string' || !/^[a-f0-9]{128}$/.test(envelope.signature)) throw new Error('Invalid approval envelope');
  if (!verify(null, Buffer.from(envelope.payload), createPublicKey(normalizeReviewerKey(key)), Buffer.from(envelope.signature, 'hex'))) throw new Error('Invalid release approval signature');
  const body = exact(JSON.parse(envelope.payload), ['purpose','runId','candidateFingerprint','decision']);
  if (body.purpose !== 'release-review-v1' || body.runId !== runId || body.candidateFingerprint !== candidateFingerprint || (body.decision !== 'approve' && body.decision !== 'deny')) throw new Error('Approval is not bound to release candidate');
  return body.decision;
}
