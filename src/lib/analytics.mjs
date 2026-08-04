/**
 * Which problems keep coming back, and from whom.
 *
 * Every other screen here is reactive: this product is broken, fix it. That
 * is the whole job in most catalog teams, and it never ends, because the same
 * brand sends the same mistake again next month.
 *
 * Aggregating findings by brand turns that into something actionable. "80% of
 * this brand's products fail title length on every submission" is one
 * conversation that stops the problem at source, instead of fixing forty
 * products by hand and then forty more.
 *
 * Nothing here needs new data - it is all in the findings already.
 */
import { DEFECT_CLASSES, RESOLUTION } from './defects.mjs';

/**
 * A defect affecting most of a brand's catalogue is a process problem, not a
 * slip. That distinction is what makes the difference between "fix these" and
 * "their export template is wrong".
 */
const SYSTEMIC_THRESHOLD = 0.5;

const NO_BRAND = '(no brand supplied)';

/**
 * @param {object[]} items  queue items, each with { brand, findings, verdict }
 */
export function brandStats(items) {
  const byBrand = new Map();

  for (const item of items) {
    const key = item.brand?.trim() || NO_BRAND;
    if (!byBrand.has(key)) {
      byBrand.set(key, {
        brand: key,
        products: 0,
        clean: 0,
        blocked: 0,
        findings: 0,
        defects: new Map(),
      });
    }

    const entry = byBrand.get(key);
    entry.products++;
    if (item.verdict === 'pass') entry.clean++;
    if (item.verdict === 'block') entry.blocked++;
    entry.findings += item.findings.length;

    // Count each defect once per product: a product with three oversized
    // images is one title-length problem, not three.
    for (const defect of new Set(item.findings.map((f) => f.defect))) {
      entry.defects.set(defect, (entry.defects.get(defect) ?? 0) + 1);
    }
  }

  return [...byBrand.values()]
    .map((entry) => {
      const defects = [...entry.defects.entries()]
        .map(([defect, products]) => ({
          defect,
          products,
          share: products / entry.products,
          systemic: products / entry.products >= SYSTEMIC_THRESHOLD && entry.products > 1,
          label: DEFECT_CLASSES[defect]?.label ?? defect,
          resolution: DEFECT_CLASSES[defect]?.resolution ?? RESOLUTION.OPERATOR,
        }))
        .sort((a, b) => b.products - a.products);

      return {
        ...entry,
        defects,
        systemic: defects.filter((d) => d.systemic),
        blockedShare: entry.products === 0 ? 0 : entry.blocked / entry.products,
        findingsPerProduct: entry.products === 0 ? 0 : entry.findings / entry.products,
      };
    })
    /**
     * Ranked by total findings, i.e. how much work this brand actually
     * causes.
     *
     * Ranking by findings-per-product looked more sophisticated and was
     * useless: it put every single-product brand at the top, because one
     * product with six findings scores 6.0 and a brand sending 40 products
     * with two findings each scores 2.0. The second one is the problem worth
     * a phone call.
     */
    .sort((a, b) => b.findings - a.findings || b.products - a.products);
}

/**
 * The same data cut by defect instead of by brand: which single rule causes
 * the most work, and is it concentrated in a few brands or spread across all
 * of them? Concentrated means one conversation; spread means the requirement
 * itself is the problem.
 */
export function defectStats(items) {
  const byDefect = new Map();

  for (const item of items) {
    const brand = item.brand?.trim() || NO_BRAND;
    for (const defect of new Set(item.findings.map((f) => f.defect))) {
      if (!byDefect.has(defect)) {
        byDefect.set(defect, { defect, products: 0, brands: new Set() });
      }
      const entry = byDefect.get(defect);
      entry.products++;
      entry.brands.add(brand);
    }
  }

  const totalProducts = items.length || 1;

  return [...byDefect.values()]
    .map((entry) => ({
      defect: entry.defect,
      label: DEFECT_CLASSES[entry.defect]?.label ?? entry.defect,
      severity: DEFECT_CLASSES[entry.defect]?.severity ?? 'fix',
      resolution: DEFECT_CLASSES[entry.defect]?.resolution ?? RESOLUTION.OPERATOR,
      products: entry.products,
      brands: entry.brands.size,
      share: entry.products / totalProducts,
      /**
       * Few brands, many products = fixable with one conversation.
       *
       * The unbranded bucket is excluded: BRAND_MISSING is by definition
       * concentrated in "(no brand supplied)", and calling that a one-
       * conversation fix is nonsense when there is nobody to call.
       */
      concentrated: entry.brands.size <= 3
        && entry.products >= 5
        && !entry.brands.has(NO_BRAND),
    }))
    .sort((a, b) => b.products - a.products);
}

/**
 * Headline numbers for the top of the screen, phrased as work avoided rather
 * than work done.
 */
export function summarise(items, brands, defects) {
  const systemicBrands = brands.filter((b) => b.systemic.length > 0);

  // Products that would stop failing if every systemic issue were fixed at
  // source. Counted per product, not per finding, so it cannot exceed 100%.
  const productsWithSystemic = items.filter((item) => {
    const brand = item.brand?.trim() || NO_BRAND;
    const entry = brands.find((b) => b.brand === brand);
    if (!entry || entry.systemic.length === 0) return false;
    const systemicDefects = new Set(entry.systemic.map((d) => d.defect));
    return item.findings.some((f) => systemicDefects.has(f.defect));
  }).length;

  return {
    brands: brands.length,
    systemicBrands: systemicBrands.length,
    productsWithSystemic,
    topDefect: defects[0] ?? null,
    concentrated: defects.filter((d) => d.concentrated).length,
  };
}
