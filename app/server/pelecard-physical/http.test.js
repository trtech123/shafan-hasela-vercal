import test from 'node:test';
import assert from 'node:assert/strict';
import { createPhysicalHttpHandler } from './http.js';

const actor = { id: '11111111-1111-4111-8111-111111111111', role: 'cashier' };
const requestKey = '22222222-2222-4222-8222-222222222222';
const paymentId = '33333333-3333-4333-8333-333333333333';
const view = { paymentId, route: 'direct', state: 'reserved', registerNumber: '004', amountMinor: 2400, saleId: null };
function setup() {
  const calls = [];
  const deps = {
    authenticate: async token => token === 'valid' ? actor : null,
    enabled: true,
    repository: { viewByRequest: async () => view, cancelReserved: async () => { calls.push(['cancel']); return true; },
      listDevices: async () => [{ registerNumber: '004', workstationCode: 'FRONT_DESK', label: 'CT20 front', model: 'CT20' }] },
    workflow: {
      start: async input => { calls.push(['start', input]); return { id: paymentId, state: 'reserved' }; },
      startOrder: async input => { calls.push(['startOrder', input]); return { id: paymentId, state: 'reserved' }; },
      openHosted: async () => { calls.push(['openHosted']); },
      verify: async id => { calls.push(['verify', id]); return { state: 'uncertain' }; },
    },
  };
  const request = body => new Request('https://example.com/api/pelecard-physical', {
    method: 'POST', headers: { authorization: 'Bearer valid', 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { deps, calls, request };
}
test('authenticated prepare reserves a server-priced physical intent without dispatch', async () => {
  const s = setup();
  s.deps.posEnabled = true;
  const response = await createPhysicalHttpHandler(s.deps)(s.request({ action: 'prepare', requestKey,
    workstationCode: 'FRONT_DESK', cart: { lines: [{ kind: 'product', id: paymentId, qty: 1 }] },
    billing: { kind: 'person', name: 'Customer', identity: '123456789', email: 'test@example.com' } }));
  assert.equal(response.status, 201);
  assert.deepEqual(await response.json(), view);
  assert.equal(s.calls.length, 1);
  assert.equal(s.calls[0][0], 'start');
  assert.equal(s.calls[0][1].actorId, actor.id);
});
test('walk-in physical preparation requires its own server gate before reservation', async () => {
  const s = setup();
  s.deps.posEnabled = true;
  const body = { action: 'prepare', requestKey, workstationCode: 'FRONT_DESK',
    cart: { lines: [{ kind: 'product', id: paymentId, qty: 1 }] }, billing: { kind: 'walkin' } };
  const blocked = await createPhysicalHttpHandler(s.deps)(s.request(body));
  assert.equal(blocked.status, 503);
  assert.deepEqual(s.calls, []);
  s.deps.walkinEnabled = true;
  const prepared = await createPhysicalHttpHandler(s.deps)(s.request(body));
  assert.equal(prepared.status, 201);
  assert.deepEqual(s.calls[0][1].billing, { kind: 'walkin' });
  for (const role of ['operations', 'instructor']) {
    s.deps.authenticate = async () => ({ id: actor.id, role });
    assert.equal((await createPhysicalHttpHandler(s.deps)(s.request(body))).status, 403);
  }
  assert.equal(s.calls.length, 1);
});
test('walk-in capability requires enabled server and accounting gate', async () => {
  const s = setup();
  Object.assign(s.deps, { directUiEnabled: true, enabled: true, posEnabled: true,
    dispatchEnabled: true, payperEnabled: true, cloudWorkerEnabled: true,
    workerMaxMs: 360000, walkinEnabled: true });
  s.deps.repository.walkinReady = async () => false;
  const handler = createPhysicalHttpHandler(s.deps);
  assert.equal((await (await handler(s.request({ action: 'capability' }))).json()).walkinReady, false);
  s.deps.repository.walkinReady = async () => true;
  assert.equal((await (await handler(s.request({ action: 'capability' }))).json()).walkinReady, true);
  s.deps.authenticate = async () => ({ id: actor.id, role: 'instructor' });
  assert.equal((await (await handler(s.request({ action: 'capability' }))).json()).walkinReady, false);
});
test('standalone CT20 is blocked without a verified sale site while order collection remains available', async () => {
  const s = setup();
  s.deps.directUiEnabled = true;
  s.deps.dispatchEnabled = true;
  s.deps.payperEnabled = true;
  s.deps.cloudWorkerEnabled = true;
  s.deps.workerMaxMs = 360_000;
  const handler = createPhysicalHttpHandler(s.deps);
  assert.deepEqual(await (await handler(s.request({ action: 'capability' }))).json(),
    { visible: true, ready: false, route: 'direct', registerReady: true });
  const blocked = await handler(s.request({ action: 'prepare', requestKey,
    workstationCode: 'FRONT_DESK', cart: { lines: [{ kind: 'product', id: paymentId, qty: 1 }] },
    billing: { kind: 'person', name: 'Customer', identity: '123456789', email: 'test@example.com' } }));
  assert.equal(blocked.status, 503);
  assert.deepEqual(await blocked.json(), { error: 'physical_pos_site_required' });
  assert.deepEqual(s.calls, []);
  assert.deepEqual(await (await handler(s.request({ action: 'capability', orderId: paymentId }))).json(),
    { visible: true, ready: true, route: 'direct', registerReady: true });
  assert.equal((await handler(s.request({ action: 'prepareOrder', requestKey,
    workstationCode: 'FRONT_DESK', orderId: paymentId, amountMinor: 100 }))).status, 201);
  assert.equal(s.calls[0][0], 'startOrder');
});
test('physical actions admit admin and cashier and reject operations and instructor before reservation', async () => {
  const s = setup();
  s.deps.hostedEnabled = true;
  s.deps.hostedInitEnabled = true;
  for (const role of ['admin', 'cashier']) {
    s.deps.authenticate = async () => ({ id: actor.id, role });
    assert.equal((await createPhysicalHttpHandler(s.deps)(s.request({ action: 'prepareOrder',
      requestKey, workstationCode: 'FRONT_DESK', orderId: paymentId, amountMinor: 1500 }))).status, 201);
    assert.equal((await createPhysicalHttpHandler(s.deps)(s.request({ action: 'openHosted', requestKey }))).status, 200);
  }
  assert.deepEqual(s.calls.map(([action]) => action), ['startOrder', 'openHosted', 'startOrder', 'openHosted']);
  for (const role of ['operations', 'instructor']) {
    s.deps.authenticate = async () => ({ id: actor.id, role });
    for (const action of ['prepareOrder', 'openHosted', 'enqueueDirect']) {
      assert.equal((await createPhysicalHttpHandler(s.deps)(s.request({ action,
        requestKey, workstationCode: 'FRONT_DESK', orderId: paymentId, amountMinor: 1500 }))).status, 403);
    }
  }
  assert.equal(s.calls.length, 4);
});

test('instructors cannot prepare, open or dispatch physical payments but may inspect an existing attempt', async () => {
  const s = setup();
  s.deps.authenticate = async () => ({ id: actor.id, role: 'instructor' });
  s.deps.posEnabled = true;
  s.deps.hostedEnabled = true;
  s.deps.hostedInitEnabled = true;
  s.deps.directUiEnabled = true;
  s.deps.dispatchEnabled = true;
  s.deps.payperEnabled = true;
  s.deps.cloudWorkerEnabled = true;
  s.deps.workerMaxMs = 360_000;
  s.deps.enqueueDirect = async id => s.calls.push(['enqueue', id]);
  const handler = createPhysicalHttpHandler(s.deps);
  for (const body of [
    { action: 'prepareOrder', requestKey, workstationCode: 'FRONT_DESK', orderId: paymentId, amountMinor: 100 },
    { action: 'prepare', requestKey, workstationCode: 'FRONT_DESK', cart: {}, billing: {} },
    { action: 'openHosted', requestKey },
    { action: 'enqueueDirect', requestKey },
  ]) assert.equal((await handler(s.request(body))).status, 403);
  assert.deepEqual(s.calls, []);
  assert.deepEqual(await (await handler(s.request({ action: 'capability' }))).json(),
    { visible: false, ready: false, route: 'direct', registerReady: false });
  assert.equal((await handler(s.request({ action: 'status', requestKey }))).status, 200);
  assert.equal((await handler(s.request({ action: 'verify', requestKey }))).status, 200);
  assert.deepEqual(s.calls, [['verify', paymentId]]);
});
test('order preparation passes only the order identity and requested amount to the physical workflow', async () => {
  const s = setup();
  const orderId = '44444444-4444-4444-8444-444444444444';
  const response = await createPhysicalHttpHandler(s.deps)(s.request({ action: 'prepareOrder', requestKey,
    workstationCode: 'FRONT_DESK', orderId, amountMinor: 1200 }));
  assert.equal(response.status, 201);
  assert.deepEqual(s.calls, [['startOrder', { actorId: actor.id, actorRole: actor.role,
    workstationId: 'FRONT_DESK', requestKey, orderId, amountMinor: 1200 }]]);
  const polluted = await createPhysicalHttpHandler(s.deps)(s.request({ action: 'prepareOrder', requestKey,
    workstationCode: 'FRONT_DESK', orderId, amountMinor: 1200, cart: { lines: [] } }));
  assert.equal(polluted.status, 400);
});
test('status and verify cannot dispatch a financial request', async () => {
  const s = setup();
  assert.equal((await createPhysicalHttpHandler(s.deps)(s.request({ action: 'status', requestKey }))).status, 200);
  assert.equal((await createPhysicalHttpHandler(s.deps)(s.request({ action: 'verify', requestKey }))).status, 200);
  assert.deepEqual(s.calls, [['verify', paymentId]]);
});
test('direct enqueue awaits durable acknowledgement for an authorized collection role', async () => {
  const s = setup();
  s.deps.testActorId = '55555555-5555-4555-8555-555555555555';
  s.deps.dispatchEnabled = true;
  s.deps.cloudWorkerEnabled = true;
  s.deps.payperEnabled = true;
  s.deps.enqueueDirect = async id => { s.calls.push(['enqueue', id]); return 'message-1'; };
  const response = await createPhysicalHttpHandler(s.deps)(s.request({ action: 'enqueueDirect', requestKey }));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).state, 'reserved');
  assert.deepEqual(s.calls, [['enqueue', paymentId]]);
  s.deps.authenticate = async () => ({ id: actor.id, role: 'operations' });
  s.deps.repository.viewByRequest = async () => ({ ...view, state: 'pending' });
  assert.equal((await createPhysicalHttpHandler(s.deps)(s.request({ action: 'enqueueDirect', requestKey }))).status, 403);
  assert.deepEqual(s.calls, [['enqueue', paymentId]]);
});
test('enqueue failure never claims or sends J4 and can be retried with the same intent', async () => {
  const s = setup();
  s.deps.dispatchEnabled = true;
  s.deps.cloudWorkerEnabled = true;
  s.deps.payperEnabled = true;
  s.deps.enqueueDirect = async id => { s.calls.push(['enqueue', id]); if (s.calls.length === 1) throw Error('network'); };
  const handler = createPhysicalHttpHandler(s.deps);
  assert.equal((await handler(s.request({ action: 'enqueueDirect', requestKey }))).status, 502);
  assert.equal((await handler(s.request({ action: 'enqueueDirect', requestKey }))).status, 200);
  assert.deepEqual(s.calls, [['enqueue', paymentId], ['enqueue', paymentId]]);
});
test('direct enqueue refuses a charge while merchant Payper confirmation gate is off', async () => {
  const s = setup();
  s.deps.dispatchEnabled = true;
  s.deps.cloudWorkerEnabled = true;
  s.deps.payperEnabled = false;
  s.deps.enqueueDirect = async () => { throw Error('must not publish'); };
  assert.equal((await createPhysicalHttpHandler(s.deps)(s.request({ action: 'enqueueDirect', requestKey }))).status, 503);
});
test('hosted open is authenticated, separately gated, and returns only the saved session', async () => {
  const s = setup();
  s.deps.hostedEnabled = true;
  s.deps.hostedInitEnabled = true;
  s.deps.workflow.openHosted = async id => { s.calls.push(['openHosted', id]);
    return { state: 'pending' }; };
  const response = await createPhysicalHttpHandler(s.deps)(s.request({ action: 'openHosted', requestKey }));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).hostedAvailable, true);
  assert.deepEqual(s.calls, [['openHosted', paymentId]]);
  s.deps.hostedEnabled = false;
  assert.equal((await createPhysicalHttpHandler(s.deps)(s.request({ action: 'openHosted', requestKey }))).status, 503);
});
test('cancel only invokes the pre-dispatch reservation release', async () => {
  const s = setup();
  const response = await createPhysicalHttpHandler(s.deps)(s.request({ action: 'cancel', requestKey }));
  assert.equal(response.status, 200);
  assert.deepEqual(s.calls, [['cancel']]);
});
test('staff can list enabled workstation assignments without credentials', async () => {
  const s = setup();
  const response = await createPhysicalHttpHandler(s.deps)(s.request({ action: 'devices' }));
  assert.deepEqual(await response.json(), [{ registerNumber: '004', workstationCode: 'FRONT_DESK', label: 'CT20 front', model: 'CT20' }]);
});

