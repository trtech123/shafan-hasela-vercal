import test from 'node:test';
import assert from 'node:assert/strict';
import { createPhysicalPelecardProvider } from './provider.js';

const source = { id: 'intent-1', register: '004', amountMinor: 1500,
  checkoutSnapshot: { items: [{ name: 'Synthetic order', qty: 1, customPrice: 15 }], discount: null },
  billingSnapshot: { kind: 'person', name: 'Synthetic Customer', identity: '123456782',
    email: 'synthetic@example.test', vatApplicable: true } };

test('J4 includes Payper only when the separate direct invoice gate is enabled', async () => {
  const bodies = [];
  const fetcher = async (_url, options) => {
    bodies.push(JSON.parse(options.body));
    return new Response(JSON.stringify({ StatusCode: '000', DebitTotal: '1500',
      PayperData: { InvoiceStatus: 'Success', InvoiceNumber: '595170',
        InvoiceLink: 'https://app.payper.co.il/public/invoice_show/595170?ak=abcdefghijklmnop' } }));
  };
  const provider = createPhysicalPelecardProvider({ terminalNumber: '2814926015',
    user: 'synthetic', password: 'synthetic', fetcher });
  const args = { merchantTerminal: '2814926015', register: '004', amountMinor: 1500, intentId: 'intent-1' };
  const off = await provider.send(args);
  assert.equal(bodies[0].PayperParameters, undefined);
  assert.equal(off.firstResponse.document.state, 'succeeded');
  await provider.send({ ...args, payperSource: source });
  assert.equal(bodies[1].PayperParameters.typeDocument, 'Invoice-Receipt');
  assert.equal(bodies[1].PayperParameters.DataPayper.invoice_lines[0].price_per_unit, '1500');
});

test('identified CT20 shops 005 and 006 route one J4 request with one Payper invoice payload', async () => {
  const bodies = [];
  const provider = createPhysicalPelecardProvider({ terminalNumber: '2814926015',
    user: 'synthetic', password: 'synthetic', fetcher: async (_url, options) => {
      bodies.push(JSON.parse(options.body));
      return new Response(JSON.stringify({ StatusCode: '510' }));
    } });
  for (const register of ['005', '006']) {
    await provider.send({ merchantTerminal: '2814926015', register,
      amountMinor: 1500, intentId: 'intent-1', payperSource: { ...source, register } });
  }
  assert.deepEqual(bodies.map(body => body.shopNumber), ['005', '006']);
  assert.deepEqual(bodies.map(body => body.PayperParameters.typeDocument),
    ['Invoice-Receipt', 'Invoice-Receipt']);
  assert.deepEqual(bodies.map(body => body.PayperParameters.DataPayper.customer_name),
    ['Synthetic Customer', 'Synthetic Customer']);
});

test('read-only J4 lookup reports a safe nonfinal status without sending a debit', async () => {
  const urls = [];
  const fetcher = async url => {
    urls.push(url);
    return new Response(JSON.stringify({ StatusCode: '510', UserData: [] }));
  };
  const provider = createPhysicalPelecardProvider({ terminalNumber: '2814926015',
    user: 'synthetic', password: 'synthetic', fetcher });
  await assert.rejects(provider.inspect({ id: 'intent-1', register: '004', amountMinor: 1500 }),
    /physical_result_unverified_510_0/);
  assert.equal(urls.length, 1);
  assert.match(urls[0], /CheckGoodParamXEMV$/);
});
