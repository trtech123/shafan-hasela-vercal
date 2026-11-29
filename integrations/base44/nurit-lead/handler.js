// Server-side adapter for the existing Shafan Hasela landing-lead-webhook.
// The Base44 page must keep submissionId stable across retries.
const origin = 'https://vegan-climb-the-summit.base44.app';
const endpoint = 'https://divzxsynczeifkpnpupl.supabase.co/functions/v1/landing-lead-webhook';
const encoder = new TextEncoder();
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const text = (value, max) => typeof value === 'string' && value.trim().length > 0 &&
  value.trim().length <= max && !/[\x00-\x1f\x7f]/.test(value);
const inquiryText = value => typeof value === 'string' && value.trim().length > 0 &&
  value.trim().length <= 2000 && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value);
const cors = { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type', Vary: 'Origin', 'Cache-Control': 'no-store' };
const json = (body, status) => new Response(JSON.stringify(body), {
  status, headers: { ...cors, 'Content-Type': 'application/json; charset=utf-8' },
});

export function createNuritLeadSender({ secret, fetcher = fetch, now = () => new Date() }) {
  return async request => {
    if (request.headers.get('origin') !== origin) return json({ accepted: false }, 403);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (request.method !== 'POST') return json({ accepted: false }, 405);
    if (!secret || secret.length < 32) return json({ accepted: false }, 503);
    if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json'))
      return json({ accepted: false }, 415);
    let input;
    try {
      const raw = await request.text();
      if (encoder.encode(raw).length > 8192) return json({ accepted: false }, 413);
      input = JSON.parse(raw);
    } catch { return json({ accepted: false }, 400); }
    if (!input || typeof input !== 'object' || !uuid.test(input.submissionId ?? '') ||
      !text(input.name, 200) || !text(input.phone, 40) || !text(input.topic, 200) ||
      (input.inquiry != null && input.inquiry !== '' && !inquiryText(input.inquiry)))
      return json({ accepted: false }, 400);
    const payload = { formId: 'nurit-team-building', submissionId: input.submissionId,
      submittedAt: now().toISOString(), pageUrl: `${origin}/`,
      fields: { name: input.name.trim(), phone: input.phone.trim() }, topic: input.topic.trim() };
    if (input.inquiry) payload.inquiry = input.inquiry.trim();
    const body = JSON.stringify(payload);
    const timestamp = String(Math.floor(now().getTime() / 1000));
    const key = await crypto.subtle.importKey('raw', encoder.encode(secret),
      { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const signature = new Uint8Array(await crypto.subtle.sign('HMAC', key,
      encoder.encode(`${timestamp}.${body}`)));
    const hex = Array.from(signature, byte => byte.toString(16).padStart(2, '0')).join('');
    try {
      const result = await fetcher(endpoint, { method: 'POST', redirect: 'error',
        signal: AbortSignal.timeout(10_000),
        headers: { 'Content-Type': 'application/json', 'X-Landing-Timestamp': timestamp,
          'X-Landing-Signature': `sha256=${hex}` }, body });
      const response = await result.json();
      if (result.ok && response?.accepted === true && typeof response.duplicate === 'boolean')
        return json({ accepted: true, duplicate: response.duplicate }, 200);
    } catch { /* An uncertain response is never treated as success. */ }
    return json({ accepted: false, retrySameSubmissionId: true }, 502);
  };
}
