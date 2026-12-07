import { createClient } from '@supabase/supabase-js';
import { readPhysicalConfig } from './config.js';
import { createPhysicalDatabase } from './database.js';
import { createPhysicalRepository } from './repository.js';
import { createPhysicalPelecardProvider } from './provider.js';
import { createHostedEmvProvider } from './hosted-provider.js';
import { createPhysicalWorkflow } from './workflow.js';
import { send } from '@vercel/queue';
import { createDirectQueuePublisher } from './queue-publisher.js';

export function createPhysicalRuntime(env, overrides = {}) {
  const config = readPhysicalConfig(env);
  const database = overrides.database ?? createPhysicalDatabase(env);
  const cloudWorkerEnabled = env.PELECARD_PHYSICAL_CLOUD_WORKER_ENABLED === 'true';
  const directUiEnabled = env.PELECARD_PHYSICAL_DIRECT_UI_ENABLED === 'true';
  // Existing POS site triggers freeze the active catalog site. Keep this
  // separate route off until its own controlled card-present acceptance.
  const posEnabled = env.PELECARD_PHYSICAL_POS_ENABLED === 'true' &&
    config.enabled && config.dispatchEnabled && config.payperEnabled &&
    cloudWorkerEnabled && directUiEnabled;
  const walkinEnabled = posEnabled && env.PELECARD_PHYSICAL_WALKIN_ENABLED === 'true';
  const repository = createPhysicalRepository(database, { verifyStandaloneSite: posEnabled });
  const authClient = overrides.authClient ?? createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY,
    { auth: { autoRefreshToken: false, persistSession: false } });
  const provider = config.enabled
    ? createPhysicalPelecardProvider({ terminalNumber: config.terminalNumber,
      user: config.user, password: config.password, fetcher: overrides.fetcher })
    : { inspect: async () => { throw new Error('physical_disabled'); } };
  const hostedProvider = config.hostedEnabled
    ? createHostedEmvProvider({ terminal: config.terminalNumber,
      user: config.user, password: config.password }, overrides.fetcher)
    : null;
  const enqueueDirect = createDirectQueuePublisher(overrides.queueSend ?? send);
  const workflow = createPhysicalWorkflow({ ...repository, provider,
    hostedProvider, hostedEnabled: config.hostedEnabled,
    hostedInitEnabled: config.hostedInitEnabled, hostedUrls: config.hostedUrls,
    enabled: config.enabled, dispatchEnabled: config.dispatchEnabled,
    payperEnabled: config.payperEnabled,
    walkinEnabled,
    acceptanceOrderId: config.acceptanceOrderId,
    acceptanceAmountMinor: config.acceptanceAmountMinor,
    acceptanceRegister: config.acceptanceRegister,
    keep004DuringAcceptance: config.keep004DuringAcceptance,
    allowedRegisters: config.allowedRegisters,
    cloudWorkerEnabled, enqueueDirect,
    merchantTerminal: config.terminalNumber });
  return {
    enabled: config.enabled, dispatchEnabled: config.dispatchEnabled,
    payperEnabled: config.payperEnabled, cloudWorkerEnabled, directUiEnabled, posEnabled, walkinEnabled, enqueueDirect,
    acceptanceOrderId: config.acceptanceOrderId,
    allowedRegisters: config.allowedRegisters,
    acceptanceAmountMinor: config.acceptanceAmountMinor,
    acceptanceRegister: config.acceptanceRegister,
    keep004DuringAcceptance: config.keep004DuringAcceptance,
    hostedEnabled: config.hostedEnabled, hostedInitEnabled: config.hostedInitEnabled,
    workerMaxMs: config.workerMaxMs, database, repository, workflow,
    async authenticate(token) {
      const { data: { user } = {}, error } = await authClient.auth.getUser(token);
      if (error || !user) return null;
      const { data, error: profileError } = await authClient.from('profiles')
        .select('role').eq('id', user.id).single();
      if (profileError || !data) return null;
      const role = data.role === 'קופאי' ? 'cashier' : data.role;
      return { id: user.id, role };
    },
  };
}
