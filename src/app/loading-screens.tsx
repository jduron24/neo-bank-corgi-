import Link from 'next/link';

// Loading states that mirror each page's real layout, so content replaces
// placeholders in place instead of jumping from a blank page.

function Bone({ className = '' }: { className?: string }) {
  return <span className={`skeleton ${className}`} aria-hidden="true" />;
}

function Status({ label }: { label: string }) {
  return <span className="sr-only" role="status">{label}</span>;
}

// Shown before the session is read, so it must suit both signed-in and signed-out visitors.
export function AppLoading() {
  return <main className="app-loading">
    <div className="app-loading-card">
      <span className="app-loading-mark" aria-hidden="true">✣</span>
      <span className="owner-kicker">CORGI BANKING <span>·</span> BUSINESS</span>
      <h1>Getting things ready</h1>
      <p>Checking your session and loading your account.</p>
      <span className="app-loading-bar" aria-hidden="true"><span /></span>
      <Status label="Loading Corgi Banking" />
    </div>
  </main>;
}

export function OwnerDashboardSkeleton({ name, email }: { name: string; email: string }) {
  const initials = name.trim().split(/\s+/).slice(0, 2).map(part => part[0]?.toUpperCase()).join('');
  return <div className="owner-app" aria-busy="true">
    <nav className="owner-rail" aria-hidden="true">
      <span className="owner-mark">✣</span>
      {['⌂', '↧', '↗', '▣', '◷'].map((glyph, index) => <span key={glyph} className={`rail-link${index === 0 ? ' active' : ''}`}>{glyph}</span>)}
    </nav>
    <main className="owner-canvas">
      <Status label="Loading your balances and activity" />
      <header className="owner-header"><div><span className="owner-kicker">CORGI BANKING <span>·</span> BUSINESS CHECKING</span><h1>Hi, {name}</h1><p>Loading your latest balances…</p></div><div className="owner-header-actions"><span className="sandbox-pill">Sandbox</span></div></header>
      <div className="owner-top-grid"><div className="owner-primary">
        <section className="owner-balance-hero"><span>Available to spend</span><Bone className="skeleton-hero" /><p>Recorded balance <Bone className="skeleton-inline" /></p></section>
        <div className="owner-overview-grid">
          <section className="owner-card-panel"><div className="virtual-card skeleton-card" aria-hidden="true"><div className="virtual-card-top"><span>✣</span><span>◖)))</span></div><div className="virtual-card-bottom"><span>BUSINESS CHECKING<small>VIRTUAL CARD</small></span><strong>•••• ••••</strong></div></div><div className="owner-card-caption"><div><h2>Virtual card</h2><Bone className="skeleton-line short" /></div></div></section>
          <section className="owner-insights" aria-hidden="true">{['Pending incoming', 'Pending outbound', 'Card holds'].map(label => <div key={label}><span>{label}</span><Bone className="skeleton-amount" /><Bone className="skeleton-line short" /></div>)}</section>
        </div>
        <section className="owner-recent" aria-hidden="true"><div className="owner-section-heading"><div><span className="owner-kicker">ACTIVITY</span><h2>Latest transactions</h2></div></div>
          {[0, 1, 2, 3].map(row => <div className="owner-recent-row skeleton-row" key={row}><span className="transaction-glyph" /><div className="owner-recent-name"><Bone className="skeleton-line" /><Bone className="skeleton-line short" /></div><Bone className="skeleton-pill" /><Bone className="skeleton-line amount" /></div>)}
        </section>
      </div>
      <aside className="owner-side" aria-hidden="true"><section className="owner-profile"><div className="owner-avatar">{initials}</div><h2>{name}</h2><p>{email}</p>{['Account status', 'Currency', 'Account ID'].map(label => <div className="owner-profile-detail" key={label}><span>{label}</span><Bone className="skeleton-line short" /></div>)}</section>
        <section className="owner-spending"><span className="owner-kicker">OUTGOING</span><h2>Settled spending</h2><div className="owner-spending-chart">{[45, 70, 30, 85].map((height, index) => <div className="owner-spending-bar" key={index}><span className="skeleton skeleton-bar" style={{ height: `${height}%` }} /></div>)}</div></section>
      </aside></div>
    </main>
  </div>;
}

function OperationsHeader({ title, intro, current }: { title: string; intro?: string; current: 'review' | 'reconciliation' }) {
  return <>
    <header><div><span className="eyebrow">CORGI BANKING · OPERATIONS</span><h1>{title}</h1>{intro && <p>{intro}</p>}</div></header>
    <nav className="ops-tabs" aria-label="Operations views"><Link href="/operations" aria-current={current === 'review' ? 'page' : undefined}>Financial review</Link><Link href="/operations/reconciliation" aria-current={current === 'reconciliation' ? 'page' : undefined}>Reconciliation</Link></nav>
  </>;
}

function TablePanel({ title, columns, rows = 4 }: { title: string; columns: number; rows?: number }) {
  return <section className="panel" aria-hidden="true"><h2>{title}</h2><div className="skeleton-table">
    <div className="skeleton-table-row head" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>{Array.from({ length: columns }, (_, i) => <Bone key={i} className="skeleton-line short" />)}</div>
    {Array.from({ length: rows }, (_, row) => <div className="skeleton-table-row" key={row} style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>{Array.from({ length: columns }, (_, i) => <Bone key={i} className={`skeleton-line${(row + i) % 3 === 0 ? ' short' : ''}`} />)}</div>)}
  </div></section>;
}

export function OperationsSkeleton() {
  return <main className="shell" aria-busy="true">
    <Status label="Loading operations review" />
    <OperationsHeader title="Financial review" current="review" />
    <TablePanel title="Business accounts" columns={6} rows={3} />
    <TablePanel title="Transactions" columns={6} rows={5} />
    <TablePanel title="Authorization holds" columns={6} rows={3} />
  </main>;
}

export function ReconciliationSkeleton() {
  return <main className="shell reconciliation-shell" aria-busy="true">
    <Status label="Loading reconciliation" />
    <OperationsHeader title="Reconciliation" intro="Compare external payment records with internal transactions and ledger postings." current="reconciliation" />
    <section className="panel reconciliation-intro" aria-hidden="true"><div style={{ flex: 1 }}><Bone className="skeleton-line" /><Bone className="skeleton-line short" /></div><Bone className="skeleton-button" /></section>
    <div className="reconciliation-stats" aria-hidden="true">{[0, 1, 2, 3].map(i => <section className="panel" key={i}><Bone className="skeleton-line short" /><Bone className="skeleton-amount" /><Bone className="skeleton-line short" /></section>)}</div>
    <section className="panel" aria-hidden="true"><h2>Cases</h2><div className="reconciliation-list">{[0, 1, 2, 3].map(i => <div className="reconciliation-item" key={i}><div style={{ flex: 1 }}><Bone className="skeleton-line" /><Bone className="skeleton-line short" /></div><Bone className="skeleton-line amount" /></div>)}</div></section>
  </main>;
}