test('unapproved CT20 and N86 assignments cannot reserve or enqueue through direct HTTP', async () => {
  const s = setup();
  s.deps.directUiEnabled = true;
  s.deps.dispatchEnabled = true;
  s.deps.payperEnabled = true;
  s.deps.cloudWorkerEnabled = true;
  s.deps.workerMaxMs = 360_000;
  s.deps.repository.listDevices = async () => [
    { registerNumber: '004', workstationCode: 'FRONT_DESK', model: 'CT20', label: 'Front' },
    { registerNumber: '005', workstationCode: 'SIDE', model: 'CT20', label: 'Side' },
    { registerNumber: '003', workstationCode: 'MOBILE', model: 'N86', label: 'Mobile' },
  ];
  const handler = createPhysicalHttpHandler(s.deps);
  assert.deepEqual((await (await handler(s.request({ action: 'devices' }))).json())
    .map(device => device.registerNumber), ['004']);
  assert.equal((await handler(s.request({ action: 'prepareOrder', requestKey,
    workstationCode: 'SIDE', orderId: paymentId, amountMinor: 2400 }))).status, 503);
  assert.deepEqual(s.calls, []);
  s.deps.allowedRegisters = ['004', '005'];
  const approved = createPhysicalHttpHandler(s.deps);
  assert.deepEqual((await (await approved(s.request({ action: 'devices' }))).json())
    .map(device => device.registerNumber), ['004', '005']);
  assert.equal((await approved(s.request({ action: 'prepareOrder', requestKey,
    workstationCode: 'MOBILE', orderId: paymentId, amountMinor: 2400 }))).status, 503);
  assert.equal((await approved(s.request({ action: 'prepareOrder', requestKey,
    workstationCode: 'SIDE', orderId: paymentId, amountMinor: 2400 }))).status, 201);
  assert.equal(s.calls.length, 1);
});
test('controlled acceptance exposes only its selected CT20 register', async () => {
  const s = setup();
  s.deps.directUiEnabled = true;
  s.deps.allowedRegisters = ['004', '005'];
  s.deps.acceptanceOrderId = paymentId;
  s.deps.acceptanceAmountMinor = 100;
  s.deps.acceptanceRegister = '005';
  s.deps.repository.listDevices = async () => [
    { registerNumber: '004', workstationCode: 'FRONT_DESK', model: 'CT20', label: 'Front' },
    { registerNumber: '005', workstationCode: 'SIDE', model: 'CT20', label: 'Side' },
  ];
  const handler = createPhysicalHttpHandler(s.deps);
  assert.deepEqual((await (await handler(s.request({ action: 'devices' }))).json())
    .map(device => device.registerNumber), ['005']);
  assert.equal((await handler(s.request({ action: 'prepareOrder', requestKey,
    workstationCode: 'FRONT_DESK', orderId: paymentId, amountMinor: 100 }))).status, 503);
  assert.deepEqual(s.calls, []);
});

