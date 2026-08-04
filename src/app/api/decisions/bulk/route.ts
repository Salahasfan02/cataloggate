import { NextResponse } from 'next/server';

import { recordManyDecisions, clearRetailerDecisions, readDecisions, applyDecisions } from '@/lib/decisions.mjs';
import { RETAILER_IDS, runFeed, findDuplicateSkus, runRules } from '@/lib/rules.mjs';
import { proposeFixes } from '@/lib/autofix.mjs';
import { RESOLUTION } from '@/lib/defects.mjs';
import { invalidateFeedCache, loadFeed } from '@/lib/gate.mjs';
import { readImageCache } from '@/lib/images.mjs';
import { readMappings } from '@/lib/mappings.mjs';

/**
 * Accept every automatable fix for a retailer in one action.
 *
 * Only `auto` resolutions are taken. Operator and brand decisions are left
 * alone on purpose: the whole point of the routing is that those need a
 * person, and a bulk button that quietly accepted them would undo that.
 *
 * Proposals are computed here, never sent by the client, for the same reason
 * the single-decision endpoint does it — the replacement value has to come
 * from the engine.
 */
export async function POST(request: Request) {
  let retailer = '';
  try {
    const body = await request.json();
    retailer = String(body?.retailer ?? '');
  } catch {
    return NextResponse.json({ error: 'Could not read the request body.' }, { status: 400 });
  }

  if (!RETAILER_IDS.includes(retailer)) {
    return NextResponse.json({ error: `Unknown retailer: ${retailer}` }, { status: 400 });
  }

  const { products: raw } = await loadFeed();
  const imageChecks = await readImageCache();
  const categoryMap = ((await readMappings()) as any)[retailer] ?? null;

  // Apply decisions already made, so this only proposes what is still open.
  const decisions = await readDecisions();
  const products = applyDecisions(raw, retailer, decisions);
  const duplicateSkus = findDuplicateSkus(products);

  const entries: any[] = [];
  for (const product of products) {
    const findings = runRules(product, retailer, { duplicateSkus, imageChecks, categoryMap });
    for (const p of proposeFixes(product, findings, retailer)) {
      if (p.resolution !== RESOLUTION.AUTO) continue;
      entries.push({
        productId: product.id, defect: p.defect, field: p.field, from: p.from, to: p.to,
      });
    }
  }

  const { saved } = await recordManyDecisions(retailer, entries);
  invalidateFeedCache();

  // Report the effect, not the intent: how many findings actually went away.
  const after = await readDecisions();
  const fixedProducts = applyDecisions(raw, retailer, after);
  const before = runFeed(products, retailer, { imageChecks, categoryMap })
    .reduce((n: number, r: any) => n + r.findings.length, 0);
  const now = runFeed(fixedProducts, retailer, { imageChecks, categoryMap })
    .reduce((n: number, r: any) => n + r.findings.length, 0);

  return NextResponse.json({
    accepted: saved,
    findingsBefore: before,
    findingsAfter: now,
    resolved: before - now,
  });
}

/** Undo every decision for a retailer. */
export async function DELETE(request: Request) {
  const retailer = new URL(request.url).searchParams.get('retailer') ?? '';
  if (!RETAILER_IDS.includes(retailer)) {
    return NextResponse.json({ error: `Unknown retailer: ${retailer}` }, { status: 400 });
  }

  const { cleared } = await clearRetailerDecisions(retailer);
  invalidateFeedCache();
  return NextResponse.json({ cleared });
}
