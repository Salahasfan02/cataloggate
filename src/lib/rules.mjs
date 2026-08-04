/**
 * The deterministic gate.
 *
 * Everything here is a comparison, a regex or a checksum. It is fast, free,
 * and exactly reproducible - which is why it runs FIRST and why the review
 * model never sees the classes of problem this file already owns.
 *
 * A finding is always scoped to a retailer, because "valid" is not a property
 * of a product. The same record passes Amazon and fails Target.
 */
import { DEFECT_CLASSES } from './defects.mjs';
import { isValidGtin, gtinType } from './gtin.mjs';
import { checkVocabulary } from './vocabulary.mjs';

import amazon from './retailers/amazon.json' with { type: 'json' };
import walmart from './retailers/walmart.json' with { type: 'json' };
import target from './retailers/target.json' with { type: 'json' };

export const RETAILERS = { amazon, walmart, target };
export const RETAILER_IDS = Object.keys(RETAILERS);

/** Marketing language that reads as spam in a product title. */
const PROMO_PATTERNS = [
  /\bfree shipping\b/i,
  /\bbest ?seller\b/i,
  /\bbuy now\b/i,
  /\blowest price\b/i,
  /\blimited time\b/i,
  /\b\d{1,3}% ?off\b/i,
  /\bon sale\b/i,
  /!{2,}/,
  /\*{2,}/,
];

const PLACEHOLDER_PATTERNS = [
  /\bTODO\b/i,
  /\blorem ipsum\b/i,
  /\bdescription pending\b/i,
  /\bdo not publish\b/i,
  /\bXXX\b/,
  /\b(test\s+){2,}test\b/i,
];

function finding(defect, field, message, extra = {}) {
  const meta = DEFECT_CLASSES[defect];
  if (!meta) throw new Error(`Unknown defect class: ${defect}`);
  return {
    defect,
    field,
    message,
    layer: meta.layer,
    severity: meta.severity,
    label: meta.label,
    ...extra,
  };
}

/** Which required-attribute group a product falls into for this retailer. */
function attributeGroup(product) {
  if (product.category === 'supplements') return 'supplements';
  if (product.isApparel) return 'apparel';
  return null;
}

function isAllCaps(title) {
  const letters = title.replace(/[^a-zA-Z]/g, '');
  if (letters.length < 8) return false;
  const upper = title.replace(/[^A-Z]/g, '').length;
  return upper / letters.length >= 0.85;
}

// ---------------------------------------------------------------------------
// Individual checks
// ---------------------------------------------------------------------------

function checkTitle(product, profile) {
  const out = [];
  const { title = '' } = product;
  const spec = profile.title;

  if (title.length > spec.maxLength) {
    out.push(finding(
      'TITLE_TOO_LONG', 'title',
      `${title.length} chars, ${profile.name} allows ${spec.maxLength}`,
      { actual: title.length, limit: spec.maxLength },
    ));
  }

  if (title.length < spec.minLength) {
    out.push(finding(
      'TITLE_TOO_SHORT', 'title',
      `${title.length} chars, ${profile.name} requires at least ${spec.minLength}`,
      { actual: title.length, limit: spec.minLength },
    ));
  }

  if (spec.forbidAllCaps && isAllCaps(title)) {
    out.push(finding('TITLE_ALL_CAPS', 'title', 'Title is written in all caps'));
  }

  if (spec.forbidPromoText) {
    const hit = PROMO_PATTERNS.find((re) => re.test(title));
    if (hit) {
      out.push(finding(
        'TITLE_PROMO_TEXT', 'title',
        `Promotional language in title (matched ${hit})`,
      ));
    }
  }

  // Walmart wants the brand to lead the title so search results read cleanly.
  if (spec.requireBrandInTitle && product.brand) {
    const lead = title.slice(0, product.brand.length + 5).toLowerCase();
    if (!lead.includes(product.brand.toLowerCase())) {
      out.push(finding(
        'BRAND_NOT_IN_TITLE', 'title',
        `${profile.name} requires the title to start with the brand "${product.brand}"`,
      ));
    }
  }

  return out;
}

