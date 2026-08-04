import { listBatches } from '@/lib/batches.mjs';
import ImportClient from './ImportClient';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'CatalogGate — import products' };

export default async function ImportPage() {
  const batches = await listBatches();

  return (
    <div className="wrap">
      <header className="top">
        <h1>Import products</h1>
        <p>
          Upload a supplier list or a Shopify export. Everything is checked against
          all three retailers first — you decide whether to add it after seeing what
          is wrong with it.
        </p>
        <div className="tabs">
          <a href="/" className="tab">← Back to the queue</a>
        </div>
      </header>
      <ImportClient initialBatches={batches} />
    </div>
  );
}
