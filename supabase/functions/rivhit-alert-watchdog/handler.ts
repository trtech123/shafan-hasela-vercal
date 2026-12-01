import { alertIncidents, alertText, type AlertSnapshot, type Incident } from
  '../_shared/rivhit-journal/alerts.ts';

type Dependencies = {
  verifySecret: (supplied: string) => Promise<boolean>;
  now: () => Date;
  snapshot: () => Promise<AlertSnapshot>;
  claim: (incident: Incident) => Promise<string | null>;
  send: (subject: string, text: string) => Promise<string>;
  finish: (id: string, state: 'sent' | 'uncertain', messageId?: string) => Promise<void>;
};
const json = (body: unknown, status: number) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
});
export function createWatchdogHandler(deps: Dependencies) {
  return async (request: Request): Promise<Response> => {
    if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
    const supplied = request.headers.get('x-rivhit-watchdog-secret') ?? '';
    if (!supplied || !await deps.verifySecret(supplied))
      return json({ error: 'authentication_required' }, 401);
    let body: unknown;
    try { body = await request.json(); } catch { return json({ error: 'invalid_request' }, 400); }
    if (!body || typeof body !== 'object' || Array.isArray(body)
      || Object.keys(body).length !== 1
      || !['scan', 'test'].includes((body as { operation?: string }).operation ?? ''))
      return json({ error: 'invalid_request' }, 400);
    const operation = (body as { operation: 'scan' | 'test' }).operation;
    try {
      const incidents = operation === 'test'
        ? [{ kind: 'delivery_test' as const, key: deps.now().toISOString().slice(0, 10),
          detail: { synthetic: true } }]
        : alertIncidents(await deps.snapshot(), deps.now());
      let sent = 0, duplicate = 0;
      for (const incident of incidents.slice(0, 50)) {
        const id = await deps.claim(incident);
        if (!id) { duplicate++; continue; }
        try {
          const providerId = await deps.send(`Shafan Hasela · התראת Rivhit: ${incident.kind}`,
            alertText(incident));
          await deps.finish(id, 'sent', providerId);
          sent++;
        } catch {
          await deps.finish(id, 'uncertain').catch(() => {});
          return json({ error: 'alert_delivery_uncertain', sent, duplicate }, 503);
        }
      }
      if (incidents.length > 50) return json({ error: 'alert_capacity_exceeded', sent }, 503);
      return json({ sent, duplicate, detected: incidents.length }, 200);
    } catch {
      return json({ error: 'alert_monitor_unavailable' }, 503);
    }
  };
}