function checkDescription(product, profile) {
  const out = [];
  const desc = product.description ?? '';
  const spec = profile.description;

  if (desc.length < spec.minLength) {
    out.push(finding(
      'DESCRIPTION_TOO_SHORT', 'description',
      `${desc.length} chars, ${profile.name} requires at least ${spec.minLength}`,
      { actual: desc.length, limit: spec.minLength },
    ));
  }

  if (desc.length > spec.maxLength) {
    out.push(finding(
      'DESCRIPTION_TOO_LONG', 'description',
      `${desc.length} chars, ${profile.name} allows ${spec.maxLength}`,
      { actual: desc.length, limit: spec.maxLength },
    ));
  }

  const placeholder = PLACEHOLDER_PATTERNS.find((re) => re.test(desc));
  if (placeholder) {
    out.push(finding(
      'PLACEHOLDER_TEXT', 'description',
      `Unfinished copy left in the description (matched ${placeholder})`,
    ));
  }

  return out;
}

function checkBullets(product, profile) {
  const out = [];
  const bullets = product.bulletPoints ?? [];
  const spec = profile.bulletPoints;

  if (bullets.length < spec.min) {
    out.push(finding(
      'BULLETS_TOO_FEW', 'bulletPoints',
      `${bullets.length} bullets, ${profile.name} requires ${spec.min}`,
      { actual: bullets.length, limit: spec.min },
    ));
  }

  if (bullets.length > spec.max) {
    out.push(finding(
      'BULLETS_TOO_MANY', 'bulletPoints',
      `${bullets.length} bullets, ${profile.name} allows ${spec.max}`,
      { actual: bullets.length, limit: spec.max },
    ));
  }

  const overlong = bullets.filter((b) => b.length > spec.maxLength);
  if (overlong.length > 0) {
    out.push(finding(
      'BULLET_TOO_LONG', 'bulletPoints',
      `${overlong.length} bullet(s) exceed ${spec.maxLength} chars`,
    ));
  }

  return out;
}

/**
 * Cached image results are keyed by the URL as it appeared in the feed, but
 * auto-fixes rewrite URLs - http:// becomes https://, redirects are collapsed
 * to their target. The rewritten URL is then absent from the cache and every
 * image rule goes quiet for that product, which reads as "fixed" when nothing
 * was fixed: IMAGE_TOO_SMALL fell from 160 to 155 purely by losing sight of
 * five products.
 *
 * So results are also indexed by where they redirected TO. Built once per
 * cache object rather than per product.
 */
const aliasIndexes = new WeakMap();

function aliasIndex(imageChecks) {
  let index = aliasIndexes.get(imageChecks);
  if (index) return index;

  index = new Map();
  for (const result of Object.values(imageChecks)) {
    if (result?.finalUrl) index.set(result.finalUrl, result);
    // http and https of the same address are the same file. Map both ways:
    // the fix rewrites http to https, and feeds arrive containing http URLs
    // whose https twin is what got cached.
    if (result?.url?.startsWith('http://')) {
      index.set(`https://${result.url.slice(7)}`, result);
    } else if (result?.url?.startsWith('https://')) {
      index.set(`http://${result.url.slice(8)}`, result);
    }
  }
  aliasIndexes.set(imageChecks, index);
  return index;
}

function lookupImage(url, imageChecks) {
  return imageChecks[url] ?? aliasIndex(imageChecks).get(url);
}

/**
 * @param {object} imageChecks  cached results from `npm run images:check`,
 *   keyed by URL. Empty when the check has not been run, in which case the
 *   fetch-dependent rules stay silent rather than guessing.
 */
