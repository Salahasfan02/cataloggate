/**
 * Controlled attribute vocabularies.
 *
 * Retailers do not accept free text for attributes like colour and size. They
 * publish a list, and anything outside it is rejected or silently dropped —
 * which is worse, because the listing goes live missing a filter facet and
 * nobody notices.
 *
 * Until now the rules only checked whether an attribute EXISTED. "Charcoal",
 * "navy blue" and "#000080" all passed, and all three would fail at ingest.
 *
 * Two outcomes matter, and they route differently:
 *   - the value maps cleanly onto a canonical term  -> rewrite it, no human needed
 *   - the value means nothing we recognise          -> a person has to decide
 *
 * Mapping is deliberately conservative. "Charcoal" becomes "Grey" because
 * that is what every retailer's palette does with it. "Ivory" is NOT mapped
 * to "White": they are different colours to a customer, and quietly changing
 * one to the other is a data defect we would be introducing ourselves.
 */

/** Canonical terms, roughly the intersection of the major marketplaces. */
export const VOCABULARIES = {
  color: [
    'Black', 'White', 'Grey', 'Blue', 'Navy', 'Red', 'Green', 'Yellow',
    'Orange', 'Pink', 'Purple', 'Brown', 'Beige', 'Gold', 'Silver',
    'Ivory', 'Multicolour', 'Clear',
  ],
  size: [
    'XXS', 'XS', 'S', 'M', 'L', 'XL', 'XXL', 'XXXL', 'One Size',
  ],
};

/**
 * Synonyms, spelling variants and the shades retailers fold into a base
 * colour. Keys are lowercased; lookup normalises case and punctuation.
 */
const SYNONYMS = {
  color: {
    gray: 'Grey', grey: 'Grey', charcoal: 'Grey', slate: 'Grey', graphite: 'Grey',
    'navy blue': 'Navy', midnight: 'Navy', 'dark blue': 'Navy',
    crimson: 'Red', burgundy: 'Red', maroon: 'Red', scarlet: 'Red', wine: 'Red',
    olive: 'Green', khaki: 'Green', emerald: 'Green', sage: 'Green',
    tan: 'Beige', camel: 'Beige', sand: 'Beige', nude: 'Beige', taupe: 'Beige',
    cream: 'Ivory', offwhite: 'Ivory', 'off white': 'Ivory', 'off-white': 'Ivory',
    chocolate: 'Brown', coffee: 'Brown', espresso: 'Brown',
    lilac: 'Purple', violet: 'Purple', lavender: 'Purple', plum: 'Purple',
    fuchsia: 'Pink', magenta: 'Pink', rose: 'Pink', blush: 'Pink',
    teal: 'Blue', turquoise: 'Blue', cyan: 'Blue', 'sky blue': 'Blue', cobalt: 'Blue',
    mustard: 'Yellow', lemon: 'Yellow',
    coral: 'Orange', peach: 'Orange', apricot: 'Orange',
    gunmetal: 'Silver', chrome: 'Silver', platinum: 'Silver',
    brass: 'Gold', bronze: 'Gold', champagne: 'Gold',
    transparent: 'Clear',
    multicolor: 'Multicolour', multi: 'Multicolour', assorted: 'Multicolour',
    // Common hex values brands paste straight out of a design tool.
    '#000000': 'Black', '#ffffff': 'White', '#000080': 'Navy', '#ff0000': 'Red',
  },
  size: {
    'extra small': 'XS', 'x-small': 'XS', xsmall: 'XS',
    small: 'S', medium: 'M', med: 'M', large: 'L',
    'extra large': 'XL', 'x-large': 'XL', xlarge: 'XL',
    '2xl': 'XXL', '2x': 'XXL', 'xx-large': 'XXL',
    '3xl': 'XXXL', '3x': 'XXXL',
    onesize: 'One Size', 'one-size': 'One Size', os: 'One Size',
    'free size': 'One Size', universal: 'One Size',
  },
};

const clean = (v) => String(v ?? '').trim().toLowerCase().replace(/\s+/g, ' ');

/**
 * Resolve a supplied value against a vocabulary.
 * @returns {{status:'accepted'|'normalisable'|'unknown', canonical: string|null, via?: string}}
 */
export function normaliseValue(attribute, value) {
  const vocabulary = VOCABULARIES[attribute];
  if (!vocabulary) return { status: 'accepted', canonical: String(value ?? '') };

  const raw = String(value ?? '').trim();
  if (!raw) return { status: 'accepted', canonical: raw };

  // Already canonical, ignoring case.
  const exact = vocabulary.find((v) => clean(v) === clean(raw));
  if (exact) {
    return exact === raw
      ? { status: 'accepted', canonical: exact }
      : { status: 'normalisable', canonical: exact, via: 'casing' };
  }

  const synonym = SYNONYMS[attribute]?.[clean(raw)];
  if (synonym) return { status: 'normalisable', canonical: synonym, via: 'synonym' };

  // Numeric sizes are legitimate for footwear and trousers; a vocabulary of
  // letter sizes should not condemn "42" or "32/34".
  if (attribute === 'size' && /^\d+(\.\d+)?([/-]\d+)?$/.test(raw)) {
    return { status: 'accepted', canonical: raw };
  }

  return { status: 'unknown', canonical: null };
}

/** Which attributes a retailer constrains, given its profile. */
export function constrainedAttributes(profile) {
  return Object.keys(profile?.attributeVocabularies ?? {});
}

/**
 * Check every constrained attribute on a product.
 * @returns {{attribute: string, value: string, status: string, canonical: string|null, via?: string}[]}
 */
export function checkVocabulary(product, profile) {
  const constrained = profile?.attributeVocabularies ?? {};
  const out = [];

  for (const [attribute, enabled] of Object.entries(constrained)) {
    if (!enabled) continue;
    const value = product.attributes?.[attribute];
    if (value === undefined || value === null || String(value).trim() === '') continue;

    const result = normaliseValue(attribute, value);
    if (result.status === 'accepted') continue;
    out.push({ attribute, value: String(value), ...result });
  }

  return out;
}
