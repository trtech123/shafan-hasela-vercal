// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { afterEach, expect, test, vi } from 'vitest';

const state = vi.hoisted(() => ({ invoke: vi.fn(), navigate: vi.fn(), role: 'admin',
  userId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }));
vi.mock('@/lib/AuthContext', () => ({ useAuth: () => ({ user: { role: state.role, id: state.userId } }) }));
vi.mock('react-router-dom', () => ({
  useLocation: () => ({ search: '' }), useNavigate: () => state.navigate,
}));
vi.mock('@/api/supabaseClient', () => ({ supabase: {
  from: table => ({ select: () => ({ eq: async () => ({ data: table === 'products'
    ? [{ id: '22222222-2222-4222-8222-222222222222', name: 'מוצר ניסיון', price: 180, site: 'עכו', status: 'פעיל' }]
    : [], error: null }) }) }),
  functions: { invoke: (...args) => state.invoke(...args) },
} }));
vi.mock('@/components/cashregister/LinkOrderSearch', () => ({ default: () => null }));
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }));
vi.mock('@/payments/physical/client', () => ({
  getPhysicalAvailability: vi.fn(async () => ({ visible: true, ready: true,
    route: 'direct', registerReady: true })),
  startDirectPhysical: vi.fn(), startHostedPhysical: vi.fn(),
}));

import CashRegister from './CashRegister';

