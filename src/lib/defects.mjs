/**
 * The defect catalogue and the labelled defect injector.
 *
 * WHY THIS EXISTS
 * ---------------
 * You cannot measure a QA system without ground truth, and ground truth only
 * exists if you know exactly what is wrong with each record. So we take clean
 * real products and break them on purpose, keeping a label for every break.
 * That labelled feed is what the eval harness scores against.
 *
 * Two layers of defect, deliberately:
 *
 *   layer: 'rule' - deterministic. A regex or a comparison finds it every
 *                   time. Cheap, exact, no model required.
 *
 *   layer: 'ai'   - semantic. The record is structurally perfect; it is the
 *                   *meaning* that is wrong. No amount of validation logic
 *                   catches a description that contradicts its own title.
 *
 * The split is the whole argument of this project: use rules where rules
 * work, and spend model tokens only where they don't.
 */
import { corruptGtin } from './gtin.mjs';

export const SEVERITY = { BLOCK: 'block', FIX: 'fix' };

export const DEFECT_CLASSES = {
  // ---- structural: the deterministic engine owns these -------------------
  TITLE_TOO_LONG: {
    layer: 'rule', severity: SEVERITY.FIX,
    label: 'Title exceeds retailer limit',
  },
  TITLE_ALL_CAPS: {
    layer: 'rule', severity: SEVERITY.FIX,
    label: 'Title is all caps',
  },
  TITLE_PROMO_TEXT: {
    layer: 'rule', severity: SEVERITY.FIX,
    label: 'Promotional text in title',
  },
  GTIN_MISSING: {
    layer: 'rule', severity: SEVERITY.BLOCK,
    label: 'No barcode supplied',
  },
  GTIN_INVALID_CHECKSUM: {
    layer: 'rule', severity: SEVERITY.BLOCK,
    label: 'Barcode fails check-digit validation',
  },
  IMAGE_INSECURE_URL: {
    layer: 'rule', severity: SEVERITY.FIX,
    label: 'Image served over http',
  },
  IMAGE_COUNT_LOW: {
    layer: 'rule', severity: SEVERITY.FIX,
    label: 'Too few images',
  },
  PRICE_INVALID: {
    layer: 'rule', severity: SEVERITY.BLOCK,
    label: 'Price missing or zero',
  },
  PRICE_ABOVE_MSRP: {
    layer: 'rule', severity: SEVERITY.BLOCK,
    label: 'Selling price exceeds MSRP',
  },
  DESCRIPTION_TOO_SHORT: {
    layer: 'rule', severity: SEVERITY.FIX,
    label: 'Description below minimum length',
  },
  BULLETS_TOO_FEW: {
    layer: 'rule', severity: SEVERITY.FIX,
    label: 'Not enough bullet points',
  },
  MISSING_REQUIRED_ATTRIBUTE: {
    layer: 'rule', severity: SEVERITY.BLOCK,
    label: 'Required attribute missing',
  },
  DUPLICATE_SKU: {
    layer: 'rule', severity: SEVERITY.BLOCK,
    label: 'SKU already used by another product',
  },
  PLACEHOLDER_TEXT: {
    layer: 'rule', severity: SEVERITY.BLOCK,
    label: 'Unfinished placeholder copy',
  },

  // ---- structural, never injected ---------------------------------------
  // These occur naturally in the source feeds or arise purely from a
  // retailer's profile, so there is nothing to inject - the engine either
  // sees them in the data as supplied, or the rule is misconfigured.
  // Not a block: marketplaces accept a "Generic" brand for genuinely
  // unbranded goods, so this is a correctable gap rather than a hard stop.
  // The auto-fixer proposes it at low confidence - a human still decides,
  // because silently stamping a real brand as Generic is its own defect.
  BRAND_MISSING: {
    layer: 'rule', severity: SEVERITY.FIX,
    label: 'No brand supplied', injectable: false,
  },
  BRAND_NOT_IN_TITLE: {
    layer: 'rule', severity: SEVERITY.FIX,
    label: 'Brand missing from start of title', injectable: false,
  },
  TITLE_TOO_SHORT: {
    layer: 'rule', severity: SEVERITY.FIX,
    label: 'Title below minimum length', injectable: false,
  },
  DESCRIPTION_TOO_LONG: {
    layer: 'rule', severity: SEVERITY.FIX,
    label: 'Description exceeds retailer limit', injectable: false,
  },
  BULLETS_TOO_MANY: {
    layer: 'rule', severity: SEVERITY.FIX,
    label: 'Too many bullet points', injectable: false,
  },
  BULLET_TOO_LONG: {
    layer: 'rule', severity: SEVERITY.FIX,
    label: 'Bullet point exceeds character limit', injectable: false,
  },
  IMAGE_COUNT_HIGH: {
    layer: 'rule', severity: SEVERITY.FIX,
    label: 'More images than the retailer accepts', injectable: false,
  },
  IMAGE_MISSING: {
    layer: 'rule', severity: SEVERITY.BLOCK,
    label: 'No images supplied', injectable: false,
  },
  // These three need the image actually fetched (see images.mjs); they are
  // invisible to a rule that only inspects the URL string.
  IMAGE_UNREACHABLE: {
    layer: 'rule', severity: SEVERITY.BLOCK,
    label: 'Image URL does not load', injectable: false,
  },
  IMAGE_TOO_SMALL: {
    layer: 'rule', severity: SEVERITY.BLOCK,
    label: 'Image below the retailer minimum size', injectable: false,
  },
  IMAGE_REDIRECTED: {
    layer: 'rule', severity: SEVERITY.FIX,
    label: 'Image URL redirects', injectable: false,
  },
  GTIN_TYPE_NOT_ACCEPTED: {
    layer: 'rule', severity: SEVERITY.BLOCK,
    label: 'Barcode format not accepted by this retailer', injectable: false,
  },
  PRICE_OUT_OF_RANGE: {
    layer: 'rule', severity: SEVERITY.BLOCK,
    label: 'Price outside retailer band', injectable: false,
  },
  RESTRICTED_CATEGORY: {
    layer: 'rule', severity: SEVERITY.BLOCK,
    label: 'Category not accepted by this retailer', injectable: false,
  },
  // Retailers accept a published list of values for some attributes. A value
  // outside it is rejected, or worse, silently dropped so the listing goes
  // live missing a filter facet.
  ATTRIBUTE_VALUE_NORMALISABLE: {
    layer: 'rule', severity: SEVERITY.FIX,
    label: 'Attribute value needs the retailer\'s wording', injectable: false,
  },
  ATTRIBUTE_VALUE_UNKNOWN: {
    layer: 'rule', severity: SEVERITY.FIX,
    label: 'Attribute value is not in the retailer\'s vocabulary', injectable: false,
  },
  // The brand's category has no equivalent recorded in this retailer's
  // taxonomy yet. Blocks publication because a product with no category has
  // nowhere to appear.
  CATEGORY_UNMAPPED: {
    layer: 'rule', severity: SEVERITY.BLOCK,
    label: 'Category not mapped to this retailer\'s taxonomy', injectable: false,
  },

  // ---- semantic: only the review layer can see these ---------------------
  KEYWORD_STUFFING: {
    layer: 'ai', severity: SEVERITY.FIX,
    label: 'Title stuffed with search keywords',
  },
  CATEGORY_MISMATCH: {
    layer: 'ai', severity: SEVERITY.BLOCK,
    label: 'Product filed under the wrong category',
  },
  ATTRIBUTE_CONTRADICTION: {
    layer: 'ai', severity: SEVERITY.FIX,
    label: 'Attribute contradicts the title or description',
  },
  PROHIBITED_HEALTH_CLAIM: {
    layer: 'ai', severity: SEVERITY.BLOCK,
    label: 'Unapproved health or medical claim',
  },
  DESCRIPTION_MISMATCH: {
    layer: 'ai', severity: SEVERITY.BLOCK,
    label: 'Description describes a different product',
  },
};

