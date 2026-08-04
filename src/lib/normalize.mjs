/**
 * Normalizes two very different public sources into one catalog schema.
 *
 * This mirrors the real job: every brand sends a different shape (Shopify
 * export, spreadsheet, ERP dump) and it all has to land in one internal
 * record before it can be validated against a retailer's requirements.
 *
 * Where a source genuinely lacks a field we leave it EMPTY rather than
 * inventing a value - those gaps are real defects and the engine should
 * catch them. The two exceptions are documented inline (merch barcodes and
 * supplement prices), because those fields don't exist in the source at all
 * and every product would otherwise fail identically, which tests nothing.
 */
import { makeGtin } from './gtin.mjs';

/** Deterministic hash so synthesized values are stable across runs. */
function hash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

const COLORS = [
  'black', 'white', 'red', 'blue', 'navy', 'green', 'grey', 'gray', 'silver',
  'gold', 'pink', 'purple', 'brown', 'beige', 'yellow', 'orange', 'ivory', 'tan',
];

const MATERIALS = [
  'cotton', 'leather', 'silk', 'wool', 'linen', 'denim', 'polyester', 'suede',
  'nylon', 'velvet', 'satin', 'canvas', 'steel', 'aluminum', 'wood', 'glass',
  'ceramic', 'plastic', 'rubber', 'marble',
];

/** Categories a retailer treats as apparel (drives required-attribute rules). */
const APPAREL_CATEGORIES = new Set([
  'mens-shirts', 'mens-shoes', 'tops', 'womens-dresses', 'womens-shoes', 'womens-bags',
]);

function findWord(text, vocabulary) {
  const lower = String(text ?? '').toLowerCase();
  return vocabulary.find((w) => new RegExp(`\\b${w}\\b`).test(lower)) ?? '';
}

/** Sentences long enough to stand alone as a feature bullet. */
function sentences(text) {
  return String(text ?? '')
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 15);
}

/**
 * Build feature bullets the way a brand actually supplies them: a couple of
 * lines of marketing copy followed by concrete spec facts.
 *
 * Deriving these from description sentences ALONE was a mistake worth
 * recording - it starved almost every product of bullets and produced 263
 * BULLETS_TOO_FEW findings that were an artifact of our own normalizer, not
 * a problem with the feed. Retailer rules are only meaningful when the
 * mapping into them is faithful.
 */
