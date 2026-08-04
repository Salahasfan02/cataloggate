import { NextResponse } from 'next/server';

import { readMappings, saveMapping, clearMapping } from '@/lib/mappings.mjs';
import { RETAILER_IDS } from '@/lib/rules.mjs';
import { invalidateFeedCache } from '@/lib/gate.mjs';

export async function GET(request: Request) {
  const retailer = new URL(request.url).searchParams.get('retailer');
  const all = await readMappings();
  return NextResponse.json({ mappings: retailer ? (all[retailer] ?? {}) : all });
}

/** Confirm a mapping. Stored once, reused for every future upload. */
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
    const mapping = await saveMapping(body);
    invalidateFeedCache();
    return NextResponse.json({ mapping });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Could not save the mapping.' },
      { status: 400 },
    );
  }
}

export async function DELETE(request: Request) {
  const params = new URL(request.url).searchParams;
  const retailer = params.get('retailer') ?? '';
  const source = params.get('source') ?? '';

  if (!retailer || !source) {
    return NextResponse.json({ error: 'Pass retailer and source.' }, { status: 400 });
  }

  const result = await clearMapping({ retailer, source });
  if (!result.cleared) return NextResponse.json({ error: 'No such mapping.' }, { status: 404 });

  invalidateFeedCache();
  return NextResponse.json({ cleared: true });
}
