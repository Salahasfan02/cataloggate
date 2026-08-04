'use client';

import { useState } from 'react';

type Flag = {
  key: string;
  id: string;
  defect: string;
  label: string;
  evidence?: string;
  confidence?: number;
  title: string;
  category: string;
  description: string;
};

type Verdict = 'true_positive' | 'false_positive';

export default function AdjudicateClient({
  flags,
  initialRulings,
}: {
  flags: Flag[];
  initialRulings: Record<string, Verdict>;
}) {
  const [rulings, setRulings] = useState<Record<string, Verdict>>(initialRulings);
  const [saving, setSaving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function rule(key: string, verdict: Verdict | null) {
    setSaving(key);
    setError(null);

    // Optimistic, then reconciled with whatever the server actually stored -
    // the file on disk is the source of truth, not this component.
    const previous = rulings;
    setRulings((r) => {
      const next = { ...r };
      if (verdict === null) delete next[key];
      else next[key] = verdict;
      return next;
    });

    try {
      const res = await fetch('/api/adjudicate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key, verdict }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error ?? 'Save failed');
      setRulings(data.rulings ?? {});
    } catch (err) {
      setRulings(previous);
      setError(err instanceof Error ? err.message : 'Save failed');
    } finally {
      setSaving(null);
    }
  }

  const decided = flags.filter((f) => rulings[f.key]).length;
  const correct = flags.filter((f) => rulings[f.key] === 'true_positive').length;

  return (
    <>
      <div className="kpis">
        <div className="kpi">
          <div className="v">{flags.length}</div>
          <div className="k">Flags to rule on</div>
          <div className="sub">raised but never labelled</div>
        </div>
        <div className="kpi">
          <div className="v">{decided}</div>
          <div className="k">Adjudicated</div>
          <div className="sub">{flags.length - decided} remaining</div>
        </div>
        <div className="kpi pass">
          <div className="v">{correct}</div>
          <div className="k">Reviewer was right</div>
          <div className="sub">real defects the golden set missed</div>
        </div>
      </div>

      <div className="note">
        Rulings save to <code>data/golden/adjudicated.json</code>. Re-run with{' '}
        <code>--mode adjudicated</code> to score against them.
      </div>

      {error && <div className="note error">{error}</div>}

      {flags.map((f) => {
        const verdict = rulings[f.key];
        return (
          <div className="finding" key={f.key}>
            <div className="hd">
              <span className="pill ai">ai</span>
              <strong>{f.label}</strong>
              <span className="muted mono" style={{ fontSize: 11.5 }}>
                {f.id} · {f.category}
                {typeof f.confidence === 'number' && ` · confidence ${f.confidence}`}
              </span>
            </div>

            <div className="msg">{f.title}</div>

            {f.evidence && <blockquote>“{f.evidence}”</blockquote>}

            {f.description && (
              <details className="context">
                <summary className="muted">Show the full listing text</summary>
                <p className="muted" style={{ fontSize: 12.5 }}>{f.description}</p>
              </details>
            )}

            <div className="actions">
              <button
                className={`btn${verdict === 'true_positive' ? ' primary' : ''}`}
                disabled={saving === f.key}
                onClick={() => rule(f.key, 'true_positive')}
              >
                Real defect
              </button>
              <button
                className={`btn${verdict === 'false_positive' ? ' danger' : ''}`}
                disabled={saving === f.key}
                onClick={() => rule(f.key, 'false_positive')}
              >
                False alarm
              </button>
              {verdict && (
                <button className="btn ghost" disabled={saving === f.key} onClick={() => rule(f.key, null)}>
                  Clear
                </button>
              )}
            </div>
          </div>
        );
      })}
    </>
  );
}