function checkImages(product, profile, imageChecks = {}) {
  const out = [];
  const images = product.images ?? [];
  const spec = profile.images;

  if (images.length === 0) {
    out.push(finding('IMAGE_MISSING', 'images', 'No images supplied'));
    return out;
  }

  if (images.length < spec.min) {
    out.push(finding(
      'IMAGE_COUNT_LOW', 'images',
      `${images.length} image(s), ${profile.name} requires ${spec.min}`,
      { actual: images.length, limit: spec.min },
    ));
  }

  if (images.length > spec.max) {
    out.push(finding(
      'IMAGE_COUNT_HIGH', 'images',
      `${images.length} images, ${profile.name} allows ${spec.max}`,
      { actual: images.length, limit: spec.max },
    ));
  }

  if (spec.requireHttps) {
    const insecure = images.filter((u) => u.startsWith('http://'));
    if (insecure.length > 0) {
      out.push(finding(
        'IMAGE_INSECURE_URL', 'images',
        `${insecure.length} image URL(s) served over http`,
        { urls: insecure },
      ));
    }
  }

  // ---- everything below needs the image to have been fetched -------------
  // Keep the URL as the PRODUCT lists it alongside the cached result. The
  // result may have been found by alias, so its own `url` can differ - and
  // comparing against the wrong one made the redirect finding un-clearable.
  const checked = images
    .map((url) => ({ url, result: lookupImage(url, imageChecks) }))
    .filter((e) => e.result);
  if (checked.length === 0) return out;

  const broken = checked.filter((e) => !e.result.ok);
  if (broken.length > 0) {
    out.push(finding(
      'IMAGE_UNREACHABLE', 'images',
      `${broken.length} image(s) failed to load: ${broken[0].result.reason}`,
      { urls: broken.map((e) => e.url) },
    ));
  }

  if (spec.minWidth) {
    const small = checked.filter(
      (e) => e.result.ok && e.result.width && e.result.width < spec.minWidth,
    );
    if (small.length > 0) {
      const smallest = Math.min(...small.map((e) => e.result.width));
      out.push(finding(
        'IMAGE_TOO_SMALL', 'images',
        `${small.length} image(s) below ${profile.name}'s ${spec.minWidth}px minimum `
        + `(smallest is ${smallest}px wide)`,
        { urls: small.map((e) => e.url), smallest, limit: spec.minWidth },
      ));
    }
  }

  // Only a redirect the product would still follow: if the listed URL is
  // already the destination, there is nothing left to rewrite.
  const moved = checked.filter(
    (e) => e.result.ok && e.result.finalUrl && e.result.finalUrl !== e.url,
  );
  if (moved.length > 0) {
    out.push(finding(
      'IMAGE_REDIRECTED', 'images',
      `${moved.length} image URL(s) redirect to a different address`,
      { redirects: moved.map((e) => ({ from: e.url, to: e.result.finalUrl })) },
    ));
  }

  return out;
}

function checkGtin(product, profile) {
  const out = [];
  const spec = profile.gtin;
  const gtin = (product.gtin ?? '').trim();

  if (!gtin) {
    if (spec.required) {
      out.push(finding('GTIN_MISSING', 'gtin', `${profile.name} requires a barcode`));
    }
    return out;
  }

  if (spec.validateChecksum && !isValidGtin(gtin)) {
    out.push(finding(
      'GTIN_INVALID_CHECKSUM', 'gtin',
      `Barcode ${gtin} fails mod-10 check-digit validation`,
    ));
    return out; // a broken barcode has no meaningful type to report
  }

  const type = gtinType(gtin);
  if (spec.acceptedTypes && !spec.acceptedTypes.includes(type)) {
    out.push(finding(
      'GTIN_TYPE_NOT_ACCEPTED', 'gtin',
      `${type ?? 'unknown format'} not accepted by ${profile.name} `
      + `(accepts ${spec.acceptedTypes.join(', ')})`,
    ));
  }

  return out;
}

function checkPrice(product, profile) {
  const out = [];
  const spec = profile.price;
  const price = Number(product.price);

  if (!price || price <= 0) {
    out.push(finding('PRICE_INVALID', 'price', 'Price is missing or zero'));
    return out;
  }

  if (price < spec.min || price > spec.max) {
    out.push(finding(
      'PRICE_OUT_OF_RANGE', 'price',
      `$${price} outside ${profile.name} band of $${spec.min}-$${spec.max}`,
    ));
  }

  if (spec.mustNotExceedMsrp && product.msrp && price > Number(product.msrp)) {
    out.push(finding(
      'PRICE_ABOVE_MSRP', 'price',
      `Selling price $${price} exceeds MSRP $${product.msrp}`,
    ));
  }

  return out;
}