test('new-register acceptance leaves approved 004 order collection available', async () => {
  const s = setup();
  Object.assign(s.deps, { directUiEnabled: true, dispatchEnabled: true,
    payperEnabled: true, cloudWorkerEnabled: true, workerMaxMs: 360_000,
    allowedRegisters: ['004', '005'], acceptanceOrderId: paymentId,
    acceptanceAmountMinor: 100, acceptanceRegister: '005',
    keep004DuringAcceptance: true });
  s.deps.repository.listDevices = async () => [
    { registerNumber: '004', workstationCode: 'FRONT_DESK', model: 'CT20', label: 'Front' },
    { registerNumber: '005', workstationCode: 'SIDE', model: 'CT20', label: 'Side' },
  ];
  const handler = createPhysicalHttpHandler(s.deps);
  assert.deepEqual((await (await handler(s.request({ action: 'devices' }))).json())
    .map(device => device.registerNumber), ['004', '005']);
  const otherOrder = '44444444-4444-4444-8444-444444444444';
  assert.equal((await handler(s.request({ action: 'prepareOrder', requestKey,
    workstationCode: 'FRONT_DESK', orderId: otherOrder, amountMinor: 2400 }))).status, 201);
  assert.equal((await handler(s.request({ action: 'prepareOrder', requestKey,
    workstationCode: 'SIDE', orderId: otherOrder, amountMinor: 2400 }))).status, 503);
  assert.equal((await handler(s.request({ action: 'prepareOrder', requestKey,
    workstationCode: 'SIDE', orderId: paymentId, amountMinor: 100 }))).status, 201);
  assert.equal(s.calls.filter(([action]) => action === 'startOrder').length, 2);
});

