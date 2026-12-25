import test from 'node:test';
import assert from 'node:assert/strict';
import { createECDH, randomBytes } from 'node:crypto';
import * as ece from 'http_ece';
import { encrypt, vapidHeader, newVapid, unb64u, okEndpoint } from '../src/push.js';
test('an independent implementation can decrypt our notifications', async () => {
  const ua = createECDH('prime256v1'); ua.generateKeys(); const auth = randomBytes(16);
  const body = await encrypt('Bună, Moșule! 🎁', ua.getPublicKey('base64url'), auth.toString('base64url'));
  assert.equal(ece.decrypt(Buffer.from(body), { version: 'aes128gcm', privateKey: ua, authSecret: auth.toString('base64url') }).toString(), 'Bună, Moșule! 🎁');
});
test('VAPID signature verifies', async () => {
  const v = await newVapid(), h = await vapidHeader('https://web.push.apple.com/x', v, 'https://example.com');
  const [, jwt, k] = h.match(/^vapid t=(.+), k=(.+)$/), [a, b, s] = jwt.split('.');
  const key = await crypto.subtle.importKey('raw', unb64u(k), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  assert.ok(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, unb64u(s), new TextEncoder().encode(a + '.' + b)));
  assert.equal(JSON.parse(Buffer.from(b, 'base64url')).aud, 'https://web.push.apple.com');
});
test('only push services are contacted', () => {
  assert.ok(okEndpoint('https://web.push.apple.com/abc')); assert.ok(okEndpoint('https://fcm.googleapis.com/fcm/send/x'));
  for (const u of ['http://fcm.googleapis.com/x', 'https://evil.com', 'https://push.apple.com.evil.com/', 'https://localhost', 'x']) assert.ok(!okEndpoint(u));
});
