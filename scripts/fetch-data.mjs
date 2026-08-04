#!/usr/bin/env node
/**
 * Pulls real product data from two public sources into data/raw/.
 *
 *  1. DummyJSON       - 194 general-merchandise products across 24 categories.
 *                       Clean, well-structured: brand, sku, price, weight,
 *                       dimensions, multiple images. Our "general retail" base.
 *
 *  2. Open Food Facts - real dietary supplements with REAL GTIN-13 barcodes,
 *                       brand names and ingredient text. Used for the
 *                       compliance/claims layer and genuine checksum validation.
 *
 * Cached on disk. Re-run with --force to refresh.
 */
import { writeFile, readFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const RAW = path.join(ROOT, 'data', 'raw');
const FORCE = process.argv.includes('--force');
const UA = 'CatalogGate/0.1 (portfolio project)';

const SUPPLEMENT_TARGET = 160;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJSON(url, { retries = 3, backoff = 1500 } = {}) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt > 0) await sleep(backoff * attempt);
    try {
      const res = await fetch(url, { headers: { 'User-Agent': UA } });
      if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
      const ct = res.headers.get('content-type') || '';
      if (!ct.includes('json')) throw new Error(`expected JSON, got ${ct}`);
      return await res.json();
    } catch (err) {
      lastErr = err;
    }
  }
  throw new Error(`${lastErr.message} for ${url}`);
}

async function cached(name, loader) {
  const file = path.join(RAW, name);
  if (!FORCE && existsSync(file)) {
    const data = JSON.parse(await readFile(file, 'utf8'));
    console.log(`  cached  ${name} (${data.length} records)`);
    return data;
  }
  const data = await loader();
  await writeFile(file, JSON.stringify(data, null, 2));
  console.log(`  fetched ${name} (${data.length} records)`);
  return data;
}

async function fetchDummyJSON() {
  const { products } = await getJSON('https://dummyjson.com/products?limit=0');
  return products;
}

const OFF_FIELDS = [
  'code', 'product_name', 'brands', 'quantity',
  // We request every image variant OFF documents, but in practice this
  // category only ever returns a front shot (image_front_url duplicates
  // image_url; the ingredients and nutrition variants come back empty).
  // So supplements legitimately carry ONE image, and the resulting
  // IMAGE_COUNT_LOW findings are real - they route to the brand, not to
  // the auto-fixer.
  'image_url', 'image_front_url', 'image_ingredients_url', 'image_nutrition_url',
  'ingredients_text', 'categories', 'serving_size',
].join(',');

/**
 * Open Food Facts mirrors go down independently and often - during development
 * the `us` host started returning 503 while `world` stayed healthy. So we try
 * each strategy in order and take the first that yields records. Results are
 * cached to data/raw/, so a demo never depends on OFF being reachable.
 */
const OFF_STRATEGIES = [
  {
    name: 'world/api-v2',
    url: (page) => `https://world.openfoodfacts.org/api/v2/search`
      + `?categories_tags_en=dietary-supplements&fields=${OFF_FIELDS}&page_size=100&page=${page}`,
  },
  {
    name: 'us/api-v2',
    url: (page) => `https://us.openfoodfacts.org/api/v2/search`
      + `?categories_tags_en=dietary-supplements&fields=${OFF_FIELDS}&page_size=100&page=${page}`,
  },
  {
    name: 'us/legacy-cgi',
    url: (page) => `https://us.openfoodfacts.org/cgi/search.pl`
      + `?action=process&json=1&search_simple=1&search_terms=supplement`
      + `&fields=${OFF_FIELDS}&page_size=100&page=${page}`,
  },
];

function usableSupplement(p) {
  // Only keep records complete enough to be a plausible catalog submission.
  return Boolean(p?.code && p?.product_name?.trim() && p?.brands?.trim());
}

async function fetchSupplements() {
  for (const strategy of OFF_STRATEGIES) {
    const out = [];
    const seen = new Set();

    for (let page = 1; page <= 6 && out.length < SUPPLEMENT_TARGET; page++) {
      let batch;
      try {
        batch = await getJSON(strategy.url(page));
      } catch (err) {
        console.warn(`  ! ${strategy.name} page ${page}: ${err.message.split(' for ')[0]}`);
        break;
      }

      const products = batch.products || [];
      if (products.length === 0) break;

      for (const p of products) {
        if (!usableSupplement(p) || seen.has(p.code)) continue;
        seen.add(p.code);
        out.push(p);
        if (out.length >= SUPPLEMENT_TARGET) break;
      }

      await sleep(600); // be polite to a free community API
    }

    if (out.length > 0) {
      console.log(`  source: ${strategy.name}`);
      return out;
    }
  }

  throw new Error(
    'all Open Food Facts endpoints unreachable - retry later, or run with only '
    + 'the merchandise feed (scripts/build-feed.mjs tolerates a missing supplement set)'
  );
}

async function main() {
  await mkdir(RAW, { recursive: true });
  console.log('Fetching source catalogs...');

  const merch = await cached('dummyjson-products.json', fetchDummyJSON);
  const supplements = await cached('openfoodfacts-supplements.json', fetchSupplements);

  const categories = new Set(merch.map((p) => p.category));
  const withGtin = supplements.filter((p) => /^\d{8,14}$/.test(p.code)).length;

  console.log('\nSummary');
  console.log(`  general merchandise : ${merch.length} products / ${categories.size} categories`);
  console.log(`  dietary supplements : ${supplements.length} products / ${withGtin} with numeric GTIN`);
  console.log(`  raw data written to : data/raw/`);
}

main().catch((err) => {
  console.error('\nfetch failed:', err.message);
  process.exit(1);
});
