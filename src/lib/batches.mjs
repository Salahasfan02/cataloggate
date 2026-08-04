/**
 * Imported product batches.
 *
 * Uploads are stored SEPARATELY from the generated feed, in
 * data/feeds/imported.json. `npm run data:build` regenerates feed.json from
 * the source catalogues, and if imports lived in there every rebuild would
 * silently delete work somebody uploaded.
 *
 * Everything arrives as a batch rather than loose products, because the first
 * question after "can I upload a list" is always "can I take that list back
 * out again" - and undoing an import is only possible if you recorded what
 * arrived together.
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const STORE = path.join(ROOT, 'data', 'feeds', 'imported.json');

const EMPTY = { batches: [] };

export async function readBatches() {
  if (!existsSync(STORE)) return { ...EMPTY };
  try {
    const parsed = JSON.parse(await readFile(STORE, 'utf8'));
    return { batches: Array.isArray(parsed?.batches) ? parsed.batches : [] };
  } catch {
    // A corrupt store should not take the whole app down with it.
    return { ...EMPTY };
  }
}

async function writeBatches(data) {
  await mkdir(path.dirname(STORE), { recursive: true });
  await writeFile(STORE, JSON.stringify(data, null, 2));
}

/** Short, sortable, human-readable batch id. */
function makeBatchId(existing) {
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const taken = new Set(existing.map((b) => b.id));
  for (let n = 1; ; n++) {
    const id = `B${stamp}-${String(n).padStart(2, '0')}`;
    if (!taken.has(id)) return id;
  }
}

/**
 * Namespace product ids by batch.
 *
 * Two uploads of the same spreadsheet both produce IMPORT-1, and the queue,
 * the review file and the adjudication keys are all keyed by product id - so
 * without this the second upload would silently overwrite the first
 * everywhere downstream.
 */
function namespaceProducts(products, batchId) {
  return products.map((p, i) => ({
    ...p,
    id: `${batchId}-${p.id || `ITEM-${i + 1}`}`,
    batchId,
  }));
}

/**
 * @typedef {{
 *   id: string, label: string, format: string, filename: string|null,
 *   importedAt: string, productCount: number, brands: string[], brandCount: number
 * }} BatchSummary
 */

/**
 * Add a batch.
 * @param {any[]} products
 * @param {{label?: string, format?: string, filename?: string}} [meta]
 * @returns {Promise<{batch: BatchSummary, products: any[]}>}
 */
export async function addBatch(products, { label, format, filename } = {}) {
  if (!Array.isArray(products) || products.length === 0) {
    throw new Error('A batch needs at least one product.');
  }

  const store = await readBatches();
  const id = makeBatchId(store.batches);
  const namespaced = namespaceProducts(products, id);

  const brands = [...new Set(namespaced.map((p) => p.brand).filter(Boolean))];

  const batch = {
    id,
    label: (label ?? '').trim() || filename || `Import ${id}`,
    format: format ?? 'unknown',
    filename: filename ?? null,
    importedAt: new Date().toISOString(),
    productCount: namespaced.length,
    brands: brands.slice(0, 12),
    brandCount: brands.length,
    products: namespaced,
  };

  store.batches.push(batch);
  await writeBatches(store);

  // Return the batch without the product array for a lighter API response.
  const { products: _omit, ...summary } = batch;
  return { batch: summary, products: namespaced };
}

/** Remove a batch and everything that arrived in it. */
export async function removeBatch(batchId) {
  const store = await readBatches();
  const before = store.batches.length;
  store.batches = store.batches.filter((b) => b.id !== batchId);

  if (store.batches.length === before) {
    return { removed: false, reason: `No batch "${batchId}".` };
  }

  await writeBatches(store);
  return { removed: true };
}

/** Batch metadata without the products, newest first. */
export async function listBatches() {
  const { batches } = await readBatches();
  return batches
    .map(({ products, ...summary }) => summary)
    .sort((a, b) => String(b.importedAt).localeCompare(String(a.importedAt)));
}

/** Every imported product, across all batches. */
export async function importedProducts() {
  const { batches } = await readBatches();
  return batches.flatMap((b) => b.products ?? []);
}

export { STORE as BATCH_STORE };