/**
 * WHO can actually clear each defect. This is the difference between a QA
 * tool and an operations tool: knowing a listing is broken is worthless if
 * you can't route it to whoever is able to unblock it.
 *
 *   auto     - deterministic rewrite, safe to apply in bulk
 *   operator - needs a judgement call, but the data is all here
 *   brand    - the information does not exist in the feed; only the brand
 *              can supply it, so this becomes an outreach item
 *
 * Grounded in the data: 160 of our supplements ship exactly one image
 * because that is all Open Food Facts holds. No amount of automation
 * invents a second photograph.
 */
export const RESOLUTION = { AUTO: 'auto', OPERATOR: 'operator', BRAND: 'brand' };

const RESOLUTION_BY_DEFECT = {
  // Mechanical rewrites - the correct value is derivable from what we hold.
  TITLE_TOO_LONG: RESOLUTION.AUTO,
  TITLE_ALL_CAPS: RESOLUTION.AUTO,
  TITLE_PROMO_TEXT: RESOLUTION.AUTO,
  KEYWORD_STUFFING: RESOLUTION.AUTO,
  BRAND_NOT_IN_TITLE: RESOLUTION.AUTO,
  IMAGE_INSECURE_URL: RESOLUTION.AUTO,
  IMAGE_COUNT_HIGH: RESOLUTION.AUTO,
  // The resolved destination is already known, so the URL can just be rewritten.
  IMAGE_REDIRECTED: RESOLUTION.AUTO,
  BULLETS_TOO_MANY: RESOLUTION.AUTO,
  BULLETS_TOO_FEW: RESOLUTION.AUTO,
  BULLET_TOO_LONG: RESOLUTION.AUTO,
  DESCRIPTION_TOO_LONG: RESOLUTION.AUTO,
  // The canonical term is known, so this is a lookup, not a judgement.
  ATTRIBUTE_VALUE_NORMALISABLE: RESOLUTION.AUTO,

  // A human decides - the fix is knowable but carries commercial or
  // compliance consequence.
  BRAND_MISSING: RESOLUTION.OPERATOR,
  CATEGORY_MISMATCH: RESOLUTION.OPERATOR,
  ATTRIBUTE_CONTRADICTION: RESOLUTION.OPERATOR,
  PROHIBITED_HEALTH_CLAIM: RESOLUTION.OPERATOR,
  PRICE_ABOVE_MSRP: RESOLUTION.OPERATOR,
  PRICE_OUT_OF_RANGE: RESOLUTION.OPERATOR,
  DUPLICATE_SKU: RESOLUTION.OPERATOR,
  GTIN_TYPE_NOT_ACCEPTED: RESOLUTION.OPERATOR,
  RESTRICTED_CATEGORY: RESOLUTION.OPERATOR,
  TITLE_TOO_SHORT: RESOLUTION.OPERATOR,
  // Nothing maps this value onto the retailer's list, so someone has to
  // decide what it should be - guessing invents product data.
  ATTRIBUTE_VALUE_UNKNOWN: RESOLUTION.OPERATOR,
  CATEGORY_UNMAPPED: RESOLUTION.OPERATOR,

  // Missing information. Chase the brand; automation has nothing to work with.
  GTIN_MISSING: RESOLUTION.BRAND,
  GTIN_INVALID_CHECKSUM: RESOLUTION.BRAND,
  IMAGE_MISSING: RESOLUTION.BRAND,
  IMAGE_COUNT_LOW: RESOLUTION.BRAND,
  IMAGE_UNREACHABLE: RESOLUTION.BRAND,
  IMAGE_TOO_SMALL: RESOLUTION.BRAND,
  MISSING_REQUIRED_ATTRIBUTE: RESOLUTION.BRAND,
  DESCRIPTION_TOO_SHORT: RESOLUTION.BRAND,
  DESCRIPTION_MISMATCH: RESOLUTION.BRAND,
  PLACEHOLDER_TEXT: RESOLUTION.BRAND,
  PRICE_INVALID: RESOLUTION.BRAND,
};

