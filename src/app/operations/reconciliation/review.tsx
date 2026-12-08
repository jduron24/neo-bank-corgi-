'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useLiveRefresh } from '../../use-live-refresh';

type Row = Record<string, string | number | null>;
const money = (value: string | number | null) => value == null ? '—' : new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(Number(value) / 100);
const date = (value: string | number | null) => value ? new Date(String(value)).toLocaleString() : '—';

export default function ReconciliationReview({ runs, discrepancies, entries }: { runs: Row[]; discrepancies: Row[]; entries: Row[] }) {
  const router = useRouter();
  useLiveRefresh();
  const [filter, setFilter] = useState('ACTIVE');
  const [selected, setSelected] = useState(String(discrepancies[0]?.id ?? ''));
  const [notes, setNotes] = useState('');
  const [direction, setDirection] = useState<'INCREASE' | 'DECREASE'>('INCREASE');
  const [amount, setAmount] = useState('');
  const [acknowledged, setAcknowledged] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const current = discrepancies.find(row => String(row.id) === selected) ?? discrepancies[0];
  const visible = discrepancies.filter(row => filter === 'ALL' || (filter === 'ACTIVE' ? row.status !== 'RESOLVED' : row.status === filter));
  const latest = runs[0];
  const linkedEntries = entries.filter(entry => entry.transaction_id === current?.transaction_id || entry.transaction_id === current?.correction_transaction_id);

  async function request(url: string, method: 'POST' | 'PATCH', body?: object) {
    setBusy(true); setError('');
    try {
      const response = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? 'Action failed');
      router.refresh();
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Action failed'); }
    finally { setBusy(false); }
  }
  function postCorrection() {
    if (!current || !acknowledged) return;
    if (!/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(amount)) { setError('Enter an amount with at most two decimal places.'); return; }
    const [whole, fraction = ''] = amount.split('.');
    const amountCents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
    if (!Number.isSafeInteger(amountCents) || amountCents <= 0) { setError('Enter a positive amount.'); return; }
    request(`/api/operations/reconciliation/${current.id}/correction`, 'POST', { direction, amountCents, notes, acknowledged });
  }

  return <main className="shell reconciliation-shell"><header><div><span className="eyebrow">CORGI BANKING · OPERATIONS</span><h1>Reconciliation</h1><p>Compare external payment records with internal transactions and ledger postings.</p></div><div><span className="live-pill"><span aria-hidden="true" /> Live updates</span><form action="/api/auth/logout" method="post" style={{ display: 'inline', marginLeft: 16 }}><button className="secondary">Sign out</button></form></div></header>
    <nav className="ops-tabs" aria-label="Operations views"><Link href="/operations">Financial review</Link><Link href="/operations/reconciliation" aria-current="page">Reconciliation</Link></nav>
    {error && <p className="error" role="alert">{error}</p>}
    <section className="panel reconciliation-intro"><div><h2>Provider comparison</h2><p>Fetch a complete sandbox snapshot from Stripe Issuing and Plaid Transfer. This reads external records and flags differences; it does not change balances.</p></div><button disabled={busy} onClick={() => request('/api/operations/reconciliation', 'POST')}>{busy ? 'Comparing…' : 'Run comparison'}</button></section>
    <div className="reconciliation-stats"><section className="panel"><span>Last run</span><strong>{latest ? String(latest.status) : 'Not run'}</strong><small>{latest ? date(latest.started_at) : 'Start with a provider comparison'}</small></section><section className="panel"><span>Matched records</span><strong>{latest?.matched_records ?? '—'}</strong><small>On the latest run</small></section><section className="panel"><span>Differences found</span><strong>{latest?.discrepancy_records ?? '—'}</strong><small>On the latest run</small></section><section className="panel"><span>Open cases</span><strong>{discrepancies.filter(row => row.status !== 'RESOLVED').length}</strong><small>Need review</small></section></div>
    {latest?.status === 'FAILED' && <p role="alert" className="error">The latest comparison failed. {latest.error_message}</p>}
    <section className="panel"><div className="reconciliation-section-head"><div><h2>Differences to review</h2><p>Choose a case to inspect the provider amount, internal amount, status, and journal.</p></div><label>Show<select value={filter} onChange={event => { const next = event.target.value; setFilter(next); setSelected(String(discrepancies.find(row => next === 'ALL' || (next === 'ACTIVE' ? row.status !== 'RESOLVED' : row.status === next))?.id ?? '')); }}><option value="ACTIVE">Open and investigating</option><option value="ALL">All cases</option><option value="RESOLVED">Resolved</option></select></label></div>
      {visible.length ? <div className="reconciliation-list">{visible.map(row => <button type="button" key={String(row.id)} className={`reconciliation-item ${selected === row.id ? 'selected' : ''}`} onClick={() => { setSelected(String(row.id)); setNotes(String(row.resolution_notes ?? '')); setAmount(''); setAcknowledged(false); }}><span className="reconciliation-item-main"><strong>{String(row.type).replaceAll('_', ' ')}</strong><small>{row.provider} · {row.external_id}</small></span><span className="reconciliation-item-amount">{money(row.external_amount_cents ?? row.internal_amount_cents)}<small>{row.status}</small></span></button>)}</div> : <p>No cases in this view.</p>}
    </section>
    {current && <section className="panel reconciliation-detail"><div className="reconciliation-section-head"><div><span className="eyebrow">CASE {String(current.id).slice(0, 8)}</span><h2>{String(current.type).replaceAll('_', ' ')}</h2><p>{current.provider} · {current.external_id}</p></div><span className={`badge ${String(current.status).toLowerCase()}`}>{current.status}</span></div>
      <div className="reconciliation-compare"><div><h3>External record</h3><dl><dt>Provider</dt><dd>{current.provider}</dd><dt>Type</dt><dd>{current.record_type ?? '—'}</dd><dt>Amount</dt><dd>{money(current.external_amount_cents)}</dd><dt>Status</dt><dd>{current.external_status ?? 'Not found'}</dd><dt>Checked</dt><dd>{date(current.checked_at)}</dd></dl></div><div><h3>Internal record</h3><dl><dt>Transaction ID</dt><dd className="mono">{current.transaction_id ?? 'Not found'}</dd><dt>Amount</dt><dd>{money(current.internal_amount_cents)}</dd><dt>Status</dt><dd>{current.internal_status ?? 'Not found'}</dd><dt>Account ID</dt><dd className="mono">{current.account_id}</dd><dt>Correction</dt><dd className="mono">{current.correction_transaction_id ?? 'None'}</dd></dl></div></div>
      <h3>Ledger trace</h3>{linkedEntries.length ? <div className="tablewrap"><table><thead><tr><th>Transaction</th><th>Posting key</th><th>Account</th><th>Direction</th><th>Amount</th></tr></thead><tbody>{linkedEntries.map((entry, index) => <tr key={`${entry.posting_key}-${index}`}><td className="mono">{entry.transaction_id}</td><td className="mono">{entry.posting_key}</td><td>{entry.code}</td><td>{entry.direction}</td><td>{money(entry.amount_cents)}</td></tr>)}</tbody></table></div> : <p>No posted journal for this case.</p>}
      <div className="reconciliation-review"><h3>Reviewer decision</h3><p>Sync delayed events before correcting a balance. Resolution notes remain on the case.</p><label>Investigation or resolution notes<textarea value={notes} onChange={event => setNotes(event.target.value)} rows={3} placeholder="Explain the provider record, internal record, and decision" /></label><div className="actions"><button className="secondary" disabled={busy || notes.trim().length < 8 || !!current.correction_transaction_id} onClick={() => request(`/api/operations/reconciliation/${current.id}`, 'PATCH', { status: 'INVESTIGATING', notes })}>Mark investigating</button><button className="secondary" disabled={busy || notes.trim().length < 8 || !!current.correction_transaction_id} onClick={() => request(`/api/operations/reconciliation/${current.id}`, 'PATCH', { status: 'RESOLVED', notes })}>Resolve without adjustment</button></div>
        {!current.correction_transaction_id && current.type !== 'STATUS_MISMATCH' && <div className="reconciliation-correction"><h3>Post a balance correction</h3><p>This creates a new, balanced adjustment journal. It never edits the original transaction. Use only after reviewing the external record.</p><div className="reconciliation-correction-fields"><label>Effect on balance<select value={direction} onChange={event => setDirection(event.target.value as 'INCREASE' | 'DECREASE')}><option value="INCREASE">Increase available funds</option><option value="DECREASE">Decrease available funds</option></select></label><label>Amount (USD)<input inputMode="decimal" value={amount} onChange={event => setAmount(event.target.value)} placeholder="0.00" /></label></div><label className="reconciliation-check"><input type="checkbox" checked={acknowledged} onChange={event => setAcknowledged(event.target.checked)} /> I reviewed the provider record, internal record, and balance effect.</label><button disabled={busy || !acknowledged || notes.trim().length < 8 || !amount} onClick={postCorrection}>Post correction</button></div>}
        {current.resolution_notes && <p className="reconciliation-note"><strong>Recorded decision:</strong> {current.resolution_notes}<br />{current.reviewer_name ? `By ${current.reviewer_name} · ${date(current.resolved_at)}` : ''}</p>}
      </div>
    </section>}
    <section className="panel"><h2>Recent comparisons</h2>{runs.length ? <div className="tablewrap"><table><thead><tr><th>Started</th><th>Reviewer</th><th>Status</th><th>Stripe</th><th>Plaid</th><th>Matched</th><th>Differences</th></tr></thead><tbody>{runs.map(run => <tr key={String(run.id)}><td>{date(run.started_at)}</td><td>{run.reviewer_name}</td><td>{run.status}</td><td>{run.stripe_records}</td><td>{run.plaid_records}</td><td>{run.matched_records}</td><td>{run.discrepancy_records}</td></tr>)}</tbody></table></div> : <p>No comparisons yet.</p>}</section>
  </main>;
}
