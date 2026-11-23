import { expect, test } from 'vitest';
import { verifiedStandaloneSite } from './standaloneSite';

test('a cart of products from one approved catalog site has one preview site', () => {
  expect(verifiedStandaloneSite([
    { kind: 'product', site: 'עכו' }, { kind: 'product', site: 'עכו' },
  ])).toBe('עכו');
});

test.each([
  [{ kind: 'service', site: 'עכו' }],
  [{ kind: 'product', site: 'שטח' }],
  [{ kind: 'product', site: 'ויה פרטה' }],
  [{ kind: 'product', site: null }],
  [{ kind: 'product', site: 'עכו' }, { kind: 'product', site: 'טבריה' }],
  [],
])('an unverified or mixed cart cannot display a payable site: %j', items => {
  expect(verifiedStandaloneSite(items)).toBeNull();
});
