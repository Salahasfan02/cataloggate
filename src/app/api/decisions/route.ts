import { NextResponse } from 'next/server';

import { readDecisions, recordDecision, clearDecision } from '@/lib/decisions.mjs';
import { RETAILER_IDS, runRules, findDuplicateSkus } from '@/lib/rules.mjs';
import { proposeFixes } from '@/lib/autofix.mjs';
import { invalidateFeedCache, loadFeed } from '@/lib/gate.mjs';

/**
 * Recompute the proposal server-side instead of trusting the client's copy.
 *
 * The client used to post the replacement value along with the decision,
 * which meant anything reaching this endpoint could write arbitrary content
 * into the catalogue - a mangled value in a test went straight through and
 * would have been applied to the feed. The client now says only WHICH fix it
 * is accepting; the server derives what that fix actually changes.
 */
async function resolveProposal(retailer: string, productId: string, defect: string) {
  const { products } = await loadFeed();
  const product = products.find((p: any) => p.id === productId);
  if (!product) return { error: `No product "${productId}".` };

  const duplicateSkus = findDuplicateSkus(products);
  const findings = runRules(product, retailer, { duplicateSkus });
  const proposal = proposeFixes(product, findings, retailer)
    .find((p: any) => p.defect === defect);

  if (!proposal) {
    return { error: `No current proposal for ${defect} on ${productId} at ${retailer}.` };
  }
  return { proposal };
}

export async function GET(request: Request) {
  const retailer = new URL(request.url).searchParams.get('retailer');
  const all = await readDecisions();
  return NextResponse.json({ decisions: retailer ? (all[retailer] ?? {}) : all });
}

/** Record an accept or reject on one proposed fix. */
export async function POST(request: Request) {
  let body: any;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Could not read the request body.' }, { status: 400 });
  }

  if (!RETAILER_IDS.includes(body?.retailer)) {
    return NextResponse.json({ error: `Unknown retailer: ${body?.retailer}` }, { status: 400 });
  }

  try {
    const { retailer, productId, defect, verdict } = body ?? {};

    // Rejections change nothing, so they need no proposal to resolve.
    let field: string | undefined;
    let from: unknown;
    let to: unknown;

    if (verdict === 'accepted') {
      const resolved = await resolveProposal(retailer, productId, defect);
      if (resolved.error) return NextResponse.json({ error: resolved.error }, { status: 400 });
      ({ field, from, to } = resolved.proposal as any);
    }

    const decision = await recordDecision({ retailer, productId, defect, verdict, field, from, to });
    // The queue caches the feed in-process and accepted fixes change it.
    invalidateFeedCache();
    return NextResponse.json({ decision });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Could not save the decision.' },
      { status: 400 },
    );
  }
}

/** Undo a ruling, restoring the original value. */
export async function DELETE(request: Request) {
  const params = new URL(request.url).searchParams;
  const retailer = params.get('retailer') ?? '';
  const productId = params.get('productId') ?? '';
  const defect = params.get('defect') ?? '';

  if (!retailer || !productId || !defect) {
    return NextResponse.json(
      { error: 'Pass retailer, productId and defect.' },
      { status: 400 },
    );
  }

  const result = await clearDecision({ retailer, productId, defect });
  if (!result.cleared) {
    return NextResponse.json({ error: 'No such decision.' }, { status: 404 });
  }

  invalidateFeedCache();
  return NextResponse.json({ cleared: true });
}
