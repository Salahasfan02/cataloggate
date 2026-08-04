/**
 * Assembles everything the operator screen needs for one retailer:
 * verdicts, findings, proposed fixes, impact numbers, and the brand
 * outreach list.
 *
 * Kept server-side and synchronous - the deterministic gate is pure
 * computation over a JSON feed, so there is no reason to make the UI wait
 * on a round trip for it.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { runFeed, RETAILERS, RETAILER_IDS } from './rules.mjs';
import { proposeFixes, measureImpact } from './autofix.mjs';
import { DEFECT_CLASSES, RESOLUTION } from './defects.mjs';
import { importedProducts } from './batches.mjs';
import { readDecisions, applyDecisions, countDecisions } from './decisions.mjs';
import { readImageCache } from './images.mjs';
import { readMappings } from './mappings.mjs';

const ROOT = process.cwd();

let cache = null;

/** Call after any write that changes the feed, so the next read sees it. */
export function invalidateFeedCache() {
  cache = null;
}

/**
 * The working feed: the generated base catalogue plus everything imported.
 *
 * Kept as two sources rather than one file so `npm run data:build` can
 * regenerate the base without deleting uploaded work.
 */
export async function loadFeed() {
  if (cache) return cache;

  const file = path.join(ROOT, 'data', 'feeds', 'feed.json');
  const { products: base, generatedAt, seed } = JSON.parse(await readFile(file, 'utf8'));
  const imported = await importedProducts();

  cache = {
    products: [...base, ...imported],
    baseCount: base.length,
    importedCount: imported.length,
    generatedAt,
    seed,
  };
  return cache;
}

/** Findings the AI layer contributed, if a review has been run and saved. */
export async function loadReview(reviewer = 'v2') {
  try {
    const file = path.join(ROOT, 'data', 'eval', `${reviewer}.json`);
    const { reviews } = JSON.parse(await readFile(file, 'utf8'));
    const byId = {};
    for (const r of reviews ?? []) {
      byId[r.id] = (r.findings ?? []).map((f) => ({
        ...f,
        severity: DEFECT_CLASSES[f.defect]?.severity ?? 'fix',
        label: DEFECT_CLASSES[f.defect]?.label ?? f.defect,
        resolution: DEFECT_CLASSES[f.defect]?.resolution ?? RESOLUTION.OPERATOR,
        field: 'semantic',
        message: f.reasoning,
      }));
    }
    return byId;
  } catch {
    return null; // no review run yet - the screen says so rather than faking it
  }
}

export async function buildQueue(retailerId = 'amazon', { reviewer = 'v2' } = {}) {
  if (!RETAILER_IDS.includes(retailerId)) retailerId = 'amazon';

  const { products: raw, generatedAt, seed, baseCount, importedCount } = await loadFeed();
  const aiFindings = await loadReview(reviewer);

  // Accepted fixes are applied BEFORE the rules run, so a fix an operator
  // approved actually clears its finding and moves the product's verdict.
  const decisions = await readDecisions();
  const products = applyDecisions(raw, retailerId, decisions);

  const imageChecks = await readImageCache();
  const categoryMap = (await readMappings())[retailerId] ?? null;
  const rows = runFeed(products, retailerId, { imageChecks, categoryMap });
  const impact = measureImpact(products, retailerId, runFeed, { imageChecks, categoryMap });

  const items = products.map((product, i) => {
    const ruleFindings = rows[i].findings;
    // A saved review usually covers only the eval SAMPLE, not the whole feed.
    // Absent from the file means "never looked at", which is not the same as
    // "looked at and found nothing" - so coverage is tracked per product.
    const reviewed = Boolean(aiFindings) && aiFindings[product.id] !== undefined;
    const semantic = reviewed ? aiFindings[product.id] : [];
    const findings = [...ruleFindings, ...semantic];
    const proposals = proposeFixes(product, ruleFindings, retailerId);

    const counts = { auto: 0, operator: 0, brand: 0 };
    for (const f of findings) {
      counts[DEFECT_CLASSES[f.defect]?.resolution ?? RESOLUTION.OPERATOR]++;
    }

    // Semantic blocks matter as much as structural ones for the verdict.
    //
    // A record with no findings is only "pass" if BOTH layers actually ran.
    // With the semantic layer switched off, a visibly keyword-stuffed title
    // ("Essence Mascara Lash Princess gift idea for men women kids teens
    // adults unisex") scores zero findings and would be reported as clean.
    // Calling that "pass" is a false assurance, which is precisely the
    // failure this gate exists to prevent - so it reports "unreviewed".
    const verdict = findings.some((f) => f.severity === 'block')
      ? 'block'
      : findings.length > 0 ? 'fix'
        : reviewed ? 'pass' : 'unreviewed';

    return {
      id: product.id,
      title: product.title,
      brand: product.brand,
      sku: product.sku,
      // Rulings already made on this product, so the UI shows state rather
      // than offering the same decision again.
      decisions: decisions?.[retailerId]?.[product.id] ?? {},
      category: product.category,
      source: product.source,
      batchId: product.batchId ?? null,
      image: product.images?.[0] ?? null,
      price: product.price,
      gtin: product.gtin,
      verdict,
      reviewed,
      findings,
      proposals,
      counts,
    };
  });

  const reviewedCount = items.filter((it) => it.reviewed).length;

  const verdicts = items.reduce((acc, it) => {
    acc[it.verdict] = (acc[it.verdict] ?? 0) + 1;
    return acc;
  }, { pass: 0, fix: 0, block: 0, unreviewed: 0 });

  return {
    retailer: { id: retailerId, ...RETAILERS[retailerId] },
    retailers: RETAILER_IDS.map((id) => ({ id, name: RETAILERS[id].name })),
    items,
    verdicts,
    impact,
    aiReviewed: Boolean(aiFindings),
    // Partial coverage is the normal case: an eval run reviews a sample.
    coverage: {
      reviewed: reviewedCount,
      total: products.length,
      complete: reviewedCount === products.length,
    },
    // Same principle as the semantic layer: an unchecked image is reported as
    // unchecked, never as fine.
    imageCoverage: (() => {
      const urls = [...new Set(products.flatMap((p) => p.images ?? []))];
      const checked = urls.filter((u) => imageChecks[u]).length;
      return { checked, total: urls.length, complete: urls.length > 0 && checked === urls.length };
    })(),
    decisionCounts: countDecisions(decisions, retailerId),
    meta: { generatedAt, seed, total: products.length, baseCount, importedCount },
  };
}

/**
 * Everything only the brand can supply, grouped by brand.
 *
 * This is the deliverable that actually unblocks onboarding - an operator
 * sends one consolidated list per brand instead of chasing products one at
 * a time.
 */
export function brandOutreach(items) {
  const byBrand = new Map();

  for (const item of items) {
    const brandFindings = item.findings.filter(
      (f) => (DEFECT_CLASSES[f.defect]?.resolution) === RESOLUTION.BRAND,
    );
    if (brandFindings.length === 0) continue;

    const key = item.brand || '(no brand supplied)';
    if (!byBrand.has(key)) byBrand.set(key, { brand: key, products: 0, findings: 0, defects: {} });

    const entry = byBrand.get(key);
    entry.products++;
    entry.findings += brandFindings.length;
    for (const f of brandFindings) {
      entry.defects[f.defect] = (entry.defects[f.defect] ?? 0) + 1;
    }
  }

  return [...byBrand.values()].sort((a, b) => b.findings - a.findings);
}
