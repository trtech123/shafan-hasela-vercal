import { expect, test, vi } from 'vitest';
import { getPhysicalAvailability, startDirectPhysical } from './client.js';

test('cashier reads restricted direct availability without preparing an intent', async () => {
  const client = { auth: { getSession: async () => ({ data: { session: { access_token: 'synthetic' } } }) } };
  const actions = [];
  const fetcher = vi.fn(async (_url, options) => {
    actions.push(JSON.parse(options.body).action);
    return Response.json({ visible: true, ready: false, route: 'direct', registerReady: true });
  });
  expect(await getPhysicalAvailability(client, fetcher)).toEqual({
    visible: true, ready: false, route: 'direct', registerReady: true });
  expect(actions).toEqual(['capability']);
});
test('scheduled-order capability identifies the one order eligible for controlled acceptance', async () => {
  const client = { auth: { getSession: async () => ({ data: { session: { access_token: 'synthetic' } } }) } };
  const orderId = '11111111-1111-4111-8111-111111111111';
  const fetcher = vi.fn(async () => Response.json({ visible: true, ready: false,
    route: 'direct', registerReady: true }));
  await getPhysicalAvailability(client, fetcher, orderId);
  expect(JSON.parse(fetcher.mock.calls[0][1].body)).toEqual({ action: 'capability', orderId });
});

test('one cashier action reserves existing order for direct worker without hosted redirect', async () => {
  const orderId = '11111111-1111-4111-8111-111111111111';
  const requestKey = '22222222-2222-4222-8222-222222222222';
  const actions = [];
  const client = { auth: { getSession: async () => ({ data: { session: { access_token: 'synthetic' } } }) } };
  const fetcher = vi.fn(async (_url, options) => {
    const body = JSON.parse(options.body); actions.push(body.action);
    return Response.json(body.action === 'devices'
      ? [{ registerNumber: '004', model: 'CT20', label: 'Synthetic CT20', workstationCode: 'GENERAL' }]
      : { paymentId: '33333333-3333-4333-8333-333333333333', orderId,
        state: 'reserved', registerNumber: '004', amountMinor: 1500, saleId: null,
        redirectUrl: null });
  });
  const saved = await startDirectPhysical(client, { requestKey, orderId,
    amountMinor: 1500, fetcher });
  expect(saved.state).toBe('reserved');
  expect(actions).toEqual(['devices', 'prepareOrder', 'enqueueDirect']);
  expect(JSON.parse(fetcher.mock.calls[1][1].body)).toMatchObject({
    orderId, amountMinor: 1500, workstationCode: 'GENERAL' });
});
test('direct client uses only the server-approved CT20 assignment selected by workstation', async () => {
  const requestKey = '22222222-2222-4222-8222-222222222222';
  const orderId = '11111111-1111-4111-8111-111111111111';
  const client = { auth: { getSession: async () => ({ data: { session: { access_token: 'synthetic' } } }) } };
  const calls = [];
  const fetcher = vi.fn(async (_url, options) => {
    const body = JSON.parse(options.body); calls.push(body);
    return Response.json(body.action === 'devices'
      ? [{ registerNumber: '005', model: 'CT20', label: 'Side', workstationCode: 'SIDE' }]
      : { paymentId: '33333333-3333-4333-8333-333333333333', orderId,
        state: 'reserved', registerNumber: '005', amountMinor: 1500, saleId: null });
  });
  await startDirectPhysical(client, { requestKey, orderId, amountMinor: 1500,
    workstationCode: 'SIDE', fetcher });
  expect(calls.map(call => call.action)).toEqual(['devices', 'prepareOrder', 'enqueueDirect']);
  expect(calls[1].workstationCode).toBe('SIDE');
});
