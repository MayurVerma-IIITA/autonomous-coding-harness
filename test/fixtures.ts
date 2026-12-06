import { createHash, generateKeyPairSync, sign } from 'node:crypto';

export function reviewer() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const pem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  return { pem, signBody(body: unknown) { const payload = JSON.stringify(body); return { payload, signature: sign(null, Buffer.from(payload), privateKey).toString('hex') }; } };
}

export function artifact(result: 'pass' | 'fail' = 'pass') {
  const bytes = Buffer.from('reviewed test output');
  return { requirementId: 'R1', result, artifactBase64: bytes.toString('base64'), artifactDigest: createHash('sha256').update(bytes).digest('hex') };
}

export const taskEvidence = { revision: 'a'.repeat(40), artifactDigest: artifact().artifactDigest, artifactBase64: artifact().artifactBase64 };
