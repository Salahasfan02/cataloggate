/**
 * Proposed corrections.
 *
 * Nothing here writes to the feed on its own. Each fixer returns a PROPOSAL -
 * old value, new value, confidence, and why - and an operator accepts it.
 * That distinction is the whole safety model: bulk-applying a rewrite you
 * cannot see is how a catalog tool quietly corrupts 300 listings.
 *
 * Only defects marked resolution: 'auto' get a proposal. If the information
 * needed to fix something is not in the record, no amount of cleverness
 * conjures it - that routes to the brand instead.
 */
import { DEFECT_CLASSES, RESOLUTION } from './defects.mjs';
import { RETAILERS } from './rules.mjs';

const PROMO_STRIP = [
  /\s*-?\s*FREE SHIPPING!*/gi,
  /\s*\*+\s*BEST ?SELLER\s*\*+/gi,
  /\s*\(?\s*ON SALE[^)]*\)?/gi,
  /\s*\|\s*BUY NOW[^|]*/gi,
  /\s*!+\s*LOWEST PRICE ONLINE\s*!+/gi,
  /\s*\d{1,3}% ?OFF\b/gi,
  /!{2,}/g,
  /\*{2,}/g,
];

const STUFFING_STRIP = [
  /\s*\bgift idea for men women kids teens adults unisex all ages\b/gi,
  /\s*\bcompact portable lightweight durable multipurpose everyday universal\b/gi,
  /\s*\btrending popular top rated must have essential favourite choice\b/gi,
];

const tidy = (s) => String(s ?? '').replace(/\s{2,}/g, ' ').replace(/\s+([.,])/g, '$1').trim();

/** Cut to a length limit without slicing a word in half. */
function truncateWords(text, limit) {
  const s = String(text ?? '').trim();
  if (s.length <= limit) return s;
  const cut = s.slice(0, limit);
  const lastSpace = cut.lastIndexOf(' ');
  return (lastSpace > limit * 0.6 ? cut.slice(0, lastSpace) : cut).replace(/[\s,;:-]+$/, '');
}

function titleCase(text) {
  const SMALL = new Set(['a', 'an', 'and', 'the', 'of', 'for', 'with', 'in', 'on', 'to', 'de']);
  return String(text ?? '').toLowerCase().split(/\s+/).map((word, i) => {
    if (i > 0 && SMALL.has(word)) return word;
    // Leave things like "500g" and "XL" alone rather than mangling them.
    if (/^\d/.test(word)) return word;
    return word.charAt(0).toUpperCase() + word.slice(1);
  }).join(' ');
}

/**
 * Stripping junk out of a title can drop it under the retailer's minimum, so
 * a "fix" would trade one finding for another. Caught by the impact metric:
 * TITLE_TOO_SHORT rose 84 -> 87 at Amazon after auto-fixing.
 *
 * So we rebuild instead of just deleting - brand first, then whatever
 * concrete attributes we hold, which is what an operator does by hand.
 */
function ensureMinLength(title, product, profile) {
  let out = tidy(title);
  const min = profile.title.minLength;
  if (out.length >= min) return out;

  if (product.brand && !out.toLowerCase().includes(product.brand.toLowerCase())) {
    out = tidy(`${product.brand} ${out}`);
  }

  const extras = [
    product.attributes?.color,
    product.attributes?.material,
    product.attributes?.net_quantity,
    product.category?.replace(/-/g, ' '),
  ];

  for (const extra of extras) {
    if (out.length >= min) break;
    if (!extra) continue;
    if (out.toLowerCase().includes(String(extra).toLowerCase())) continue;
    out = tidy(`${out} ${extra}`);
  }

  return out;
}

function proposal(defect, field, from, to, confidence, rationale) {
  const value = typeof to === 'string' ? tidy(to) : to;
  // A no-op is not a fix.
  if (JSON.stringify(value) === JSON.stringify(from)) return null;
  if (typeof value === 'string' && value.length === 0) return null;
  return {
    defect, field, from, to: value, confidence, rationale,
    resolution: DEFECT_CLASSES[defect]?.resolution ?? RESOLUTION.OPERATOR,
  };
}

