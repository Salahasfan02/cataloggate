import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';

import { loadFeed } from '@/lib/gate.mjs';
import { DEFECT_CLASSES } from '@/lib/defects.mjs';
import AdjudicateClient from './AdjudicateClient';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'CatalogGate — adjudicate flags' };

const ROOT = process.cwd();

async function readJson(file: string) {
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch {
    return null;
  }
}

export default async function AdjudicatePage() {
  const unverified = await readJson(path.join(ROOT, 'data', 'eval', 'unverified-flags.json'));
  const rulings = (await readJson(path.join(ROOT, 'data', 'golden', 'adjudicated.json'))) ?? {};
  const { products, seed } = await loadFeed();

  // Flags collected against an older feed cannot be trusted: product ids
  // survive a rebuild but their text does not, so the evidence quote may no
  // longer appear anywhere in the listing shown beside it.
  const stale = Boolean(unverified) && unverified.feedSeed !== seed;

  const byId = new Map(products.map((p: any) => [p.id, p]));
  const defects = DEFECT_CLASSES as Record<string, { label?: string }>;

  const flags = (unverified?.flags ?? []).map((f: any) => {
    const p: any = byId.get(f.id);
    return {
      ...f,
      key: `${f.id}:${f.defect}`,
      label: defects[f.defect]?.label ?? f.defect,
      title: p?.title ?? '(product not in current feed)',
      category: p?.category ?? '',
      description: p?.description ?? '',
    };
  });

  return (
    <div className="wrap">
      <header className="top">
        <h1>Adjudicate flags</h1>
        <p>
          Findings the reviewer raised that the golden set never labelled. Strict
          scoring counts every one of these against precision — ruling on them is
          how the golden set grows.
        </p>
        <div className="tabs">
          <a href="/" className="tab">← Back to the queue</a>
        </div>
      </header>

      {!unverified && (
        <div className="note">
          No eval run found. Run <code>npm run eval -- --reviewer keyword</code> (no API
          key needed) to generate flags to rule on.
        </div>
      )}

      {unverified && flags.length === 0 && (
        <div className="note">
          <strong>Nothing to adjudicate.</strong> The last run
          {unverified.reviewer ? ` (${unverified.reviewer})` : ''} produced no findings
          outside the golden set — every flag it raised was already a labelled defect.
        </div>
      )}

      {stale && flags.length > 0 && (
        <div className="note error">
          <strong>These flags are from a different feed.</strong> They were collected
          against seed <code>{String(unverified.feedSeed ?? 'unknown')}</code>, but the
          current feed is seed <code>{String(seed)}</code>. Product ids survive a
          rebuild while their text does not, so the quotes below may not match the
          listings they are shown against — ruling on them would put wrong labels into
          the golden set. Re-run the eval first.
        </div>
      )}

      {flags.length > 0 && !stale && (
        <AdjudicateClient flags={flags} initialRulings={rulings} />
      )}
    </div>
  );
}
