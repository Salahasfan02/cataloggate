import { loadFeed, loadReview } from '@/lib/gate.mjs';
import { buildExport } from '@/lib/export.mjs';
import { RETAILER_IDS } from '@/lib/rules.mjs';
import { readDecisions, applyDecisions } from '@/lib/decisions.mjs';
import { readImageCache } from '@/lib/images.mjs';
import { readMappings } from '@/lib/mappings.mjs';

const KINDS = ['corrected', 'findings', 'changes'] as const;
type Kind = (typeof KINDS)[number];

export async function GET(request: Request) {
  const url = new URL(request.url);
  const retailer = url.searchParams.get('retailer') ?? 'amazon';
  const kind = (url.searchParams.get('kind') ?? 'corrected') as Kind;

  if (!RETAILER_IDS.includes(retailer)) {
    return new Response(`Unknown retailer: ${retailer}`, { status: 400 });
  }
  if (!KINDS.includes(kind)) {
    return new Response(`Unknown export kind: ${kind}`, { status: 400 });
  }

  const { products: raw } = await loadFeed();

  // Fixes an operator already accepted are part of the product now. Exporting
  // without them re-reported defects that had been dealt with, and shipped a
  // "corrected" feed that ignored the corrections a human actually approved.
  const decisions = await readDecisions();
  const products = applyDecisions(raw, retailer, decisions);

  // Null when no review has been saved, in which case the export covers the
  // deterministic layer only - which is exactly what the UI says it does.
  const aiFindings = (await loadReview()) as Record<string, unknown[]> | null;
  const imageChecks = await readImageCache();
  // Every signal the queue applies has to reach the export too, or the file
  // disagrees with the screen it was downloaded from.
  const categoryMap = ((await readMappings()) as any)[retailer] ?? null;
  const { filename, body } = buildExport(products, retailer, kind, { aiFindings, imageChecks, categoryMap });

  return new Response(body, {
    headers: {
      // text/csv + attachment so the browser downloads rather than renders.
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Cache-Control': 'no-store',
    },
  });
}
