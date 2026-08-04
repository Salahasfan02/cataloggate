'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';

type Finding = {
  defect: string;
  message?: string;
  severity: 'block' | 'fix';
  resolution: 'auto' | 'operator' | 'brand';
};

type RetailerResult = {
  name: string;
  verdict: 'pass' | 'fix' | 'block';
  findings: Finding[];
};

type Preview = {
  format?: string;
  warnings?: string[];
  error?: string;
  count?: number;
  retailerIds?: string[];
  results?: {
    product: {
      id: string; title: string; brand: string; category: string;
      price: number; gtin: string; images: string[];
    };
    retailers: Record<string, RetailerResult>;
  }[];
};

type Batch = {
  id: string;
  label: string;
  format: string;
  importedAt: string;
  productCount: number;
  brands: string[];
  brandCount: number;
};

/**
 * Format the import timestamp without touching locale or timezone.
 *
 * `toLocaleString()` here caused a React hydration error: the server renders
 * it in the server's locale and timezone, the browser re-renders it in the
 * user's, the two strings differ and React bails out. Slicing the ISO string
 * is identical on both sides by construction.
 */
function formatStamp(iso: string) {
  return String(iso ?? '').replace('T', ' ').slice(0, 16).replace(/-/g, '-') || '—';
}

const SAMPLE = `Product Name,Vendor,Description,Category,Price,RRP,Barcode,Colour,Size,Image URL
Merino Crew Neck Sweater,Northbound,"Soft, breathable merino wool knitted in a 12-gauge weave for everyday warmth.",Sweater,89.00,120.00,0761234567897,Charcoal,M,https://cdn.example.com/merino.jpg
Joint Support Complex,Vitalis,Clinically proven to cure arthritis in 30 days.,supplements,39.99,29.99,5060123456781,,,http://cdn.example.com/jar.jpg
Enamel Camp Mug,Northbound,Chip-resistant enamel mug.,Drinkware,18.00,,0761234567903,White,,https://cdn.example.com/mug.jpg`;