export function toBullets(description, specs = [], max = 5) {
  const fromCopy = sentences(description).slice(0, 3);
  const fromSpecs = specs.filter((s) => s && String(s).trim());
  const seen = new Set();
  return [...fromCopy, ...fromSpecs]
    .map((s) => String(s).trim())
    // Retailers cap bullet length; keep them tight rather than emitting
    // bullets we know will trip BULLET_TOO_LONG.
    .filter((s) => {
      const key = s.toLowerCase();
      if (s.length < 10 || s.length > 240 || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, max);
}

function titleCase(str) {
  return String(str ?? '')
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

/** DummyJSON general merchandise -> CatalogProduct */
export function normalizeMerch(raw) {
  const seed = hash(`merch:${raw.id}`);
  const category = raw.category ?? 'uncategorized';

  // DummyJSON has no barcode field. We synthesize a VALID one for ~85% of
  // products and deliberately leave the rest empty, which is exactly what a
  // real feed looks like when a brand hasn't finished sourcing barcodes.
  const hasGtin = seed % 100 < 85;

  // price + discountPercentage give us a genuine MSRP > price relationship.
  const price = Number(raw.price) || 0;
  const discount = Number(raw.discountPercentage) || 0;
  const msrp = discount > 0
    ? Number((price / (1 - discount / 100)).toFixed(2))
    : null;

  const searchText = `${raw.title} ${raw.description}`;
  const attributes = {};

  const color = findWord(searchText, COLORS);
  if (color) attributes.color = titleCase(color);

  const material = findWord(searchText, MATERIALS);
  if (material) attributes.material = titleCase(material);

  if (raw.weight) attributes.weight_g = raw.weight;
  if (raw.dimensions) {
    const { width, height, depth } = raw.dimensions;
    attributes.dimensions_cm = `${width} x ${height} x ${depth}`;
  }

  // Spec fields brands routinely supply as feature bullets.
  const specs = [
    attributes.material ? `Material: ${attributes.material}` : '',
    attributes.color ? `Colour: ${attributes.color}` : '',
    attributes.dimensions_cm ? `Dimensions: ${attributes.dimensions_cm} cm` : '',
    raw.warrantyInformation ? `Warranty: ${raw.warrantyInformation}` : '',
    raw.shippingInformation ? String(raw.shippingInformation) : '',
    raw.returnPolicy && !/^no return/i.test(raw.returnPolicy) ? String(raw.returnPolicy) : '',
  ];

  return {
    id: `MERCH-${raw.id}`,
    source: 'dummyjson',
    isApparel: APPAREL_CATEGORIES.has(category),
    // `brand` is genuinely absent on ~half of DummyJSON products. Left empty
    // on purpose: brand is a required attribute at every retailer.
    brand: (raw.brand ?? '').trim(),
    title: (raw.title ?? '').trim(),
    description: (raw.description ?? '').trim(),
    bulletPoints: toBullets(raw.description, specs),
    category,
    price,
    currency: 'USD',
    msrp,
    gtin: hasGtin ? makeGtin(seed, 12) : '',
    sku: (raw.sku ?? '').trim(),
    images: Array.isArray(raw.images) ? raw.images.filter(Boolean) : [],
    attributes,
  };
}

/** Open Food Facts dietary supplements -> CatalogProduct */
export function normalizeSupplement(raw) {
  const seed = hash(`supp:${raw.code}`);

  // Open Food Facts is a nutrition database, not a storefront - it carries no
  // price. We synthesize a plausible one so pricing rules are exercised; the
  // barcode, brand, name, quantity and ingredients are all REAL.
  const price = Number((4.99 + (seed % 4000) / 100).toFixed(2));
  const msrp = seed % 3 === 0
    ? Number((price * 1.25).toFixed(2))
    : null;

  const attributes = {};
  if (raw.quantity?.trim()) attributes.net_quantity = raw.quantity.trim();
  if (raw.serving_size?.trim()) attributes.serving_size = raw.serving_size.trim();
  if (raw.ingredients_text?.trim()) attributes.ingredients = raw.ingredients_text.trim();

  // OFF brands is a comma-separated list; retailers want a single brand.
  const brand = (raw.brands ?? '').split(',')[0].trim();

  const name = (raw.product_name ?? '').trim();
  const quantity = raw.quantity?.trim() ?? '';

  // Real marketplace titles read "{Brand} {Product} {Size}". Listing the bare
  // OFF product name left most supplements under the 20-char minimum, which
  // was our formatting choice showing up as a fake defect.
  const title = [
    brand && !name.toLowerCase().includes(brand.toLowerCase()) ? brand : '',
    name,
    quantity,
  ].filter(Boolean).join(' ').trim();

  const description = [
    `${title} from ${brand || 'the brand'}.`,
    raw.ingredients_text?.trim() ? `Ingredients: ${raw.ingredients_text.trim()}` : '',
    raw.serving_size?.trim() ? `Serving size: ${raw.serving_size.trim()}.` : '',
    quantity ? `Net quantity: ${quantity}.` : '',
  ].filter(Boolean).join(' ');

  const specs = [
    quantity ? `Net quantity: ${quantity}` : '',
    raw.serving_size?.trim() ? `Serving size: ${raw.serving_size.trim()}` : '',
    brand ? `Supplied by ${brand}` : '',
  ];

  // OFF exposes several shots per product; dedupe and keep the real ones.
  const images = [...new Set([
    raw.image_front_url, raw.image_url,
    raw.image_ingredients_url, raw.image_nutrition_url,
  ].filter(Boolean))];

  return {
    id: `SUPP-${raw.code}`,
    source: 'openfoodfacts',
    isApparel: false,
    brand,
    title,
    description,
    bulletPoints: toBullets(description, specs),
    category: 'supplements',
    price,
    currency: 'USD',
    msrp,
    gtin: String(raw.code ?? '').trim(), // real barcode, untouched
    sku: `${brand.replace(/\W+/g, '').toUpperCase().slice(0, 6) || 'SUPP'}-${String(raw.code).slice(-6)}`,
    images,
    attributes,
  };
}

export function normalizeAll({ merch = [], supplements = [] }) {
  return [
    ...merch.map(normalizeMerch),
    ...supplements.map(normalizeSupplement),
  ];
}
