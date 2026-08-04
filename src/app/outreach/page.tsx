import { buildQueue } from '@/lib/gate.mjs';
import { allBacklogs, draftEmail, NO_BRAND } from '@/lib/outreach.mjs';
import OutreachClient from './OutreachClient';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'CatalogGate — brand outreach' };

export default async function OutreachPage({
  searchParams,
}: {
  searchParams: Promise<{ retailer?: string }>;
}) {
  const { retailer = 'amazon' } = await searchParams;
  const queue = await buildQueue(retailer);
  const backlogs = allBacklogs(queue.items);

  // Drafting is pure string work, so it happens on the server and the client
  // only handles selection and copying.
  const drafts = backlogs.map((b: any) => ({
    ...b,
    email: b.emailable
      ? draftEmail(b, { retailerName: queue.retailer.name, autoFixed: b.autoFixable })
      : null,
  }));

  const emailable = drafts.filter((d: any) => d.emailable);
  const unattributed = drafts.find((d: any) => d.brand === NO_BRAND) ?? null;

  return (
    <div className="wrap">
      <header className="top">
        <h1>Brand outreach</h1>
        <p>
          Everything the feed is missing that only the brand can supply, as one
          message per brand instead of one per product.
        </p>
        <div className="tabs">
          <a href="/" className="tab">← Back to the queue</a>
          {queue.retailers.map((r: any) => (
            <a
              key={r.id}
              href={`/outreach?retailer=${r.id}`}
              className={`tab${r.id === queue.retailer.id ? ' active' : ''}`}
            >
              {r.name}
            </a>
          ))}
        </div>
      </header>

      <div className="kpis">
        <div className="kpi">
          <div className="v">{emailable.length}</div>
          <div className="k">Brands to contact</div>
          <div className="sub">each gets one consolidated message</div>
        </div>
        <div className="kpi">
          <div className="v">
            {emailable.reduce((n: number, d: any) => n + d.products, 0)}
          </div>
          <div className="k">Products waiting on a brand</div>
          <div className="sub">blocked until the data arrives</div>
        </div>
        <div className="kpi block">
          <div className="v">{unattributed?.products ?? 0}</div>
          <div className="k">Unattributable</div>
          <div className="sub">no brand on the record — nobody to ask</div>
        </div>
      </div>

      {unattributed && (
        <div className="note">
          <strong>{unattributed.products} products carry no brand name</strong>, so they
          cannot be chased at all — there is no one to write to. Identifying the brand on
          these is an internal task and blocks everything else for them.
        </div>
      )}

      <OutreachClient drafts={emailable} />
    </div>
  );
}
