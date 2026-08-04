import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';

import { NextResponse } from 'next/server';

const GOLDEN = path.join(process.cwd(), 'data', 'golden', 'adjudicated.json');

const VERDICTS = ['true_positive', 'false_positive'] as const;
type Verdict = (typeof VERDICTS)[number];

async function readRulings(): Promise<Record<string, Verdict>> {
  if (!existsSync(GOLDEN)) return {};
  try {
    return JSON.parse(await readFile(GOLDEN, 'utf8'));
  } catch {
    return {};
  }
}

export async function GET() {
  return NextResponse.json({ rulings: await readRulings() });
}

/**
 * Record a human ruling on a flag the golden set never labelled.
 *
 * Read-modify-write of a single small JSON file. Fine for one operator, and
 * the honest limit of it is written down rather than pretended away: two
 * people adjudicating at once would race, and this would need a real store.
 */
export async function POST(request: Request) {
  let key = '';
  let verdict: string | null = null;

  try {
    const body = await request.json();
    key = String(body?.key ?? '');
    verdict = body?.verdict === null ? null : String(body?.verdict ?? '');
  } catch {
    return NextResponse.json({ error: 'Could not read the request body.' }, { status: 400 });
  }

  if (!key.includes(':')) {
    return NextResponse.json({ error: 'Expected a key of the form "<id>:<DEFECT>".' }, { status: 400 });
  }
  if (verdict !== null && !VERDICTS.includes(verdict as Verdict)) {
    return NextResponse.json(
      { error: `verdict must be one of ${VERDICTS.join(', ')}, or null to clear.` },
      { status: 400 },
    );
  }

  const rulings = await readRulings();
  if (verdict === null) delete rulings[key];
  else rulings[key] = verdict as Verdict;

  await mkdir(path.dirname(GOLDEN), { recursive: true });
  await writeFile(GOLDEN, JSON.stringify(rulings, null, 2));

  return NextResponse.json({ rulings, saved: key });
}
