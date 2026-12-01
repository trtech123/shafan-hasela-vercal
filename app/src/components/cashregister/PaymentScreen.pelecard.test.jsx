// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
const searchState = vi.hoisted(() => ({ rows: [] }));
vi.mock('@/components/customers/useCustomerSearch', () => ({
  default: () => ({ rows: searchState.rows, loading: false, error: '' }),
}));
import PaymentScreen from "./PaymentScreen";

afterEach(() => { cleanup(); searchState.rows = []; });

function renderPayment(overrides = {}) {
  const props = {
    total: 120,
    cartItems: [{ id: "a1", name: "Activity", qty: 1, customPrice: 120 }],
    onConfirm: vi.fn(),
    onPelecard: vi.fn(),
    onBack: vi.fn(),
    pelecardBusy: false,
    noncardEnabled: { cash: true, check: false },
    ...overrides,
  };
  const view = render(<PaymentScreen {...props} />);
  return { ...props, rerender: view.rerender };
}

describe("PaymentScreen payment-method separation", () => {
  test("selects customer mode before tender and blocks unverified general-customer credit", () => {
    const props = renderPayment({ pelecardEnabled: true, walkinEnabled: true, walkinCashEnabled: true });
    expect(screen.getByRole('radio', { name: 'לקוח כללי' })).toBeChecked();
    expect(screen.getByRole('button', { name: /פלאקארד/s })).toBeDisabled();
    expect(screen.getByText(/אשראי ללקוח כללי טרם אומת/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'מכירה מזדמנת ללא פרטי לקוח' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: 'לקוח מזוהה' }));
    expect(screen.getByRole('button', { name: /פלאקארד/s })).toBeEnabled();
    expect(props.onPelecard).not.toHaveBeenCalled();
  });
  test('allows a separately enabled walk-in card without identity or email', () => {
    const props = renderPayment({ pelecardEnabled: true, walkinCardEnabled: true,
      walkinCashEnabled: false, noncardEnabled: { cash: true, check: false } });
    expect(screen.getByRole('radio', { name: 'לקוח כללי' })).toBeChecked();
    expect(screen.getByRole('button', { name: /פלאקארד/s })).toBeEnabled();
    expect(screen.getByRole('button', { name: /מזומן/s })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: /פלאקארד/s }));
    fireEvent.click(screen.getByTestId('cashier-pay'));
    expect(props.onPelecard).toHaveBeenCalledExactlyOnceWith({ kind: 'walkin' });
  });
  test("explains disabled cash and check before confirmation", () => {
    const props = renderPayment({ noncardEnabled: { cash: false, check: false } });
    expect(screen.getByRole('button', { name: /מזומן.*עדיין לא פעיל/s })).toBeDisabled();
    expect(screen.getByRole('button', { name: /צ'ק.*עדיין לא פעיל/s })).toBeDisabled();
    expect(screen.getByText(/ממתין לאישור פרטי ההמחאה על ידי הספק/)).toBeInTheDocument();
    expect(props.onConfirm).not.toHaveBeenCalled();
  });
  test('shows the catalog site and explains a cash site mismatch before payment', () => {
    renderPayment({
      total: 1,
      accountingSite: 'עכו',
      catalogSite: 'פודטראק',
      cartItems: [{ id: 'foodtruck-product', kind: 'product', name: 'אייס קפה קטן', site: 'פודטראק', qty: 1 }],
      noncardEnabled: { cash: false, check: false },
    });
    expect(screen.getByText(/אייס קפה קטן.*פודטראק.*1/s)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /מזומן.*פודטראק.*עכו/s })).toBeDisabled();
    expect(screen.getByText('1₪')).toBeInTheDocument();
  });
  test("records received cash with billing for the required Invoice-Receipt", () => {
    const props = renderPayment();
    fireEvent.click(screen.getByRole("button", { name: /מזומן/ }));
    expect(props.onConfirm).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('cashier-pay'));
    fireEvent.change(screen.getByLabelText('מזומן שהתקבל (₪)'), { target: { value: '150' } });
    expect(screen.getByText('עודף: 30.00 ₪')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('סוג לקוח לחיוב'), { target: { value: 'organization' } });
    fireEvent.change(screen.getByLabelText('שם לחיוב'), { target: { value: 'Club' } });
    fireEvent.change(screen.getByLabelText('מספר זהות / חברה'), { target: { value: '123456789' } });
    fireEvent.change(screen.getByLabelText('דוא״ל למסמך'), { target: { value: 'club@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'אשר קבלת מזומן' }));
    expect(props.onConfirm).toHaveBeenCalledWith('מזומן', expect.objectContaining({
      document_type: 'invoice-receipt', billing: expect.objectContaining({ email: 'club@example.com' }),
    }));
  });
  test("accepts cash for a walk-in without personal fields only when enabled", () => {
    const props = renderPayment({ walkinCashEnabled: true });
    expect(screen.getByRole('radio', { name: 'לקוח כללי' })).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: /מזומן/ }));
    fireEvent.click(screen.getByTestId('cashier-pay'));
    expect(screen.queryByLabelText('שם לחיוב')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'אשר קבלת מזומן' }));
    expect(props.onConfirm).toHaveBeenCalledExactlyOnceWith('מזומן', {
      billing: { kind: 'walkin' }, document_type: 'invoice-receipt', reference_document_id: null });
  });
  test('can load an existing customer into the shared billing fields without changing the customer card', () => {
    searchState.rows = [{ id: 'customer-1', customer_kind: 'organization', display_name: 'Existing Club',
      billing_name: 'Club Billing', billing_company_id: '123456789',
      billing_accounting_email: 'club@example.com', archived_at: null }];
    const props = renderPayment({ pelecardEnabled: true, walkinCashEnabled: true });
    fireEvent.click(screen.getByRole('radio', { name: 'לקוח מזוהה' }));
    fireEvent.change(screen.getByLabelText('חיפוש לקוח קיים'), { target: { value: 'Club' } });
    fireEvent.click(screen.getByRole('button', { name: 'Existing Club' }));
    expect(screen.getByLabelText('שם לחיוב')).toHaveValue('Club Billing');
    expect(screen.getByLabelText('מספר זהות / חברה')).toHaveValue('123456789');
    fireEvent.click(screen.getByRole('button', { name: /פלאקארד/s }));
    fireEvent.click(screen.getByTestId('cashier-pay'));
    expect(props.onPelecard).toHaveBeenCalledWith({ kind: 'organization', name: 'Club Billing',
      identity: '123456789', email: 'club@example.com' });
  });
  test('switching to general customer clears a selected payment method and never sends old identity fields', () => {
    const props = renderPayment({ pelecardEnabled: true, walkinCashEnabled: true });
    fireEvent.click(screen.getByRole('radio', { name: 'לקוח מזוהה' }));
    fireEvent.change(screen.getByLabelText('שם לחיוב'), { target: { value: 'Private Buyer' } });
    fireEvent.click(screen.getByRole('button', { name: /פלאקארד/s }));
    fireEvent.click(screen.getByRole('radio', { name: 'לקוח כללי' }));
    expect(screen.queryByLabelText('שם לחיוב')).not.toBeInTheDocument();
    expect(screen.getByTestId('cashier-pay')).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: /מזומן/ }));
    fireEvent.click(screen.getByTestId('cashier-pay'));
    fireEvent.click(screen.getByRole('button', { name: 'אשר קבלת מזומן' }));
    expect(props.onConfirm).toHaveBeenCalledWith('מזומן', expect.objectContaining({
      billing: { kind: 'walkin' },
    }));
    expect(props.onPelecard).not.toHaveBeenCalled();
  });
  test('late pilot capability does not replace billing details already entered for an identified customer', () => {
    const props = renderPayment();
    fireEvent.change(screen.getByLabelText('שם לחיוב'), { target: { value: 'Private Buyer' } });
    props.rerender(<PaymentScreen {...props} walkinCashEnabled />);
    expect(screen.getByRole('radio', { name: 'לקוח מזוהה' })).toBeChecked();
    expect(screen.getByLabelText('שם לחיוב')).toHaveValue('Private Buyer');
  });
  test("does not offer external credit as a new payment", () => {
    const props = renderPayment();
    expect(screen.queryByRole("button", { name: /אשראי.*חיצוני/s })).not.toBeInTheDocument();
    expect(props.onConfirm).not.toHaveBeenCalled();
    expect(props.onPelecard).not.toHaveBeenCalled();
  });

  test("keeps other receipt-only tenders unavailable", () => {
    const props = renderPayment();
    for (const name of [/העברה בנקאית/s, /ביט \/ Paybox/s, /חשבונית \/ חח״ד/s, /תשלום מפוצל/s]) {
      expect(screen.getByRole('button', { name })).toBeDisabled();
    }
    expect(props.onConfirm).not.toHaveBeenCalled();
  });

  test("a role newly admitted for physical payment cannot use legacy manual sale methods", () => {
    const props = renderPayment({ manualMethodsEnabled: false, noncardEnabled: { cash: false, check: false } });
    expect(screen.queryByRole("button", { name: /אשראי.*חיצוני/s })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /העברה בנקאית/s })).toBeDisabled();
    expect(screen.getByRole("button", { name: /ביט \/ Paybox/s })).toBeDisabled();
    expect(screen.getByRole("button", { name: /חשבונית \/ חח״ד/s })).toBeDisabled();
    expect(screen.getAllByText('אמצעי תשלום זה אינו זמין לתפקיד זה').length).toBeGreaterThan(0);
    expect(props.onConfirm).not.toHaveBeenCalled();
  });

  test("starts Pelecard for an eligible linked order or standalone cart", () => {
    const props = renderPayment({ pelecardEnabled: true });
    expect(screen.getByRole('radio', { name: 'לקוח כללי' })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: /פלאקארד/s }));
    expect(props.onPelecard).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('cashier-pay'));
    expect(props.onPelecard).not.toHaveBeenCalled();
    expect(screen.getByRole('radio', { name: 'לקוח מזוהה' })).toBeChecked();
    fireEvent.change(screen.getByLabelText('שם לחיוב'), { target: { value: 'Test Customer' } });
    fireEvent.change(screen.getByLabelText('מספר זהות / חברה'), { target: { value: '123456782' } });
    fireEvent.change(screen.getByLabelText('דוא״ל למסמך'), { target: { value: 'test@example.com' } });
    fireEvent.click(screen.getByTestId('cashier-pay'));
    expect(props.onPelecard).toHaveBeenCalledTimes(1);
    expect(props.onPelecard).toHaveBeenCalledWith({ kind: 'person', name: 'Test Customer', identity: '123456782', email: 'test@example.com' });
    expect(props.onConfirm).not.toHaveBeenCalled();
  });

  test('accepts invoice billing without a registered customer', () => {
    const props = renderPayment({ pelecardEnabled: true });
    fireEvent.click(screen.getByRole('button', { name: /פלאקארד/s }));
    fireEvent.click(screen.getByTestId('cashier-pay'));
    fireEvent.change(screen.getByLabelText('שם לחיוב'), { target: { value: 'Walk-in Customer' } });
    fireEvent.change(screen.getByLabelText('מספר זהות / חברה'), { target: { value: '123456782' } });
    fireEvent.change(screen.getByLabelText('דוא״ל למסמך'), { target: { value: 'walkin@example.com' } });
    fireEvent.click(screen.getByTestId('cashier-pay'));
    expect(props.onPelecard).toHaveBeenCalledWith({ kind: 'person', name: 'Walk-in Customer',
      identity: '123456782', email: 'walkin@example.com' });
  });

  test("does not offer hosted payment for an ineligible cart", () => {
    const props = renderPayment({ pelecardEnabled: false });
    const button = screen.getByRole("button", { name: /פלאקארד/s });
    expect(button).toBeDisabled();
    expect(screen.getByText(/תשלום פלאקארד אינו זמין לסל זה/)).toBeInTheDocument();
    fireEvent.click(button);
    expect(props.onPelecard).not.toHaveBeenCalled();
  });

  test("disables the verified provider action while initiation is running", () => {
    renderPayment({ pelecardBusy: true });
    expect(screen.getByRole("button", { name: /פלאקארד/s })).toBeDisabled();
    expect(screen.queryByRole("button", { name: /אשראי.*חיצוני/s })).not.toBeInTheDocument();
  });
});
