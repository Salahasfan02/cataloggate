import { NextResponse } from 'next/server';

import { importProducts } from '@/lib/import.mjs';
import { addBatch, removeBatch, listBatches } from '@/lib/batches.mjs';
import { invalidateFeedCache } from '@/lib/gate.mjs';

type ImportResult = {
  products: any[];
  warnings: string[];
  format: string | null;
  error?: string;
};

/** Batches currently in the catalogue. */
export async function GET() {
  return NextResponse.json({ batches: await listBatches() });
}

/**
 * Commit an upload into the working feed.
 *
 * Parsing is shared with /api/check, which previews without saving. This one
 * writes, so it is the only place products actually enter the catalogue.
 */
export async function POST(request: Request) {
  let text = '';
  let label: string | undefined;
  let filename: string | undefined;

  try {
    const body = await request.json();
    text = String(body?.text ?? '');
    label = body?.label ? String(body.label) : undefined;
    filename = body?.filename ? String(body.filename) : undefined;
  } catch {
    return NextResponse.json({ error: 'Could not read the request body.' }, { status: 400 });
  }

  const parsed = importProducts(text) as ImportResult;
  if (parsed.error) {
    return NextResponse.json({ error: parsed.error, warnings: parsed.warnings }, { status: 400 });
  }
  if (parsed.products.length === 0) {
    return NextResponse.json({ error: 'No products found to import.' }, { status: 400 });
  }

  try {
    const { batch } = await addBatch(parsed.products, {
      label, filename, format: parsed.format ?? undefined,
    });
    // The feed is cached in-process; without this the queue would keep
    // serving the pre-import catalogue until the server restarted.
    invalidateFeedCache();

    return NextResponse.json({ batch, warnings: parsed.warnings, imported: batch.productCount });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Import failed.' },
      { status: 500 },
    );
  }
}

/** Undo an import. */
export async function DELETE(request: Request) {
  const batchId = new URL(request.url).searchParams.get('batch');
  if (!batchId) {
    return NextResponse.json({ error: 'Which batch? Pass ?batch=<id>.' }, { status: 400 });
  }

  const result = await removeBatch(batchId);
  if (!result.removed) {
    return NextResponse.json({ error: result.reason }, { status: 404 });
  }

  invalidateFeedCache();
  return NextResponse.json({ removed: batchId, batches: await listBatches() });
}
