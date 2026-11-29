import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';

const sql = readFileSync(new URL('../../../migrations/202611290001_rivhit_pos_site_clarification.sql', import.meta.url), 'utf8');

describe('Nurit POS accounting clarification', () => {
  test('keeps Foodtruck separate and never approves generic Field', () => {
    expect(sql).toContain("WHERE site='פודטראק'");
    expect(sql).toContain("'ויה פרטה',116");
    expect(sql).toContain("WHERE site='שטח'");
    expect(sql).toContain('approved=false');
    expect(sql).not.toMatch(/\b(?:UPDATE|DELETE|TRUNCATE)\s+public\.(?:orders|sales|payment_transactions|payper_document_ledger)\b/i);
  });

  test('allows Via Ferrata only for a cart of catalog products explicitly classified as Via Ferrata', () => {
    expect(sql).toContain("site_value='ויה פרטה'");
    expect(sql).toContain("product.site='ויה פרטה'");
    expect(sql).toContain('accounting_site_mismatch');
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.freeze_rivhit_source_site');
    expect(sql).toContain('pos_catalog_site_resolved');
    expect(sql).toContain('trg_protect_pos_catalog_site_resolution');
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.rivhit_source_activity_site_resolved');
    expect(sql).not.toMatch(/\b(?:capture_enabled|posting_enabled)\s*=\s*true\b/i);
  });
});