test('direct capability is visible to collection roles and stays disabled before dispatch approval', async () => {
  const s = setup();
  const handler = createPhysicalHttpHandler(s.deps);
  s.deps.directUiEnabled = true;
  s.deps.testActorId = '55555555-5555-4555-8555-555555555555';
  assert.deepEqual(await (await handler(s.request({ action: 'capability' }))).json(),
    { visible: true, ready: false, route: 'direct', registerReady: true });
  s.deps.authenticate = async () => ({ id: '55555555-5555-4555-8555-555555555555', role: 'admin' });
  assert.deepEqual(await (await handler(s.request({ action: 'capability' }))).json(),
    { visible: true, ready: false, route: 'direct', registerReady: true });
  s.deps.authenticate = async () => ({ id: actor.id, role: 'operations' });
  assert.deepEqual(await (await handler(s.request({ action: 'capability' }))).json(),
    { visible: false, ready: false, route: 'direct', registerReady: false });
  s.deps.authenticate = async () => actor;
  s.deps.dispatchEnabled = true;
  s.deps.payperEnabled = true;
  s.deps.cloudWorkerEnabled = true;
  s.deps.workerMaxMs = 360000;
  s.deps.posEnabled = true;
  assert.deepEqual(await (await handler(s.request({ action: 'capability' }))).json(),
    { visible: true, ready: true, route: 'direct', registerReady: true });
  s.deps.repository.listDevices = async () => [];
  assert.deepEqual(await (await handler(s.request({ action: 'capability' }))).json(),
    { visible: true, ready: false, route: 'direct', registerReady: false });
  assert.deepEqual(s.calls, []);
});

