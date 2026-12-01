import { createClient } from 'npm:@supabase/supabase-js@2.106.1';
import nodemailer from 'npm:nodemailer@10.0.13';
import { createWatchdogHandler } from './handler.ts';
import type { AlertSnapshot, Incident } from '../_shared/rivhit-journal/alerts.ts';

const env = (key: string) => Deno.env.get(key) ?? '';
const service = env('SUPABASE_SERVICE_ROLE_KEY');
const recipient = env('RIVHIT_ALERT_RECIPIENT');
const sender = env('GMAIL_USER');
const password = env('GMAIL_APP_PASSWORD');
const db = createClient(env('SUPABASE_URL'), service, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const configured = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)
  && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(sender) && !!password && !!service;

const handler = createWatchdogHandler({
  now: () => new Date(),
  async verifySecret(supplied) {
    if (!service || supplied.length > 256) return false;
    const { data, error } = await db.rpc('rivhit_watchdog_secret_hash');
    if (error || typeof data !== 'string' || !/^[0-9a-f]{64}$/.test(data)) return false;
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256',
      new TextEncoder().encode(supplied)));
    const expected = Uint8Array.from(data.match(/../g) ?? [], value => parseInt(value, 16));
    let difference = 0;
    for (let i = 0; i < hash.length; i++) difference |= hash[i] ^ expected[i];
    return difference === 0;
  },
  async snapshot() {
    if (!configured) throw new Error('alert_configuration_missing');
    const { data, error } = await db.rpc('rivhit_monitor_snapshot');
    if (error || !data || typeof data !== 'object' || Array.isArray(data))
      throw new Error('alert_snapshot_unavailable');
    return data as AlertSnapshot;
  },
  async claim(incident: Incident) {
    if (!configured) throw new Error('alert_configuration_missing');
    const { data, error } = await db.from('rivhit_operational_alerts').insert({
      kind: incident.kind, incident_key: incident.key, detail: incident.detail,
    }).select('id').single();
    if (error?.code === '23505') return null;
    if (error || typeof data?.id !== 'string') throw new Error('alert_claim_failed');
    return data.id;
  },
  async send(subject: string, text: string) {
    if (!configured) throw new Error('alert_configuration_missing');
    const transport = nodemailer.createTransport({
      host: 'smtp.gmail.com', port: 465, secure: true,
      connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 20000,
      tls: { minVersion: 'TLSv1.2', rejectUnauthorized: true },
      auth: { user: sender, pass: password },
    });
    try {
      const sent = await transport.sendMail({
        from: sender, to: recipient, subject, text,
        disableFileAccess: true, disableUrlAccess: true,
      });
      if (!sent.messageId || !Array.isArray(sent.accepted)
        || sent.accepted.length !== 1 || sent.accepted[0] !== recipient)
        throw new Error('alert_provider_response_uncertain');
      return sent.messageId;
    } finally { transport.close(); }
  },
  async finish(id, state, messageId) {
    const { data, error } = await db.from('rivhit_operational_alerts').update({
      delivery_state: state,
      ...(state === 'sent' ? { sent_at: new Date().toISOString(),
        provider_message_id: messageId } : {}),
    }).eq('id', id).eq('delivery_state', 'reserved').select('id').single();
    if (error || data?.id !== id) throw new Error('alert_finish_failed');
  },
});
Deno.serve(handler);
