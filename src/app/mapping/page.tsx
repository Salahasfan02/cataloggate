import { loadFeed } from '@/lib/gate.mjs';
import { readMappings, categoryWorklist } from '@/lib/mappings.mjs';
import { TAXONOMIES } from '@/lib/taxonomy.mjs';
import { RETAILER_IDS, RETAILERS } from '@/lib/rules.mjs';
import MappingClient from './MappingClient';

// The domain layer is plain ESM, so these boundaries are narrowed once here.
const taxonomies = TAXONOMIES as Record<string, string[]>;

export const dynamic = 'force-dynamic';
export const metadata = { title: 'CatalogGate — category mapping' };

export default async function MappingPage({
  searchParams,
}: {
  searchParams: Promise<{ retailer?: string }>;
}) {
  const { retailer: requested = 'amazon' } = await searchParams;
  const retailer = RETAILER_IDS.includes(requested) ? requested : 'amazon';

  const { products } = await loadFeed();
  const mappings = await readMappings();
  const worklist = categoryWorklist(products, retailer, mappings);

  const unmapped = worklist.filter((w: any) => !w.mapped);
  const waiting = unmapped.reduce((n: number, w: any) => n + w.products, 0);
  const profiles = RETAILERS as Record<string, { name: string }>;

  return (
    <div className="wrap">
      <header className="top">
        <h1>Category mapping</h1>
        <p>
          Brands use their own category names; every retailer has its own taxonomy.
          Confirm a mapping once and it is reused for every future upload &mdash; this
          list should get shorter each month, not repeat.
        </p>
        <div className="tabs">
          <a href="/" className="tab">← Back to the queue</a>
          {RETAILER_IDS.map((id: string) => (
            <a
              key={id}
              href={`/mapping?retailer=${id}`}
              className={`tab${id === retailer ? ' active' : ''}`}
            >
              {profiles[id].name}
            </a>
          ))}
        </div>
      </header>

      <div className="kpis">
        <div className="kpi">
          <div className="v">{worklist.length - unmapped.length}</div>
          <div className="k">Mapped</div>
          <div className="sub">of {worklist.length} categories in the feed</div>
        </div>
        <div className="kpi fix">
          <div className="v">{unmapped.length}</div>
          <div className="k">Awaiting a decision</div>
          <div className="sub">each one is asked only once</div>
        </div>
        <div className="kpi block">
          <div className="v">{waiting}</div>
          <div className="k">Products waiting</div>
          <div className="sub">cannot be filed until mapped</div>
        </div>
        <div className="kpi">
          <div className="v">{taxonomies[retailer].length}</div>
          <div className="k">Taxonomy nodes</div>
          <div className="sub">{profiles[retailer].name}</div>
        </div>
      </div>

      <div className="note">
        Suggestions are computed, not guessed at by a model, and a person confirms
        every one. A confidently wrong category is worse than an unmapped one:
        unmapped stops the line, wrong puts the product in front of the wrong
        shoppers and looks fine doing it.
      </div>

      <MappingClient
        retailer={retailer}
        worklist={worklist as any}
        taxonomy={taxonomies[retailer]}
      />
    </div>
  );
}
