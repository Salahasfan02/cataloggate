#!/usr/bin/env node
/**
 * Fetches every image in the feed and records status, type and dimensions.
 *
 *   npm run images:check              # only URLs not already cached
 *   npm run images:check -- --force   # re-check everything
 *   npm run images:check -- --limit 100
 *
 * Results land in data/cache/images.json, which the rule engine reads. This
 * is deliberately a separate offline step: it is network-bound, and a
 * synchronous rule engine cannot wait on a thousand HTTP requests while
 * somebody is loading a page.
 */
import '../src/lib/env.mjs';

import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';

import { inspectAll, readImageCache, writeImageCache } from '../src/lib/images.mjs';
import { importedProducts } from '../src/lib/batches.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');

function arg(name, fallback = null) {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  if (hit) return hit.split('=')[1];
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--')
    ? process.argv[i + 1]
    : fallback;
}

const pct = (n, total) => (total === 0 ? '0%' : `${((n / total) * 100).toFixed(1)}%`);

async function main() {
  const feedPath = path.join(ROOT, 'data', 'feeds', 'feed.json');
  if (!existsSync(feedPath)) throw new Error('no feed - run `npm run data:build` first');

  const { products } = JSON.parse(await readFile(feedPath, 'utf8'));
  const all = [...products, ...(await importedProducts())];

  let urls = [...new Set(all.flatMap((p) => p.images ?? []))];
  const limit = Number(arg('limit', 0)) || 0;
  if (limit) urls = urls.slice(0, limit);

  const force = process.argv.includes('--force');
  const cache = force ? {} : await readImageCache();

  console.log(`Checking images`);
  console.log(`  products    ${all.length}`);
  console.log(`  unique URLs ${urls.length}`);
  console.log(`  cached      ${urls.filter((u) => cache[u]).length}`);
  console.log('');

  const { results, checked, skipped } = await inspectAll(urls, {
    cache,
    force,
    onProgress: (done, total) => {
      if (done % 25 === 0 || done === total) process.stdout.write(`  ${done}/${total}\r`);
    },
  });

  await writeImageCache(results);

  // ---- report -----------------------------------------------------------
  const inScope = urls.map((u) => results[u]).filter(Boolean);
  const ok = inScope.filter((r) => r.ok);
  const broken = inScope.filter((r) => !r.ok);
  const redirected = ok.filter((r) => r.redirected);
  const unsized = ok.filter((r) => !r.width);

  console.log(`\n\nChecked ${checked}, reused ${skipped} from cache\n`);
  console.log(`  reachable    ${ok.length}  (${pct(ok.length, inScope.length)})`);
  console.log(`  broken       ${broken.length}  (${pct(broken.length, inScope.length)})`);
  console.log(`  redirected   ${redirected.length}`);
  console.log(`  no dimensions${String(unsized.length).padStart(4)}  (unrecognised format)`);

  if (broken.length > 0) {
    console.log('\n  Failures:');
    const byReason = {};
    for (const r of broken) byReason[r.reason] = (byReason[r.reason] ?? 0) + 1;
    for (const [reason, n] of Object.entries(byReason).sort((a, b) => b[1] - a[1])) {
      console.log(`    ${String(n).padStart(4)}  ${reason}`);
    }
  }

  const sized = ok.filter((r) => r.width);
  if (sized.length > 0) {
    const widths = sized.map((r) => r.width).sort((a, b) => a - b);
    const at = (q) => widths[Math.floor(widths.length * q)];
    console.log('\n  Width distribution:');
    console.log(`    min ${widths[0]}  p25 ${at(0.25)}  median ${at(0.5)}  p75 ${at(0.75)}  max ${widths[widths.length - 1]}`);

    const buckets = { '<500': 0, '500-799': 0, '800-999': 0, '1000+': 0 };
    for (const w of widths) {
      if (w < 500) buckets['<500']++;
      else if (w < 800) buckets['500-799']++;
      else if (w < 1000) buckets['800-999']++;
      else buckets['1000+']++;
    }
    for (const [k, v] of Object.entries(buckets)) {
      console.log(`    ${k.padEnd(9)} ${String(v).padStart(4)}  ${pct(v, widths.length)}`);
    }

    const formats = {};
    for (const r of sized) formats[r.format] = (formats[r.format] ?? 0) + 1;
    console.log(`\n  Formats: ${Object.entries(formats).map(([f, n]) => `${f} ${n}`).join(', ')}`);
  }

  console.log('\n  written to data/cache/images.json\n');
}

main().catch((err) => {
  console.error('\nimage check failed:', err.message);
  process.exit(1);
});
