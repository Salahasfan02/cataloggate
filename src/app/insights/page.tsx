import { buildQueue } from '@/lib/gate.mjs';
import { brandStats, defectStats, summarise } from '@/lib/analytics.mjs';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'CatalogGate — recurring problems' };

const pct = (v: number) => `${Math.round(v * 100)}%`;

export default async function InsightsPage({
  searchParams,
}: {
  searchParams: Promise<{ retailer?: string }>;
}) {
  const { retailer = 'amazon' } = await searchParams;
  const queue = await buildQueue(retailer);

  const brands = brandStats(queue.items);
  const defects = defectStats(queue.items);
  const summary = summarise(queue.items, brands, defects);

  // Only brands with a repeating pattern are worth a conversation; the rest
  // are one-off fixes and belong in the queue, not here.
  //
  // The unbranded bucket is pulled out separately. It ranks first on every
  // volume measure and is the one row nobody can act on - there is no brand
  // to call. Leaving it at the top of a table headed "worth a conversation"
  // buries the fifteen rows that are.
  const patterned = brands.filter((b: any) => b.systemic.length > 0);
  const unbranded = patterned.find((b: any) => b.brand === '(no brand supplied)') ?? null;
  const offenders = patterned
    .filter((b: any) => b.brand !== '(no brand supplied)')
    .slice(0, 15);

  return (
    <div className="wrap">
      <header className="top">
        <h1>Recurring problems</h1>
        <p>
          Which brands cause the most work, and which of their problems repeat.
          A defect on most of a brand&rsquo;s catalogue is a broken export template,
          not a slip &mdash; and one conversation fixes it for good.
        </p>
        <div className="tabs">
          <a href="/" className="tab">← Back to the queue</a>
          {queue.retailers.map((r: any) => (
            <a
              key={r.id}
              href={`/insights?retailer=${r.id}`}
              className={`tab${r.id === queue.retailer.id ? ' active' : ''}`}
            >
              {r.name}
            </a>
          ))}
        </div>
      </header>

      <div className="kpis">
        <div className="kpi">
          <div className="v">{summary.systemicBrands}</div>
          <div className="k">Brands with a pattern</div>
          <div className="sub">of {summary.brands} sending products</div>
        </div>
        <div className="kpi fix">
          <div className="v">{summary.productsWithSystemic}</div>
          <div className="k">Products affected</div>
          <div className="sub">would stop failing if fixed at source</div>
        </div>
        <div className="kpi">
          <div className="v">{summary.topDefect?.products ?? 0}</div>
          <div className="k">Most common defect</div>
          <div className="sub mono">{summary.topDefect?.defect ?? '—'}</div>
        </div>
        <div className="kpi auto">
          <div className="v">{summary.concentrated}</div>
          <div className="k">One-conversation fixes</div>
          <div className="sub">defects concentrated in ≤3 brands</div>
        </div>
      </div>

      {unbranded && (
        <div className="note">
          <strong>{unbranded.products} products carry no brand at all</strong>, causing{' '}
          {unbranded.findings} findings. They top every ranking below on volume and are
          the one group nobody can chase — identifying the brand on them is an internal
          job, and it blocks everything else for those products.
        </div>
      )}

      <h2 className="section-title">Brands worth a conversation</h2>
      {offenders.length === 0 ? (
        <p className="muted empty">No brand shows a repeating pattern for this retailer.</p>
      ) : (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Brand</th>
                <th className="num">Products</th>
                <th className="num">Findings</th>
                <th className="num">Per product</th>
                <th>Repeating problems</th>
              </tr>
            </thead>
            <tbody>
              {offenders.map((b: any) => (
                <tr key={b.brand}>
                  <td className="row-title">{b.brand}</td>
                  <td className="num">{b.products}</td>
                  <td className="num">{b.findings}</td>
                  <td className="num">{b.findingsPerProduct.toFixed(1)}</td>
                  <td>
                    <div className="chips">
                      {b.systemic.map((d: any) => (
                        <span key={d.defect} className={`pill ${d.resolution}`} title={d.label}>
                          {d.defect} {pct(d.share)}
                        </span>
                      ))}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="muted" style={{ fontSize: 12 }}>
        &ldquo;Repeating&rdquo; means the defect appears on at least half that
        brand&rsquo;s products.
      </p>

      <h2 className="section-title">Every defect, by how much work it causes</h2>
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>Defect</th>
              <th className="num">Products</th>
              <th className="num">Brands</th>
              <th className="num">Share of feed</th>
              <th>Owner</th>
            </tr>
          </thead>
          <tbody>
            {defects.map((d: any) => (
              <tr key={d.defect}>
                <td>
                  <span className="row-title mono">{d.defect}</span>
                  <div className="muted" style={{ fontSize: 11.5 }}>
                    {d.label}
                    {d.concentrated && (
                      <span className="applied"> · concentrated — one conversation</span>
                    )}
                  </div>
                </td>
                <td className="num">{d.products}</td>
                <td className="num">{d.brands}</td>
                <td className="num">{pct(d.share)}</td>
                <td>
                  <span className={`pill ${d.resolution}`}>{d.resolution}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
