'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';

type Finding = {
  defect: string;
  label?: string;
  message?: string;
  severity: 'block' | 'fix';
  layer: 'rule' | 'ai';
  field?: string;
  evidence?: string;
  confidence?: number;
};

type Proposal = {
  defect: string;
  field: string;
  from: unknown;
  to: unknown;
  confidence: number;
  rationale: string;
  resolution: 'auto' | 'operator' | 'brand';
};

type Decision = { verdict: 'accepted' | 'rejected'; field: string | null; at: string };

type Item = {
  id: string;
  title: string;
  brand: string;
  sku: string;
  category: string;
  source: string;
  image: string | null;
  price: number;
  gtin: string;
  verdict: 'pass' | 'fix' | 'block' | 'unreviewed';
  findings: Finding[];
  proposals: Proposal[];
  counts: { auto: number; operator: number; brand: number };
  decisions: Record<string, Decision>;
};

type SortKey = 'verdict' | 'findings' | 'title' | 'brand';

const PAGE_SIZE = 50;

/** Worst first — an operator opens this to find what is broken. */
const VERDICT_ORDER: Record<string, number> = { block: 0, fix: 1, unreviewed: 2, pass: 3 };

const show = (v: unknown) =>
  Array.isArray(v) ? v.join('\n') : v === '' || v == null ? '(empty)' : String(v);

