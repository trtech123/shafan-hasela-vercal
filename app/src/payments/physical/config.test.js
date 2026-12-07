import { describe, expect, test } from 'vitest';
import { readPhysicalConfig } from '../../../server/pelecard-physical/config.js';

describe('physical configuration', () => {
  test('is disabled without an explicit physical flag', () => {
    expect(readPhysicalConfig({}).enabled).toBe(false);
  });
  test('never falls back to hosted credentials', () => {
    expect(() => readPhysicalConfig({ PELECARD_PHYSICAL_ENABLED: 'true', PELECARD_LIVE_USER: 'hosted', PELECARD_LIVE_PASSWORD: 'hosted' })).toThrow('physical_credentials_required');
  });
  test('requires a second explicit financial dispatch gate', () => {
    expect(readPhysicalConfig({ PELECARD_PHYSICAL_ENABLED: 'true', PELECARD_PHYSICAL_USER: 'user', PELECARD_PHYSICAL_PASSWORD: 'pass', PELECARD_PHYSICAL_TERMINAL: '2814926015' }).dispatchEnabled).toBe(false);
  });
  test('the physical terminal number must be independently configured', () => {
    expect(() => readPhysicalConfig({ PELECARD_PHYSICAL_ENABLED: 'true', PELECARD_PHYSICAL_USER: 'user', PELECARD_PHYSICAL_PASSWORD: 'pass', PELECARD_LIVE_TERMINAL: '2814926015' })).toThrow('physical_terminal_required');
  });
  test('live transport needs explicit approval and a long-lived worker', () => {
    const base = { PELECARD_PHYSICAL_ENABLED: 'true', PELECARD_PHYSICAL_USER: 'user', PELECARD_PHYSICAL_PASSWORD: 'pass', PELECARD_PHYSICAL_TERMINAL: '2814926015', PELECARD_PHYSICAL_DISPATCH_ENABLED: 'true' };
    expect(() => readPhysicalConfig(base)).toThrow('physical_worker_duration_required');
    expect(readPhysicalConfig({ ...base, PELECARD_PHYSICAL_WORKER_MAX_MS: '330000' })).toMatchObject({
      enabled: true, dispatchEnabled: true, terminalNumber: '2814926015', workerMaxMs: 330000,
    });
  });
  test('controlled acceptance requires an exact order and amount pair', () => {
    const base = { PELECARD_PHYSICAL_ENABLED: 'true', PELECARD_PHYSICAL_USER: 'user',
      PELECARD_PHYSICAL_PASSWORD: 'pass', PELECARD_PHYSICAL_TERMINAL: '2814926015' };
    const orderId = '44444444-4444-4444-8444-444444444444';
    expect(() => readPhysicalConfig({ ...base, PELECARD_PHYSICAL_ACCEPTANCE_ORDER_ID: orderId }))
      .toThrow('physical_acceptance_scope_invalid');
    expect(() => readPhysicalConfig({ ...base, PELECARD_PHYSICAL_ACCEPTANCE_ORDER_ID: orderId,
      PELECARD_PHYSICAL_ACCEPTANCE_AMOUNT_MINOR: '0' })).toThrow('physical_acceptance_scope_invalid');
    expect(() => readPhysicalConfig({ ...base, PELECARD_PHYSICAL_TERMINAL: '0000000000',
      PELECARD_PHYSICAL_ACCEPTANCE_ORDER_ID: orderId,
      PELECARD_PHYSICAL_ACCEPTANCE_AMOUNT_MINOR: '1500' })).toThrow('physical_acceptance_scope_invalid');
    expect(readPhysicalConfig({ ...base, PELECARD_PHYSICAL_ACCEPTANCE_ORDER_ID: orderId,
      PELECARD_PHYSICAL_ACCEPTANCE_AMOUNT_MINOR: '1500' })).toMatchObject({
      acceptanceOrderId: orderId, acceptanceAmountMinor: 1500 });
  });
  test('additional CT20 shops require a strict allowlist and a matching acceptance register', () => {
    const base = { PELECARD_PHYSICAL_ENABLED: 'true', PELECARD_PHYSICAL_USER: 'user',
      PELECARD_PHYSICAL_PASSWORD: 'pass', PELECARD_PHYSICAL_TERMINAL: '2814926015' };
    expect(readPhysicalConfig(base).allowedRegisters).toEqual(['004']);
    for (const invalid of ['003', '004,003', '004,005,005', '004, 005', '005'])
      expect(() => readPhysicalConfig({ ...base, PELECARD_PHYSICAL_CT20_REGISTERS: invalid }))
        .toThrow('physical_ct20_registers_invalid');
    const scoped = { ...base, PELECARD_PHYSICAL_CT20_REGISTERS: '004,005',
      PELECARD_PHYSICAL_ACCEPTANCE_ORDER_ID: '44444444-4444-4444-8444-444444444444',
      PELECARD_PHYSICAL_ACCEPTANCE_AMOUNT_MINOR: '100' };
    expect(() => readPhysicalConfig({ ...scoped, PELECARD_PHYSICAL_ACCEPTANCE_REGISTER: '006' }))
      .toThrow('physical_acceptance_scope_invalid');
    expect(readPhysicalConfig({ ...scoped, PELECARD_PHYSICAL_ACCEPTANCE_REGISTER: '005' }))
      .toMatchObject({ allowedRegisters: ['004', '005'], acceptanceRegister: '005' });
    expect(readPhysicalConfig({ ...scoped, PELECARD_PHYSICAL_ACCEPTANCE_REGISTER: '005',
      PELECARD_PHYSICAL_KEEP_004_DURING_ACCEPTANCE: 'true' }))
      .toMatchObject({ keep004DuringAcceptance: true });
    expect(() => readPhysicalConfig({ ...base,
      PELECARD_PHYSICAL_KEEP_004_DURING_ACCEPTANCE: 'true' }))
      .toThrow('physical_acceptance_scope_invalid');
  });
});
