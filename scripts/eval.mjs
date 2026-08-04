#!/usr/bin/env node
/**
 * Scores the semantic review layer against the golden set.
 *
 *   node scripts/eval.mjs --reviewer keyword            # no API key needed
 *   node scripts/eval.mjs --reviewer v1,v2 --limit 80   # compare prompts
 *   node scripts/eval.mjs --reviewer v2 --mode adjudicated
 *
 * Sampling is stratified: every product carrying an injected semantic defect
 * is included first, then clean products are added up to --limit. Sampling
 * at random would let a small run contain almost no positives, and recall
 * measured on three examples is noise, not evidence.
 */
// MUST come first: ai-review.mjs picks its provider at module scope from
// ANTHROPIC_API_KEY, so .env has to be read before that import evaluates.
import '../src/lib/env.mjs';

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';

import {
  reviewFeed, MODEL, PROVIDER, checkProvider, defaultModel, defaultConcurrency,
} from '../src/lib/ai-review.mjs';
import { score, compare } from '../src/lib/scoring.mjs';
import { AI_DEFECT_CLASSES } from '../src/lib/defects.mjs';
import { PROMPTS } from '../src/lib/prompts.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const OUT = path.join(ROOT, 'data', 'eval');

function arg(name, fallback = null) {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  if (hit) return hit.split('=')[1];
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--')
    ? process.argv[i + 1]
    : fallback;
}

const pad = (s, n) => String(s ?? '').padEnd(n);
const padL = (s, n) => String(s ?? '').padStart(n);
const pct = (v) => (v === null || v === undefined ? '   -  ' : `${(v * 100).toFixed(1)}%`.padStart(6));

/** Share of a limited sample allowed to be products carrying a defect. */
const POSITIVE_SHARE = 0.6;

/**
 * Take positives and clean products in a fixed ratio.
 *
 * Taking positives first and only then filling with clean products looked
 * sensible but broke precision: at --limit 60 every sampled product carried a
 * defect, so the reviewer had almost no opportunity to raise a false alarm and
 * precision came out flattered. Recall needs positives; precision needs
 * negatives. A useful sample needs both.
 */
function stratifiedSample(products, labels, limit) {
  if (!limit || limit >= products.length) return products;

  const withDefect = [];
  const clean = [];
  for (const p of products) {
    const hasAi = (labels[p.id] ?? []).some((l) => l.layer === 'ai');
    (hasAi ? withDefect : clean).push(p);
  }

  const wantPositive = Math.min(withDefect.length, Math.ceil(limit * POSITIVE_SHARE));
  const sample = withDefect.slice(0, wantPositive);

  for (const p of clean) {
    if (sample.length >= limit) break;
    sample.push(p);
  }
  // If there were not enough clean products, top up from the positives.
  for (const p of withDefect.slice(wantPositive)) {
    if (sample.length >= limit) break;
    sample.push(p);
  }
  // Keep feed order so results stay comparable between runs.
  const ids = new Set(sample.map((p) => p.id));
  return products.filter((p) => ids.has(p.id));
}

function printScore(name, result) {
  const { perClass, overall, diagnostics } = result;

  console.log(`\n${'='.repeat(72)}`);
  console.log(`${name}   (${result.mode} scoring)`);
  console.log('='.repeat(72));
  console.log(`${pad('defect', 26)}${padL('TP', 4)}${padL('FP', 5)}${padL('FN', 5)}   prec   recall     f1`);
  console.log('-'.repeat(72));

  for (const cls of AI_DEFECT_CLASSES) {
    const c = perClass[cls];
    if (c.tp + c.fp + c.fn === 0) continue;
    console.log(
      pad(cls, 26) + padL(c.tp, 4) + padL(c.fp, 5) + padL(c.fn, 5)
      + '  ' + pct(c.precision) + ' ' + pct(c.recall) + ' ' + pct(c.f1),
    );
  }

  console.log('-'.repeat(72));
  console.log(
    pad('OVERALL', 26) + padL(overall.tp, 4) + padL(overall.fp, 5) + padL(overall.fn, 5)
    + '  ' + pct(overall.precision) + ' ' + pct(overall.recall) + ' ' + pct(overall.f1),
  );

  console.log(`\n  products reviewed    ${diagnostics.reviewed}`);
  if (diagnostics.errors) console.log(`  api errors           ${diagnostics.errors}`);
  console.log(`  evidence rejected    ${diagnostics.ungroundedEvidence}  (quote not found in listing)`);
  if (overall.unverified) {
    console.log(`  unverified flags     ${overall.unverified}  (not in golden set, not yet adjudicated)`);
  }
  if (diagnostics.inputTokens) {
    console.log(`  tokens               ${diagnostics.inputTokens} in / ${diagnostics.outputTokens} out`);
  }
}

