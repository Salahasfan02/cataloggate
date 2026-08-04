import { NextResponse } from 'next/server';

import { importProducts } from '@/lib/import.mjs';
import { runRules, findDuplicateSkus, verdictFor, RETAILER_IDS, RETAILERS } from '@/lib/rules.mjs';
import { proposeFixes } from '@/lib/autofix.mjs';
import { DEFECT_CLASSES, RESOLUTION } from '@/lib/defects.mjs';
import { readImageCache } from '@/lib/images.mjs';
import { readMappings } from '@/lib/mappings.mjs';

/**
 * Check submitted products against every retailer at once.
 *
 * Judging against all three in one pass is the point: a brand's first question
 * is never "does this pass Amazon", it is "where can I actually sell this".
 */

// The domain layer is plain ESM so the CLI scripts and the app can share it.
// TypeScript infers structural unions from those modules that are awkward to
// index, so the boundary is narrowed once here rather than at every use.
type ImportResult = {
  products: any[];
  warnings: string[];
  format: string | null;
  error?: string;
};

const retailerProfiles = RETAILERS as Record<string, { name: string }>;
const defectMeta = DEFECT_CLASSES as Record<string, { resolution?: string }>;
export async function POST(request: Request) {
  let text = '';
  try {
    const body = await request.json();
    text = String(body?.text ?? '');
  } catch {
    return NextResponse.json({ error: 'Could not read the request body.' }, { status: 400 });
  }

  const imported = importProducts(text) as ImportResult;
  if (imported.error) {
    return NextResponse.json(
      { error: imported.error, format: imported.format, warnings: imported.warnings },
      { status: 200 },
    );
  }

  const { products, warnings, format } = imported;

  // Uniqueness is a property of the batch, so it is computed across whatever
  // was submitted rather than per product.
  const duplicateSkus = findDuplicateSkus(products);

  // This route predates image validation and was still checking URLs as
  // strings only, so the import preview silently skipped every size and
  // reachability rule that the queue applies.
  const imageChecks = await readImageCache();
  const mappings = (await readMappings()) as Record<string, any>;

  const results = products.map((product: any) => {
    const retailers: Record<string, unknown> = {};

    for (const id of RETAILER_IDS) {
      const findings = runRules(product, id, {
        duplicateSkus, imageChecks, categoryMap: mappings[id] ?? null,
      });
      retailers[id] = {
        name: retailerProfiles[id].name,
        verdict: verdictFor(findings),
        findings: findings.map((f: any) => ({
          ...f,
          resolution: defectMeta[f.defect]?.resolution ?? RESOLUTION.OPERATOR,
        })),
        proposals: proposeFixes(product, findings, id),
      };
    }

    return { product, retailers };
  });

  return NextResponse.json({
    format,
    warnings,
    count: products.length,
    retailerIds: RETAILER_IDS,
    results,
  });
}
