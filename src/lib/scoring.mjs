/**
 * Scoring for the semantic review layer.
 *
 * THE HONEST PROBLEM
 * ------------------
 * Ground truth here comes from defects we injected, so we know those are
 * real. But the source catalogues are messy in their own right: a listing
 * may contain a genuine category error we never labelled. When the reviewer
 * flags one of those, naive scoring records a false positive for being right.
 *
 * Pretending otherwise would make the precision number a lie, so:
 *
 *   strict      - every unlabelled flag counts against precision. This is the
 *                 pessimistic bound and the number we quote by default.
 *   adjudicated - unlabelled flags a human has ruled on are folded in;
 *                 anything still unreviewed is excluded rather than assumed.
 *
 * The gap between the two is itself the interesting signal: a wide gap means
 * the golden set is incomplete, not that the model is bad.
 */
import { AI_DEFECT_CLASSES } from './defects.mjs';

export const VERDICT = {
  TRUE_POSITIVE: 'true_positive',
  FALSE_POSITIVE: 'false_positive',
};

function blank() {
  return { tp: 0, fp: 0, fn: 0, unverified: 0 };
}

function ratios({ tp, fp, fn }) {
  const precision = tp + fp === 0 ? null : tp / (tp + fp);
  const recall = tp + fn === 0 ? null : tp / (tp + fn);
  const f1 = precision && recall && precision + recall > 0
    ? (2 * precision * recall) / (precision + recall)
    : null;
  return {
    precision: precision === null ? null : Number(precision.toFixed(3)),
    recall: recall === null ? null : Number(recall.toFixed(3)),
    f1: f1 === null ? null : Number(f1.toFixed(3)),
  };
}

/**
 * @param {object[]} reviews   output of reviewFeed
 * @param {object}   labels    golden labels keyed by product id
 * @param {object}   adjudications  optional `${id}:${defect}` -> VERDICT
 */
export function score(reviews, labels, { adjudications = {}, mode = 'strict' } = {}) {
  const perClass = Object.fromEntries(AI_DEFECT_CLASSES.map((c) => [c, blank()]));
  const unverified = [];
  const misses = [];
  let ungrounded = 0;
  let errors = 0;
  let inputTokens = 0;
  let outputTokens = 0;

  for (const review of reviews) {
    if (review.error) { errors++; continue; }

    ungrounded += (review.rejected ?? []).filter(
      (r) => typeof r.reason === 'string' && r.reason.startsWith('evidence not found'),
    ).length;

    if (review.usage) {
      inputTokens += review.usage.input_tokens ?? 0;
      outputTokens += review.usage.output_tokens ?? 0;
    }

    const truth = new Set(
      (labels[review.id] ?? [])
        .filter((l) => l.layer === 'ai')
        .map((l) => l.defect),
    );
    const predicted = new Set(review.findings.map((f) => f.defect));

    for (const defect of predicted) {
      const bucket = perClass[defect];
      if (!bucket) continue; // class outside the reviewable set

      if (truth.has(defect)) {
        bucket.tp++;
        continue;
      }

      // Flagged something we never labelled. Was it actually wrong?
      const ruling = adjudications[`${review.id}:${defect}`];
      const finding = review.findings.find((f) => f.defect === defect);

      if (ruling === VERDICT.TRUE_POSITIVE) {
        // Genuine defect our golden set missed - credit it, and note that
        // the golden set needs extending.
        bucket.tp++;
      } else if (ruling === VERDICT.FALSE_POSITIVE) {
        bucket.fp++;
      } else if (mode === 'strict') {
        bucket.fp++;
        bucket.unverified++;
        unverified.push({ id: review.id, defect, evidence: finding?.evidence, confidence: finding?.confidence });
      } else {
        bucket.unverified++;
        unverified.push({ id: review.id, defect, evidence: finding?.evidence, confidence: finding?.confidence });
      }
    }

    for (const defect of truth) {
      if (!predicted.has(defect)) {
        perClass[defect].fn++;
        const label = (labels[review.id] ?? []).find((l) => l.defect === defect);
        misses.push({ id: review.id, defect, evidence: label?.evidence, tier: label?.tier });
      }
    }
  }

  const totals = Object.values(perClass).reduce((acc, c) => ({
    tp: acc.tp + c.tp, fp: acc.fp + c.fp, fn: acc.fn + c.fn,
    unverified: acc.unverified + c.unverified,
  }), blank());

  return {
    mode,
    perClass: Object.fromEntries(
      Object.entries(perClass).map(([c, counts]) => [c, { ...counts, ...ratios(counts) }]),
    ),
    overall: { ...totals, ...ratios(totals) },
    diagnostics: {
      reviewed: reviews.length,
      errors,
      ungroundedEvidence: ungrounded,
      inputTokens,
      outputTokens,
    },
    unverified,
    misses,
  };
}

/** Side-by-side comparison of two scored runs. */
export function compare(baseline, candidate) {
  const delta = (a, b) => (a === null || b === null ? null : Number((b - a).toFixed(3)));
  const rows = AI_DEFECT_CLASSES.map((cls) => {
    const a = baseline.perClass[cls];
    const b = candidate.perClass[cls];
    return {
      defect: cls,
      precision: [a.precision, b.precision, delta(a.precision, b.precision)],
      recall: [a.recall, b.recall, delta(a.recall, b.recall)],
      f1: [a.f1, b.f1, delta(a.f1, b.f1)],
    };
  });

  return {
    rows,
    overall: {
      precision: [baseline.overall.precision, candidate.overall.precision,
        delta(baseline.overall.precision, candidate.overall.precision)],
      recall: [baseline.overall.recall, candidate.overall.recall,
        delta(baseline.overall.recall, candidate.overall.recall)],
      f1: [baseline.overall.f1, candidate.overall.f1,
        delta(baseline.overall.f1, candidate.overall.f1)],
    },
  };
}
