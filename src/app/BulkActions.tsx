'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';

export default function BulkActions({
  retailer,
  automatable,
  accepted,
}: {
  retailer: string;
  automatable: number;
  accepted: number;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<'accept' | 'clear' | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function acceptAll() {
    setBusy('accept');
    setError(null);
    setResult(null);
    try {
      const res = await fetch('/api/decisions/bulk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ retailer }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error ?? 'Could not apply the fixes');
      setResult(
        `Applied ${data.accepted} fixes — ${data.resolved} findings cleared `
        + `(${data.findingsBefore} → ${data.findingsAfter}).`,
      );
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not apply the fixes');
    } finally {
      setBusy(null);
    }
  }

  async function clearAll() {
    setBusy('clear');
    setError(null);
    setResult(null);
    try {
      const res = await fetch(`/api/decisions/bulk?retailer=${retailer}`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error ?? 'Could not undo');
      setResult(`Reverted ${data.cleared} decisions.`);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not undo');
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <div className="exports">
        <button
          className="btn primary"
          onClick={acceptAll}
          disabled={busy !== null || automatable === 0}
        >
          {busy === 'accept'
            ? 'Applying…'
            : `Apply all ${automatable} automatable fixes`}
        </button>
        {accepted > 0 && (
          <button className="btn ghost" onClick={clearAll} disabled={busy !== null}>
            {busy === 'clear' ? 'Reverting…' : `Revert ${accepted} accepted`}
          </button>
        )}
        <span className="muted" style={{ fontSize: 12, alignSelf: 'center' }}>
          Only <span className="pill auto">auto</span> fixes. Operator and brand
          decisions are never taken automatically.
        </span>
      </div>
      {result && <div className="note" role="status">{result}</div>}
      {error && <div className="note error" role="alert">{error}</div>}
    </>
  );
}