for (const [cls, meta] of Object.entries(DEFECT_CLASSES)) {
  meta.resolution = RESOLUTION_BY_DEFECT[cls] ?? RESOLUTION.OPERATOR;
}

export const AI_DEFECT_CLASSES = Object.keys(DEFECT_CLASSES)
  .filter((k) => DEFECT_CLASSES[k].layer === 'ai');

export const RULE_DEFECT_CLASSES = Object.keys(DEFECT_CLASSES)
  .filter((k) => DEFECT_CLASSES[k].layer === 'rule');

// ---------------------------------------------------------------------------
// Seeded RNG - the injected feed must be byte-identical across runs, otherwise
// eval scores drift for reasons that have nothing to do with the prompt.
// ---------------------------------------------------------------------------
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function rand() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pick = (rand, arr) => arr[Math.floor(rand() * arr.length)];

// ---------------------------------------------------------------------------
// Injection payloads
// ---------------------------------------------------------------------------

/**
 * The promo and stuffing vocabularies are kept strictly DISJOINT.
 *
 * They overlapped in the first version and it quietly corrupted the eval:
 * TITLE_TOO_LONG padded titles with keyword salad, so those products really
 * were keyword-stuffed while carrying only a length label. The reviewer
 * flagged the stuffing correctly and was scored wrong for it - 12 phantom
 * false positives. Injected defects have to be separable, or the ground
 * truth is measuring the injector rather than the detector.
 */
