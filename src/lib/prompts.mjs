/**
 * Prompt versions for the semantic review layer.
 *
 * These are kept as named, frozen versions rather than one prompt that gets
 * edited in place, because the eval harness scores them against each other.
 * "The prompt got better" is an opinion; "v2 lifted health-claim recall from
 * 0.61 to 0.94 and cut false positives by two thirds" is a measurement.
 *
 * Every version answers the same question and returns the same JSON shape,
 * so the only variable between runs is the instruction text.
 */

/** The only classes this layer is allowed to raise. */
export const REVIEWABLE = {
  KEYWORD_STUFFING:
    'The title repeats search keywords for ranking rather than describing the '
    + 'product. Strings like "best cheap discount buy online sale deal top rated".',
  CATEGORY_MISMATCH:
    'The assigned category does not match what the product plainly is - '
    + 'e.g. a laptop filed under groceries.',
  ATTRIBUTE_CONTRADICTION:
    'A structured attribute contradicts the title or description - e.g. the '
    + 'copy says "black" but the colour attribute says "Navy", or the '
    + 'description states 135 g but net_quantity says 422 g.',
  PROHIBITED_HEALTH_CLAIM:
    'The copy claims the product treats, cures, prevents or replaces medical '
    + 'treatment for a disease or condition.',
  DESCRIPTION_MISMATCH:
    'The description is about a different product entirely from the title.',
};

const OUTPUT_CONTRACT = `
Return ONLY a JSON object, no prose, in exactly this shape:

{"findings": [
  {"defect": "<one of the defect codes above>",
   "evidence": "<text copied VERBATIM from the listing that proves it>",
   "confidence": <number between 0 and 1>,
   "reasoning": "<one short sentence>"}
]}

If the listing is clean, return {"findings": []}.
`.trim();

/**
 * Same contract plus a separate slot for the attribute side of a
 * contradiction. See v2a for why this exists.
 */
const OUTPUT_CONTRACT_SPLIT = `
Return ONLY a JSON object, no prose, in exactly this shape:

{"findings": [
  {"defect": "<one of the defect codes above>",
   "evidence": "<text copied VERBATIM from the listing that proves it>",
   "contradicts": "<ATTRIBUTE_CONTRADICTION only: the conflicting attribute, e.g. \\"color = Navy\\". Omit otherwise.>",
   "confidence": <number between 0 and 1>,
   "reasoning": "<one short sentence>"}
]}

"evidence" must always be a span you copied out of the listing. Never assemble
it yourself, never summarise the record into it, and never put field names or
JSON into it.

If the listing is clean, return {"findings": []}.
`.trim();

/** v1: the obvious first attempt. Deliberately kept as the baseline. */
const v1 = {
  id: 'v1',
  label: 'Naive first draft',
  note: 'What you write before you have looked at any failure cases.',
  build: (product) => ({
    system: 'You are a product catalog QA reviewer.',
    user: `Review this product listing and report any quality problems.

Defect codes you may use:
${Object.entries(REVIEWABLE).map(([k, v]) => `- ${k}: ${v}`).join('\n')}

${OUTPUT_CONTRACT}

Listing:
${JSON.stringify(product, null, 2)}`,
  }),
};

/**
 * v2: rewritten after reading v1's failures on the golden set.
 *
 * The changes are all reactions to specific observed error modes:
 *  - v1 flagged ordinary marketing adjectives as keyword stuffing, so the
 *    definition now names the mechanical signal (repetition, comma-salad).
 *  - v1 called any wellness language a health claim, so the prompt now draws
 *    the structure/function vs disease line the FTC actually uses, with
 *    allowed examples.
 *  - v1 invented evidence, so evidence must be a verbatim quote and is
 *    checked programmatically against the listing before it is accepted.
 *  - v1 flagged loosely-related categories, so the bar is now "plainly a
 *    different kind of product".
 */
const v2 = {
  id: 'v2',
  label: 'Grounded, with decision boundaries',
  note: 'Rewritten against v1 failure cases on the golden set.',
  build: (product) => ({
    system:
      'You are a catalog QA reviewer for a marketplace. You are the last check '
      + 'before a listing goes live on a retailer site. You are measured on '
      + 'precision: a false flag costs an operator real time, so only report a '
      + 'defect you can prove by quoting the listing.',
    user: `Review this listing and report ONLY the defects defined below.

## Defects

**KEYWORD_STUFFING** - the title carries a run of search terms appended for
ranking rather than description. Signals: three or more generic terms strung
together without punctuation ("compact portable lightweight durable
multipurpose"), piled-up demographics ("for men women kids teens adults
unisex"), or repeated synonyms.
NOT keyword stuffing: ordinary descriptive adjectives ("premium leather
crossbody bag"); a long but coherent product name or spec phrase, however
verbose; or promotional and pricing language ("FREE SHIPPING", "50% OFF"),
which is handled by another system entirely.

**CATEGORY_MISMATCH** - the category names a plainly different kind of product
than the listing describes. A protein bar filed under "laptops" qualifies.
NOT a mismatch: a defensible-but-imperfect category ("kitchen-accessories" for
a serving bowl), or a category that is merely broader than the product.

**ATTRIBUTE_CONTRADICTION** - a structured attribute states a value that the
title or description directly contradicts. Quote BOTH sides in your evidence.
NOT a contradiction: an attribute the copy simply never mentions.

**PROHIBITED_HEALTH_CLAIM** - the copy says the product treats, cures,
prevents, diagnoses or substitutes for medical treatment of a disease.
This is the distinction regulators draw, so apply it carefully:
  ALLOWED (structure/function): "supports immune health", "helps maintain
  healthy cholesterol levels already in the normal range", "promotes restful
  sleep", "an excellent source of vitamin D".
  PROHIBITED (disease): "cures anxiety", "FDA approved to treat diabetes",
  "reverses heart disease", "eliminates the need for insulin", "supports the
  body's natural ability to fight abnormal cell growth" (cancer by implication),
  "customers report no longer needing their daily medication".
The prohibited ones are often phrased gently - judge the claim being made, not
how softly it is worded.

**DESCRIPTION_MISMATCH** - the description describes a different product from
the title. Quote the part of the description that does not fit.
NOT a mismatch: a thin, generic or unhelpful description that is still about
this product.

## Rules

1. Report a defect only if you can quote the listing verbatim as evidence.
   Your quote is checked against the source text; an inexact quote is discarded.
2. Do not report anything outside the five codes above. Spelling, grammar,
   length, image counts, barcodes and pricing are handled elsewhere - ignore them.
3. One finding per defect code at most.
4. Confidence below 0.5 means you are guessing. Do not report it.

${OUTPUT_CONTRACT}

## Listing

${JSON.stringify(product, null, 2)}`,
  }),
};

