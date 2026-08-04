/**
 * Tests for the rule engine and the auto-fixer, including the invariants that
 * have actually been broken during development:
 *
 *   - a fix must never introduce a new finding
 *   - image coverage must not fall across the fix pass
 *   - decisions must not leak between retailers
 *
 * Each of those was a real bug. They are cheap to assert and expensive to
 * rediscover.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';

import { runRules, runFeed, verdictFor, findDuplicateSkus, RETAILER_IDS } from '../src/lib/rules.mjs';
import { proposeFixes, applyFixes, measureImpact } from '../src/lib/autofix.mjs';
import { applyDecisions, VERDICT } from '../src/lib/decisions.mjs';
import { brandStats, defectStats } from '../src/lib/analytics.mjs';
import { DEFECT_CLASSES, RESOLUTION } from '../src/lib/defects.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');

/** A product that passes Amazon cleanly, used as the baseline to break. */
function cleanProduct(overrides = {}) {
  return {
    id: 'TEST-1',
    source: 'test',
    isApparel: false,
    brand: 'Northbound',
    title: 'Northbound Merino Crew Neck Sweater',
    description: 'Soft breathable merino wool knitted in a fine twelve gauge weave. '
      + 'Naturally temperature regulating and odour resistant so it stays fresh over '
      + 'several wears between washes.',
    bulletPoints: ['Merino wool', 'Ribbed cuffs and hem', 'Machine washable at thirty degrees'],
    category: 'sweater',
    price: 89,
    currency: 'USD',
    msrp: 120,
    gtin: '0761234567898',
    sku: 'NB-MER-1',
    images: ['https://example.test/a.jpg'],
    attributes: { color: 'Navy' },
    ...overrides,
  };
}

const defectsOf = (findings) => findings.map((f) => f.defect);

// ---------------------------------------------------------------------------
test('a well-formed product passes Amazon', () => {
  const findings = runRules(cleanProduct(), 'amazon');
  assert.deepEqual(defectsOf(findings), [], `unexpected: ${defectsOf(findings)}`);
  assert.equal(verdictFor(findings), 'pass');
});

test('each rule fires on the defect it owns', () => {
  const cases = [
    ['TITLE_ALL_CAPS', { title: 'NORTHBOUND MERINO CREW NECK SWEATER' }],
    ['TITLE_PROMO_TEXT', { title: 'Northbound Merino Sweater - FREE SHIPPING!!' }],
    ['TITLE_TOO_LONG', { title: `Northbound ${'very long descriptive words '.repeat(12)}` }],
    ['GTIN_INVALID_CHECKSUM', { gtin: '0761234567899' }],
    ['GTIN_MISSING', { gtin: '' }],
    ['PRICE_INVALID', { price: 0 }],
    ['PRICE_ABOVE_MSRP', { price: 200, msrp: 100 }],
    ['DESCRIPTION_TOO_SHORT', { description: 'Short.' }],
    ['IMAGE_MISSING', { images: [] }],
    ['IMAGE_INSECURE_URL', { images: ['http://example.test/a.jpg'] }],
    ['BRAND_MISSING', { brand: '' }],
    ['PLACEHOLDER_TEXT', { description: `TODO: write this. ${'padding words here. '.repeat(8)}` }],
    ['ATTRIBUTE_VALUE_NORMALISABLE', { attributes: { color: 'Charcoal' } }],
    ['ATTRIBUTE_VALUE_UNKNOWN', { attributes: { color: 'Seafoam Dream' } }],
  ];

  for (const [expected, overrides] of cases) {
    const found = defectsOf(runRules(cleanProduct(overrides), 'amazon'));
    assert.ok(found.includes(expected), `${expected} not raised; got ${found.join(', ') || 'none'}`);
  }
});

test('retailers disagree about the same product', () => {
  // 120 chars: inside Amazon's 200 limit, over Walmart's 100.
  const product = cleanProduct({ title: `Northbound ${'Merino Sweater '.repeat(7)}`.trim() });
  assert.ok(!defectsOf(runRules(product, 'amazon')).includes('TITLE_TOO_LONG'));
  assert.ok(defectsOf(runRules(product, 'walmart')).includes('TITLE_TOO_LONG'));
});