function checkAttributes(product, profile) {
  const out = [];

  if (profile.requireBrand && !product.brand?.trim()) {
    out.push(finding('BRAND_MISSING', 'brand', 'No brand supplied'));
  }

  const group = attributeGroup(product);
  const required = [
    ...(profile.requiredAttributes.all ?? []),
    ...(group ? profile.requiredAttributes[group] ?? [] : []),
  ];

  const missing = required.filter((attr) => {
    const v = product.attributes?.[attr];
    return v === undefined || v === null || String(v).trim() === '';
  });

  for (const attr of missing) {
    out.push(finding(
      'MISSING_REQUIRED_ATTRIBUTE', `attributes.${attr}`,
      `${profile.name} requires "${attr}" for ${group ?? 'this'} products`,
      { attribute: attr },
    ));
  }

  // Present is not the same as acceptable: retailers publish a value list.
  const vocabulary = checkVocabulary(product, profile);

  const normalisable = vocabulary.filter((v) => v.status === 'normalisable');
  if (normalisable.length > 0) {
    out.push(finding(
      'ATTRIBUTE_VALUE_NORMALISABLE', 'attributes',
      normalisable
        .map((v) => `${v.attribute} "${v.value}" → "${v.canonical}"`)
        .join('; '),
      { values: normalisable },
    ));
  }

  const unknown = vocabulary.filter((v) => v.status === 'unknown');
  if (unknown.length > 0) {
    out.push(finding(
      'ATTRIBUTE_VALUE_UNKNOWN', 'attributes',
      `${unknown.map((v) => `${v.attribute} "${v.value}"`).join(', ')} `
      + `not in ${profile.name}'s accepted values`,
      { values: unknown },
    ));
  }

  return out;
}

function checkCategory(product, profile, categoryMap) {
  if ((profile.restrictedCategories ?? []).includes(product.category)) {
    return [finding(
      'RESTRICTED_CATEGORY', 'category',
      `${profile.name} does not accept "${product.category}" from marketplace partners`,
    )];
  }

  // Only reported once mappings exist for this retailer. Before any have been
  // confirmed, flagging every category would bury every other finding under
  // noise about a feature nobody has started using.
  if (categoryMap && Object.keys(categoryMap).length > 0 && !categoryMap[product.category]) {
    return [finding(
      'CATEGORY_UNMAPPED', 'category',
      `"${product.category}" has no ${profile.name} category recorded yet`,
      { source: product.category },
    )];
  }

  return [];
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Run every deterministic check for one product against one retailer.
 * `duplicateSkus` is a Set built across the whole feed - uniqueness is not
 * knowable from a single record.
 */
export function runRules(product, retailerId, {
  duplicateSkus = new Set(),
  imageChecks = {},
  categoryMap = null,
} = {}) {
  const profile = RETAILERS[retailerId];
  if (!profile) throw new Error(`Unknown retailer: ${retailerId}`);

  const findings = [
    ...checkCategory(product, profile, categoryMap),
    ...checkTitle(product, profile),
    ...checkDescription(product, profile),
    ...checkBullets(product, profile),
    ...checkImages(product, profile, imageChecks),
    ...checkGtin(product, profile),
    ...checkPrice(product, profile),
    ...checkAttributes(product, profile),
  ];

  if (profile.sku?.mustBeUnique && product.sku && duplicateSkus.has(product.sku)) {
    findings.push(finding(
      'DUPLICATE_SKU', 'sku',
      `SKU "${product.sku}" is used by more than one product in this feed`,
    ));
  }

  return findings.map((f) => ({ ...f, retailer: retailerId }));
}

/** SKUs appearing on more than one product in the feed. */
export function findDuplicateSkus(products) {
  const counts = new Map();
  for (const p of products) {
    if (!p.sku) continue;
    counts.set(p.sku, (counts.get(p.sku) ?? 0) + 1);
  }
  return new Set([...counts].filter(([, n]) => n > 1).map(([sku]) => sku));
}

/**
 * Collapse findings into the operator-facing verdict.
 *   block - cannot publish, needs a decision
 *   fix   - publishable once corrected, usually automatable
 *   pass  - clean for this retailer
 */
export function verdictFor(findings) {
  if (findings.some((f) => f.severity === 'block')) return 'block';
  if (findings.length > 0) return 'fix';
  return 'pass';
}

/** Validate an entire feed against one retailer. */
export function runFeed(products, retailerId, { imageChecks = {}, categoryMap = null } = {}) {
  const duplicateSkus = findDuplicateSkus(products);
  return products.map((product) => {
    const findings = runRules(product, retailerId, { duplicateSkus, imageChecks, categoryMap });
    return { id: product.id, retailer: retailerId, verdict: verdictFor(findings), findings };
  });
}