export default function QueueClient({ items, retailer }: { items: Item[]; retailer: string }) {
  const router = useRouter();

  const [verdict, setVerdict] = useState<'all' | 'block' | 'fix' | 'pass' | 'unreviewed'>('block');
  const [lane, setLane] = useState<'all' | 'auto' | 'operator' | 'brand'>('all');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'verdict', dir: 1 });
  const [page, setPage] = useState(0);

  const [openId, setOpenId] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const drawerRef = useRef<HTMLElement | null>(null);
  // Returning focus to the row that opened the drawer keeps keyboard users
  // where they were instead of dumping them at the top of the document.
  const openerRef = useRef<HTMLElement | null>(null);

  // Both states coexist when a review covers only part of the feed, so offer
  // whichever tabs actually have rows behind them.
  const cleanFilters = [
    ...(items.some((i) => i.verdict === 'pass') ? ['pass' as const] : []),
    ...(items.some((i) => i.verdict === 'unreviewed') ? ['unreviewed' as const] : []),
  ];

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const rows = items.filter((it) => {
      if (verdict !== 'all' && it.verdict !== verdict) return false;
      if (lane !== 'all' && it.counts[lane] === 0) return false;
      if (!q) return true;
      return (
        it.title.toLowerCase().includes(q)
        || it.brand.toLowerCase().includes(q)
        || it.sku.toLowerCase().includes(q)
        || it.id.toLowerCase().includes(q)
        || it.category.toLowerCase().includes(q)
      );
    });

    const cmp = (a: Item, b: Item) => {
      switch (sort.key) {
        case 'findings': return a.findings.length - b.findings.length;
        case 'title': return a.title.localeCompare(b.title);
        case 'brand': return (a.brand || '~').localeCompare(b.brand || '~');
        default: return VERDICT_ORDER[a.verdict] - VERDICT_ORDER[b.verdict];
      }
    };
    return [...rows].sort((a, b) => cmp(a, b) * sort.dir);
  }, [items, verdict, lane, query, sort]);

  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, pageCount - 1);
  const visible = filtered.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE);

  // Any change to what is being listed should put you back on page one.
  useEffect(() => { setPage(0); }, [verdict, lane, query, sort]);

  const open = openId ? items.find((i) => i.id === openId) ?? null : null;

  const closeDrawer = useCallback(() => {
    setOpenId(null);
    openerRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!open) return undefined;
    drawerRef.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') closeDrawer(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, closeDrawer]);

  async function rule(item: Item, proposal: Proposal, next: 'accepted' | 'rejected' | null) {
    const key = `${item.id}:${proposal.defect}`;
    setSaving(key);
    setError(null);

    try {
      const res = next === null
        ? await fetch(
          `/api/decisions?retailer=${retailer}&productId=${encodeURIComponent(item.id)}`
          + `&defect=${encodeURIComponent(proposal.defect)}`,
          { method: 'DELETE' },
        )
        : await fetch('/api/decisions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          // Only WHICH fix is being accepted. The server recomputes what that
          // fix actually changes, so the replacement value is never client-supplied.
          body: JSON.stringify({
            retailer,
            productId: item.id,
            defect: proposal.defect,
            verdict: next,
          }),
        });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error ?? 'Could not save that decision');

      // The server re-runs the rules with the fix applied, so the verdict and
      // the finding list both change. Refetch rather than guess locally.
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save that decision');
    } finally {
      setSaving(null);
    }
  }

  function toggleSort(key: SortKey) {
    setSort((s) => (s.key === key ? { key, dir: s.dir === 1 ? -1 : 1 } : { key, dir: 1 }));
  }

  const sortIndicator = (key: SortKey) =>
    (sort.key === key ? (sort.dir === 1 ? ' ▲' : ' ▼') : '');

  const accepted = items.reduce(
    (n, it) => n + Object.values(it.decisions).filter((d) => d.verdict === 'accepted').length,
    0,
  );

  return (
    <>
      <h2 className="section-title" id="queue-heading">
        Review queue &mdash; {filtered.length} of {items.length}
        {accepted > 0 && (
          <span className="muted">
            {' '}&middot; {accepted} {accepted === 1 ? 'fix' : 'fixes'} applied
          </span>
        )}
      </h2>

      {error && <div className="note error" role="alert">{error}</div>}

      <div className="filters">
        <div className="tabs" role="group" aria-label="Filter by verdict">
          {(['block', 'fix', ...cleanFilters, 'all'] as const).map((v) => (
            <button
              key={v}
              className={`tab${verdict === v ? ' active' : ''}`}
              aria-pressed={verdict === v}
              onClick={() => setVerdict(v)}
            >
              {v}
            </button>
          ))}
        </div>

        <div className="tabs" role="group" aria-label="Filter by who can resolve">
          {(['all', 'auto', 'operator', 'brand'] as const).map((l) => (
            <button
              key={l}
              className={`tab${lane === l ? ' active' : ''}`}
              aria-pressed={lane === l}
              onClick={() => setLane(l)}
            >
              {l === 'all' ? 'any owner' : l}
            </button>
          ))}
        </div>

        <label className="search">
          <span className="sr-only">Search products</span>
          <input
            type="search"
            value={query}
            placeholder="Search title, brand, SKU…"
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
      </div>

      {filtered.length === 0 ? (
        <p className="muted empty">
          Nothing matches those filters
          {query ? <> for &ldquo;{query}&rdquo;</> : null}.
        </p>
      ) : (
        <>
          <div className="table-scroll">
          <table aria-labelledby="queue-heading">
            <thead>
              <tr>
                <th>
                  <button className="th-sort" onClick={() => toggleSort('title')}>
                    Product{sortIndicator('title')}
                  </button>
                </th>
                <th>
                  <button className="th-sort" onClick={() => toggleSort('verdict')}>
                    Verdict{sortIndicator('verdict')}
                  </button>
                </th>
                <th className="num">
                  <button className="th-sort" onClick={() => toggleSort('findings')}>
                    Findings{sortIndicator('findings')}
                  </button>
                </th>
                <th>Owner</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((it) => {
                const applied = Object.values(it.decisions)
                  .filter((d) => d.verdict === 'accepted').length;
                return (
                  <tr key={it.id}>
                    <td>
                      <button
                        className="link row-title"
                        onClick={(e) => { openerRef.current = e.currentTarget; setOpenId(it.id); }}
                        aria-haspopup="dialog"
                      >
                        {it.title.length > 78 ? `${it.title.slice(0, 78)}…` : it.title}
                      </button>
                      <div className="muted mono" style={{ fontSize: 11.5 }}>
                        {it.id} · {it.brand || 'no brand'} · {it.category}
                        {applied > 0 && <span className="applied"> · {applied} applied</span>}
                      </div>
                    </td>
                    <td><span className={`pill ${it.verdict}`}>{it.verdict}</span></td>
                    <td className="num">{it.findings.length}</td>
                    <td>
                      <div className="chips">
                        {it.counts.auto > 0 && <span className="pill auto">auto {it.counts.auto}</span>}
                        {it.counts.operator > 0 && (
                          <span className="pill operator">operator {it.counts.operator}</span>
                        )}
                        {it.counts.brand > 0 && (
                          <span className="pill brand">brand {it.counts.brand}</span>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          </div>

          {pageCount > 1 && (
            <nav className="pager" aria-label="Pagination">
              <button
                className="btn"
                disabled={safePage === 0}
                onClick={() => setPage((p) => Math.max(0, p - 1))}
              >
                ← Previous
              </button>
              <span className="muted">
                Page {safePage + 1} of {pageCount}
                {' · '}
                {safePage * PAGE_SIZE + 1}–{Math.min((safePage + 1) * PAGE_SIZE, filtered.length)}
                {' of '}{filtered.length}
              </span>
              <button
                className="btn"
                disabled={safePage >= pageCount - 1}
                onClick={() => setPage((p) => Math.min(pageCount - 1, p + 1))}
              >
                Next →
              </button>
            </nav>
          )}
        </>
      )}

      {open && (
        <>
          <button className="backdrop" onClick={closeDrawer} aria-label="Close details" />
          <aside
            className="drawer"
            role="dialog"
            aria-modal="true"
            aria-label={`Details for ${open.title}`}
            tabIndex={-1}
            ref={drawerRef}
          >
            <button className="btn ghost" style={{ float: 'right' }} onClick={closeDrawer}>
              Close
            </button>
            <h2>{open.title}</h2>
            <p className="muted mono" style={{ fontSize: 12 }}>
              {open.id} · {open.brand || 'no brand'} · {open.category} · ${open.price} ·
              {' '}GTIN {open.gtin || '—'}
            </p>

            <h3 className="section-title">Findings for {retailer}</h3>
            {open.findings.length === 0 && <p className="muted">Clean for this retailer.</p>}
            {open.findings.map((f, i) => (
              <div className="finding" key={`${f.defect}-${i}`}>
                <div className="hd">
                  <span className={`pill ${f.severity}`}>{f.severity}</span>
                  <span className={`pill ${f.layer}`}>{f.layer}</span>
                  <strong>{f.label ?? f.defect}</strong>
                </div>
                <div className="msg">{f.message}</div>
                {f.evidence && (
                  <blockquote>
                    “{f.evidence}”
                    {typeof f.confidence === 'number' && (
                      <span className="muted"> — confidence {f.confidence}</span>
                    )}
                  </blockquote>
                )}
              </div>
            ))}

            {open.proposals.length > 0 && (
              <>
                <h3 className="section-title">Proposed fixes</h3>
                {open.proposals.map((p) => {
                  const key = `${open.id}:${p.defect}`;
                  const decided = open.decisions[p.defect]?.verdict;
                  const busy = saving === key;
                  return (
                    <div className="finding" key={key}>
                      <div className="hd">
                        <span className={`pill ${p.resolution}`}>{p.resolution}</span>
                        <strong>{p.defect}</strong>
                        <span className="muted" style={{ fontSize: 12 }}>
                          {p.field} · confidence {p.confidence}
                        </span>
                      </div>
                      <div className="msg">{p.rationale}</div>
                      <div className="diff">
                        <div className="from">− {show(p.from)}</div>
                        <div className="to">+ {show(p.to)}</div>
                      </div>
                      {!decided ? (
                        <div className="actions">
                          <button
                            className="btn primary"
                            disabled={busy}
                            onClick={() => rule(open, p, 'accepted')}
                          >
                            {busy ? 'Saving…' : 'Accept'}
                          </button>
                          <button
                            className="btn ghost"
                            disabled={busy}
                            onClick={() => rule(open, p, 'rejected')}
                          >
                            Reject
                          </button>
                        </div>
                      ) : (
                        <div className={`status ${decided}`}>
                          {decided === 'accepted' ? '✓ Applied to the feed' : 'Rejected'}
                          {' · '}
                          <button className="link" disabled={busy} onClick={() => rule(open, p, null)}>
                            {busy ? 'undoing…' : 'undo'}
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </>
            )}

            {/* Fixes already accepted no longer appear as proposals, so list them. */}
            {Object.entries(open.decisions).length > 0 && open.proposals.length === 0 && (
              <>
                <h3 className="section-title">Decisions</h3>
                {Object.entries(open.decisions).map(([defect, d]) => (
                  <div className="finding" key={defect}>
                    <div className="hd">
                      <strong>{defect}</strong>
                      <span className={`status ${d.verdict}`}>
                        {d.verdict === 'accepted' ? '✓ applied' : 'rejected'}
                      </span>
                    </div>
                    <div className="actions">
                      <button
                        className="btn ghost"
                        onClick={() => rule(open, { defect, field: d.field ?? '' } as Proposal, null)}
                      >
                        Undo
                      </button>
                    </div>
                  </div>
                ))}
              </>
            )}
          </aside>
        </>
      )}
    </>
  );
}
