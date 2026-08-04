/**
 * Getting a brand's data IN.
 *
 * Brands do not hand you clean JSON. They hand you a Shopify export, or a
 * spreadsheet somebody assembled by hand. Both arrive as CSV, and Shopify's
 * in particular is awkward: one product spans several rows (one per variant,
 * plus extra rows that carry nothing but an image URL), so the file has to be
 * regrouped before it means anything.
 *
 * Supports three inputs:
 *   - Shopify product export CSV  (detected by its Handle/Variant columns)
 *   - a generic CSV with flexible headers
 *   - raw JSON, for a single product or an array
 */
import { toBullets } from './normalize.mjs';

// ---------------------------------------------------------------------------
// CSV parsing (RFC 4180)
// ---------------------------------------------------------------------------

/**
 * Hand-rolled rather than pulled from a package because the awkward cases are
 * exactly the ones that matter here: Shopify's "Body (HTML)" column routinely
 * contains commas, double quotes and newlines inside a single quoted field.
 * A naive split(',') mangles roughly every product with a real description.
 */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  const src = String(text ?? '').replace(/^﻿/, ''); // strip BOM

  for (let i = 0; i < src.length; i++) {
    const c = src[i];

    if (inQuotes) {
      if (c === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; } // escaped quote
        else inQuotes = false;
      } else {
        field += c;
      }
      continue;
    }

    if (c === '"') { inQuotes = true; continue; }
    if (c === ',') { row.push(field); field = ''; continue; }

    if (c === '\r') continue;
    if (c === '\n') {
      row.push(field); field = '';
      rows.push(row); row = [];
      continue;
    }

    field += c;
  }

  // Whatever is left when the input ends is a final field/row.
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  return rows.filter((r) => r.some((cell) => cell.trim() !== ''));
}

/** CSV text -> array of objects keyed by header. */
export function csvToObjects(text) {
  const rows = parseCsv(text);
  if (rows.length < 2) return { headers: rows[0] ?? [], records: [] };

  const headers = rows[0].map((h) => h.trim());
  const records = rows.slice(1).map((r) => {
    const obj = {};
    headers.forEach((h, i) => { obj[h] = (r[i] ?? '').trim(); });
    return obj;
  });

  return { headers, records };
}

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

