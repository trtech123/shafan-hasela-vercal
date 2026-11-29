// Cashier selects the POS accounting site; the server verifies catalog lines.
// Via Ferrata is POS-specific and must never stand for all Field activities.
export const ACCOUNTING_SITES = Object.freeze([
  'עכו', 'טבריה', 'נוף הגליל', 'שטח', 'פודטראק', 'קפה אקסטרים', 'ויה פרטה',
]);

export function requireAccountingSite(site) {
  if (!ACCOUNTING_SITES.includes(site)) throw new Error('accounting_site_required');
  return site;
}
