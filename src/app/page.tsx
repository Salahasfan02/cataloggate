import { buildQueue, brandOutreach } from '@/lib/gate.mjs';
import QueueClient from './QueueClient';
import BulkActions from './BulkActions';

export const dynamic = 'force-dynamic';

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ retailer?: string }>;
}) {
  const { retailer = 'amazon' } = await searchParams;
  const queue = await buildQueue(retailer);
  const outreach = brandOutreach(queue.items);

  const { verdicts, impact, meta } = queue;
  const total = meta.total;
  const pctOf = (n: number) => `${((n / total) * 100).toFixed(0)}%`;

  return (
    <div className="wrap">
      <header className="top">
        <h1>CatalogGate</h1>
        <p>
          Pre-publish QA gate &middot; {total} products &middot;{' '}
          {meta.baseCount} generated
          {meta.importedCount > 0
            ? ` + ${meta.importedCount} imported`
            : ''}
          {' '}&middot; seed {meta.seed}
        </p>
        <div className="tabs">
          {queue.retailers.map((r) => (
            <a
              key={r.id}
              href={`/?retailer=${r.id}`}
              className={`tab${r.id === queue.retailer.id ? ' active' : ''}`}
            >
              {r.name}
            </a>
          ))}
          <span style={{ flex: 1 }} />
          <a href="/import" className="tab accent">↑ Import products</a>
          <a href={`/insights?retailer=${queue.retailer.id}`} className="tab">Recurring problems →</a>
          <a href={`/outreach?retailer=${queue.retailer.id}`} className="tab">Brand outreach →</a>
          <a href={`/mapping?retailer=${queue.retailer.id}`} className="tab">Category mapping →</a>
          <a href="/adjudicate" className="tab">Adjudicate →</a>
        </div>
      </header>

      <p className="muted" style={{ marginTop: 0 }}>{queue.retailer.notes}</p>

      {!queue.aiReviewed && (
        <div className="note">
          <strong>Deterministic findings only.</strong> The semantic review layer has not been
          run against this feed yet, so nothing here reflects keyword stuffing, category
          mismatches, contradictory attributes or prohibited health claims. Run{' '}
          <code>npm run eval -- --reviewer v2 --provider ollama</code> to populate it.
        </div>
      )}

      {!queue.imageCoverage.complete && (
        <div className="note">
          <strong>
            {queue.imageCoverage.checked === 0
              ? 'Images have not been fetched.'
              : `Image checks cover ${queue.imageCoverage.checked} of `
                + `${queue.imageCoverage.total} URLs.`}
          </strong>{' '}
          Until an image is actually fetched, nothing is known about whether it
          loads or how large it is — so those rules stay silent rather than
          passing it. Run <code>npm run images:check</code>.
        </div>
      )}

      {queue.aiReviewed && !queue.coverage.complete && (
        <div className="note">
          <strong>
            Semantic review covers {queue.coverage.reviewed} of {queue.coverage.total} products.
          </strong>{' '}
          An eval run reviews a sample, so the remaining{' '}
          {queue.coverage.total - queue.coverage.reviewed} are counted as{' '}
          <span className="pill unreviewed">unreviewed</span> rather than passed — nothing
          is called clean on a check that never ran against it. Drop{' '}
          <code>--limit</code> to review the whole feed.
        </div>
      )}

      <div className="kpis">
        {queue.aiReviewed ? (
          <div className="kpi pass">
            <div className="v">{verdicts.pass}</div>
            <div className="k">Pass</div>
            <div className="sub">
              {pctOf(verdicts.pass)} ready to publish
              {verdicts.unreviewed > 0 && ` · ${verdicts.unreviewed} unreviewed`}
            </div>
          </div>
        ) : (
          <div className="kpi unreviewed">
            <div className="v">{verdicts.unreviewed}</div>
            <div className="k">Unreviewed</div>
            <div className="sub">clean structurally, semantic layer not run</div>
          </div>
        )}
        <div className="kpi fix">
          <div className="v">{verdicts.fix}</div>
          <div className="k">Fix</div>
          <div className="sub">{pctOf(verdicts.fix)} correctable</div>
        </div>
        <div className="kpi block">
          <div className="v">{verdicts.block}</div>
          <div className="k">Block</div>
          <div className="sub">{pctOf(verdicts.block)} cannot publish</div>
        </div>
        <div className="kpi auto">
          <div className="v">{impact.autoCleared}</div>
          <div className="k">Auto-cleared</div>
          <div className="sub">
            of {impact.byResolution.before.auto} automatable, in {impact.passes} passes
          </div>
        </div>
      </div>

      <div className="bar" title="clean / fix / block">
        <span
          style={{
            width: pctOf(verdicts.pass + verdicts.unreviewed),
            background: queue.aiReviewed ? 'var(--pass)' : 'var(--muted)',
          }}
        />
        <span style={{ width: pctOf(verdicts.fix), background: 'var(--fix)' }} />
        <span style={{ width: pctOf(verdicts.block), background: 'var(--block)' }} />
      </div>

      <div className="kpis">
        <div className="kpi">
          <div className="v">{impact.byResolution.before.auto}</div>
          <div className="k">Automatable</div>
          <div className="sub">deterministic rewrite, safe in bulk</div>
        </div>
        <div className="kpi">
          <div className="v">{impact.byResolution.before.operator}</div>
          <div className="k">Operator decision</div>
          <div className="sub">data is present, judgement required</div>
        </div>
        <div className="kpi">
          <div className="v">{impact.byResolution.before.brand}</div>
          <div className="k">Blocked on brand</div>
          <div className="sub">information absent from the feed</div>
        </div>
        <div className="kpi">
          <div className="v">
            {impact.findings.before} &rarr; {impact.findings.after}
          </div>
          <div className="k">Findings after auto-fix</div>
          <div className="sub">{impact.reductionPct}% of total resolved</div>
        </div>
      </div>

      <h2 className="section-title">Apply fixes</h2>
      <BulkActions
        retailer={queue.retailer.id}
        automatable={impact.byResolution.before.auto}
        accepted={queue.decisionCounts.accepted}
      />

      <h2 className="section-title">Export</h2>
      <div className="exports">
        <a className="btn primary" href={`/api/export?retailer=${queue.retailer.id}&kind=corrected`}>
          Corrected feed (CSV)
        </a>
        <a className="btn" href={`/api/export?retailer=${queue.retailer.id}&kind=changes`}>
          Change log ({impact.autoCleared} rewrites)
        </a>
        <a className="btn" href={`/api/export?retailer=${queue.retailer.id}&kind=findings`}>
          All findings ({impact.findings.before})
        </a>
        <span className="muted" style={{ fontSize: 12, alignSelf: 'center' }}>
          Corrected applies every <span className="pill auto">auto</span> fix and leaves
          operator and brand decisions untouched
          {queue.aiReviewed
            ? '.'
            : ' — deterministic layer only, since the semantic review has not been run.'}
        </span>
      </div>

      <QueueClient items={queue.items} retailer={queue.retailer.id} />

      <h2 className="section-title">Brand outreach &mdash; what only the brand can supply</h2>
      <div className="table-scroll">
      <table>
        <thead>
          <tr>
            <th>Brand</th>
            <th className="num">Products</th>
            <th className="num">Findings</th>
            <th>Missing</th>
          </tr>
        </thead>
        <tbody>
          {outreach.slice(0, 12).map((b) => (
            <tr key={b.brand}>
              <td className="row-title">{b.brand}</td>
              <td className="num">{b.products}</td>
              <td className="num">{b.findings}</td>
              <td className="muted mono">
                {(Object.entries(b.defects) as [string, number][])
                  .sort((a, z) => z[1] - a[1])
                  .map(([d, n]) => `${d}×${n}`)
                  .join('  ')}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>
      <p className="muted" style={{ fontSize: 12 }}>
        {outreach.length} brands have at least one product blocked on information they
        alone can provide.
      </p>
    </div>
  );
}
