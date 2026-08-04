/**
 * Operator decisions on proposed fixes.
 *
 * Accepting a fix used to live in React state and vanish on refresh, which
 * made the accept button decorative. Decisions are now written to disk and
 * applied to the product, so an accepted fix actually changes the listing,
 * clears its finding, and shows up in the exported feed.
 *
 * SCOPED PER RETAILER, deliberately.
 *
 * The premise of this whole system is that retailers want different content.
 * A title truncated to fit Walmart's 100-character limit must not overwrite
 * the full title Amazon happily accepts at 200. Storing one global override
 * per product would quietly degrade every other channel to the strictest
 * one's rules.
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const STORE = path.join(ROOT, 'data', 'feeds', 'decisions.json');

export const VERDICT = { ACCEPTED: 'accepted', REJECTED: 'rejected' };

/** @returns {Promise<Record<string, Record<string, Record<string, any>>>>} */
export async function readDecisions() {
  if (!existsSync(STORE)) return {};
  try {
    const parsed = JSON.parse(await readFile(STORE, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

async function write(data) {
  await mkdir(path.dirname(STORE), { recursive: true });
  await writeFile(STORE, JSON.stringify(data, null, 2));
}

/**
 * Record a ruling on one proposed fix.
 * @param {{retailer: string, productId: string, defect: string,
 *          verdict: 'accepted'|'rejected', field?: string, from?: any, to?: any}} input
 */
export async function recordDecision(input) {
  const { retailer, productId, defect, verdict, field, from, to } = input;

  if (!retailer || !productId || !defect) {
    throw new Error('retailer, productId and defect are all required.');
  }
  if (!Object.values(VERDICT).includes(verdict)) {
    throw new Error(`verdict must be one of ${Object.values(VERDICT).join(', ')}.`);
  }
  if (verdict === VERDICT.ACCEPTED && !field) {
    throw new Error('An accepted fix must say which field it changes.');
  }

  const all = await readDecisions();
  all[retailer] ??= {};
  all[retailer][productId] ??= {};
  all[retailer][productId][defect] = {
    verdict,
    field: field ?? null,
    from: from ?? null,
    to: to ?? null,
    at: new Date().toISOString(),
  };

  await write(all);
  return all[retailer][productId][defect];
}

/**
 * Record many rulings in one write.
 *
 * Bulk-accepting 70 fixes through recordDecision would be 70 read-modify-write
 * cycles on the same file, each one a chance to interleave with another and
 * lose data. One read, one write.
 *
 * @param {string} retailer
 * @param {{productId: string, defect: string, field: string, from: any, to: any}[]} entries
 */
export async function recordManyDecisions(retailer, entries) {
  if (!retailer) throw new Error('retailer is required.');
  if (entries.length === 0) return { saved: 0 };

  const all = await readDecisions();
  all[retailer] ??= {};
  const at = new Date().toISOString();

  for (const e of entries) {
    if (!e.productId || !e.defect || !e.field) continue;
    all[retailer][e.productId] ??= {};
    all[retailer][e.productId][e.defect] = {
      verdict: VERDICT.ACCEPTED,
      field: e.field,
      from: e.from ?? null,
      to: e.to ?? null,
      at,
    };
  }

  await write(all);
  return { saved: entries.length };
}

/** Drop every ruling for a retailer. The undo for a bulk accept. */
export async function clearRetailerDecisions(retailer) {
  const all = await readDecisions();
  const count = Object.values(all[retailer] ?? {})
    .reduce((n, rulings) => n + Object.keys(rulings).length, 0);

  if (count === 0) return { cleared: 0 };
  delete all[retailer];
  await write(all);
  return { cleared: count };
}

/** Undo a ruling. */
export async function clearDecision({ retailer, productId, defect }) {
  const all = await readDecisions();
  const forProduct = all?.[retailer]?.[productId];
  if (!forProduct?.[defect]) return { cleared: false };

  delete forProduct[defect];
  if (Object.keys(forProduct).length === 0) delete all[retailer][productId];
  if (Object.keys(all[retailer] ?? {}).length === 0) delete all[retailer];

  await write(all);
  return { cleared: true };
}

/**
 * Apply every accepted fix for one retailer.
 *
 * Returns new product objects; the stored feed is never mutated, so clearing
 * a decision restores the original value with no undo log to replay.
 */
export function applyDecisions(products, retailerId, decisions) {
  const forRetailer = decisions?.[retailerId];
  if (!forRetailer) return products;

  return products.map((product) => {
    const rulings = forRetailer[product.id];
    if (!rulings) return product;

    const accepted = Object.values(rulings).filter((r) => r.verdict === VERDICT.ACCEPTED);
    if (accepted.length === 0) return product;

    const next = structuredClone(product);
    for (const ruling of accepted) {
      if (!ruling.field) continue;
      next[ruling.field] = ruling.to;
    }
    next.hasAcceptedFixes = true;
    return next;
  });
}

/** Flat count of rulings for one retailer, for the dashboard. */
export function countDecisions(decisions, retailerId) {
  const forRetailer = decisions?.[retailerId] ?? {};
  let accepted = 0;
  let rejected = 0;

  for (const rulings of Object.values(forRetailer)) {
    for (const r of Object.values(rulings)) {
      if (r.verdict === VERDICT.ACCEPTED) accepted++;
      else if (r.verdict === VERDICT.REJECTED) rejected++;
    }
  }
  return { accepted, rejected, products: Object.keys(forRetailer).length };
}

export { STORE as DECISION_STORE };