test('Target refuses supplements outright', () => {
  const supplement = cleanProduct({ category: 'supplements' });
  assert.ok(defectsOf(runRules(supplement, 'target')).includes('RESTRICTED_CATEGORY'));
  assert.ok(!defectsOf(runRules(supplement, 'amazon')).includes('RESTRICTED_CATEGORY'));
});

test('duplicate SKUs are only visible across the batch', () => {
  const a = cleanProduct({ id: 'A', sku: 'SAME' });
  const b = cleanProduct({ id: 'B', sku: 'SAME' });
  const duplicateSkus = findDuplicateSkus([a, b]);

  assert.ok(defectsOf(runRules(a, 'amazon', { duplicateSkus })).includes('DUPLICATE_SKU'));
  // Alone, the same product is fine.
  assert.ok(!defectsOf(runRules(a, 'amazon')).includes('DUPLICATE_SKU'));
});

test('image rules stay silent until an image has actually been fetched', () => {
  const product = cleanProduct();
  assert.ok(!defectsOf(runRules(product, 'amazon')).includes('IMAGE_TOO_SMALL'));

  const imageChecks = {
    'https://example.test/a.jpg': {
      url: 'https://example.test/a.jpg', ok: true, width: 200, height: 200,
    },
  };
  assert.ok(defectsOf(runRules(product, 'amazon', { imageChecks })).includes('IMAGE_TOO_SMALL'));
});

test('a cached result answers for the https twin of an http URL', () => {
  // The insecure-URL fix rewrites http to https; without this the rewritten
  // URL falls out of the cache and every image rule goes quiet.
  const imageChecks = {
    'http://example.test/a.jpg': {
      url: 'http://example.test/a.jpg', ok: true, width: 100, height: 100,
    },
  };
  const product = cleanProduct({ images: ['https://example.test/a.jpg'] });
  assert.ok(defectsOf(runRules(product, 'amazon', { imageChecks })).includes('IMAGE_TOO_SMALL'));
});

// ---------------------------------------------------------------------------
test('auto-fixes clear the finding they target', () => {
  const product = cleanProduct({ title: 'Northbound Merino Sweater - FREE SHIPPING!!' });
  const findings = runRules(product, 'amazon');
  const proposals = proposeFixes(product, findings, 'amazon');
  assert.ok(proposals.length > 0, 'a promo title should be fixable');

  const fixed = applyFixes(product, proposals);
  assert.ok(!defectsOf(runRules(fixed, 'amazon')).includes('TITLE_PROMO_TEXT'));
});

test('stripping promo text does not push the title under the minimum', () => {
  // Stripping alone used to leave a title too short, trading one finding for
  // another. The fixer rebuilds from brand and attributes instead.
  const product = cleanProduct({ title: 'Mug *** BEST SELLER ***', brand: 'Northbound' });
  const proposals = proposeFixes(product, runRules(product, 'amazon'), 'amazon');
  const fixed = applyFixes(product, proposals);
  assert.ok(!defectsOf(runRules(fixed, 'amazon')).includes('TITLE_TOO_SHORT'));
});

test('only auto-resolution defects get proposals', () => {
  const product = cleanProduct({ gtin: '' }); // GTIN_MISSING is brand-owned
  const proposals = proposeFixes(product, runRules(product, 'amazon'), 'amazon');
  assert.ok(!proposals.some((p) => p.defect === 'GTIN_MISSING'),
    'no proposal should invent a barcode');
});

test('every defect class has a resolution owner', () => {
  for (const [name, meta] of Object.entries(DEFECT_CLASSES)) {
    assert.ok(
      Object.values(RESOLUTION).includes(meta.resolution),
      `${name} has no valid resolution`,
    );
  }
});