test('direct preview cannot reserve an order while financial dispatch is off', async () => {
  const s = setup();
  s.deps.directUiEnabled = true;
  const response = await createPhysicalHttpHandler(s.deps)(s.request({ action: 'prepareOrder',
    requestKey, workstationCode: 'FRONT_DESK', orderId: paymentId, amountMinor: 1500 }));
  assert.equal(response.status, 503);
  assert.deepEqual(s.calls, []);
});
test('controlled acceptance exposes readiness only for its order and blocks all other reservations', async () => {
  const s = setup();
  const acceptedOrder = '44444444-4444-4444-8444-444444444444';
  s.deps.directUiEnabled = true;
  s.deps.dispatchEnabled = true;
  s.deps.payperEnabled = true;
  s.deps.cloudWorkerEnabled = true;
  s.deps.workerMaxMs = 360000;
  s.deps.acceptanceOrderId = acceptedOrder;
  s.deps.acceptanceAmountMinor = 1500;
  const handler = createPhysicalHttpHandler(s.deps);
  assert.equal((await (await handler(s.request({ action: 'capability' }))).json()).ready, false);
  assert.equal((await (await handler(s.request({ action: 'capability', orderId: paymentId }))).json()).ready, false);
  assert.equal((await (await handler(s.request({ action: 'capability', orderId: acceptedOrder }))).json()).ready, true);
  assert.equal((await handler(s.request({ action: 'prepare', requestKey,
    workstationCode: 'FRONT_DESK', cart: {}, billing: {} }))).status, 503);
  assert.equal((await handler(s.request({ action: 'prepareOrder', requestKey,
    workstationCode: 'FRONT_DESK', orderId: paymentId, amountMinor: 1500 }))).status, 503);
  assert.equal((await handler(s.request({ action: 'prepareOrder', requestKey,
    workstationCode: 'FRONT_DESK', orderId: acceptedOrder, amountMinor: 1400 }))).status, 503);
  assert.deepEqual(s.calls, []);
  assert.equal((await handler(s.request({ action: 'prepareOrder', requestKey,
    workstationCode: 'FRONT_DESK', orderId: acceptedOrder, amountMinor: 1500 }))).status, 201);
  assert.equal(s.calls.length, 1);
});
test('controlled acceptance cannot enqueue a different saved intent', async () => {
  const s = setup();
  s.deps.acceptanceOrderId = '44444444-4444-4444-8444-444444444444';
  s.deps.acceptanceAmountMinor = 1500;
  s.deps.dispatchEnabled = true;
  s.deps.payperEnabled = true;
  s.deps.cloudWorkerEnabled = true;
  s.deps.enqueueDirect = async () => { throw Error('must not enqueue'); };
  assert.equal((await createPhysicalHttpHandler(s.deps)(s.request({ action: 'enqueueDirect', requestKey }))).status, 503);
});
test('disabled or unauthorized requests cannot reserve', async () => {
  const s = setup(); s.deps.enabled = false;
  assert.equal((await createPhysicalHttpHandler(s.deps)(s.request({ action: 'prepare', requestKey,
    workstationCode: 'FRONT_DESK', cart: { lines: [] }, billing: {} }))).status, 503);
  const invalid = new Request('https://example.com/api/pelecard-physical', { method: 'POST',
    headers: { authorization: 'Bearer wrong', 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'status', requestKey }) });
  assert.equal((await createPhysicalHttpHandler(s.deps)(invalid)).status, 401);
});
