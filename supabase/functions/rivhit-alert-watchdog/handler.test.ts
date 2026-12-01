import { createWatchdogHandler } from './handler.ts';
import { alertIncidents, type AlertSnapshot } from '../_shared/rivhit-journal/alerts.ts';

const id = '11111111-1111-4111-8111-111111111111';
const empty = { count: 0, ids: [] as string[] };
const now = new Date('2026-12-01T21:35:00Z');
const snapshot: AlertSnapshot = {
  captureEnabled: true, postingEnabled: false,
  cutoverAt: '2026-12-01T01:00:00Z', localDay: '2026-12-01',
  localTime: '23:35:00', lastHeartbeatAt: '2026-12-01T21:34:00Z',
  unclassified: empty, missingCapture: empty, batchDelayed: empty,
  postingUncertain: empty, reconciliationFailed: empty,
};
const assert = (condition: unknown, message: string) => {
  if (!condition) throw new Error(message);
};
const request = (body: unknown, secret = 'secret') => new Request('https://example.invalid', {
  method: 'POST', headers: { 'x-rivhit-watchdog-secret': secret,
    'content-type': 'application/json' }, body: JSON.stringify(body),
});

Deno.test('detects cron stoppage, unclassified sources, delayed batches, uncertain posting and reconciliation', () => {
  const incidents = alertIncidents({ ...snapshot,
    lastHeartbeatAt: '2026-12-01T21:20:00Z',
    unclassified: { count: 1, ids: [id] },
    missingCapture: { count: 1, ids: [id] },
    batchDelayed: { count: 1, ids: [id] },
    postingUncertain: { count: 1, ids: [id] },
    reconciliationFailed: { count: 1, ids: [id] },
  }, now);
  assert(incidents.length === 6, 'six distinct incidents required');
  assert(new Set(incidents.map(item => item.kind)).size === 6, 'incident types must differ');
});

Deno.test('rejects missing and invalid watchdog authentication before reading financial state', async () => {
  let reads = 0;
  const handler = createWatchdogHandler({ verifySecret: value => Promise.resolve(value === 'secret'), now: () => now,
    snapshot: () => { reads++; return Promise.resolve(snapshot); },
    claim: () => Promise.resolve(id), send: () => Promise.resolve('message-id'),
    finish: () => Promise.resolve(),
  });
  assert((await handler(request({ operation: 'scan' }, 'wrong'))).status === 401,
    'invalid secret must fail');
  assert((await handler(new Request('https://example.invalid', { method: 'POST',
    body: JSON.stringify({ operation: 'scan' }) }))).status === 401,
  'missing secret must fail');
  assert((await handler(request({ operation: 'post' }))).status === 400,
    'posting command must be rejected');
  assert(reads === 0, 'rejected request must not read financial state');
});

Deno.test('one safe delivery test is claimed once and duplicate calls do not resend', async () => {
  const claimed = new Set<string>(); let sends = 0;
  const handler = createWatchdogHandler({ verifySecret: value => Promise.resolve(value === 'secret'), now: () => now,
    snapshot: () => Promise.resolve(snapshot),
    claim: incident => {
      const key = `${incident.kind}:${incident.key}`;
      if (claimed.has(key)) return Promise.resolve(null);
      claimed.add(key); return Promise.resolve(id);
    }, send: () => { sends++; return Promise.resolve('message-id'); },
    finish: () => Promise.resolve(),
  });
  assert((await handler(request({ operation: 'test' }))).status === 200,
    'first delivery must succeed');
  assert((await handler(request({ operation: 'test' }))).status === 200,
    'duplicate call must be idempotent');
  assert(sends === 1, 'exactly one email should be sent');
});

Deno.test('uncertain SMTP result is recorded and never automatically repeated', async () => {
  const claimed = new Set<string>(); let sends = 0; let state = '';
  const handler = createWatchdogHandler({ verifySecret: value => Promise.resolve(value === 'secret'), now: () => now,
    snapshot: () => Promise.resolve({ ...snapshot,
      postingUncertain: { count: 1, ids: [id] } }),
    claim: incident => {
      if (claimed.has(incident.key)) return Promise.resolve(null);
      claimed.add(incident.key); return Promise.resolve(id);
    }, send: () => { sends++; return Promise.reject(Error('timeout')); },
    finish: (_id, value) => { state = value; return Promise.resolve(); },
  });
  assert((await handler(request({ operation: 'scan' }))).status === 503,
    'uncertain delivery must alert operations');
  assert(state === 'uncertain', 'uncertainty must be persisted');
  await handler(request({ operation: 'scan' }));
  assert(sends === 1, 'no repeat after uncertain delivery');
});