export default function ImportClient({ initialBatches }: { initialBatches: Batch[] }) {
  const router = useRouter();
  const [text, setText] = useState('');
  const [filename, setFilename] = useState<string | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [batches, setBatches] = useState<Batch[]>(initialBatches);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  async function check(payload: string) {
    if (!payload.trim()) return;
    setBusy('checking');
    setError(null);
    setNotice(null);
    try {
      const res = await fetch('/api/check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: payload }),
      });
      setPreview(await res.json());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Check failed');
    } finally {
      setBusy(null);
    }
  }

  async function commit() {
    setBusy('importing');
    setError(null);
    try {
      const res = await fetch('/api/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, filename }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error ?? 'Import failed');

      setBatches((b) => [data.batch, ...b]);
      setNotice(`Added ${data.imported} products as ${data.batch.id}. They are in the queue now.`);
      setText('');
      setFilename(null);
      setPreview(null);
      // Server components hold the queue counts; pull them again.
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Import failed');
    } finally {
      setBusy(null);
    }
  }

  async function remove(batchId: string) {
    setBusy(batchId);
    setError(null);
    try {
      const res = await fetch(`/api/import?batch=${encodeURIComponent(batchId)}`, {
        method: 'DELETE',
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error ?? 'Could not remove the batch');

      setBatches((b) => b.filter((x) => x.id !== batchId));
      setNotice(`Removed ${batchId} and every product that came with it.`);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Remove failed');
    } finally {
      setBusy(null);
    }
  }

  function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const content = String(reader.result ?? '');
      setText(content);
      setFilename(file.name);
      check(content);
    };
    reader.readAsText(file);
    // Allow re-selecting the same file after a remove.
    e.target.value = '';
  }

  const verdictCounts = (preview?.results ?? []).reduce(
    (acc, r) => {
      for (const id of preview?.retailerIds ?? []) {
        acc[r.retailers[id].verdict] = (acc[r.retailers[id].verdict] ?? 0) + 1;
      }
      return acc;
    },
    {} as Record<string, number>,
  );

  return (
    <>
      <div className="composer">
        <textarea
          value={text}
          onChange={(e) => { setText(e.target.value); setFilename(null); }}
          placeholder="Paste a CSV, a Shopify product export, or product JSON — or use Upload file…"
          spellCheck={false}
        />
        <div className="actions">
          <button className="btn" onClick={() => fileRef.current?.click()} disabled={Boolean(busy)}>
            Upload file
          </button>
          <button
            className="btn"
            onClick={() => check(text)}
            disabled={Boolean(busy) || !text.trim()}
          >
            {busy === 'checking' ? 'Checking…' : 'Check first'}
          </button>
          <button
            className="btn primary"
            onClick={commit}
            disabled={Boolean(busy) || !text.trim()}
          >
            {busy === 'importing'
              ? 'Importing…'
              : preview?.count
                ? `Add ${preview.count} products to the catalogue`
                : 'Add to the catalogue'}
          </button>
          <button
            className="btn ghost"
            onClick={() => { setText(SAMPLE); setFilename('example.csv'); setPreview(null); }}
            disabled={Boolean(busy)}
          >
            Load an example list
          </button>
          {(text || preview) && (
            <button
              className="btn ghost"
              onClick={() => { setText(''); setPreview(null); setFilename(null); }}
            >
              Clear
            </button>
          )}
          <input
            ref={fileRef}
            type="file"
            accept=".csv,.txt,.json"
            onChange={onFile}
            style={{ display: 'none' }}
          />
        </div>
        {filename && <p className="muted mono" style={{ fontSize: 12 }}>File: {filename}</p>}
      </div>

      {notice && <div className="note">{notice}</div>}
      {error && <div className="note error">{error}</div>}
      {preview?.error && <div className="note error">{preview.error}</div>}

      {preview?.warnings && preview.warnings.length > 0 && (
        <div className="note">
          {preview.warnings.map((w, i) => <div key={i}>{w}</div>)}
        </div>
      )}

      {preview?.results && preview.results.length > 0 && (
        <>
          <h2 className="section-title">
            {preview.count} product{preview.count === 1 ? '' : 's'} read as{' '}
            {preview.format === 'shopify' ? 'a Shopify export' : preview.format}
            {' — '}
            <span className="muted">
              across all three retailers: {verdictCounts.block ?? 0} block,{' '}
              {verdictCounts.fix ?? 0} fix, {verdictCounts.pass ?? 0} pass
            </span>
          </h2>

          {preview.results.map((r) => (
            <div className="checked" key={r.product.id}>
              <div className="checked-hd">
                <strong>{r.product.title || '(no title)'}</strong>
                <div className="muted mono" style={{ fontSize: 11.5 }}>
                  {r.product.brand || 'no brand'} · {r.product.category} · ${r.product.price}
                  {' · '}GTIN {r.product.gtin || '—'} · {r.product.images.length} image
                  {r.product.images.length === 1 ? '' : 's'}
                </div>
              </div>

              <div className="retailer-grid">
                {(preview.retailerIds ?? []).map((id) => {
                  const rr = r.retailers[id];
                  return (
                    <div className="retailer-card" key={id}>
                      <div className="retailer-hd">
                        <span className={`pill ${rr.verdict}`}>{rr.verdict}</span>
                        <strong>{rr.name}</strong>
                      </div>
                      {rr.findings.length === 0 && (
                        <p className="muted" style={{ fontSize: 12.5 }}>No structural problems.</p>
                      )}
                      {rr.findings.map((f, i) => (
                        <div className="mini-finding" key={`${f.defect}-${i}`}>
                          <span className={`pill ${f.severity}`}>{f.severity}</span>
                          <span className={`pill ${f.resolution}`}>{f.resolution}</span>
                          <div className="msg">{f.message}</div>
                        </div>
                      ))}
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </>
      )}

      <h2 className="section-title">
        Imported batches {batches.length > 0 && <span className="muted">({batches.length})</span>}
      </h2>

      {batches.length === 0 ? (
        <p className="muted">
          Nothing imported yet. The queue is showing the generated catalogue only.
        </p>
      ) : (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Batch</th>
              <th className="num">Products</th>
              <th>Brands</th>
              <th>Imported</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {batches.map((b) => (
              <tr key={b.id}>
                <td>
                  <span className="row-title">{b.label}</span>
                  <div className="muted mono" style={{ fontSize: 11.5 }}>
                    {b.id} · {b.format}
                  </div>
                </td>
                <td className="num">{b.productCount}</td>
                <td className="muted" style={{ fontSize: 12.5 }}>
                  {b.brands.slice(0, 3).join(', ') || '—'}
                  {b.brandCount > 3 && ` +${b.brandCount - 3}`}
                </td>
                <td className="muted mono" style={{ fontSize: 11.5 }}>
                  {formatStamp(b.importedAt)} UTC
                </td>
                <td>
                  <button
                    className="btn ghost"
                    disabled={busy === b.id}
                    onClick={() => remove(b.id)}
                  >
                    {busy === b.id ? 'Removing…' : 'Remove'}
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
