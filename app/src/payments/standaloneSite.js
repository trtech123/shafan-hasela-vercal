// Display hint only. The database independently freezes the catalog site.
const approved = new Set(['עכו', 'טבריה', 'פודטראק', 'קפה אקסטרים']);

export function verifiedStandaloneSite(items) {
  if (!Array.isArray(items) || !items.length) return null;
  const site = items[0]?.site;
  return approved.has(site) && items.every(item => item?.kind === 'product' && item.site === site)
    ? site : null;
}
