// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { afterEach, expect, test, vi } from 'vitest';
import ProductGrid from './ProductGrid';

afterEach(cleanup);

test('same-name products show their distinct catalog sites before adding to cart', () => {
  const onAdd = vi.fn();
  const acre = { id: 'acre-product', name: 'אייס קפה קטן', price: 15, site: 'עכו' };
  const foodtruck = { id: 'foodtruck-product', name: 'אייס קפה קטן', price: 15, site: 'פודטראק' };
  render(<ProductGrid products={[foodtruck, acre]} onAdd={onAdd} />);
  const acreButton = screen.getByRole('button', { name: /אייס קפה קטן.*עכו/s });
  const foodtruckButton = screen.getByRole('button', { name: /אייס קפה קטן.*פודטראק/s });
  expect(acreButton).not.toBe(foodtruckButton);
  fireEvent.click(acreButton);
  expect(onAdd).toHaveBeenCalledExactlyOnceWith(acre);
});
