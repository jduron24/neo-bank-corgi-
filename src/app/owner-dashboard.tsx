'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import type { Account, Balance, BankTransaction } from '@/lib/ledger';
import type { User } from '@/lib/auth';
import type { CardRecord } from '@/lib/cards';
import type { ExternalBankAccount } from '@/lib/external-bank-accounts';
import type { Payment } from '@/lib/payments';
import ExternalBankAccounts from './external-bank-accounts';
import SendPayment from './send-payment';
import AnimatedMoney from './animated-money';
import { useLiveRefresh } from './use-live-refresh';

type HoldView = { stripe_authorization_id: string; remaining_hold_cents: string; status: string };
type Props = { user: User; account: Account; balance: Balance | null; transactions: BankTransaction[]; card: CardRecord | null; holds: HoldView[]; sandbox: boolean; plaidSandbox: boolean; externalAccounts: ExternalBankAccount[]; payments: Payment[] };
const money = (cents: string | number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(Number(cents) / 100);
const quickAmounts = [100, 500, 1000, 5000];
// Converts a dollar string such as "12.5" to integer cents; null when it is not a valid positive amount.
function dollarsToCents(value: string) {
  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(value)) return null;
  const [whole, fraction = ''] = value.split('.');
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  return Number.isSafeInteger(cents) && cents > 0 ? cents : null;
}

function settledSpending(transactions: BankTransaction[]) {
  const months = new Map<string, { label: string; cents: number }>();
  for (const transaction of transactions) {
    if (transaction.status !== 'COMPLETED' || !['CARD_PURCHASE', 'OUTBOUND_PAYMENT'].includes(transaction.type)) continue;
    const date = new Date(transaction.settled_at ?? transaction.created_at);
    if (Number.isNaN(date.getTime())) continue;
    const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
    const item = months.get(key) ?? { label: date.toLocaleDateString('en-US', { month: 'short', year: '2-digit' }), cents: 0 };
    item.cents += Number(transaction.amount_cents);
    months.set(key, item);
  }
  return [...months.entries()].sort(([a], [b]) => a.localeCompare(b)).slice(-4).map(([, value]) => value);
}

