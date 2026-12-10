import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2.106.1';
import { RivhitClient } from '../_shared/rivhit/client.ts';
import { createRivhitJournalHandler } from '../_shared/rivhit-journal/handler.ts';
import { processRivhitJournal } from '../_shared/rivhit-journal/processor.ts';
import { SupabaseRivhitJournalStore } from '../_shared/rivhit-journal/repository.ts';
import { runDailyRivhitBatch } from '../_shared/rivhit-journal/daily.ts';
import type { JournalMapping } from '../_shared/rivhit-journal/mapper.ts';
import { reconcileRivhitJournal } from '../_shared/rivhit-journal/reconcile.ts';
import { withDailyProviderReference } from '../_shared/rivhit-journal/provider-reference.ts';

class DailyPostingStore extends SupabaseRivhitJournalStore {
  constructor(private readonly db: SupabaseClient) { super(db); }

  override async listReady(limit: number): Promise<string[]> {
    const day = await this.closingWindowOpen();
    if (!day) return [];
    const { data, error } = await this.db.from('rivhit_journal_entries')
      .select('id,rivhit_daily_journal_batches!inner(posting_day)')
      .eq('status', 'ready').eq('rivhit_daily_journal_batches.posting_day', day)
      .order('created_at', { ascending: true }).limit(limit);
    if (error) throw new Error('journal_daily_queue_list_failed');
    return (data ?? []).map(row => String(row.id));
  }

  override async claim(id: string) {
    const entry = await super.claim(id);
    if (!entry) return null;
    const { data, error } = await this.db.rpc('allocate_rivhit_daily_provider_reference', { p_entry_id: id });
    if (error) throw new Error('journal_provider_reference_allocation_failed');
    if (data === null) return null;
    return { ...entry, draft: withDailyProviderReference(entry.draft, data) };
  }

  override async inspect(id: string) {
    const entry = await super.inspect(id);
    if (!entry) return null;
    const { data, error } = await this.db.from('rivhit_daily_provider_references')
      .select('number').eq('entry_id', id).maybeSingle();
    if (error) throw new Error('journal_provider_reference_lookup_failed');
    return data ? { ...entry, draft: withDailyProviderReference(entry.draft, data.number) } : entry;
  }
}

const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const postingEnabled = Deno.env.get('RIVHIT_JOURNAL_POSTING_ENABLED') === 'true';
const ingestionEnabled = Deno.env.get('RIVHIT_JOURNAL_INGESTION_ENABLED') === 'true';
function runtime() {
  const url = Deno.env.get('SUPABASE_URL');
  if (!url || !serviceKey) throw new Error('journal_configuration_missing');
  return new DailyPostingStore(createClient(url, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  }));
}
function mappings(): JournalMapping[] {
  const raw = Deno.env.get('RIVHIT_JOURNAL_MAPPINGS_JSON');
  if (!raw) return [];
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed) || parsed.length > 20) throw new Error('journal_mapping_invalid');
  return parsed as JournalMapping[];
}
async function process(entryId: string, store = runtime()) {
  const token = Deno.env.get('RIVHIT_API_TOKEN');
  if (!token) throw new Error('journal_configuration_missing');
  return processRivhitJournal(entryId, { store, provider: new RivhitClient({
    apiToken: token, timeoutMs: 12_000,
  }) });
}
async function reconcile(entryId: string, store = runtime()) {
  const token = Deno.env.get('RIVHIT_API_TOKEN');
  if (!token) throw new Error('journal_configuration_missing');
  return reconcileRivhitJournal(entryId, {
    store, provider: new RivhitClient({ apiToken: token, timeoutMs: 12_000 }),
  });
}
const handler = createRivhitJournalHandler({
  serviceKey,
  enabled: postingEnabled && !!serviceKey && !!Deno.env.get('RIVHIT_API_TOKEN'),
  ingestionEnabled: ingestionEnabled && !!serviceKey,
  process,
  reconcile,
  async batch() {
    const store = runtime();
    const result = await runDailyRivhitBatch({ store, process: id => process(id, store),
      reconcile: id => reconcile(id, store),
      mappings: mappings(), ingestionEnabled, postingEnabled });
    const complete = { ...result, overdue: await store.overdueCounts() };
    await store.recordWorkerHeartbeat(complete);
    return complete;
  },
});

Deno.serve(handler);
