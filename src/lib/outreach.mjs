/**
 * Brand outreach.
 *
 * Roughly half of everything blocking a feed is information the brand never
 * sent, and no tool invents it. The bottleneck at that point is not detection,
 * it is the message: someone has to write to the brand and say precisely what
 * is missing, for which products, and why it matters.
 *
 * Doing that per product does not scale. This turns the whole backlog for a
 * brand into one message, grouped by what is needed rather than by product,
 * because "send us barcodes for these 6" is one action and six separate
 * emails is six.
 */
import { DEFECT_CLASSES, RESOLUTION } from './defects.mjs';

/**
 * Plain-language asks. The defect codes are ours; a brand should never have
 * to read them, so each maps to what we actually want them to do.
 */
const REQUESTS = {
  GTIN_MISSING: {
    ask: 'Barcodes (UPC or EAN)',
    why: 'Retailers match products by barcode and reject listings without one.',
  },
  GTIN_INVALID_CHECKSUM: {
    ask: 'Corrected barcodes',
    why: 'The barcodes supplied fail their check-digit validation, which means '
      + 'a digit is mistyped somewhere. Retailers reject these at ingest.',
  },
  IMAGE_MISSING: {
    ask: 'Product images',
    why: 'No image was supplied for these products.',
  },
  IMAGE_COUNT_LOW: {
    ask: 'Additional product images',
    why: 'This retailer requires more images than were supplied.',
  },
  MISSING_REQUIRED_ATTRIBUTE: {
    ask: 'Missing product attributes',
    why: 'This retailer will not list these categories without them.',
  },
  DESCRIPTION_TOO_SHORT: {
    ask: 'Fuller product descriptions',
    why: 'The descriptions supplied are below this retailer\'s minimum length.',
  },
  DESCRIPTION_MISMATCH: {
    ask: 'Corrected descriptions',
    why: 'The description supplied appears to describe a different product.',
  },
  PLACEHOLDER_TEXT: {
    ask: 'Final copy',
    why: 'These descriptions still contain placeholder or draft text.',
  },
  PRICE_INVALID: {
    ask: 'Valid prices',
    why: 'No usable price was supplied.',
  },
};

const fallbackRequest = (defect) => ({
  ask: DEFECT_CLASSES[defect]?.label ?? defect,
  why: '',
});

/**
 * Group a brand's blocked products by what needs to be supplied.
 * @returns {{brand: string, products: number, groups: object[]}}
 */
export function brandBacklog(brand, items) {
  const groups = new Map();

  for (const item of items) {
    const brandFindings = (item.findings ?? []).filter(
      (f) => DEFECT_CLASSES[f.defect]?.resolution === RESOLUTION.BRAND,
    );

    for (const f of brandFindings) {
      if (!groups.has(f.defect)) {
        groups.set(f.defect, {
          defect: f.defect,
          ...(REQUESTS[f.defect] ?? fallbackRequest(f.defect)),
          products: [],
        });
      }

      const group = groups.get(f.defect);
      // MISSING_REQUIRED_ATTRIBUTE fires once per attribute, so a product can
      // legitimately appear several times - merge those into one line.
      const existing = group.products.find((p) => p.id === item.id);
      const detail = f.attribute ?? null;

      if (existing) {
        if (detail && !existing.details.includes(detail)) existing.details.push(detail);
      } else {
        group.products.push({
          id: item.id,
          sku: item.sku ?? '',
          title: item.title,
          details: detail ? [detail] : [],
        });
      }
    }
  }

  const ordered = [...groups.values()].sort((a, b) => b.products.length - a.products.length);
  const affected = new Set(ordered.flatMap((g) => g.products.map((p) => p.id)));

  return { brand, products: affected.size, groups: ordered };
}

export const NO_BRAND = '(no brand supplied)';

