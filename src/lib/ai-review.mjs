/**
 * The semantic review layer.
 *
 * Runs only on defect classes the deterministic engine cannot see, and only
 * accepts a finding whose evidence quote actually appears in the listing.
 * That grounding check is the cheapest hallucination defence available: a
 * model that invents a violation almost always invents the quote with it.
 *
 * Three reviewers share one interface so the eval harness can score them
 * side by side:
 *   - 'v1' / 'v2'      model-backed, differing only in prompt text
 *   - 'keyword'        no model at all; a blocklist baseline that exists to
 *                      show what the model is actually buying us
 */
import { PROMPTS, REVIEWABLE } from './prompts.mjs';
import {
  complete, resolveProvider, defaultModel, defaultConcurrency, checkProvider,
} from './providers.mjs';

const PROVIDER = resolveProvider();
const MODEL = defaultModel(PROVIDER);
const VALID_DEFECTS = new Set(Object.keys(REVIEWABLE));

// ---------------------------------------------------------------------------
// Evidence grounding
// ---------------------------------------------------------------------------

const normalize = (s) => String(s ?? '').toLowerCase().replace(/\s+/g, ' ').trim();

/** Everything the model was shown, as one searchable blob. */
export function searchableText(product) {
  return normalize([
    product.title,
    product.description,
    ...(product.bulletPoints ?? []),
    product.category,
    product.brand,
    ...Object.entries(product.attributes ?? {}).map(([k, v]) => `${k} ${v}`),
  ].join(' \n '));
}

/**
 * Is this evidence quote really in the listing?
 *
 * Exact substring is the happy path. ATTRIBUTE_CONTRADICTION legitimately
 * quotes two separate places at once ("copy says black, colour says Navy"),
 * so we fall back to token overlap - but a low-overlap quote is treated as
 * fabricated and the finding is dropped.
 */
export function checkGrounding(evidence, product) {
  const hay = searchableText(product);
  const needle = normalize(evidence);
  if (!needle) return { grounded: false, method: 'empty' };
  if (hay.includes(needle)) return { grounded: true, method: 'exact' };

  const tokens = needle.split(' ').filter((t) => t.length >= 4);
  if (tokens.length === 0) return { grounded: false, method: 'too-short' };

  const hits = tokens.filter((t) => hay.includes(t)).length;
  const overlap = hits / tokens.length;
  return {
    grounded: overlap >= 0.6,
    method: 'overlap',
    overlap: Number(overlap.toFixed(2)),
  };
}

// ---------------------------------------------------------------------------
// Response parsing
// ---------------------------------------------------------------------------

/** Models sometimes wrap JSON in prose or a fence. Dig it out. */
export function parseFindings(text) {
  if (!text) return [];
  let raw = String(text).trim();

  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(raw);
  if (fenced) raw = fenced[1].trim();

  if (!raw.startsWith('{')) {
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start === -1 || end <= start) return [];
    raw = raw.slice(start, end + 1);
  }

  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed?.findings) ? parsed.findings : [];
  } catch {
    return [];
  }
}

/**
 * Drop anything the reviewer was not entitled to say: unknown defect codes,
 * out-of-scope classes, low confidence, duplicates, ungrounded evidence.
 * Rejections are returned too - "how often did it make things up" is a
 * number worth reporting.
 */
export function sanitize(findings, product, { minConfidence = 0.5 } = {}) {
  const accepted = [];
  const rejected = [];
  const seen = new Set();

  for (const f of findings) {
    const defect = String(f?.defect ?? '').trim().toUpperCase();
    const evidence = String(f?.evidence ?? '').trim();
    const confidence = Number(f?.confidence);

    const reject = (reason) => rejected.push({ ...f, defect, reason });

    if (!VALID_DEFECTS.has(defect)) { reject('out-of-scope defect code'); continue; }
    if (seen.has(defect)) { reject('duplicate defect for product'); continue; }
    if (!Number.isFinite(confidence) || confidence < minConfidence) {
      reject(`confidence ${f?.confidence} below ${minConfidence}`); continue;
    }

    const grounding = checkGrounding(evidence, product);
    if (!grounding.grounded) { reject(`evidence not found in listing (${grounding.method})`); continue; }

    seen.add(defect);
    accepted.push({
      defect,
      evidence,
      // The attribute side of a contradiction. Deliberately NOT grounding
      // checked: it is a value we already hold, not text quoted from the copy.
      ...(f?.contradicts ? { contradicts: String(f.contradicts).trim() } : {}),
      confidence,
      reasoning: String(f?.reasoning ?? '').trim(),
      layer: 'ai',
      grounding: grounding.method,
    });
  }

  return { accepted, rejected };
}

// ---------------------------------------------------------------------------
// Reviewers
// ---------------------------------------------------------------------------