const stripHtml = (html) => String(html ?? '')
  .replace(/<br\s*\/?>/gi, ' ')
  .replace(/<\/(p|div|li|h[1-6])>/gi, '. ')
  .replace(/<[^>]+>/g, '')
  .replace(/&nbsp;/g, ' ')
  .replace(/&amp;/g, '&')
  .replace(/&quot;/g, '"')
  .replace(/&#39;/g, "'")
  .replace(/&lt;/g, '<')
  .replace(/&gt;/g, '>')
  .replace(/\s{2,}/g, ' ')
  .replace(/\s+\./g, '.')
  // Closing tags become ". ", so copy that already ended in punctuation
  // comes out as "wool.." - collapse the run back to one mark.
  .replace(/([.!?])[.\s]*\1+/g, '$1')
  .replace(/\.{2,}/g, '.')
  .trim();

const slug = (s) => String(s ?? '').trim().toLowerCase().replace(/[\s/]+/g, '-');

/**
 * Blank must come back as null, not 0.
 *
 * Number('') is 0 and passes isFinite, so an empty "Variant Compare At Price"
 * was importing as an MSRP of $0 - which then reads as "selling price exceeds
 * MSRP" and blocks a perfectly good product on a field the brand left empty.
 */
const num = (v) => {
  const cleaned = String(v ?? '').replace(/[^0-9.-]/g, '');
  if (cleaned === '' || cleaned === '-' || cleaned === '.') return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
};

const APPAREL_HINTS = [
  'shirt', 'dress', 'shoe', 'top', 'apparel', 'clothing', 'jacket',
  'trouser', 'pant', 'sock', 'hat', 'bag', 'coat', 'sweater',
];

function looksApparel(category, attributes) {
  const c = String(category ?? '').toLowerCase();
  if (APPAREL_HINTS.some((h) => c.includes(h))) return true;
  // A product carrying a size option is almost always apparel or footwear.
  return Boolean(attributes.size);
}

/** Assemble the shared bits of a CatalogProduct once mapping is done. */
function finish(partial, index, source) {
  const attributes = Object.fromEntries(
    Object.entries(partial.attributes ?? {})
      .filter(([, v]) => String(v ?? '').trim() !== ''),
  );

  const description = partial.description ?? '';
  const specs = Object.entries(attributes).map(([k, v]) => {
    const name = k.replace(/_/g, ' ').replace(/\b\w/g, (ch) => ch.toUpperCase());
    return `${name}: ${v}`;
  });

  return {
    id: partial.id || `IMPORT-${index + 1}`,
    source,
    isApparel: looksApparel(partial.category, attributes),
    brand: (partial.brand ?? '').trim(),
    title: (partial.title ?? '').trim(),
    description,
    bulletPoints: partial.bulletPoints?.length
      ? partial.bulletPoints
      : toBullets(description, specs),
    category: partial.category ? slug(partial.category) : 'uncategorized',
    price: partial.price ?? 0,
    currency: partial.currency || 'USD',
    msrp: partial.msrp ?? null,
    gtin: String(partial.gtin ?? '').replace(/\s/g, ''),
    sku: (partial.sku ?? '').trim(),
    images: (partial.images ?? []).filter(Boolean),
    attributes,
  };
}

// ---------------------------------------------------------------------------
// Shopify product export
// ---------------------------------------------------------------------------

const SHOPIFY_MARKERS = ['Handle', 'Variant SKU', 'Body (HTML)'];

export function isShopifyExport(headers) {
  return SHOPIFY_MARKERS.filter((m) => headers.includes(m)).length >= 2;
}

/**
 * A Shopify export lists one row per variant, plus image-only rows that share
 * the product's Handle and leave every other column blank. So group by Handle,
 * take the first row that actually carries a Title as the product, and gather
 * images from every row in the group.
 */
export function fromShopify(records) {
  const groups = new Map();
  for (const r of records) {
    const handle = r.Handle || r.handle;
    if (!handle) continue;
    if (!groups.has(handle)) groups.set(handle, []);
    groups.get(handle).push(r);
  }

  const warnings = [];
  const products = [];

  [...groups.entries()].forEach(([handle, rows], i) => {
    const base = rows.find((r) => (r.Title ?? '').trim()) ?? rows[0];

    if (!(base.Title ?? '').trim()) {
      warnings.push(`"${handle}" has no Title in any row and was skipped.`);
      return;
    }

    // Unpublished drafts are not submissions; flag rather than silently gate.
    const status = (base.Status ?? '').toLowerCase();
    if (status && status !== 'active') {
      warnings.push(`"${base.Title}" has Shopify status "${status}" (not active).`);
    }

    const images = [...new Set(rows.map((r) => r['Image Src']).filter(Boolean))];

    const attributes = {};
    for (const r of rows) {
      for (const n of [1, 2, 3]) {
        const name = (r[`Option${n} Name`] ?? '').trim().toLowerCase();
        const value = (r[`Option${n} Value`] ?? '').trim();
        // Shopify writes "Title"/"Default Title" when a product has no real
        // options - that is a placeholder, not an attribute.
        if (!name || !value || name === 'title' || value === 'Default Title') continue;
        if (!attributes[name]) attributes[name] = value;
      }
    }

    const grams = num(base['Variant Grams']);
    if (grams) attributes.weight_g = grams;

    products.push(finish({
      id: `SHOP-${handle}`.toUpperCase(),
      title: base.Title,
      brand: base.Vendor,
      description: stripHtml(base['Body (HTML)']),
      category: base.Type || base['Product Category'],
      price: num(base['Variant Price']) ?? 0,
      msrp: num(base['Variant Compare At Price']),
      gtin: base['Variant Barcode'],
      sku: base['Variant SKU'],
      images,
      attributes,
    }, i, 'shopify'));
  });

  return { products, warnings };
}

// ---------------------------------------------------------------------------
// Generic CSV
// ---------------------------------------------------------------------------

/** Header aliases, so a hand-made spreadsheet still lands correctly. */
const FIELD_ALIASES = {
  title: ['title', 'name', 'product', 'product name', 'product_name', 'item name'],
  brand: ['brand', 'vendor', 'manufacturer', 'supplier'],
  description: ['description', 'desc', 'body', 'details', 'long description'],
  category: ['category', 'type', 'product type', 'product category', 'department'],
  price: ['price', 'selling price', 'sale price', 'retail price'],
  msrp: ['msrp', 'rrp', 'list price', 'compare at price', 'was price'],
  gtin: ['gtin', 'barcode', 'upc', 'ean', 'isbn'],
  sku: ['sku', 'item number', 'part number', 'mpn'],
  images: ['image', 'images', 'image url', 'image src', 'image urls', 'photo'],
  color: ['color', 'colour'],
  size: ['size'],
  material: ['material', 'fabric', 'composition'],
  ingredients: ['ingredients', 'ingredient list'],
  net_quantity: ['net quantity', 'net_quantity', 'quantity', 'net weight', 'size/weight'],
  serving_size: ['serving size', 'serving_size'],
};

function buildHeaderMap(headers) {
  const map = {};
  const lower = headers.map((h) => h.trim().toLowerCase());

  for (const [field, aliases] of Object.entries(FIELD_ALIASES)) {
    const i = lower.findIndex((h) => aliases.includes(h));
    if (i !== -1) map[field] = headers[i];
  }
  return map;
}

export function fromGeneric(records, headers) {
  const map = buildHeaderMap(headers);
  const warnings = [];

  if (!map.title) {
    warnings.push(
      'No title column recognised. Expected one of: '
      + `${FIELD_ALIASES.title.join(', ')}.`,
    );
    return { products: [], warnings };
  }

  const unmapped = headers.filter((h) => !Object.values(map).includes(h));
  if (unmapped.length > 0) {
    warnings.push(`Ignored ${unmapped.length} unrecognised column(s): ${unmapped.slice(0, 6).join(', ')}.`);
  }

  const get = (r, field) => (map[field] ? r[map[field]] : '');

  const products = records.map((r, i) => finish({
    title: get(r, 'title'),
    brand: get(r, 'brand'),
    description: get(r, 'description'),
    category: get(r, 'category'),
    price: num(get(r, 'price')) ?? 0,
    msrp: num(get(r, 'msrp')),
    gtin: get(r, 'gtin'),
    sku: get(r, 'sku'),
    // One cell may hold several URLs separated by | ; or ,
    images: String(get(r, 'images') ?? '').split(/[|;,]/).map((s) => s.trim()).filter(Boolean),
    attributes: {
      color: get(r, 'color'),
      size: get(r, 'size'),
      material: get(r, 'material'),
      ingredients: get(r, 'ingredients'),
      net_quantity: get(r, 'net_quantity'),
      serving_size: get(r, 'serving_size'),
    },
  }, i, 'csv'));

  return { products, warnings };
}

// ---------------------------------------------------------------------------
// JSON
// ---------------------------------------------------------------------------

export function fromJson(text) {
  const parsed = JSON.parse(text);
  const list = Array.isArray(parsed) ? parsed
    : Array.isArray(parsed?.products) ? parsed.products
      : [parsed];

  return {
    products: list.map((p, i) => finish(p, i, p.source || 'manual')),
    warnings: [],
  };
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/**
 * Work out what was pasted or uploaded and turn it into CatalogProducts.
 * Never throws on bad input - the caller gets an `error` to show the user.
 */
export function importProducts(text) {
  const raw = String(text ?? '').trim();
  if (!raw) return { products: [], warnings: [], format: null, error: 'Nothing to import.' };

  if (raw.startsWith('{') || raw.startsWith('[')) {
    try {
      return { ...fromJson(raw), format: 'json' };
    } catch (err) {
      return { products: [], warnings: [], format: 'json', error: `Invalid JSON: ${err.message}` };
    }
  }

  const { headers, records } = csvToObjects(raw);
  if (records.length === 0) {
    return { products: [], warnings: [], format: 'csv', error: 'No data rows found in the CSV.' };
  }

  const result = isShopifyExport(headers)
    ? { ...fromShopify(records), format: 'shopify' }
    : { ...fromGeneric(records, headers), format: 'csv' };

  if (result.products.length === 0 && !result.error) {
    result.error = 'No products could be read from this file.';
  }
  return result;
}
