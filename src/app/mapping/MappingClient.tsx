'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';

type Suggestion = { node: string; score: number; confidence: 'strong' | 'weak' | 'none' };

type Row = {
  source: string;
  products: number;
  mapped: string | null;
  mappedAt: string | null;
  suggestions: Suggestion[];
  confidence: 'strong' | 'weak' | 'none';
};

export default function MappingClient({
  retailer,
  worklist,
  taxonomy,
}: {
  retailer: string;
  worklist: Row[];
  taxonomy: string[];
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // What the operator has picked in the dropdown, before confirming.
  const [picked, setPicked] = useState<Record<string, string>>({});

  async function confirm(source: string, node: string) {
    if (!node) return;
    setBusy(source);
    setError(null);
    try {
      const res = await fetch('/api/mappings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ retailer, source, node }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error ?? 'Could not save the mapping');
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the mapping');
    } finally {
      setBusy(null);
    }
  }

  async function undo(source: string) {
    setBusy(source);
    setError(null);
    try {
      const res = await fetch(
        `/api/mappings?retailer=${retailer}&source=${encodeURIComponent(source)}`,
        { method: 'DELETE' },
      );
      if (!res.ok) throw new Error('Could not remove the mapping');
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not remove the mapping');
    } finally {
      setBusy(null);
    }
  }

  const unmapped = worklist.filter((w) => !w.mapped);
  const mapped = worklist.filter((w) => w.mapped);

  return (
    <>
      {error && <div className="note error" role="alert">{error}</div>}

      <h2 className="section-title">Awaiting a decision</h2>
      {unmapped.length === 0 ? (
        <p className="muted empty">Every category in the feed is mapped for this retailer.</p>
      ) : (
        unmapped.map((row) => {
          // Only a strong suggestion is preselected. A weak one is offered but
          // left unchosen so it cannot be confirmed by reflex.
          const best = row.suggestions[0];
          const preset = best && best.confidence === 'strong' ? best.node : '';
          const value = picked[row.source] ?? preset;

          return (
            <div className="finding" key={row.source}>
              <div className="hd">
                <span className={`pill ${row.confidence === 'strong' ? 'auto' : 'fix'}`}>
                  {row.confidence === 'strong' ? 'confident' : 'needs a look'}
                </span>
                <strong className="mono">{row.source}</strong>
                <span className="muted" style={{ fontSize: 12 }}>
                  {row.products} product{row.products === 1 ? '' : 's'}
                </span>
              </div>

              {row.suggestions.length > 0 ? (
                <div className="msg">
                  Closest match: <strong>{best.node}</strong>{' '}
                  <span className="muted">({Math.round(best.score * 100)}%)</span>
                </div>
              ) : (
                <div className="msg muted">
                  Nothing in the taxonomy resembles this. Pick manually.
                </div>
              )}

              <div className="actions">
                <label className="sr-only" htmlFor={`sel-${row.source}`}>
                  Category for {row.source}
                </label>
                <select
                  id={`sel-${row.source}`}
                  className="select"
                  value={value}
                  onChange={(e) => setPicked((p) => ({ ...p, [row.source]: e.target.value }))}
                >
                  <option value="">Choose a category…</option>
                  {row.suggestions.map((s) => (
                    <option key={s.node} value={s.node}>
                      {s.node} — {Math.round(s.score * 100)}%
                    </option>
                  ))}
                  <option disabled>──────────</option>
                  {taxonomy.map((node) => (
                    <option key={node} value={node}>{node}</option>
                  ))}
                </select>
                <button
                  className="btn primary"
                  disabled={busy === row.source || !value}
                  onClick={() => confirm(row.source, value)}
                >
                  {busy === row.source ? 'Saving…' : 'Confirm'}
                </button>
              </div>
            </div>
          );
        })
      )}

      <h2 className="section-title">Confirmed &mdash; never asked again</h2>
      {mapped.length === 0 ? (
        <p className="muted">Nothing confirmed yet.</p>
      ) : (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Brand category</th>
                <th>{retailer} category</th>
                <th className="num">Products</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {mapped.map((row) => (
                <tr key={row.source}>
                  <td className="row-title mono">{row.source}</td>
                  <td>{row.mapped}</td>
                  <td className="num">{row.products}</td>
                  <td>
                    <button
                      className="btn ghost"
                      disabled={busy === row.source}
                      onClick={() => undo(row.source)}
                    >
                      {busy === row.source ? 'Removing…' : 'Undo'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
