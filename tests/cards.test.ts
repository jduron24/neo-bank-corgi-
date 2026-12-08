import assert from 'node:assert/strict';
import { cardholderTermsAcceptance } from '../src/lib/cards';

const request = (ip: string, agent = 'Card terms test') => new Request('http://localhost/api/cards', {
  method: 'POST',
  headers: { 'x-forwarded-for': ip, 'user-agent': agent },
});

const previousVercel = process.env.VERCEL;
delete process.env.VERCEL;
try {
  assert.throws(() => cardholderTermsAcceptance(request('203.0.113.8'), undefined), /Accept the Stripe Issuing/);
  assert.throws(() => cardholderTermsAcceptance(request('203.0.113.8'), 'true'), /Accept the Stripe Issuing/);
  assert.throws(() => cardholderTermsAcceptance(request('invalid-ip'), true), /IP address is unavailable/);
  const before = Math.floor(Date.now() / 1000);
  const accepted = cardholderTermsAcceptance(request('203.0.113.8, 10.0.0.1'), true);
  assert.equal(accepted.ip, '203.0.113.8');
  assert.equal(accepted.user_agent, 'Card terms test');
  assert.ok(accepted.date >= before && accepted.date <= Math.floor(Date.now() / 1000));
  process.env.VERCEL = '1';
  assert.throws(() => cardholderTermsAcceptance(request('203.0.113.8'), true), /IP address is unavailable/);
  const vercel = new Request('https://example.com/api/cards', { headers: { 'x-vercel-forwarded-for': '198.51.100.9' } });
  assert.equal(cardholderTermsAcceptance(vercel, true).ip, '198.51.100.9');
  console.log('Card terms acceptance checks passed');
} finally {
  if (previousVercel === undefined) delete process.env.VERCEL;
  else process.env.VERCEL = previousVercel;
}