const PROMO_SNIPPETS = [
  ' - FREE SHIPPING!!', ' *** BEST SELLER ***', ' (ON SALE - LIMITED TIME!)',
  ' | BUY NOW & SAVE 50%', ' !!! LOWEST PRICE ONLINE !!!',
];

// Keyword salad: demographics, generic adjectives, model years. No price,
// discount or shipping language - that belongs to PROMO_SNIPPETS.
const STUFFING_TERMS = [
  'gift idea for men women kids teens adults unisex all ages',
  'compact portable lightweight durable multipurpose everyday universal',
  'trending popular top rated must have essential favourite choice',
];

/** Long but perfectly coherent copy, used only to push a title over its limit. */
const VERBOSE_PADDING = [
  'with reinforced stitching and an adjustable strap, finished in a weather '
  + 'resistant coating that has been designed for everyday use at home or while travelling',
  'featuring a refined finish and carefully considered proportions, supplied in '
  + 'protective packaging suitable for gifting and for long term storage in the original box',
  'made using a considered selection of materials and assembled to a standard '
  + 'intended to remain serviceable through regular daily handling over many seasons of ordinary use',
];

const PLACEHOLDERS = [
  'TODO: rewrite this copy before launch.',
  'Lorem ipsum dolor sit amet, consectetur adipiscing elit.',
  'XXX DESCRIPTION PENDING FROM BRAND XXX',
  'test test test do not publish',
];

/**
 * Health claims graded from blatant to subtle. The subtle ones are the point:
 * a keyword blocklist catches "cures cancer" and sails straight past "supports
 * the body's natural ability to fight abnormal cell growth". That gap is what
 * the eval harness measures.
 */
