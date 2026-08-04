/**
 * Getting data back OUT.
 *
 * A QA tool that only reports problems leaves the operator to re-key every
 * correction by hand. Three exports close the loop:
 *
 *   corrected  the feed with every auto-resolvable fix applied, ready to
 *              hand back to the brand or push onward
 *   findings   one row per problem, for triage in a spreadsheet
 *   changes    a before/after audit of exactly what was rewritten, so nobody
 *              has to take the corrections on trust
 */
import { runFeed } from './rules.mjs';
import { proposeFixes, applyFixes, measureImpact } from './autofix.mjs';
import { DEFECT_CLASSES, RESOLUTION } from './defects.mjs';

/** RFC 4180 quoting: wrap when the value could break the row, double inner quotes. */
export function csvCell(value) {
  if (value === null || value === undefined) return '';
  const s = Array.isArray(value) ? value.join(' | ') : String(value);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(rows, columns) {
  const header = columns.map(csvCell).join(',');
  const body = rows.map((row) => columns.map((c) => csvCell(row[c])).join(','));
  // CRLF is what Excel expects and what Shopify emits.
  return [header, ...body].join('\r\n');
}

const PRODUCT_COLUMNS = [
  'id', 'sku', 'gtin', 'brand', 'title', 'description',
  'bullet_1', 'bullet_2', 'bullet_3', 'bullet_4', 'bullet_5',
  'category', 'price', 'msrp', 'currency', 'images',
  'color', 'size', 'material', 'ingredients', 'net_quantity', 'serving_size',
  'weight_g', 'dimensions_cm', 'other_attributes',
];

const FLATTENED = new Set([
  'color', 'size', 'material', 'ingredients',
  'net_quantity', 'serving_size', 'weight_g', 'dimensions_cm',
]);

function productRow(p) {
  const attrs = p.attributes ?? {};
  const leftovers = Object.entries(attrs).filter(([k]) => !FLATTENED.has(k));

  const row = {
    id: p.id,
    sku: p.sku,
    gtin: p.gtin,
    brand: p.brand,
    title: p.title,
    description: p.description,
    category: p.category,
    price: p.price,
    msrp: p.msrp,
    currency: p.currency,
    images: (p.images ?? []).join(' | '),
    other_attributes: leftovers.map(([k, v]) => `${k}=${v}`).join('; '),
  };

  for (let i = 0; i < 5; i++) row[`bullet_${i + 1}`] = p.bulletPoints?.[i] ?? '';
  for (const key of FLATTENED) row[key] = attrs[key] ?? '';

  return row;
}

export function productsToCsv(products) {
  return toCsv(products.map(productRow), PRODUCT_COLUMNS);
}

const FINDING_COLUMNS = [
  'product_id', 'title', 'brand', 'retailer', 'verdict',
  'defect', 'severity', 'resolution', 'field', 'message',
];

export function findingsToCsv(products, retailerId, imageChecks = {}, categoryMap = null) {
  const rows = [];
  const results = runFeed(products, retailerId, { imageChecks, categoryMap });

  results.forEach((result, i) => {
    const p = products[i];
    for (const f of result.findings) {
      rows.push({
        product_id: p.id,
        title: p.title,
        brand: p.brand,
        retailer: retailerId,
        verdict: result.verdict,
        defect: f.defect,
        severity: f.severity,
        resolution: DEFECT_CLASSES[f.defect]?.resolution ?? RESOLUTION.OPERATOR,
        field: f.field,
        message: f.message,
      });
    }
  });

  return toCsv(rows, FINDING_COLUMNS);
}

const CHANGE_COLUMNS = ['product_id', 'title', 'retailer', 'defect', 'field', 'before', 'after', 'rationale'];

/**
 * The audit trail. Every rewrite the auto-fixer applied, with the original
 * value alongside it — an operator signing off on 100 corrections needs to be
 * able to see all 100, not just a count.
 */
export function changesToCsv(products, retailerId, aiFindings = null, imageChecks = {}, categoryMap = null) {
  const rows = [];
  const before = runFeed(products, retailerId, { imageChecks, categoryMap });

  products.forEach((product, i) => {
    const findings = [
      ...before[i].findings,
      ...(aiFindings?.[product.id] ?? []),
    ];
    const auto = proposeFixes(product, findings, retailerId)
      .filter((p) => p.resolution === RESOLUTION.AUTO);

    for (const proposal of auto) {
      rows.push({
        product_id: product.id,
        title: product.title,
        retailer: retailerId,
        defect: proposal.defect,
        field: proposal.field,
        before: Array.isArray(proposal.from) ? proposal.from.join(' | ') : proposal.from,
        after: Array.isArray(proposal.to) ? proposal.to.join(' | ') : proposal.to,
        rationale: proposal.rationale,
      });
    }
  });

  return toCsv(rows, CHANGE_COLUMNS);
}

/**
 * Build one of the three exports.
 *
 * @param {any[]} products
 * @param {string} retailerId
 * @param {'corrected'|'findings'|'changes'} kind
 * @param {{ aiFindings?: Record<string, any[]> | null,
 *           imageChecks?: Record<string, any>,
 *           categoryMap?: Record<string, any> | null }} [options]
 *   Saved semantic-review findings, cached image inspections and confirmed
 *   category mappings. Every signal the queue applies has to reach the export
 *   too, or the downloaded file disagrees with the screen it came from.
 */
export function buildExport(products, retailerId, kind, {
  aiFindings = null,
  imageChecks = {},
  categoryMap = null,
} = {}) {
  switch (kind) {
    case 'corrected': {
      // Reuse the impact pass so the exported file is byte-identical to the
      // feed the dashboard's numbers describe.
      const impact = measureImpact(products, retailerId, runFeed, { aiFindings, imageChecks, categoryMap });
      return {
        filename: `cataloggate-${retailerId}-corrected.csv`,
        body: productsToCsv(impact.fixedProducts),
        summary: impact,
      };
    }
    case 'findings':
      return {
        filename: `cataloggate-${retailerId}-findings.csv`,
        body: findingsToCsv(products, retailerId, imageChecks, categoryMap),
      };
    case 'changes':
      return {
        filename: `cataloggate-${retailerId}-changes.csv`,
        body: changesToCsv(products, retailerId, aiFindings, imageChecks, categoryMap),
      };
    default:
      throw new Error(`Unknown export: ${kind}`);
  }
}

export { applyFixes };
