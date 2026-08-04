'use client';

import { useState } from 'react';

type Draft = {
  brand: string;
  products: number;
  totalProducts: number;
  autoFixable: number;
  groups: { defect: string; ask: string; products: unknown[] }[];
  email: { subject: string; body: string } | null;
};

/**
 * navigator.clipboard is not always available: it needs a secure context and
 * a permission that can simply be denied (this returned NotAllowedError under
 * automation, and Safari and non-https origins refuse it too). Falling back to
 * the legacy execCommand path keeps the button working, and if BOTH fail the
 * caller is told rather than left clicking a button that does nothing.
 */
async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // fall through to the legacy path
  }

  try {
    const el = document.createElement('textarea');
    el.value = text;
    el.setAttribute('readonly', '');
    el.style.position = 'fixed';
    el.style.opacity = '0';
    document.body.appendChild(el);
    el.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(el);
    return ok;
  } catch {
    return false;
  }
}

export default function OutreachClient({ drafts }: { drafts: Draft[] }) {
  const [selected, setSelected] = useState<string | null>(drafts[0]?.brand ?? null);
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');

  const draft = drafts.find((d) => d.brand === selected) ?? null;

  async function copy() {
    if (!draft?.email) return;
    const text = `Subject: ${draft.email.subject}\n\n${draft.email.body}`;
    const ok = await copyText(text);
    setCopyState(ok ? 'copied' : 'failed');
    if (ok) setTimeout(() => setCopyState('idle'), 2000);
  }

  if (drafts.length === 0) {
    return <p className="muted">No brand is waiting on anything for this retailer.</p>;
  }

  return (
    <div className="outreach">
      <div className="brand-list">
        <h2 className="section-title" style={{ marginTop: 0 }}>Brands</h2>
        {drafts.map((d) => (
          <button
            key={d.brand}
            className={`brand-row${d.brand === selected ? ' active' : ''}`}
            onClick={() => { setSelected(d.brand); setCopyState('idle'); }}
          >
            <span className="brand-name">{d.brand}</span>
            <span className="muted mono" style={{ fontSize: 11.5 }}>
              {d.products}/{d.totalProducts} blocked · {d.groups.length} ask
              {d.groups.length === 1 ? '' : 's'}
            </span>
          </button>
        ))}
      </div>

      <div className="draft">
        {draft?.email ? (
          <>
            <div className="draft-hd">
              <div>
                <div className="muted" style={{ fontSize: 11.5 }}>SUBJECT</div>
                <strong>{draft.email.subject}</strong>
              </div>
              <button className="btn primary" onClick={copy}>
                {copyState === 'copied' ? '✓ Copied' : 'Copy email'}
              </button>
            </div>
            {copyState === 'failed' && (
              <div className="note error" style={{ marginBottom: 12 }}>
                This browser blocked clipboard access. Select the text below and copy
                it manually.
              </div>
            )}
            <pre className="draft-body">{draft.email.body}</pre>
          </>
        ) : (
          <p className="muted">Select a brand.</p>
        )}
      </div>
    </div>
  );
}
