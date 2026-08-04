/**
 * Confirmed category mappings.
 *
 * The whole point is that this file grows and the work shrinks. A category
 * confirmed once is never asked about again, for any brand, in any future
 * upload. That is the difference between a tool that helps with today's feed
 * and one that gets faster every month.
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';

import { suggest, confidenceOf, TAXONOMIES } from './taxonomy.mjs';

const ROOT = process.cwd();
const STORE = path.join(ROOT, 'data', 'feeds', 'category-map.json');

/** @returns {Promise<Record<string, Record<string, {node: string, at: string}>>>} */
export async function readMappings() {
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

export async function saveMapping({ retailer, source, node }) {
  if (!retailer || !source || !node) {
    throw new Error('retailer, source and node are all required.');
  }
  if (!(TAXONOMIES[retailer] ?? []).includes(node)) {
    // Free text here would defeat the purpose: the target has to be a real
    // node in that retailer's taxonomy or the mapping is unusable.
    throw new Error(`"${node}" is not a category in the ${retailer} taxonomy.`);
  }

  const all = await readMappings();
  all[retailer] ??= {};
  all[retailer][source] = { node, at: new Date().toISOString() };
  await write(all);
  return all[retailer][source];
}

export async function clearMapping({ retailer, source }) {
  const all = await readMappings();
  if (!all?.[retailer]?.[source]) return { cleared: false };
  delete all[retailer][source];
  if (Object.keys(all[retailer]).length === 0) delete all[retailer];
  await write(all);
  return { cleared: true };
}

export function mappedNode(mappings, retailer, sourceCategory) {
  return mappings?.[retailer]?.[sourceCategory]?.node ?? null;
}

/**
 * Every distinct source category in the feed, with its mapping state and,
 * where unmapped, ranked suggestions for a human to confirm.
 */
export function categoryWorklist(products, retailer, mappings) {
  const counts = new Map();
  for (const p of products) {
    const key = p.category ?? 'uncategorized';
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  return [...counts.entries()]
    .map(([source, products_]) => {
      const mapped = mappedNode(mappings, retailer, source);
      const suggestions = mapped ? [] : suggest(source, retailer);
      const best = suggestions[0];

      return {
        source,
        products: products_,
        mapped,
        mappedAt: mappings?.[retailer]?.[source]?.at ?? null,
        suggestions: suggestions.map((s) => ({ ...s, confidence: confidenceOf(s.score) })),
        confidence: best ? confidenceOf(best.score) : 'none',
      };
    })
    // Unmapped first, then by how many products are waiting on the decision.
    .sort((a, b) => {
      if (Boolean(a.mapped) !== Boolean(b.mapped)) return a.mapped ? 1 : -1;
      return b.products - a.products;
    });
}

export { STORE as MAPPING_STORE };
