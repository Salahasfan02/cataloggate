#!/usr/bin/env node
/**
 * Turns raw source data into the working feed plus its ground-truth labels.
 *
 *   data/raw/*.json        source catalogues as fetched
 *        |  normalize      one schema, gaps preserved
 *        |  inject         known defects, each one labelled
 *        v
 *   data/feeds/feed.json   what the gate sees
 *   data/golden/labels.json  what the gate SHOULD find
 *
 * Deterministic: same seed in, same feed out, so eval scores only move when
 * the detection logic moves.
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';

import { normalizeAll } from '../src/lib/normalize.mjs';
import { injectDefects, DEFECT_CLASSES } from '../src/lib/defects.mjs';
import { runFeed, RETAILER_IDS } from '../src/lib/rules.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const RAW = path.join(ROOT, 'data', 'raw');
const FEEDS = path.join(ROOT, 'data', 'feeds');
const GOLDEN = path.join(ROOT, 'data', 'golden');

const SEED = Number(process.env.SEED ?? 20260803);

async function readRaw(name) {
  const file = path.join(RAW, name);
  if (!existsSync(file)) return null;
  return JSON.parse(await readFile(file, 'utf8'));
}

function tally(items, keyFn) {
  const counts = {};
  for (const item of items) {
    const k = keyFn(item);
    counts[k] = (counts[k] ?? 0) + 1;
  }
  return counts;
}

function pad(str, n) {
  return String(str).padEnd(n);
}

async function main() {
  await mkdir(FEEDS, { recursive: true });
  await mkdir(GOLDEN, { recursive: true });

  const merch = await readRaw('dummyjson-products.json');
  const supplements = await readRaw('openfoodfacts-supplements.json');

  if (!merch && !supplements) {
    throw new Error('no raw data found - run `npm run data:fetch` first');
  }
  if (!supplements) {
    console.warn('! no supplement data; building merchandise-only feed\n');
  }

  // ---- normalize --------------------------------------------------------
  const clean = normalizeAll({ merch: merch ?? [], supplements: supplements ?? [] });

  // Natural gaps present in the sources before we break anything. Worth
  // reporting because they are the honest part of the defect load.
  const natural = {
    missingBrand: clean.filter((p) => !p.brand).length,
    missingGtin: clean.filter((p) => !p.gtin).length,
    singleImage: clean.filter((p) => p.images.length < 2).length,
    fewBullets: clean.filter((p) => p.bulletPoints.length < 3).length,
  };

  // ---- inject -----------------------------------------------------------
  const { products, labels } = injectDefects(clean, { seed: SEED });

  const allLabels = Object.values(labels).flat();
  const damaged = Object.values(labels).filter((l) => l.length > 0).length;

  await writeFile(
    path.join(FEEDS, 'feed.json'),
    JSON.stringify({ seed: SEED, generatedAt: new Date().toISOString(), products }, null, 2),
  );
  await writeFile(
    path.join(FEEDS, 'clean-reference.json'),
    JSON.stringify({ products: clean }, null, 2),
  );
  await writeFile(
    path.join(GOLDEN, 'labels.json'),
    JSON.stringify({ seed: SEED, labels }, null, 2),
  );

  // ---- report -----------------------------------------------------------
  console.log('Feed built\n');
  console.log(`  products            ${products.length}`);
  console.log(`  merchandise         ${products.filter((p) => p.source === 'dummyjson').length}`);
  console.log(`  supplements         ${products.filter((p) => p.source === 'openfoodfacts').length}`);
  console.log(`  seed                ${SEED}`);

  console.log('\nNatural gaps already in the source data');
  console.log(`  no brand            ${natural.missingBrand}`);
  console.log(`  no barcode          ${natural.missingGtin}`);
  console.log(`  fewer than 2 images ${natural.singleImage}`);
  console.log(`  fewer than 3 bullets ${natural.fewBullets}`);

  console.log(`\nInjected defects: ${allLabels.length} across ${damaged} products`);
  const byClass = tally(allLabels, (l) => l.defect);
  const ordered = Object.entries(byClass).sort((a, b) => b[1] - a[1]);
  for (const [cls, n] of ordered) {
    console.log(`  ${pad(DEFECT_CLASSES[cls].layer, 5)} ${pad(cls, 26)} ${n}`);
  }

  const aiCount = allLabels.filter((l) => l.layer === 'ai').length;
  console.log(`\n  rule-layer labels ${allLabels.length - aiCount}`);
  console.log(`  ai-layer labels   ${aiCount}   <- what the eval harness scores`);

  // ---- sanity check: run the deterministic gate over the feed -----------
  console.log('\nDeterministic gate, verdicts by retailer');
  for (const retailer of RETAILER_IDS) {
    const results = runFeed(products, retailer);
    const v = tally(results, (r) => r.verdict);
    console.log(
      `  ${pad(retailer, 9)} pass ${pad(v.pass ?? 0, 5)}`
      + `fix ${pad(v.fix ?? 0, 5)}block ${v.block ?? 0}`,
    );
  }

  console.log('\n  data/feeds/feed.json, data/golden/labels.json written');
}

main().catch((err) => {
  console.error('\nbuild failed:', err.message);
  process.exit(1);
});