function printComparison(baselineName, candidateName, cmp) {
  console.log(`\n${'='.repeat(72)}`);
  console.log(`${baselineName}  ->  ${candidateName}`);
  console.log('='.repeat(72));
  console.log(`${pad('defect', 26)}${padL('prec', 16)}${padL('recall', 18)}`);
  console.log('-'.repeat(72));

  const cell = ([a, b, d]) => {
    if (a === null && b === null) return padL('-', 16);
    const arrow = d === null ? '' : d > 0 ? `+${(d * 100).toFixed(0)}` : `${(d * 100).toFixed(0)}`;
    return padL(`${pct(a)}->${pct(b)} ${arrow.padStart(4)}`, 16);
  };

  for (const row of cmp.rows) {
    if (row.precision[0] === null && row.precision[1] === null
      && row.recall[0] === null && row.recall[1] === null) continue;
    console.log(pad(row.defect, 26) + cell(row.precision) + '  ' + cell(row.recall));
  }
  console.log('-'.repeat(72));
  console.log(pad('OVERALL', 26) + cell(cmp.overall.precision) + '  ' + cell(cmp.overall.recall));
}

async function main() {
  const reviewers = (arg('reviewer', 'keyword')).split(',').map((s) => s.trim()).filter(Boolean);
  const limit = Number(arg('limit', 0)) || 0;
  const mode = arg('mode', 'strict');

  const feedPath = path.join(ROOT, 'data', 'feeds', 'feed.json');
  const goldenPath = path.join(ROOT, 'data', 'golden', 'labels.json');
  if (!existsSync(feedPath)) throw new Error('no feed - run `npm run data:build` first');

  const { products, seed: feedSeed } = JSON.parse(await readFile(feedPath, 'utf8'));
  const { labels } = JSON.parse(await readFile(goldenPath, 'utf8'));

  const adjudicationPath = path.join(ROOT, 'data', 'golden', 'adjudicated.json');
  const adjudications = existsSync(adjudicationPath)
    ? JSON.parse(await readFile(adjudicationPath, 'utf8'))
    : {};

  const provider = arg('provider', PROVIDER);
  const model = arg('model', null) ?? defaultModel(provider);

  const needsModel = reviewers.some((r) => r !== 'keyword');
  if (needsModel) {
    const available = await checkProvider(provider, provider === 'ollama' ? model : null);
    if (!available.ok) {
      console.error(
        `\nCannot run the model reviewers with provider "${provider}".\n`
        + `  ${available.reason}\n\n`
        + 'Alternatives:\n'
        + '  node scripts/eval.mjs --reviewer keyword                    (no model at all)\n'
        + '  node scripts/eval.mjs --reviewer v2 --provider ollama       (local, no API key)\n',
      );
      process.exit(1);
    }
  }

  const sample = stratifiedSample(products, labels, limit);
  const positives = sample.filter((p) => (labels[p.id] ?? []).some((l) => l.layer === 'ai')).length;

  console.log(`Evaluating ${reviewers.join(', ')}`);
  console.log(`  sample     ${sample.length} products (${positives} carry a labelled semantic defect)`);
  console.log(`  scoring    ${mode}`);
  if (needsModel) {
    console.log(`  provider   ${provider}`);
    console.log(`  model      ${model}`);
    console.log(`  concurrency ${defaultConcurrency(provider)}`);

    // A metered API bills per call, and this makes one per product per
    // reviewer. Measured runs averaged ~1,100 input and ~55 output tokens,
    // so the size of the job is worth stating before it starts rather than
    // discovering it on an invoice.
    if (provider !== 'ollama') {
      const calls = sample.length * reviewers.filter((r) => r !== 'keyword').length;
      const inTok = calls * 1100;
      const outTok = calls * 55;
      console.log(
        `\n  This bills ${calls} API calls `
        + `(~${(inTok / 1000).toFixed(0)}k input / ~${(outTok / 1000).toFixed(0)}k output tokens).`,
      );
      console.log('  Use --limit to shrink it, or --provider ollama to run locally for free.\n');
    }
  }

  await mkdir(OUT, { recursive: true });
  const scored = {};

  for (const reviewer of reviewers) {
    const label = PROMPTS[reviewer] ? `${reviewer} (${PROMPTS[reviewer].label})` : reviewer;
    process.stdout.write(`\nrunning ${label} ... `);

    const startedAt = Date.now();
    const reviews = await reviewFeed(sample, reviewer, {
      provider,
      model,
      onProgress: (done, total) => {
        if (done % 20 === 0 || done === total) process.stdout.write(`${done}/${total} `);
      },
    });
    const elapsed = (Date.now() - startedAt) / 1000;

    const result = score(reviews, labels, { adjudications, mode });

    /**
     * Refuse to save a run that mostly failed.
     *
     * An invalid API key made every call 401. Each failure was caught per
     * product, so the run "succeeded" and printed a table of dashes that
     * reads as "the model found nothing" rather than "your key is wrong" -
     * and then it overwrote a previous good run with the wreckage. Losing a
     * real measurement to a typo'd key is not an acceptable failure mode.
     */
    const errorRate = result.diagnostics.errors / Math.max(1, reviews.length);
    if (errorRate > 0.5) {
      const firstError = reviews.find((r) => r.error)?.error ?? 'unknown error';
      console.error(
        `\n  FAILED: ${result.diagnostics.errors} of ${reviews.length} calls errored.\n`
        + `  ${firstError.slice(0, 200)}\n\n`
        + '  Nothing was saved, so any previous run is intact.\n'
        + (/401|authentication|api.?key/i.test(firstError)
          ? '  That looks like an authentication problem - check ANTHROPIC_API_KEY in .env.\n'
          : ''),
      );
      process.exitCode = 1;
      continue;
    }

    if (result.diagnostics.errors > 0) {
      console.warn(
        `\n  ${result.diagnostics.errors} call(s) errored and count as misses. `
        + 'Recall is understated by that much.',
      );
    }

    scored[reviewer] = result;

    await writeFile(
      path.join(OUT, `${reviewer}.json`),
      JSON.stringify({
        reviewer,
        provider: reviewer === 'keyword' ? null : provider,
        model: reviewer === 'keyword' ? null : model,
        sampleSize: sample.length, mode, elapsedSeconds: Number(elapsed.toFixed(1)),
        result, reviews,
      }, null, 2),
    );

    printScore(label, result);
    if (reviewer !== 'keyword') {
      console.log(
        `  wall clock           ${elapsed.toFixed(0)}s `
        + `(${(elapsed / sample.length).toFixed(1)}s per product)`,
      );
    }

    if (result.misses.length > 0) {
      console.log('\n  missed (first 5):');
      for (const m of result.misses.slice(0, 5)) {
        const tier = m.tier ? ` [${m.tier}]` : '';
        console.log(`    ${pad(m.defect, 24)}${tier} ${String(m.evidence ?? '').slice(0, 60)}`);
      }
    }
  }

  const completed = reviewers.filter((r) => scored[r]);
  if (completed.length >= 2) {
    printComparison(completed[0], completed[1], compare(scored[completed[0]], scored[completed[1]]));
  }
  if (completed.length === 0) {
    console.error('No reviewer completed successfully; nothing written.\n');
    return;
  }

  // Unadjudicated flags are written out so a human can rule on them and feed
  // the results back in via data/golden/adjudicated.json.
  //
  // Always rewritten, including when empty. Skipping the write on zero left a
  // previous run's flags on disk, so the adjudication queue kept showing work
  // that a later, cleaner run had already eliminated.
  const last = scored[completed[completed.length - 1]];
  const file = path.join(OUT, 'unverified-flags.json');
  await writeFile(file, JSON.stringify({
    note: 'Flags with no golden label. Rule on each and copy into '
      + 'data/golden/adjudicated.json as {"<id>:<DEFECT>": "true_positive"|"false_positive"}.',
    reviewer: reviewers[reviewers.length - 1],
    generatedAt: new Date().toISOString(),
    // Stamped so the adjudication screen can refuse to show flags collected
    // against a different feed. Rulings are keyed by product id, and ids
    // survive a rebuild even when the text behind them does not - so without
    // this check you can label a quote the product no longer contains.
    feedSeed,
    flags: last.unverified,
  }, null, 2));

  if (last.unverified.length > 0) {
    console.log(`\n  ${last.unverified.length} unverified flags -> data/eval/unverified-flags.json`);
  }

  console.log(`\nresults written to data/eval/\n`);
}

main().catch((err) => {
  console.error('\neval failed:', err.message);
  process.exit(1);
});