afterEach(() => { cleanup(); vi.unstubAllEnvs(); state.invoke.mockReset(); state.navigate.mockReset(); sessionStorage.clear();
  state.role = 'admin'; state.userId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'; });

function completeDigitalBilling() {
  fireEvent.change(screen.getByLabelText('שם לחיוב'), { target: { value: 'Test Customer' } });
  fireEvent.change(screen.getByLabelText('מספר זהות / חברה'), { target: { value: '123456782' } });
  fireEvent.change(screen.getByLabelText('דוא״ל למסמך'), { target: { value: 'test@example.com' } });
  fireEvent.click(screen.getByTestId('cashier-pay'));
}

async function addVerifiedProduct() {
  await screen.findByRole('button', { name: 'פעילויות ושירותים' });
  fireEvent.click(screen.getByRole('button', { name: 'מוצרים' }));
  fireEvent.click(screen.getByRole('button', { name: /מוצר ניסיון/ }));
}

test('verified product site is selected at checkout so identified Pelecard is available', async () => {
  state.invoke.mockResolvedValue({ data: { collectionEnabled: { cash: true, check: false } }, error: null });
  render(<CashRegister />);
  await addVerifiedProduct();
  fireEvent.click(screen.getByRole('button', { name: /המשך לתשלום/ }));
  await waitFor(() => expect(screen.getByRole('combobox', { name: 'אתר המכירה' })).toHaveValue('עכו'));
  expect(screen.getByRole('button', { name: /פלאקארד — תשלום מאומת/ })).toBeEnabled();
});

test('cashier can select identified Pelecard but a site mismatch still blocks payment', async () => {
  state.role = 'cashier';
  state.invoke.mockResolvedValue({ data: { collectionEnabled: { cash: true, check: false } }, error: null });
  render(<CashRegister />);
  await addVerifiedProduct();
  fireEvent.click(screen.getByRole('button', { name: /המשך לתשלום/ }));
  const site = screen.getByRole('combobox', { name: 'אתר המכירה' });
  await waitFor(() => expect(site).toHaveValue('עכו'));
  const pelecard = screen.getByRole('button', { name: /פלאקארד — תשלום מאומת/ });
  expect(pelecard).toBeEnabled();
  fireEvent.change(site, { target: { value: 'פודטראק' } });
  expect(pelecard).toBeDisabled();
  expect(pelecard).toHaveTextContent('מוצרי הסל משויכים לעכו');
  expect(state.invoke.mock.calls.filter(([name]) => name === 'pelecard-pos-payment')).toHaveLength(0);
});

test('standalone CT20 stays hidden until its own site and workstation release gate is enabled', async () => {
  vi.stubEnv('VITE_PELECARD_PHYSICAL_ENABLED', 'true');
  vi.stubEnv('VITE_PELECARD_PHYSICAL_DIRECT_ENABLED', 'true');
  state.invoke.mockResolvedValue({ data: { collectionEnabled: { cash: true, check: false } }, error: null });
  render(<CashRegister />);
  await addVerifiedProduct();
  fireEvent.click(screen.getByRole('button', { name: /המשך לתשלום/ }));
  await screen.findByRole('button', { name: /פלאקארד — תשלום מאומת/ });
  expect(screen.queryByRole('button', { name: /תשלום במסופון פיזי/ })).not.toBeInTheDocument();
});

test('general-customer cash sends its mode to the existing verified collection endpoint without buyer details', async () => {
  vi.stubEnv('VITE_POS_WALKIN_CUSTOMER_LINK_VERIFIED', 'true');
  vi.stubEnv('VITE_POS_WALKIN_CASH_ENABLED', 'true');
  state.invoke.mockImplementation(async (name, { body }) => name === 'payper-noncard-collection'
    && body.action === 'capabilities'
    ? { data: { collectionEnabled: { cash: false, check: false }, walkinCashEnabled: true }, error: null }
    : { data: { receiptNumber: 'pilot-receipt', accounting: { state: 'pending' } }, error: null });
  render(<CashRegister />);
  await addVerifiedProduct();
  fireEvent.click(screen.getByRole('button', { name: /המשך לתשלום/ }));
  await waitFor(() => expect(screen.getByRole('radio', { name: 'לקוח כללי' })).toBeChecked());
  fireEvent.change(screen.getByRole('combobox', { name: 'אתר המכירה' }), { target: { value: 'עכו' } });
  fireEvent.click(screen.getByRole('button', { name: /מזומן/ }));
  fireEvent.click(screen.getByTestId('cashier-pay'));
  fireEvent.click(screen.getByRole('button', { name: 'אשר קבלת מזומן' }));
  await waitFor(() => expect(state.invoke).toHaveBeenCalledWith('payper-noncard-collection', expect.objectContaining({
    body: expect.objectContaining({ action: 'collect', method: 'cash', billing: { kind: 'walkin' },
      documentType: 'invoice-receipt' }),
  })));
});

test('standalone cashier shows a 422 catalog rejection after the real cart and Pay controls', async () => {
  state.invoke.mockImplementation(async (name) => name === 'payper-noncard-collection'
    ? { data: { collectionEnabled: { cash: true, check: false } }, error: null }
    : { data: null, error: { context: new Response(JSON.stringify({ error: { code: 'catalog_item_unavailable' } }), { status: 422 }) } });

  render(<CashRegister />);
  await addVerifiedProduct();
  fireEvent.click(screen.getByRole('button', { name: /המשך לתשלום/ }));
  fireEvent.change(screen.getByRole('combobox', { name: 'אתר המכירה' }), { target: { value: 'עכו' } });
  fireEvent.click(screen.getByRole('button', { name: /פלאקארד — תשלום מאומת/ }));
  fireEvent.click(screen.getByTestId('cashier-pay'));
  completeDigitalBilling();

  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('המוצר או השירות אינו פעיל בקטלוג'));
  expect(state.invoke).toHaveBeenCalledWith('pelecard-pos-payment', expect.objectContaining({
    body: expect.objectContaining({ action: 'prepare', lines: [{ kind: 'product', id: '22222222-2222-4222-8222-222222222222', qty: 1 }], discount: null,
      billing: { kind: 'person', name: 'Test Customer', identity: '123456782', email: 'test@example.com' } }),
  }));
  expect(state.invoke.mock.calls.filter(([name]) => name === 'pelecard-pos-payment')).toHaveLength(1);
  expect(state.navigate).not.toHaveBeenCalled();
  expect(screen.getByTestId('cashier-pay')).toHaveTextContent('שלם');
});

test('selected discount type with no amount pays the full ₪180 product price without sending a zero discount', async () => {
  state.invoke.mockImplementation(async (name) => name === 'payper-noncard-collection'
    ? { data: { collectionEnabled: { cash: true, check: false } }, error: null }
    : { data: { mode: 'pos', paymentId: '33333333-3333-4333-8333-333333333333',
      amountMinor: 18000, currency: 'ILS', paid: false, status: 'pending_provider',
      dispatchStarted: true, canResume: false, redirectUrl: null, hostedExpiresAt: null,
      serverTime: new Date().toISOString() }, error: null });

  render(<CashRegister />);
  await addVerifiedProduct();
  fireEvent.click(screen.getByRole('button', { name: 'הנחה כללית' }));
  expect(screen.getByRole('button', { name: 'הנחה כללית' })).toHaveClass('border-amber-500');
  expect(screen.getAllByText('180₪').length).toBeGreaterThan(0);
  fireEvent.click(screen.getByRole('button', { name: /המשך לתשלום/ }));
  fireEvent.change(screen.getByRole('combobox', { name: 'אתר המכירה' }), { target: { value: 'עכו' } });
  fireEvent.click(screen.getByRole('button', { name: /פלאקארד — תשלום מאומת/ }));
  fireEvent.click(screen.getByTestId('cashier-pay'));
  completeDigitalBilling();

  await waitFor(() => expect(state.invoke).toHaveBeenCalledWith('pelecard-pos-payment', expect.objectContaining({
    body: expect.objectContaining({ action: 'prepare', discount: null,
      lines: [{ kind: 'product', id: '22222222-2222-4222-8222-222222222222', qty: 1 }] }),
  })));
});

test('cashier account does not reuse a previous admin checkout reference for the same cart', async () => {
  const oldKey = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const cart = { lines: [{ kind: 'product', id: '22222222-2222-4222-8222-222222222222', qty: 1 }], discount: null };
  sessionStorage.setItem('pelecard.posPending.v1', JSON.stringify({ requestKey: oldKey, cart: JSON.stringify(cart) }));
  state.role = 'קופאי'; state.userId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  state.invoke.mockImplementation(async (name, { body }) => name === 'payper-noncard-collection'
    ? { data: { collectionEnabled: { cash: true, check: false } }, error: null }
    : body.requestKey === oldKey
      ? { data: null, error: { context: new Response(JSON.stringify({ error: { code: 'request_key_conflict' } }), { status: 409 }) } }
      : { data: { mode: 'pos', paymentId: '33333333-3333-4333-8333-333333333333',
        amountMinor: 18000, currency: 'ILS', paid: false, status: 'pending_provider',
        dispatchStarted: true, canResume: false, redirectUrl: null, hostedExpiresAt: null,
        serverTime: new Date().toISOString() }, error: null });

  render(<CashRegister />);
  await addVerifiedProduct();
  fireEvent.click(screen.getByRole('button', { name: /המשך לתשלום/ }));
  fireEvent.change(screen.getByRole('combobox', { name: 'אתר המכירה' }), { target: { value: 'עכו' } });
  fireEvent.click(screen.getByRole('button', { name: /פלאקארד — תשלום מאומת/ }));
  fireEvent.click(screen.getByTestId('cashier-pay'));
  completeDigitalBilling();

  await waitFor(() => expect(state.invoke).toHaveBeenCalledWith('pelecard-pos-payment', expect.objectContaining({
    body: expect.objectContaining({ action: 'prepare', requestKey: expect.not.stringMatching(oldKey) }),
  })));
  expect(state.invoke.mock.calls.filter(([name]) => name === 'pelecard-pos-payment')).toHaveLength(1);
  expect(sessionStorage.getItem('pelecard.posPending.v1')).toContain(oldKey);
});

test('a conflicting checkout reference shows a Hebrew error in the cashier without false recovery navigation', async () => {
  state.invoke.mockImplementation(async name => name === 'payper-noncard-collection'
    ? { data: { collectionEnabled: { cash: true, check: false } }, error: null }
    : { data: null, error: { context: new Response(JSON.stringify({ error: { code: 'request_key_conflict' } }), { status: 409 }) } });
  render(<CashRegister />);
  await addVerifiedProduct();
  fireEvent.click(screen.getByRole('button', { name: /המשך לתשלום/ }));
  fireEvent.change(screen.getByRole('combobox', { name: 'אתר המכירה' }), { target: { value: 'עכו' } });
  fireEvent.click(screen.getByRole('button', { name: /פלאקארד — תשלום מאומת/ }));
  fireEvent.click(screen.getByTestId('cashier-pay'));
  completeDigitalBilling();

  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('מזהה הסל כבר שייך לניסיון אחר'));
  expect(state.navigate).not.toHaveBeenCalled();
});