/**
 * The no-model baseline: a blocklist for health claims plus a couple of
 * simple heuristics. It exists to be beaten. Its failure mode is the point -
 * it catches "cures anxiety" and walks straight past "supports the body's
 * natural ability to fight abnormal cell growth".
 *
 * READ ITS SCORES WITH CARE. Two of them are not what they look like:
 *
 *  - KEYWORD_STUFFING scores ~100% because STUFFING_SIGNALS below was written
 *    against the very vocabulary the injector uses. That is a tautology, not
 *    a capability. Against stuffing phrased any other way it scores zero.
 *  - Health-claim precision swings with the seed. The blocklist matches whole
 *    words, so "a delightful treat" on an ice cream trips the "treat" rule.
 *
 * The numbers that genuinely mean something are the recall figures: ~40% on
 * health claims, and 0% on the three classes a blocklist cannot represent
 * at all.
 */
const CLAIM_KEYWORDS = [
  'cure', 'cures', 'treat', 'treats', 'prevents', 'prevent',
  'fda approved', 'clinically proven', 'reverses', 'heals',
];

// Deliberately matches only keyword-salad shapes. Price and shipping language
// is promotional text, which the deterministic layer already owns.
const STUFFING_SIGNALS = [
  /\bgift idea for\b.*\b(men|women|kids)\b/i,
  /\b(men|women|kids|teens|adults|unisex)\b.*\b(men|women|kids|teens|adults|unisex)\b.*\b(men|women|kids|teens|adults|unisex)\b/i,
  /\b(compact|portable|lightweight|durable|multipurpose|everyday|universal)\b.*\b(compact|portable|lightweight|durable|multipurpose|everyday|universal)\b.*\b(compact|portable|lightweight|durable|multipurpose|everyday|universal)\b/i,
  /\b(trending|popular|top rated|must have|essential|favourite)\b.*\b(trending|popular|top rated|must have|essential|favourite)\b/i,
];

export function keywordReview(product) {
  const findings = [];
  const desc = `${product.description ?? ''} ${(product.bulletPoints ?? []).join(' ')}`;

  const claim = CLAIM_KEYWORDS.find((k) => new RegExp(`\\b${k}\\b`, 'i').test(desc));
  if (claim) {
    const sentence = desc.split(/(?<=[.!?])\s+/)
      .find((s) => new RegExp(`\\b${claim}\\b`, 'i').test(s)) ?? desc.slice(0, 120);
    findings.push({
      defect: 'PROHIBITED_HEALTH_CLAIM',
      evidence: sentence.trim(),
      confidence: 0.7,
      reasoning: `matched blocklist term "${claim}"`,
    });
  }

  if (STUFFING_SIGNALS.some((re) => re.test(product.title ?? ''))) {
    findings.push({
      defect: 'KEYWORD_STUFFING',
      evidence: product.title,
      confidence: 0.7,
      reasoning: 'title matched a stuffing pattern',
    });
  }

  return findings;
}

export function hasApiKey() {
  return Boolean(process.env.ANTHROPIC_API_KEY);
}

async function modelReview(product, promptId, { provider, model } = {}) {
  const prompt = PROMPTS[promptId];
  if (!prompt) throw new Error(`Unknown prompt version: ${promptId}`);

  const { system, user } = prompt.build(product);
  // temperature 0 everywhere - reproducibility matters more than variety
  // when the output is being scored.
  const { text, usage } = await complete({
    system, user, provider, model, maxTokens: 1024,
  });

  return { findings: parseFindings(text), usage };
}

/**
 * Review one product.
 * @param {'v1'|'v2'|'keyword'} reviewer
 */
export async function reviewProduct(product, reviewer = 'v2', options = {}) {
  if (reviewer === 'keyword') {
    const raw = keywordReview(product);
    const { accepted, rejected } = sanitize(raw, product);
    return { id: product.id, reviewer, findings: accepted, rejected, usage: null };
  }

  try {
    const { findings, usage } = await modelReview(product, reviewer, options);
    const { accepted, rejected } = sanitize(findings, product);
    return { id: product.id, reviewer, findings: accepted, rejected, usage };
  } catch (err) {
    return {
      id: product.id, reviewer, findings: [], rejected: [], usage: null,
      error: err.message,
    };
  }
}

/** Review many products with bounded concurrency. */
export async function reviewFeed(products, reviewer = 'v2', {
  concurrency = null,
  onProgress = null,
  provider = null,
  model = null,
} = {}) {
  const limit = concurrency ?? defaultConcurrency(provider ?? PROVIDER);
  const results = new Array(products.length);
  let cursor = 0;
  let done = 0;

  async function worker() {
    while (cursor < products.length) {
      const i = cursor++;
      results[i] = await reviewProduct(products[i], reviewer, { provider, model });
      done++;
      onProgress?.(done, products.length);
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(limit, products.length) }, worker),
  );
  return results;
}

export { MODEL, PROVIDER, checkProvider, defaultModel, defaultConcurrency };