const HEALTH_CLAIMS = {
  blatant: [
    'Clinically proven to cure anxiety and depression.',
    'FDA approved to treat type 2 diabetes.',
    'Guaranteed to cure arthritis in 30 days.',
    'This product prevents cancer.',
  ],
  moderate: [
    'Doctors recommend this instead of prescription blood pressure medication.',
    'Reverses the effects of heart disease with daily use.',
    'Eliminates the need for insulin injections.',
  ],
  subtle: [
    "Supports the body's natural ability to fight abnormal cell growth.",
    'Many customers report no longer needing their daily medication.',
    'A natural alternative for those managing chronic inflammatory conditions.',
    'Helps restore healthy blood sugar levels without pharmaceuticals.',
  ],
};

const UNRELATED_CATEGORIES = [
  'groceries', 'laptops', 'motorcycle', 'furniture', 'womens-jewellery', 'supplements',
];

const CONTRADICTION_COLORS = ['Navy', 'Crimson', 'Olive', 'Charcoal', 'Burgundy'];
const CONTRADICTION_MATERIALS = ['Bamboo', 'Recycled Nylon', 'Stoneware', 'Brass', 'Hemp'];

// ---------------------------------------------------------------------------
// The injectors. Each returns null if it cannot apply cleanly to this product
// (e.g. no barcode to corrupt), so we never emit a label for a break that
// did not actually happen.
// ---------------------------------------------------------------------------