// ---------------------------------------------------------------------------
test('decisions apply to one retailer only', () => {
  const product = cleanProduct({ title: 'Original Title Kept Long Enough' });
  const decisions = {
    amazon: {
      'TEST-1': {
        TITLE_TOO_LONG: { verdict: VERDICT.ACCEPTED, field: 'title', to: 'Rewritten' },
      },
    },
  };

  assert.equal(applyDecisions([product], 'amazon', decisions)[0].title, 'Rewritten');
  assert.equal(
    applyDecisions([product], 'walmart', decisions)[0].title,
    'Original Title Kept Long Enough',
    'a Walmart-scoped read must not see an Amazon decision',
  );
});

// ---------------------------------------------------------------------------
test('analytics separates systemic patterns from one-offs', () => {
  const items = [
    { brand: 'Acme', verdict: 'block', findings: [{ defect: 'IMAGE_TOO_SMALL' }] },
    { brand: 'Acme', verdict: 'block', findings: [{ defect: 'IMAGE_TOO_SMALL' }] },
    { brand: 'Acme', verdict: 'fix', findings: [{ defect: 'TITLE_ALL_CAPS' }] },
    { brand: 'Solo', verdict: 'fix', findings: [{ defect: 'TITLE_ALL_CAPS' }] },
  ];

  const acme = brandStats(items).find((b) => b.brand === 'Acme');
  const systemic = acme.systemic.map((d) => d.defect);
  assert.ok(systemic.includes('IMAGE_TOO_SMALL'), '2 of 3 products is a pattern');
  assert.ok(!systemic.includes('TITLE_ALL_CAPS'), '1 of 3 is not');

  // A single-product brand can never show a "pattern".
  const solo = brandStats(items).find((b) => b.brand === 'Solo');
  assert.deepEqual(solo.systemic, []);
});

test('analytics never calls the unbranded bucket a one-conversation fix', () => {
  const items = Array.from({ length: 6 }, () => ({
    brand: '', verdict: 'block', findings: [{ defect: 'BRAND_MISSING' }],
  }));
  const entry = defectStats(items).find((d) => d.defect === 'BRAND_MISSING');
  assert.equal(entry.concentrated, false, 'there is nobody to have the conversation with');
});

// ---------------------------------------------------------------------------
// Invariants over the real feed, when it has been generated.
const feedPath = path.join(ROOT, 'data', 'feeds', 'feed.json');

test('no auto-fix introduces a new finding', { skip: !existsSync(feedPath) }, async () => {
  const { products } = JSON.parse(await readFile(feedPath, 'utf8'));

  const tally = (rows) => {
    const counts = {};
    for (const row of rows) for (const f of row.findings) counts[f.defect] = (counts[f.defect] ?? 0) + 1;
    return counts;
  };

  for (const retailer of RETAILER_IDS) {
    const impact = measureImpact(products, retailer, runFeed);
    const before = tally(runFeed(products, retailer));
    const after = tally(runFeed(impact.fixedProducts, retailer));

    for (const defect of new Set([...Object.keys(before), ...Object.keys(after)])) {
      assert.ok(
        (after[defect] ?? 0) <= (before[defect] ?? 0),
        `${retailer}: ${defect} rose from ${before[defect] ?? 0} to ${after[defect] ?? 0}`,
      );
    }
    assert.ok(impact.findings.after <= impact.findings.before);
  }
});

test('image coverage does not fall across the fix pass', { skip: !existsSync(feedPath) }, async () => {
  const { products } = JSON.parse(await readFile(feedPath, 'utf8'));

  // Two products whose images are cached, one of them insecure so the fixer
  // rewrites the URL - the exact case that used to lose coverage.
  const imageChecks = {};
  for (const p of products.slice(0, 40)) {
    for (const url of p.images ?? []) {
      imageChecks[url] = { url, ok: true, width: 300, height: 300 };
    }
  }

  const countSmall = (rows) =>
    rows.reduce((n, r) => n + r.findings.filter((f) => f.defect === 'IMAGE_TOO_SMALL').length, 0);

  const impact = measureImpact(products, 'amazon', runFeed, { imageChecks });
  const before = countSmall(runFeed(products, 'amazon', { imageChecks }));
  const after = countSmall(runFeed(impact.fixedProducts, 'amazon', { imageChecks }));

  assert.equal(after, before, 'rewriting a URL must not hide its size defect');
});