export default function OwnerDashboard({ user, account, balance, transactions, card, holds, sandbox, plaidSandbox, externalAccounts, payments }: Props) {
  const router = useRouter();
  useLiveRefresh();
  const [amount, setAmount] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [addingFunds, setAddingFunds] = useState(false);
  const [fundsStatus, setFundsStatus] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const [stripeNotice, setStripeNotice] = useState('');
  const [stripeNeedsWebhook, setStripeNeedsWebhook] = useState(false);
  const [pendingStripeAction, setPendingStripeAction] = useState<{ kind: 'capture' | 'refund'; transactionCount: number } | null>(null);
  const [showCardTerms, setShowCardTerms] = useState(false);
  const [acceptedCardTerms, setAcceptedCardTerms] = useState(false);
  const activeHolds = holds.filter(hold => hold.status === 'ACTIVE');
  const purchaseCount = transactions.filter(transaction => transaction.type === 'CARD_PURCHASE' && transaction.status === 'COMPLETED').length;
  const refundCount = transactions.filter(transaction => transaction.type === 'CARD_REFUND').length;
  const refundablePurchase = transactions.find(transaction => transaction.type === 'CARD_PURCHASE' && transaction.status === 'COMPLETED' && Number(transaction.amount_cents) - transactions.filter(refund => refund.type === 'CARD_REFUND' && refund.parent_transaction_id === transaction.id).reduce((sum, refund) => sum + Number(refund.amount_cents), 0) >= 6500);
  const waitingForStripe = pendingStripeAction && (pendingStripeAction.kind === 'capture' ? purchaseCount <= pendingStripeAction.transactionCount : refundCount <= pendingStripeAction.transactionCount);
  const spending = settledSpending(transactions);
  const maxSpending = Math.max(1, ...spending.map(month => month.cents));

  async function send(url: string, body?: object): Promise<string | null> {
    setBusy(true); setError('');
    try {
      const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? 'Request failed');
      if (url === '/api/deposits') setAmount('');
      if (url.includes('/sandbox/stripe/')) {
        const kind = url.endsWith('/capture') ? 'capture' : 'refund';
        setPendingStripeAction({ kind, transactionCount: kind === 'capture' ? purchaseCount : refundCount });
        setStripeNotice('Stripe action submitted. Balances update after its verified webhook arrives.');
      }
      router.refresh();
      return null;
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'Request failed';
      setError(message);
      return message;
    } finally { setBusy(false); }
  }
  async function authorizeTestPurchase() {
    setBusy(true); setError(''); setStripeNotice('Requesting an $80 authorization from Stripe…');
    try {
      const response = await fetch('/api/sandbox/stripe/authorize', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ amountCents: 8000 }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? 'Stripe authorization request failed');
      if (!result.approved) {
        setStripeNotice(result.reason === 'webhook_timeout'
          ? `Stripe declined authorization ${result.id}: the authorization webhook timed out. Check that Stripe can reach /api/webhooks/stripe and that its signing secret is correct. No funds were reserved.`
          : `Stripe declined authorization ${result.id}${result.reason ? ` (${result.reason})` : ''}. No funds were reserved.`);
        return;
      }
      setStripeNotice(`Stripe approved authorization ${result.id}. Waiting for the signed webhook to record the $80 hold…`);
      const previousHold = Number(balance?.card_hold_cents ?? 0);
      for (let attempt = 0; attempt < 10; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 1500));
        const check = await fetch(`/api/accounts/${account.id}/balance`, { cache: 'no-store' });
        if (!check.ok) continue;
        const current: Balance = await check.json();
        if (Number(current.card_hold_cents) >= previousHold + 8000) {
          setStripeNeedsWebhook(false);
          setStripeNotice(`Authorization ${result.id} is active. $80 is now reserved.`);
          router.refresh();
          return;
        }
      }
      setStripeNeedsWebhook(true);
      setStripeNotice(`Stripe approved authorization ${result.id}, but no $80 hold reached this account. Configure the Stripe authorization and event webhooks, then check /operations. Do not settle this authorization until its hold appears.`);
    } catch (cause) {
      setStripeNotice('');
      setError(cause instanceof Error ? cause.message : 'Stripe authorization request failed');
    } finally { setBusy(false); }
  }
  async function addFunds(event: React.FormEvent) {
    event.preventDefault();
    const cents = dollarsToCents(amount.trim());
    if (!cents) { setFundsStatus({ kind: 'error', text: 'Enter a positive dollar amount with at most two decimal places.' }); return; }
    setAddingFunds(true); setFundsStatus(null);
    const failure = await send('/api/deposits', { amountCents: cents });
    setAddingFunds(false);
    if (failure) { setError(''); setFundsStatus({ kind: 'error', text: failure }); return; }
    setFundsStatus({ kind: 'success', text: `${money(cents)} deposit requested. It stays pending until a reviewer clears it.` });
  }

  return <div className="owner-app">
    <nav className="owner-rail" aria-label="Dashboard sections">
      <a href="#overview" className="owner-mark" aria-label="Corgi Banking overview">✣</a>
      <a href="#overview" className="rail-link active" aria-label="Overview" title="Overview">⌂</a>
      <a href="#funding" className="rail-link" aria-label="Add funds" title="Add funds">↧</a>
      <a href="#payments" className="rail-link" aria-label="Payments" title="Payments">↗</a>
      <a href="#cards" className="rail-link" aria-label="Cards" title="Cards">▣</a>
      <a href="#activity" className="rail-link" aria-label="Activity" title="Activity">◷</a>
    </nav>
    <main className="owner-canvas" id="overview">
      <header className="owner-header"><div><span className="owner-kicker">CORGI BANKING <span>·</span> BUSINESS CHECKING</span><h1>Hi, {user.name}</h1><p>Your money at a glance.</p></div><div className="owner-header-actions"><span className="live-pill"><span aria-hidden="true" /> Live updates</span><span className="sandbox-pill">Sandbox</span><button className="owner-signout" onClick={() => send('/api/auth/logout')} disabled={busy}>Sign out</button></div></header>
      <div className="owner-top-grid"><div className="owner-primary">
        <section className="owner-balance-hero" aria-labelledby="available-heading"><span id="available-heading">Available to spend</span><strong><AnimatedMoney cents={balance?.available_balance_cents ?? 0} /></strong><p>Recorded balance <AnimatedMoney cents={balance?.recorded_balance_cents ?? 0} /></p></section>
        <div className="owner-overview-grid"><section className="owner-card-panel" id="cards"><div className="virtual-card" aria-label={card ? `Virtual card ending in ${card.last_four ?? 'unknown'}` : 'Virtual card not created'}><div className="virtual-card-top"><span>✣</span><span aria-hidden="true">◖)))</span></div><div className="virtual-card-bottom"><span>BUSINESS CHECKING<small>VIRTUAL CARD</small></span><strong>{card?.last_four ? `•••• ${card.last_four}` : '•••• ••••'}</strong></div></div><div className="owner-card-caption"><div><h2>{card ? 'Your virtual card' : 'Virtual card'}</h2><p>{card ? `${card.brand ?? 'Card'} · ${card.status}` : 'Ready when you are'}</p></div>{!card && <button disabled={busy || !sandbox} onClick={() => setShowCardTerms(true)}>Create card</button>}</div>{!card && showCardTerms && <div className="owner-card-terms"><p>Before creating your sandbox card, review the <a href="https://stripe.com/legal/issuing/celtic-authorized-user-terms" target="_blank" rel="noopener noreferrer">Stripe Issuing Authorized User Terms ↗</a>.</p><label><input type="checkbox" checked={acceptedCardTerms} onChange={event => setAcceptedCardTerms(event.target.checked)} /> I have read and accept these terms for this card.</label><div className="owner-card-terms-actions"><button type="button" onClick={() => send('/api/cards', { acceptTerms: true })} disabled={busy || !acceptedCardTerms}>Accept and create card</button><button type="button" className="secondary" onClick={() => { setShowCardTerms(false); setAcceptedCardTerms(false); }} disabled={busy}>Cancel</button></div></div>}</section>
          <section className="owner-insights" aria-label="Account totals"><div><span>Pending incoming</span><strong><AnimatedMoney cents={balance?.pending_inbound_cents ?? 0} /></strong><small>Awaiting deposit clearance</small></div><div><span>Pending outbound</span><strong><AnimatedMoney cents={balance?.pending_outbound_cents ?? 0} /></strong><small>Reserved for payments</small></div><div><span>Card holds</span><strong><AnimatedMoney cents={balance?.card_hold_cents ?? 0} /></strong><small>{activeHolds.length} active authorization{activeHolds.length === 1 ? '' : 's'}</small></div></section></div>
        <section className="owner-recent"><div className="owner-section-heading"><div><span className="owner-kicker">ACTIVITY</span><h2>Latest transactions</h2></div><a href="#activity">View all ↗</a></div>{transactions.length ? <div className="owner-recent-list">{transactions.slice(0, 5).map(transaction => <div className="owner-recent-row" key={transaction.id}><span className="transaction-glyph" aria-hidden="true">{['DEPOSIT', 'PAYMENT_RETURN', 'CARD_REFUND'].includes(transaction.type) ? '↙' : '↗'}</span><div className="owner-recent-name"><strong>{transaction.description ?? transaction.type.replaceAll('_', ' ')}</strong><small>{transaction.type.replaceAll('_', ' ')} · {new Date(transaction.created_at).toLocaleDateString()}</small></div><span className={`badge ${transaction.status.toLowerCase()}`}>{transaction.status}</span><strong className="owner-recent-amount">{['DEPOSIT', 'PAYMENT_RETURN', 'CARD_REFUND'].includes(transaction.type) ? '+' : '−'}{money(transaction.amount_cents)}</strong></div>)}</div> : <p>No transactions yet. Add funds to get started.</p>}</section>
      </div><aside className="owner-side" aria-label="Profile and spending"><section className="owner-profile"><div className="owner-avatar" aria-hidden="true">{user.name.trim().split(/\s+/).slice(0, 2).map(part => part[0]?.toUpperCase()).join('')}</div><h2>{user.name}</h2><p>{user.email}</p><div className="owner-profile-detail"><span>Account status</span><strong>{account.status}</strong></div><div className="owner-profile-detail"><span>Currency</span><strong>{account.currency}</strong></div><div className="owner-profile-detail"><span>Account ID</span><strong className="owner-account-id">{account.id}</strong></div></section><section className="owner-spending"><span className="owner-kicker">OUTGOING</span><h2>Settled spending</h2>{spending.length ? <div className="owner-spending-chart" aria-label="Settled outgoing by month">{spending.map(month => <div className="owner-spending-bar" key={month.label}><span title={`${month.label}: ${money(month.cents)}`} style={{ height: `${Math.max(10, Math.round(month.cents / maxSpending * 100))}%` }} /><strong>{month.label}</strong><small>{money(month.cents)}</small></div>)}</div> : <p>No settled card purchases or outbound payments yet.</p>}<p className="owner-chart-note">Completed purchases and payments from your transaction history.</p></section></aside></div>
      <div className="owner-actions-grid"><section className="panel funding add-funds" id="funding">
          <div className="money-head"><div><span className="owner-kicker">MOVE MONEY</span><h2>Add funds</h2></div><span className="money-tag">Simulated deposit</span></div>
          <form onSubmit={addFunds} noValidate>
            <label htmlFor="add-funds-amount" className="money-label">Amount</label>
            <div className={`money-field${fundsStatus?.kind === 'error' ? ' invalid' : ''}`}><span className="money-symbol" aria-hidden="true">$</span><input id="add-funds-amount" inputMode="decimal" autoComplete="off" placeholder="0.00" value={amount} onChange={event => { setAmount(event.target.value); setFundsStatus(null); }} aria-invalid={fundsStatus?.kind === 'error'} aria-describedby="money-help" /><span className="money-currency">USD</span></div>
            <div className="money-presets" role="group" aria-label="Quick amounts">{quickAmounts.map(dollars => <button type="button" key={dollars} className={`money-chip${dollarsToCents(amount.trim()) === dollars * 100 ? ' selected' : ''}`} aria-pressed={dollarsToCents(amount.trim()) === dollars * 100} onClick={() => { setAmount(String(dollars)); setFundsStatus(null); }} disabled={addingFunds}>{money(dollars * 100).replace('.00', '')}</button>)}</div>
            <button type="submit" className="money-submit" disabled={busy}>{addingFunds ? 'Adding…' : dollarsToCents(amount.trim()) ? `Add ${money(dollarsToCents(amount.trim())!)}` : 'Add funds'}</button>
            <p id="money-help" className="money-help"><span aria-hidden="true">◷</span> Shows as pending incoming until a reviewer clears it. It counts toward your available balance after that.</p>
            {fundsStatus && <p role={fundsStatus.kind === 'error' ? 'alert' : 'status'} className={`money-status ${fundsStatus.kind}`}><span aria-hidden="true">{fundsStatus.kind === 'error' ? '!' : '✓'}</span>{fundsStatus.text}</p>}
          </form>
        </section><section className="panel owner-account-summary"><span className="owner-kicker">ACCOUNT</span><h2>Business checking</h2><p>USD · {account.status}</p><div><span>Recorded balance</span><strong><AnimatedMoney cents={balance?.recorded_balance_cents ?? 0} /></strong></div><div><span>Available balance</span><strong><AnimatedMoney cents={balance?.available_balance_cents ?? 0} /></strong></div></section></div>
      <div className="owner-workflow-grid"><div id="payments"><SendPayment recipients={externalAccounts} payments={payments} availableCents={balance?.available_balance_cents ?? 0} pendingCents={balance?.pending_outbound_cents ?? 0} enabled={plaidSandbox} /></div><ExternalBankAccounts accounts={externalAccounts} enabled={plaidSandbox} /></div>
      <div className="owner-workflow-grid"><section className="panel"><span className="owner-kicker">CARDS</span><h2>Card activity</h2><p>Pending purchases: {activeHolds.length} · Settled purchases: {transactions.filter(transaction => transaction.type === 'CARD_PURCHASE' && transaction.status === 'COMPLETED').length} · Refunds: {transactions.filter(transaction => transaction.type === 'CARD_REFUND').length}</p>{activeHolds.map(hold => <p className="hold-item" key={hold.stripe_authorization_id}>Authorization {hold.stripe_authorization_id}: {money(hold.remaining_hold_cents)} reserved</p>)}{sandbox && card && <div className="sandbox"><h3>Stripe sandbox testing</h3><p>These controls use Stripe test helpers. Balances update after signed webhooks are processed.</p><div className="actions"><button disabled={busy || stripeNeedsWebhook} onClick={authorizeTestPurchase}>Authorize $80</button><button disabled={busy || !activeHolds.length || !!waitingForStripe} onClick={() => { const hold = activeHolds[0]; if (hold) send('/api/sandbox/stripe/capture', { authorizationId: hold.stripe_authorization_id, amountCents: 6500 }); }}>Settle $65</button><button disabled={busy || !!waitingForStripe || !refundablePurchase} onClick={() => { if (refundablePurchase) send('/api/sandbox/stripe/refund', { purchaseId: refundablePurchase.id, amountCents: 6500 }); }}>Refund $65</button><button className="secondary" onClick={() => router.refresh()}>Refresh</button></div>{stripeNotice && <p role="status" className="stripe-notice">{stripeNotice}</p>}</div>}</section><section className="panel" id="activity"><span className="owner-kicker">HISTORY</span><h2>Transaction history</h2>{transactions.length ? <div className="tablewrap"><table><thead><tr><th>Transaction</th><th>Created</th><th>Status</th><th className="right">Amount</th></tr></thead><tbody>{transactions.map(transaction => <tr key={transaction.id}><td>{transaction.description ?? transaction.type}<small>{transaction.external_id}</small></td><td>{new Date(transaction.created_at).toLocaleString()}</td><td><span className={`badge ${transaction.status.toLowerCase()}`}>{transaction.status}</span></td><td className="right">{money(transaction.amount_cents)}</td></tr>)}</tbody></table></div> : <p>No transactions yet.</p>}</section></div>
      {error && <p role="alert" className="error">{error}</p>}
    </main>
  </div>;
}