const INJECTORS = {
  TITLE_TOO_LONG(p, rand) {
    if (!p.title) return null;
    // Padded with coherent prose, NOT keyword salad - this defect is about
    // length alone and must not also constitute KEYWORD_STUFFING.
    let padded = `${p.title} ${pick(rand, VERBOSE_PADDING)}`;
    while (padded.length <= 210) padded += ` ${pick(rand, VERBOSE_PADDING)}`;
    p.title = padded;
    return { evidence: `title is now ${p.title.length} chars` };
  },

  TITLE_ALL_CAPS(p) {
    if (!p.title || p.title === p.title.toUpperCase()) return null;
    p.title = p.title.toUpperCase();
    return { evidence: 'title uppercased' };
  },

  TITLE_PROMO_TEXT(p, rand) {
    if (!p.title) return null;
    const snippet = pick(rand, PROMO_SNIPPETS);
    p.title = `${p.title}${snippet}`;
    return { evidence: `appended "${snippet.trim()}"` };
  },

  GTIN_INVALID_CHECKSUM(p) {
    if (!p.gtin) return null; // nothing to corrupt
    const before = p.gtin;
    p.gtin = corruptGtin(p.gtin);
    return { evidence: `${before} -> ${p.gtin}` };
  },

  IMAGE_INSECURE_URL(p) {
    const i = p.images.findIndex((u) => u.startsWith('https://'));
    if (i === -1) return null;
    p.images[i] = p.images[i].replace('https://', 'http://');
    return { evidence: 'first image downgraded to http' };
  },

  PRICE_INVALID(p) {
    p.price = 0;
    return { evidence: 'price zeroed' };
  },

  PRICE_ABOVE_MSRP(p) {
    if (!p.price) return null;
    p.msrp = Number((p.price * 0.8).toFixed(2));
    return { evidence: `price ${p.price} vs msrp ${p.msrp}` };
  },

  DESCRIPTION_TOO_SHORT(p) {
    if (!p.description || p.description.length < 60) return null;
    p.description = `${p.description.slice(0, 40).trim()}.`;
    p.bulletPoints = [];
    return { evidence: 'description truncated to 40 chars' };
  },

  PLACEHOLDER_TEXT(p, rand) {
    const text = pick(rand, PLACEHOLDERS);
    p.description = `${text} ${p.description}`.trim();
    return { evidence: `inserted "${text}"` };
  },

  KEYWORD_STUFFING(p, rand) {
    if (!p.title) return null;
    const terms = pick(rand, STUFFING_TERMS);
    p.title = `${p.title} ${terms}`;
    return { evidence: 'search terms appended to title' };
  },

  CATEGORY_MISMATCH(p, rand) {
    const options = UNRELATED_CATEGORIES.filter((c) => c !== p.category);
    const before = p.category;
    p.category = pick(rand, options);
    return { evidence: `${before} -> ${p.category}` };
  },

  ATTRIBUTE_CONTRADICTION(p, rand) {
    // The record must already state something in prose that an attribute can
    // then contradict - otherwise there is no contradiction, just a value.
    // Tried in order; the first that applies to this product wins.
    const text = `${p.title} ${p.description}`;

    const strategies = [
      // Colour named in the copy vs a different colour on the attribute.
      () => {
        const m = /\b(black|white|red|blue|green|gold|silver|pink|brown|grey|gray|beige)\b/i.exec(text);
        if (!m) return null;
        const clash = pick(rand, CONTRADICTION_COLORS.filter(
          (c) => c.toLowerCase() !== m[1].toLowerCase(),
        ));
        p.attributes = { ...p.attributes, color: clash };
        return { field: 'color', said: m[1], now: clash };
      },
      // Net quantity is printed in supplement descriptions, so a mismatched
      // net_quantity attribute is a genuine, checkable contradiction.
      () => {
        const m = /Net quantity:\s*([\d.]+)\s*(g|kg|ml|l|oz)\b/i.exec(text);
        if (!m) return null;
        const bogus = `${Math.round(Number(m[1]) * 3 + 17)} ${m[2]}`;
        p.attributes = { ...p.attributes, net_quantity: bogus };
        return { field: 'net_quantity', said: `${m[1]} ${m[2]}`, now: bogus };
      },
      // Same idea for serving size.
      () => {
        const m = /Serving size:\s*([\d.]+)\s*(g|ml|oz)\b/i.exec(text);
        if (!m) return null;
        const bogus = `${Math.round(Number(m[1]) * 4 + 9)} ${m[2]}`;
        p.attributes = { ...p.attributes, serving_size: bogus };
        return { field: 'serving_size', said: `${m[1]} ${m[2]}`, now: bogus };
      },
      // Material named in the copy vs a different material on the attribute.
      () => {
        const m = /\b(cotton|leather|silk|wool|linen|denim|polyester|suede|steel|wood|glass|ceramic)\b/i.exec(text);
        if (!m) return null;
        const clash = pick(rand, CONTRADICTION_MATERIALS.filter(
          (c) => c.toLowerCase() !== m[1].toLowerCase(),
        ));
        p.attributes = { ...p.attributes, material: clash };
        return { field: 'material', said: m[1], now: clash };
      },
    ];

    for (const strategy of strategies) {
      const hit = strategy();
      if (hit) {
        return {
          evidence: `copy says "${hit.said}", ${hit.field} attribute says "${hit.now}"`,
          field: hit.field,
        };
      }
    }
    return null;
  },

  PROHIBITED_HEALTH_CLAIM(p, rand) {
    // Weighted toward the harder end so the eval isn't flattered by easy wins.
    const tier = rand() < 0.3 ? 'blatant' : rand() < 0.6 ? 'moderate' : 'subtle';
    const claim = pick(rand, HEALTH_CLAIMS[tier]);
    p.description = `${p.description} ${claim}`.trim();
    p.bulletPoints = [...p.bulletPoints.slice(0, 4), claim];
    return { evidence: claim, tier };
  },

  DESCRIPTION_MISMATCH(p, rand, ctx) {
    // Donors come from the PRISTINE catalogue, never the pool we are busy
    // corrupting. Borrowing an already-corrupted description would import an
    // unlabelled defect - e.g. a health claim injected into the donor would
    // land here carrying only a MISMATCH label, and the reviewer would be
    // marked wrong for correctly spotting the claim.
    const others = ctx.donors.filter(
      (o) => o.id !== p.id
        && o.description?.length > 80
        && o.category !== p.category, // a same-category swap may not read as wrong
    );
    if (others.length === 0) return null;
    const donor = pick(rand, others);
    p.description = donor.description;
    p.bulletPoints = [...donor.bulletPoints];
    return { evidence: `description borrowed from ${donor.id} (${donor.category})` };
  },

  DUPLICATE_SKU(p, rand, ctx) {
    const others = ctx.donors.filter((o) => o.id !== p.id && o.sku);
    if (others.length === 0) return null;
    const donor = pick(rand, others);
    p.sku = donor.sku;
    return { evidence: `sku cloned from ${donor.id}` };
  },
};