// ---------------------------------------------------------------------------
// Fixers, keyed by defect. Each gets (product, finding, profile).
// ---------------------------------------------------------------------------

const FIXERS = {
  TITLE_PROMO_TEXT(p, finding, profile) {
    let next = p.title;
    for (const re of PROMO_STRIP) next = next.replace(re, '');
    next = ensureMinLength(next, p, profile);
    return proposal('TITLE_PROMO_TEXT', 'title', p.title, next, 0.95,
      'Removed promotional phrasing; the descriptive part of the title is unchanged.');
  },

  KEYWORD_STUFFING(p, finding, profile) {
    let next = p.title;
    for (const re of STUFFING_STRIP) next = next.replace(re, '');
    next = ensureMinLength(next, p, profile);
    return proposal('KEYWORD_STUFFING', 'title', p.title, next, 0.9,
      'Stripped the appended search-term run.');
  },

  TITLE_ALL_CAPS(p, finding, profile) {
    return proposal('TITLE_ALL_CAPS', 'title', p.title,
      ensureMinLength(titleCase(p.title), p, profile), 0.9,
      'Recased to title case, preserving numbers and sizes.');
  },

  TITLE_TOO_LONG(p, finding, profile) {
    return proposal('TITLE_TOO_LONG', 'title', p.title,
      truncateWords(p.title, profile.title.maxLength), 0.75,
      `Trimmed to ${profile.title.maxLength} chars on a word boundary. `
      + 'Review: trailing detail is lost.');
  },

  BRAND_NOT_IN_TITLE(p) {
    if (!p.brand) return null;
    return proposal('BRAND_NOT_IN_TITLE', 'title', p.title, `${p.brand} ${p.title}`, 0.9,
      'Prefixed the brand, as this retailer requires.');
  },

  IMAGE_INSECURE_URL(p) {
    const next = p.images.map((u) => u.replace(/^http:\/\//, 'https://'));
    return proposal('IMAGE_INSECURE_URL', 'images', p.images, next, 0.95,
      'Upgraded image URLs to https.');
  },

  /**
   * Rewrite attribute values onto the retailer's own wording. Every value is
   * handled in one proposal because they all live on the same field, and the
   * fixer only gets one shot at a field per pass.
   */
  ATTRIBUTE_VALUE_NORMALISABLE(p, finding) {
    const values = finding?.values ?? [];
    if (values.length === 0) return null;

    const next = { ...p.attributes };
    for (const v of values) {
      if (v.canonical) next[v.attribute] = v.canonical;
    }

    return proposal('ATTRIBUTE_VALUE_NORMALISABLE', 'attributes', p.attributes, next, 0.9,
      `Mapped ${values.length} value(s) onto the retailer's vocabulary: `
      + values.map((v) => `${v.value} → ${v.canonical}`).join(', ') + '.');
  },

  /**
   * The redirect target is already known from the fetch, so this is a
   * straight rewrite - no guessing, and it saves the retailer a hop on every
   * image request.
   */
  IMAGE_REDIRECTED(p, finding) {
    const map = new Map((finding?.redirects ?? []).map((r) => [r.from, r.to]));
    if (map.size === 0) return null;
    const next = p.images.map((u) => map.get(u) ?? u);
    return proposal('IMAGE_REDIRECTED', 'images', p.images, next, 0.9,
      `Rewrote ${map.size} URL(s) to the address they already resolve to.`);
  },

  IMAGE_COUNT_HIGH(p, finding, profile) {
    return proposal('IMAGE_COUNT_HIGH', 'images', p.images,
      p.images.slice(0, profile.images.max), 0.85,
      `Kept the first ${profile.images.max} images.`);
  },

  BULLETS_TOO_MANY(p, finding, profile) {
    return proposal('BULLETS_TOO_MANY', 'bulletPoints', p.bulletPoints,
      p.bulletPoints.slice(0, profile.bulletPoints.max), 0.85,
      `Kept the first ${profile.bulletPoints.max} bullets.`);
  },

  BULLET_TOO_LONG(p, finding, profile) {
    const limit = profile.bulletPoints.maxLength;
    return proposal('BULLET_TOO_LONG', 'bulletPoints', p.bulletPoints,
      p.bulletPoints.map((b) => (b.length > limit ? truncateWords(b, limit) : b)), 0.8,
      `Trimmed over-long bullets to ${limit} chars.`);
  },

  /**
   * Builds missing bullets out of attributes we already hold. Deliberately
   * conservative: if there is nothing factual to say, it proposes nothing
   * rather than padding the listing with filler.
   */
  BULLETS_TOO_FEW(p, finding, profile) {
    const existing = new Set(p.bulletPoints.map((b) => b.toLowerCase()));
    const candidates = Object.entries(p.attributes ?? {}).map(([k, v]) => {
      const name = k.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
      return `${name}: ${v}`;
    });
    if (p.brand) candidates.push(`Supplied by ${p.brand}`);

    const additions = candidates.filter((c) => !existing.has(c.toLowerCase()));
    const next = [...p.bulletPoints, ...additions].slice(0, profile.bulletPoints.max);
    if (next.length < profile.bulletPoints.min) return null; // cannot reach the floor honestly

    return proposal('BULLETS_TOO_FEW', 'bulletPoints', p.bulletPoints, next, 0.7,
      'Generated bullets from existing structured attributes. Review wording.');
  },

  DESCRIPTION_TOO_LONG(p, finding, profile) {
    return proposal('DESCRIPTION_TOO_LONG', 'description', p.description,
      truncateWords(p.description, profile.description.maxLength), 0.75,
      `Trimmed to ${profile.description.maxLength} chars.`);
  },

  /**
   * Marketplaces accept "Generic" for genuinely unbranded goods, but stamping
   * it onto a product that DOES have a brand is its own data defect. Low
   * confidence on purpose - this one should be looked at, not bulk-accepted.
   */
  BRAND_MISSING(p) {
    return proposal('BRAND_MISSING', 'brand', p.brand, 'Generic', 0.4,
      'Marketplaces accept "Generic" for unbranded goods. Confirm the product '
      + 'is genuinely unbranded before accepting.');
  },
};

/** Proposals for one product's findings against one retailer. */
export function proposeFixes(product, findings, retailerId) {
  const profile = RETAILERS[retailerId];
  const out = [];
  const claimedFields = new Set();

  // Apply the highest-confidence fixer per field; two rewrites of the same
  // field would silently overwrite each other.
  const ordered = [...findings].sort((a, b) => {
    const ca = DEFECT_CLASSES[a.defect]?.resolution === RESOLUTION.AUTO ? 0 : 1;
    const cb = DEFECT_CLASSES[b.defect]?.resolution === RESOLUTION.AUTO ? 0 : 1;
    return ca - cb;
  });

  for (const finding of ordered) {
    const fixer = FIXERS[finding.defect];
    if (!fixer) continue;
    const p = fixer(product, finding, profile);
    if (!p) continue;
    if (claimedFields.has(p.field)) continue;
    claimedFields.add(p.field);
    out.push(p);
  }

  return out;
}

/** Apply accepted proposals, returning a new product. */
export function applyFixes(product, proposals) {
  const next = structuredClone(product);
  for (const p of proposals) {
    next[p.field] = typeof p.to === 'object' ? structuredClone(p.to) : p.to;
  }
  return next;
}

/**
 * How much manual work the auto-fixer actually removes.
 *
 * Measured by re-running the deterministic gate over the corrected feed, not
 * by counting proposals - a proposal that does not clear its finding has not
 * saved anyone anything.
 */
export function measureImpact(products, retailerId, runFeed, {
  maxPasses = 3,
  aiFindings = null,
  imageChecks = {},
  categoryMap = null,
} = {}) {
  const before = runFeed(products, retailerId, { imageChecks, categoryMap });
  const beforeFindings = before.reduce((n, r) => n + r.findings.length, 0);

  let fixed = products;

  /**
   * Semantic fixes run once, up front, before the deterministic loop.
   *
   * They cannot participate in that loop: the review layer's findings come
   * from a saved model run, so re-running the rule engine says nothing about
   * whether a keyword-stuffed title is still stuffed. Applying them first
   * also lets the deterministic passes clean up afterwards - stripping a
   * stuffing run can leave the title under the minimum length, which the
   * loop then repairs.
   *
   * Without this, KEYWORD_STUFFING had an auto-fixer that could never fire,
   * because nothing ever handed it an ai-layer finding.
   */
  let semanticFixes = 0;
  if (aiFindings) {
    fixed = fixed.map((product) => {
      const auto = proposeFixes(product, aiFindings[product.id] ?? [], retailerId)
        .filter((p) => p.resolution === RESOLUTION.AUTO);
      if (auto.length === 0) return product;
      semanticFixes += auto.length;
      return applyFixes(product, auto);
    });
  }

  // Iterate to convergence. proposeFixes only touches each field once per
  // pass, so a title that is both ALL CAPS and over length needs two passes
  // to come out clean. Stops as soon as a pass changes nothing.
  let passes = 0;
  for (let pass = 0; pass < maxPasses; pass++) {
    const current = runFeed(fixed, retailerId, { imageChecks, categoryMap });
    let changed = false;

    const next = fixed.map((product, i) => {
      const auto = proposeFixes(product, current[i].findings, retailerId)
        .filter((p) => p.resolution === RESOLUTION.AUTO);
      if (auto.length === 0) return product;
      changed = true;
      return applyFixes(product, auto);
    });

    fixed = next;
    passes = pass + 1;
    if (!changed) break;
  }

  const after = runFeed(fixed, retailerId, { imageChecks, categoryMap });
  const afterFindings = after.reduce((n, r) => n + r.findings.length, 0);

  const count = (rows, v) => rows.filter((r) => r.verdict === v).length;

  /** Findings grouped by who could clear them. */
  const byResolution = (rows) => {
    const acc = { auto: 0, operator: 0, brand: 0 };
    for (const row of rows) {
      for (const f of row.findings) {
        const r = DEFECT_CLASSES[f.defect]?.resolution ?? RESOLUTION.OPERATOR;
        acc[r]++;
      }
    }
    return acc;
  };

  // Auto-fixes cascade: prefixing a brand clears BRAND_NOT_IN_TITLE and can
  // also push a short title over the minimum, clearing an operator-class
  // finding for free. So total findings resolved legitimately exceeds the
  // count of auto-class findings we started with - worth reporting as its
  // own number rather than as a >100% completion rate.
  const resolutionBefore = byResolution(before);
  const resolutionAfter = byResolution(after);

  return {
    retailer: retailerId,
    passes,
    // Counted separately: these clear semantic defects, which the rule-based
    // before/after totals below cannot see.
    semanticFixes,
    findings: { before: beforeFindings, after: afterFindings },
    byResolution: { before: resolutionBefore, after: resolutionAfter },
    autoCleared: resolutionBefore.auto - resolutionAfter.auto,
    cascadeCleared: (beforeFindings - afterFindings)
      - (resolutionBefore.auto - resolutionAfter.auto),
    resolved: beforeFindings - afterFindings,
    reductionPct: beforeFindings === 0 ? 0
      : Number((((beforeFindings - afterFindings) / beforeFindings) * 100).toFixed(1)),
    verdicts: {
      before: { pass: count(before, 'pass'), fix: count(before, 'fix'), block: count(before, 'block') },
      after: { pass: count(after, 'pass'), fix: count(after, 'fix'), block: count(after, 'block') },
    },
    fixedProducts: fixed,
  };
}
