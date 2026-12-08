import { createClient } from 'npm:@supabase/supabase-js@2.106.1';
import { RivhitClient } from '../_shared/rivhit/client.ts';
import { createRivhitReadOnlyHandler } from '../_shared/rivhit-journal/readonly.ts';
import { authorizeRivhitUser } from './authorization.js';
import { REQUEST_REFERENCE, summarizeStatus } from '../_shared/rivhit/status.ts';

const url = Deno.env.get('SUPABASE_URL') ?? '';
const anonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
const token = Deno.env.get('RIVHIT_API_TOKEN') ?? '';

const handler = createRivhitReadOnlyHandler({
  async authorize(jwt) {
    return authorizeRivhitUser(jwt, { url, anonKey, createClient });
  },
  provider: {
    sortCodeList: () => new RivhitClient({ apiToken: token }).sortCodeList(),
    journalsReport: date => new RivhitClient({ apiToken: token }).journalsReport(date),
    projectList: () => new RivhitClient({ apiToken: token }).projectList(),
    paymentTypeList: () => new RivhitClient({ apiToken: token }).paymentTypeList(),
    accountCard: id => new RivhitClient({ apiToken: token }).accountCard(id),
    profitLossAccounts: (year, fromMonth, toMonth) => new RivhitClient({ apiToken: token })
      .profitLossAccounts(year, fromMonth, toMonth),
    async requestStatus(operation) {
      if (!token) throw new Error('rivhit_token_missing');
      const method = operation === 'all' ? 'Status.AllRequests' : 'Status.LastRequest';
      const response = await fetch(
        `https://api.rivhit.co.il/online/RivhitOnlineAPI.svc/${method}/JSON`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ api_token: token, request_reference: REQUEST_REFERENCE }),
          signal: AbortSignal.timeout(12_000),
        });
      const raw = await response.text();
      if (raw.length > 200_000) throw new Error('rivhit_status_too_large');
      return { httpStatus: response.status,
        ...summarizeStatus(JSON.parse(raw), operation, token) };
    },
  },
});
Deno.serve(handler);