/**
 * Every brand with a backlog, worst first.
 *
 * Products with no brand are bucketed too, but marked `emailable: false`.
 * They are not an outreach target - there is nobody to write to. They are an
 * internal blocker: until someone identifies the brand, those products cannot
 * be chased at all. Lumping them in produced a top-of-list "brand" holding 83
 * products addressed "Hi there", which is not a message anyone can send.
 */
export function allBacklogs(items) {
  const byBrand = new Map();

  for (const item of items) {
    const hasBrandWork = (item.findings ?? []).some(
      (f) => DEFECT_CLASSES[f.defect]?.resolution === RESOLUTION.BRAND,
    );
    if (!hasBrandWork) continue;

    const key = item.brand?.trim() || NO_BRAND;
    if (!byBrand.has(key)) byBrand.set(key, []);
    byBrand.get(key).push(item);
  }

  return [...byBrand.entries()]
    .map(([brand, items_]) => ({
      ...brandBacklog(brand, items_),
      totalProducts: items_.length,
      emailable: brand !== NO_BRAND,
      // Counted per brand, not feed-wide: telling one brand we fixed 111
      // issues when 4 of them were theirs is just wrong.
      autoFixable: items_.reduce(
        (n, it) => n + (it.findings ?? []).filter(
          (f) => DEFECT_CLASSES[f.defect]?.resolution === RESOLUTION.AUTO,
        ).length,
        0,
      ),
    }))
    .sort((a, b) => {
      // Unattributable products sink to the bottom - they need a different
      // action, not a bigger inbox.
      if (a.emailable !== b.emailable) return a.emailable ? -1 : 1;
      return b.products - a.products;
    });
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * Draft the message. Deliberately plain: no marketing tone, no apology, and
 * every ask paired with the products it applies to so nothing needs chasing
 * a second time.
 *
 * @param {{brand: string, products: number, groups: any[]}} backlog
 * @param {{ retailerName: string, autoFixed?: number, maxPerGroup?: number }} options
 */
export function draftEmail(backlog, { retailerName, autoFixed = 0, maxPerGroup = 8 } = {}) {
  const { brand, products, groups } = backlog;

  const subject = `Action needed: ${plural(products, 'product')} blocked from `
    + `${retailerName} listing`;

  const lines = [];
  lines.push(`Hi ${brand === NO_BRAND ? 'there' : brand},`);
  lines.push('');
  lines.push(
    `We're onboarding your catalogue to ${retailerName}. `
    + `${plural(products, 'product')} can't go live yet because some information `
    + `${products === 1 ? 'is' : 'is'} missing from the feed we received. `
    + 'Everything below needs to come from your side — we can\'t fill it in for you.',
  );
  lines.push('');

  groups.forEach((group, i) => {
    lines.push(`${i + 1}. ${group.ask} — ${plural(group.products.length, 'product')}`);
    if (group.why) lines.push(`   ${group.why}`);
    lines.push('');

    for (const p of group.products.slice(0, maxPerGroup)) {
      const ref = p.sku ? `${p.sku} — ` : '';
      const detail = p.details.length ? ` (${p.details.join(', ')})` : '';
      lines.push(`   • ${ref}${p.title}${detail}`);
    }

    const hidden = group.products.length - maxPerGroup;
    if (hidden > 0) lines.push(`   • …and ${plural(hidden, 'other product')} — full list attached`);
    lines.push('');
  });

  if (autoFixed > 0) {
    lines.push(
      `For context, we've already corrected ${plural(autoFixed, 'other issue')} `
      + 'on our side (formatting, promotional text in titles, insecure image URLs) '
      + 'so those don\'t need anything from you.',
    );
    lines.push('');
  }

  lines.push(
    'Once we have the above we can publish. Happy to take these in a spreadsheet '
    + 'or an updated export, whichever is easier.',
  );
  lines.push('');
  lines.push('Thanks,');
  lines.push('Catalog Operations');

  return { subject, body: lines.join('\n') };
}
