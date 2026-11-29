import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createNuritLeadSender } from './handler.js';
import { createLandingLeadHandler } from '../../../supabase/functions/landing-lead-webhook/handler.js';

const origin = 'https://vegan-climb-the-summit.base44.app';
const now = new Date('2026-11-29T10:00:00.000Z');
const secret = 'synthetic-test-secret-with-at-least-32-bytes';
const submissionId = '11111111-1111-4111-8111-111111111111';
const request = (overrides = {}, requestOrigin = origin) => new Request(`${origin}/api/submit-lead`, {
  method: 'POST', headers: { Origin: requestOrigin, 'Content-Type': 'application/json' },
  body: JSON.stringify({ submissionId, name: 'לקוח בדיקה', phone: '0501234567',
    topic: 'יום גיבוש', ...overrides }),
});

test('forwards a signed lead to the existing receiver and preserves duplicate semantics', async () => {
  let calls = 0;
  const receiver = createLandingLeadHandler({ enabled: true, secret,
    allowedForms: ['nurit-team-building'], allowedHosts: ['vegan-climb-the-summit.base44.app'],
    now: () => now, ingest: async ({ lead }) => {
      assert.equal(lead.fullName, 'לקוח בדיקה');
      assert.equal(lead.source, 'landing_page');
      if (calls === 0) assert.equal(lead.inquiry, 'שאלה ראשונה\nשאלה שנייה');
      return { created: calls++ === 0 };
    } });
  const sender = createNuritLeadSender({ secret, now: () => now,
    fetcher: (_, options) => receiver(new Request('https://receiver.invalid/', options)) });
  assert.deepEqual(await (await sender(request({ inquiry: 'שאלה ראשונה\nשאלה שנייה' }))).json(),
    { accepted: true, duplicate: false });
  assert.deepEqual(await (await sender(request())).json(), { accepted: true, duplicate: true });
});

test('rejects unauthorized origins and malformed submissions before forwarding', async () => {
  let calls = 0;
  const sender = createNuritLeadSender({ secret, now: () => now,
    fetcher: async () => { calls++; return Response.json({ accepted: true, duplicate: false }); } });
  assert.equal((await sender(request({}, 'https://untrusted.invalid'))).status, 403);
  assert.equal((await sender(request({ submissionId: 'not-uuid' }))).status, 400);
  assert.equal(calls, 0);
});

test('uncertain delivery never returns success or retries automatically', async () => {
  let calls = 0;
  const sender = createNuritLeadSender({ secret, now: () => now,
    fetcher: async () => { calls++; throw new Error('lost response'); } });
  const response = await sender(request());
  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), { accepted: false, retrySameSubmissionId: true });
  assert.equal(calls, 1);
});

test('the deployed Base44 HMAC wire format is accepted only with the matching secret', async () => {
  let ingested = 0;
  const receiver = createLandingLeadHandler({ enabled: true, secret,
    allowedForms: ['nurit-team-building'], allowedHosts: ['vegan-climb-the-summit.base44.app'],
    now: () => now, ingest: async () => { ingested++; return { created: true }; } });
  const rawBody = JSON.stringify({ formId: 'nurit-team-building', submissionId,
    submittedAt: now.toISOString(), pageUrl: `${origin}/`,
    fields: { name: 'לקוח בדיקה', phone: '0501234567' }, topic: 'יום גיבוש' });
  const timestamp = String(Math.floor(now.getTime() / 1000));
  const signedRequest = async signingSecret => {
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(signingSecret),
      { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const signature = await crypto.subtle.sign('HMAC', key,
      new TextEncoder().encode(`${timestamp}.${rawBody}`));
    const hex = Array.from(new Uint8Array(signature), byte => byte.toString(16).padStart(2, '0')).join('');
    return new Request('https://receiver.invalid/', { method: 'POST',
      headers: { 'Content-Type': 'application/json',
        'X-Landing-Timestamp': timestamp, 'X-Landing-Signature': `sha256=${hex}` },
      body: rawBody });
  };
  assert.equal((await receiver(await signedRequest('different-server-secret'))).status, 401);
  const accepted = await receiver(await signedRequest(secret));
  assert.equal(accepted.status, 200);
  assert.deepEqual(await accepted.json(), { accepted: true, duplicate: false });
  assert.equal(ingested, 1);
});
