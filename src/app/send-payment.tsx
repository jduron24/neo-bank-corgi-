'use client';

import { useRef, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import type { ExternalBankAccount } from '@/lib/external-bank-accounts';
import type { Payment } from '@/lib/payments';
import AnimatedMoney from './animated-money';

const money = (cents: string | number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(Number(cents) / 100);
const quickAmounts = [50, 100, 250];
const descriptionLimit = 15;

// Converts a dollar string such as "12.5" to integer cents; null when it is not a valid positive amount.
function dollarsToCents(value: string) {
  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(value)) return null;
  const [whole, fraction = ''] = value.split('.');
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  return Number.isSafeInteger(cents) && cents > 0 ? cents : null;
}

export default function SendPayment({ recipients, payments, availableCents, pendingCents, enabled }: { recipients: ExternalBankAccount[]; payments: Payment[]; availableCents: string | number; pendingCents: string | number; enabled: boolean }) {
  const router = useRouter();
  const activeRecipients = recipients.filter(r => r.status === 'ACTIVE');
  const [recipientId, setRecipientId] = useState(activeRecipients[0]?.id ?? '');
  const [amount, setAmount] = useState('');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const requestKey = useRef<string | null>(null);
  const available = Number(availableCents);
  const cents = dollarsToCents(amount.trim());
  const overAvailable = cents !== null && cents > available;
  const selectedRecipient = activeRecipients.find(r => r.id === recipientId);

  function changed() { requestKey.current = null; setStatus(null); }

  async function submit(event: FormEvent) {
    event.preventDefault(); setStatus(null);
    if (!cents) { setStatus({ kind: 'error', text: 'Enter a positive dollar amount with at most two decimal places.' }); return; }
    if (cents > available) { setStatus({ kind: 'error', text: `Amount exceeds your available ${money(available)}.` }); return; }
    if (!recipientId) { setStatus({ kind: 'error', text: 'Choose a linked bank account to pay.' }); return; }
    if (!/^[\x20-\x7e]{1,15}$/.test(description.trim())) { setStatus({ kind: 'error', text: `Enter a description of 1–${descriptionLimit} plain characters.` }); return; }
    requestKey.current ??= crypto.randomUUID();
    setBusy(true);
    try {
      const response = await fetch('/api/payments', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ recipientBankAccountId: recipientId, amountCents: cents, description: description.trim(), idempotencyKey: requestKey.current }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? 'Payment request failed');
      requestKey.current = null;
      setAmount(''); setDescription('');
      setStatus({ kind: 'success', text: `${money(cents)} to ${selectedRecipient?.institution_name ?? 'your bank'} is on its way. Funds are reserved until Plaid settles it.` });
      router.refresh();
    } catch (cause) { setStatus({ kind: 'error', text: cause instanceof Error ? cause.message : 'Payment request failed. Retry with the same form.' }); }
    finally { setBusy(false); }
  }

  return <section className="panel send-payment">
    <div className="money-head"><div><span className="owner-kicker">MOVE MONEY</span><h2>Send payment</h2></div><span className="money-tag">ACH · Sandbox</span></div>
    <div className="send-payment-balances"><div><span>Available</span><strong><AnimatedMoney cents={availableCents} /></strong></div><div><span>Pending outbound</span><strong><AnimatedMoney cents={pendingCents} /></strong></div></div>
    <form onSubmit={submit} noValidate>
      <fieldset className="send-payment-recipients" disabled={busy}>
        <legend className="money-label">Pay to</legend>
        {activeRecipients.length ? activeRecipients.map(r => <label key={r.id} className={`send-payment-recipient${r.id === recipientId ? ' selected' : ''}`}>
          <input type="radio" name="recipient" value={r.id} checked={r.id === recipientId} onChange={() => { setRecipientId(r.id); changed(); }} />
          <span className="send-payment-bank" aria-hidden="true">{r.institution_name.trim().charAt(0).toUpperCase()}</span>
          <span className="send-payment-recipient-name"><strong>{r.institution_name}</strong><small>{r.account_name} · {r.account_type}{r.account_mask ? ` •••• ${r.account_mask}` : ''}</small></span>
          <span className="send-payment-check" aria-hidden="true">✓</span>
        </label>) : <p className="send-payment-empty">Link a bank account under <a href="#bank-accounts">External bank accounts</a> to send a payment.</p>}
      </fieldset>
      <label htmlFor="send-payment-amount" className="money-label">Amount</label>
      <div className={`money-field${status?.kind === 'error' || overAvailable ? ' invalid' : ''}`}><span className="money-symbol" aria-hidden="true">$</span><input id="send-payment-amount" inputMode="decimal" autoComplete="off" placeholder="0.00" value={amount} onChange={event => { setAmount(event.target.value); changed(); }} aria-invalid={overAvailable || status?.kind === 'error'} aria-describedby="send-payment-help" /><span className="money-currency">USD</span></div>
      <div className="money-presets" role="group" aria-label="Quick amounts">
        {quickAmounts.map(dollars => <button type="button" key={dollars} className={`money-chip${cents === dollars * 100 ? ' selected' : ''}`} aria-pressed={cents === dollars * 100} disabled={busy || dollars * 100 > available} onClick={() => { setAmount(String(dollars)); changed(); }}>${dollars}</button>)}
        <button type="button" className={`money-chip${cents !== null && cents === available ? ' selected' : ''}`} aria-pressed={cents !== null && cents === available} disabled={busy || available <= 0} onClick={() => { setAmount((available / 100).toFixed(2)); changed(); }}>Max</button>
      </div>
      {overAvailable && <p className="send-payment-warning" role="status">That’s more than your available {money(available)}.</p>}
      <label htmlFor="send-payment-description" className="money-label">Description <span className="send-payment-count">{description.length}/{descriptionLimit}</span></label>
      <input id="send-payment-description" className="send-payment-text" value={description} maxLength={descriptionLimit} onChange={event => { setDescription(event.target.value); changed(); }} placeholder="Vendor payout" autoComplete="off" />
      <button type="submit" className="money-submit" disabled={!enabled || busy || !recipientId}>{busy ? 'Sending…' : cents && !overAvailable ? `Send ${money(cents)}` : 'Send payment'}</button>
      <p id="send-payment-help" className="money-help"><span aria-hidden="true">◷</span> {enabled ? 'Funds are reserved as soon as you send. Settlement or a return follows Plaid’s transfer events.' : 'Plaid sandbox payments are not enabled for this environment.'}</p>
      {status && <p role={status.kind === 'error' ? 'alert' : 'status'} className={`money-status ${status.kind}`}><span aria-hidden="true">{status.kind === 'error' ? '!' : '✓'}</span>{status.text}</p>}
    </form>
    <div className="send-payment-history">
      <h3>Payment history</h3>
      {payments.length ? <div className="owner-recent-list">{payments.map(p => <div className="owner-recent-row" key={p.id} title={`Payment ${p.id}`}>
        <span className="transaction-glyph" aria-hidden="true">↗</span>
        <div className="owner-recent-name"><strong>{p.description} · {p.institution_name}{p.account_mask ? ` •••• ${p.account_mask}` : ''}</strong><small>{new Date(p.created_at).toLocaleString()} · Plaid {p.provider_status}{p.failure_reason ? ` · ${p.failure_reason}` : ''}{p.settled_at ? ` · settled ${new Date(p.settled_at).toLocaleDateString()}` : ''}</small></div>
        <span className={`badge ${p.status.toLowerCase()}`}>{p.status}</span>
        <strong className="owner-recent-amount">−{money(p.amount_cents)}</strong>
      </div>)}</div> : <p className="send-payment-empty">No outbound payments yet.</p>}
    </div>
  </section>;
}