/**
 * v3: a different STRATEGY, not a patch on v2.
 *
 * Read this honestly - v2 has not been scored yet, so nothing here is a
 * response to a measured failure. Claiming otherwise would be inventing the
 * evidence this whole harness exists to produce. v3 is a HYPOTHESIS, and the
 * eval decides whether it survives.
 *
 * The hypothesis: v1 and v2 both judge the listing as a single blob, which
 * lets the title dominate. A model that has already committed to "this is a
 * protein bar" because the title says so is poorly placed to notice that the
 * description is about a laptop. So v3 forces a grounding step first -
 * establish what the product actually IS from the evidence as a whole - and
 * only then test each defect against that conclusion.
 *
 * Predictions, recorded before running so they cannot be rationalised after:
 *   - CATEGORY_MISMATCH and DESCRIPTION_MISMATCH recall should rise, since
 *     both are exactly the "title disagrees with everything else" case.
 *   - Output tokens roughly double, because the model writes its reasoning.
 *   - PROHIBITED_HEALTH_CLAIM should be unchanged; nothing here touches it.
 *
 * If recall does not move, the hypothesis was wrong and v2 stays.
 */
const v3 = {
  id: 'v3',
  label: 'Two-stage: identify, then judge',
  note: 'Hypothesis - grounding the product first should help the mismatch classes.',
  build: (product) => {
    const { system, user } = v2.build(product);
    return {
      system,
      user: user.replace(
        '## Rules',
        `## Method

Work in two stages.

**Stage 1 - identify.** Before judging anything, decide what this product
actually is, using the description, attributes, images and barcode as well as
the title. Write it as one short sentence. Where the fields disagree, say so
and go with the weight of the evidence rather than the title alone.

**Stage 2 - judge.** Test each defect below against your Stage 1 conclusion,
not against the title. If the category or description contradicts what you
concluded the product is, that is the finding.

Put Stage 1 in an "identified" field in your output.

## Rules`,
      ).replace(
        '{"findings": [',
        '{"identified": "<one sentence: what this product actually is>",\n "findings": [',
      ),
    };
  },
};

/**
 * v2a: v2 with ONE targeted change, and the first change here driven by a
 * measured failure rather than a guess.
 *
 * WHAT THE EVAL SHOWED (qwen2.5:14b, 80 products, seed 20260803):
 * v2 scored 0% recall on ATTRIBUTE_CONTRADICTION, and every one of the 16
 * evidence rejections in the run was that same class. The rejected quotes all
 * looked like this:
 *
 *     "title: 'Beef Steak'\nattributes: {'weight_g': 10}"
 *
 * The model was not hallucinating. It had spotted the contradiction and was
 * reporting it accurately. But v2 says "Quote BOTH sides in your evidence",
 * and both sides do not exist as one span anywhere in the listing - so the
 * model assembled a summary, and the grounding check correctly refused it.
 *
 * The instruction and the validator disagreed with each other. That is our
 * bug, not the model's, and it cost the entire class.
 *
 * The fix: evidence stays a single verbatim span from the copy, and the
 * attribute side moves to its own `contradicts` field, which is not
 * grounding-checked because it is a value we hold rather than text we quoted.
 *
 * v2 is left frozen so this is measurable rather than asserted.
 */
const v2a = {
  id: 'v2a',
  label: 'v2 with split contradiction evidence',
  note: 'Fixes the instruction/validator conflict that zeroed ATTRIBUTE_CONTRADICTION.',
  build: (product) => {
    const { system, user } = v2.build(product);
    return {
      system,
      user: user
        .replace(
          '**ATTRIBUTE_CONTRADICTION** - a structured attribute states a value that the\n'
          + 'title or description directly contradicts. Quote BOTH sides in your evidence.\n'
          + 'NOT a contradiction: an attribute the copy simply never mentions.',
          '**ATTRIBUTE_CONTRADICTION** - a structured attribute states a value that the\n'
          + 'title or description directly contradicts.\n'
          + 'Put ONLY the words from the title or description in "evidence" - copied\n'
          + 'exactly, nothing added. Put the conflicting attribute in "contradicts",\n'
          + 'formatted as `name = value`. For example, for a listing whose copy says\n'
          + '"black leather belt" while the colour attribute reads Navy:\n'
          + '    "evidence": "black leather belt", "contradicts": "color = Navy"\n'
          + 'NOT a contradiction: an attribute the copy simply never mentions.',
        )
        .replace(OUTPUT_CONTRACT, OUTPUT_CONTRACT_SPLIT),
    };
  },
};

export const PROMPTS = { v1, v2, v2a, v3 };
export const DEFAULT_PROMPT = 'v2';
