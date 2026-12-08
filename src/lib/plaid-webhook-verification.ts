import { createHash, createPublicKey, timingSafeEqual, verify } from 'node:crypto';
import { BankError } from './ledger';
import { plaid } from './integrations/plaid';

type JwtHeader = { alg?: string; kid?: string; typ?: string };
type JwtClaims = { iat?: number; request_body_sha256?: string };

export async function verifyPlaidWebhook(body: string, signature: string | null) {
  if (!signature || signature.length > 4096) throw new BankError('Missing or invalid Plaid signature', 400);
  const parts = signature.split('.');
  if (parts.length !== 3) throw new BankError('Invalid Plaid signature', 400);
  let header: JwtHeader;
  let claims: JwtClaims;
  try {
    header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  } catch { throw new BankError('Invalid Plaid signature', 400); }
  if (header.alg !== 'ES256' || !header.kid || !/^[A-Za-z0-9-]{1,128}$/.test(header.kid)) throw new BankError('Invalid Plaid signature algorithm or key', 400);
  if (typeof claims.iat !== 'number' || Math.abs(Date.now() / 1000 - claims.iat) > 300 || typeof claims.request_body_sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(claims.request_body_sha256)) {
    throw new BankError('Plaid webhook expired or missing body digest', 400);
  }
  const response = await plaid().webhook.getVerificationKey({ key_id: header.kid });
  const jwk = response.key;
  if (jwk.kid !== header.kid || jwk.alg !== 'ES256' || jwk.kty !== 'EC' || jwk.crv !== 'P-256' || jwk.use !== 'sig' || (jwk.expired_at && jwk.expired_at < Date.now() / 1000)) {
    throw new BankError('Invalid Plaid verification key', 400);
  }
  const publicKey = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y }, format: 'jwk' });
  const valid = verify('sha256', Buffer.from(`${parts[0]}.${parts[1]}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(parts[2], 'base64url'));
  if (!valid) throw new BankError('Invalid Plaid signature', 400);
  const actualDigest = Buffer.from(createHash('sha256').update(body).digest('hex'), 'hex');
  const expectedDigest = Buffer.from(claims.request_body_sha256, 'hex');
  if (!timingSafeEqual(actualDigest, expectedDigest)) throw new BankError('Plaid webhook body mismatch', 400);
}