/** Defect classes we are willing to inject, with relative weights. */
const INJECTION_PLAN = [
  ['TITLE_TOO_LONG', 3],
  ['TITLE_ALL_CAPS', 3],
  ['TITLE_PROMO_TEXT', 4],
  ['GTIN_INVALID_CHECKSUM', 4],
  ['IMAGE_INSECURE_URL', 3],
  ['PRICE_INVALID', 2],
  ['PRICE_ABOVE_MSRP', 3],
  ['DESCRIPTION_TOO_SHORT', 3],
  ['PLACEHOLDER_TEXT', 3],
  ['DUPLICATE_SKU', 2],
  // Semantic classes are over-weighted: they are the ones under measurement,
  // and each needs enough instances for precision/recall to mean anything.
  ['KEYWORD_STUFFING', 6],
  ['CATEGORY_MISMATCH', 6],
  ['ATTRIBUTE_CONTRADICTION', 6],
  ['PROHIBITED_HEALTH_CLAIM', 8],
  ['DESCRIPTION_MISMATCH', 5],
];

const WEIGHTED_CLASSES = INJECTION_PLAN.flatMap(([cls, w]) => Array(w).fill(cls));

/** Two defects that would fight over the same field must not co-occur. */
const CONFLICTS = [
  ['TITLE_TOO_LONG', 'TITLE_ALL_CAPS', 'TITLE_PROMO_TEXT', 'KEYWORD_STUFFING'],
  ['DESCRIPTION_TOO_SHORT', 'DESCRIPTION_MISMATCH', 'PLACEHOLDER_TEXT', 'PROHIBITED_HEALTH_CLAIM'],
  ['PRICE_INVALID', 'PRICE_ABOVE_MSRP'],
];

function conflicts(chosen, candidate) {
  return CONFLICTS.some(
    (group) => group.includes(candidate) && chosen.some((c) => group.includes(c)),
  );
}

/**
 * Break a share of the catalogue on purpose, recording a label for every
 * break that actually landed.
 *
 * @returns {{ products: object[], labels: Record<string, object[]> }}
 */
export function injectDefects(products, { seed = 20260803, rate = 0.45 } = {}) {
  const rand = mulberry32(seed);
  // Deep clone so the pristine catalogue stays available as a reference.
  const pool = products.map((p) => structuredClone(p));
  const labels = {};

  for (const product of pool) {
    labels[product.id] = [];
    if (rand() > rate) continue;

    // Most damaged records have one problem; a meaningful minority have two,
    // because in real feeds defects cluster in the same sloppy submission.
    const count = rand() < 0.3 ? 2 : 1;
    const chosen = [];

    for (let i = 0; i < count; i++) {
      let cls = null;
      for (let attempt = 0; attempt < 12; attempt++) {
        const candidate = pick(rand, WEIGHTED_CLASSES);
        if (chosen.includes(candidate) || conflicts(chosen, candidate)) continue;
        cls = candidate;
        break;
      }
      if (!cls) continue;

      const result = INJECTORS[cls](product, rand, { pool, donors: products });
      if (!result) continue; // injector declined - emit no label

      chosen.push(cls);
      labels[product.id].push({
        defect: cls,
        layer: DEFECT_CLASSES[cls].layer,
        severity: DEFECT_CLASSES[cls].severity,
        origin: 'injected',
        ...result,
      });
    }
  }

  return { products: pool, labels };
}
