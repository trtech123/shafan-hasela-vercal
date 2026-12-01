export type AlertKind = 'cron_stopped' | 'unclassified_source' | 'batch_delayed'
  | 'posting_uncertain' | 'reconciliation_failed' | 'capture_missing'
  | 'watchdog_incomplete' | 'delivery_test';
export type Incident = { kind: AlertKind; key: string; detail: Record<string, unknown> };
type SetOfIds = { count: number; ids: string[] };
export type AlertSnapshot = {
  captureEnabled: boolean;
  postingEnabled: boolean;
  cutoverAt: string;
  localDay: string;
  localTime: string;
  lastHeartbeatAt: string | null;
  unclassified: SetOfIds;
  missingCapture: SetOfIds;
  batchDelayed: SetOfIds;
  postingUncertain: SetOfIds;
  reconciliationFailed: SetOfIds;
};

export function alertIncidents(snapshot: AlertSnapshot, now: Date): Incident[] {
  if (!Number.isFinite(now.getTime()) || !/^\d{4}-\d{2}-\d{2}$/.test(snapshot.localDay))
    throw new Error('alert_snapshot_invalid');
  const out: Incident[] = [];
  const last = snapshot.lastHeartbeatAt ? Date.parse(snapshot.lastHeartbeatAt) : NaN;
  if (!Number.isFinite(last) || now.getTime() - last > 4 * 60_000) {
    out.push({ kind: 'cron_stopped',
      key: snapshot.lastHeartbeatAt ?? `never:${snapshot.localDay}`,
      detail: { lastHeartbeatAt: snapshot.lastHeartbeatAt } });
  }
  const groups: Array<[AlertKind, SetOfIds]> = [
    ['unclassified_source', snapshot.unclassified],
    ['capture_missing', snapshot.missingCapture],
    ['posting_uncertain', snapshot.postingUncertain],
    ['reconciliation_failed', snapshot.reconciliationFailed],
  ];
  for (const [kind, group] of groups) {
    if (!Number.isSafeInteger(group.count) || group.count < 0
      || !Array.isArray(group.ids) || group.ids.length > 20) throw new Error('alert_snapshot_invalid');
    for (const id of group.ids) {
      if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error('alert_snapshot_invalid');
      out.push({ kind, key: id, detail: { id } });
    }
    if (group.count > group.ids.length) out.push({ kind: 'watchdog_incomplete',
      key: `${snapshot.localDay}:${kind}`, detail: { kind, count: group.count } });
  }
  if (!Number.isSafeInteger(snapshot.batchDelayed.count) || snapshot.batchDelayed.count < 0
    || !Array.isArray(snapshot.batchDelayed.ids)) throw new Error('alert_snapshot_invalid');
  if (snapshot.batchDelayed.count) out.push({ kind: 'batch_delayed',
    key: `${snapshot.localDay}:${snapshot.batchDelayed.ids[0] ?? 'overflow'}`,
    detail: { count: snapshot.batchDelayed.count } });
  return out;
}

export function alertText(incident: Incident): string {
  const labels: Record<AlertKind, string> = {
    cron_stopped: 'הרצת Cron של Rivhit נעצרה או לא השלימה בהצלחה',
    unclassified_source: 'מקור Payper לא סווג לחשבונאות',
    batch_delayed: 'הכנת אצווה יומית התעכבה',
    posting_uncertain: 'תוצאת שידור לריווחית אינה ודאית',
    reconciliation_failed: 'נמצא פער בהתאמת פקודת Rivhit',
    capture_missing: 'מסמך Payper סופי ללא מקור Rivhit',
    watchdog_incomplete: 'ניטור Rivhit לא יכול לפרט את כל החריגות',
    delivery_test: 'בדיקת מסירת התראת Rivhit',
  };
  return `${labels[incident.kind]}\nסוג: ${incident.kind}\nמזהה אירוע: ${incident.key}\nיש לבדוק במסך הנהלת החשבונות. אין לשדר מחדש פקודת יומן שתוצאתה אינה ודאית.`;
}
