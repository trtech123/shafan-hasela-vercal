// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { afterEach, expect, test, vi } from 'vitest';
vi.mock('@/components/customers/useCustomerSearch', () => ({
  default: () => ({ rows: [], loading: false, error: '' }),
}));
import PaymentScreen from './PaymentScreen';

afterEach(cleanup);

test('physical and external credit options are absent by default while digital and verified manual options remain', () => {
  render(<PaymentScreen total={24} cartItems={[{ id: 'p1' }]} onConfirm={vi.fn()} onBack={vi.fn()} />);
  expect(screen.queryByRole('button', { name: /תשלום במסופון פיזי/ })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: /פלאקארד/ })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /אשראי.*חיצוני/s })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: /מזומן/ })).toBeInTheDocument();
});

test('flag exposes separate physical action but cannot dispatch without provider activation', () => {
  const onPhysical = vi.fn();
  const onDigital = vi.fn();
  render(<PaymentScreen total={24} cartItems={[{ id: 'p1' }]} onConfirm={vi.fn()} onBack={vi.fn()}
    onPelecard={onDigital} onPhysicalTerminal={onPhysical} physicalTerminalVisible />);
  const physical = screen.getByRole('button', { name: /תשלום במסופון פיזי/ });
  expect(physical).toBeDisabled();
  expect(screen.getByText(/תשלום במסופון מושבת עד לאימות מסלול פלאקארד/)).toBeInTheDocument();
  fireEvent.click(physical);
  expect(onPhysical).not.toHaveBeenCalled();
  expect(onDigital).not.toHaveBeenCalled();
});

test('authorized cashier can select physical method while global dispatch remains off', () => {
  const onPhysical = vi.fn();
  render(<PaymentScreen total={15} cartItems={[{ id: 'p1' }]} onConfirm={vi.fn()} onBack={vi.fn()}
    onPhysicalTerminal={onPhysical} physicalTerminalVisible physicalTerminalSelectable />);
  const physical = screen.getByRole('button', { name: /תשלום במסופון פיזי/ });
  expect(physical).toBeEnabled();
  fireEvent.click(physical);
  expect(physical).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByTestId('cashier-pay')).toBeDisabled();
  expect(screen.getByText(/ממתין להפעלה מבוקרת/)).toBeInTheDocument();
  expect(onPhysical).not.toHaveBeenCalled();
});

test('uncertain physical state offers status lookup without another charge', () => {
  const onPhysical = vi.fn();
  const onCheck = vi.fn();
  render(<PaymentScreen total={24} cartItems={[{ id: 'p1' }]} onConfirm={vi.fn()} onBack={vi.fn()}
    onPhysicalTerminal={onPhysical} onPhysicalStatusCheck={onCheck}
    physicalTerminalState="uncertain" physicalDeviceName="CT20 004" physicalTerminalVisible />);
  expect(screen.getByText(/ייתכן שהחיוב בוצע/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'בדיקת מצב העסקה' }));
  expect(onCheck).toHaveBeenCalledTimes(1);
  expect(onPhysical).not.toHaveBeenCalled();
});

test('physical action stays separate from hosted checkout when explicitly enabled', () => {
  const onPhysical = vi.fn();
  const onDigital = vi.fn();
  render(<PaymentScreen total={24} cartItems={[{ id: 'p1' }]} onConfirm={vi.fn()} onBack={vi.fn()}
    onPelecard={onDigital} onPhysicalTerminal={onPhysical} physicalTerminalVisible physicalTerminalEnabled />);
  fireEvent.click(screen.getByRole('button', { name: /תשלום במסופון פיזי/ }));
  expect(onPhysical).not.toHaveBeenCalled();
  fireEvent.click(screen.getByTestId('cashier-pay'));
  expect(onPhysical).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText('שם לחיוב'), { target: { value: 'Test Customer' } });
  fireEvent.change(screen.getByLabelText('מספר זהות / חברה'), { target: { value: '123456782' } });
  fireEvent.change(screen.getByLabelText('דוא״ל למסמך'), { target: { value: 'test@example.com' } });
  fireEvent.click(screen.getByTestId('cashier-pay'));
  expect(onPhysical).toHaveBeenCalledWith(expect.objectContaining({ name: 'Test Customer', identity: '123456782' }));
  expect(onDigital).not.toHaveBeenCalled();
  expect(screen.getByText('הסכום נשלח אוטומטית למסופון המשויך לקופה')).toBeInTheDocument();
});
test('general customer physical card is gated separately and passes no personal billing', () => {
  const onPhysical = vi.fn();
  const props = { total: 24, cartItems: [{ id: 'p1' }], onConfirm: vi.fn(), onBack: vi.fn(),
    onPhysicalTerminal: onPhysical, physicalTerminalVisible: true, physicalTerminalEnabled: true };
  const view = render(<PaymentScreen {...props} walkinCashEnabled />);
  expect(screen.getByRole('button', { name: /תשלום במסופון פיזי/ })).toBeDisabled();
  view.rerender(<PaymentScreen {...props} physicalWalkinEnabled />);
  fireEvent.click(screen.getByRole('button', { name: /תשלום במסופון פיזי/ }));
  fireEvent.click(screen.getByTestId('cashier-pay'));
  expect(onPhysical).toHaveBeenCalledWith({ kind: 'walkin' });
});

test('multiple active CT20 devices require a workstation selection before payment', () => {
  const onChange = vi.fn();
  render(<PaymentScreen total={24} cartItems={[{ id: 'p1' }]} onConfirm={vi.fn()} onBack={vi.fn()}
    physicalTerminalVisible physicalTerminalEnabled
    physicalDevices={[{ registerNumber: '004', workstationCode: 'GENERAL', label: 'Main' },
      { registerNumber: '005', workstationCode: 'SIDE', label: 'Side' }]}
    onPhysicalWorkstationChange={onChange} />);
  fireEvent.click(screen.getByRole('button', { name: /תשלום במסופון פיזי/ }));
  expect(screen.getByRole('combobox', { name: 'מסופון לתשלום' })).toBeInTheDocument();
  expect(screen.getByTestId('cashier-pay')).toBeDisabled();
  fireEvent.change(screen.getByRole('combobox', { name: 'מסופון לתשלום' }),
    { target: { value: 'SIDE' } });
  expect(onChange).toHaveBeenCalledWith('SIDE');
});
