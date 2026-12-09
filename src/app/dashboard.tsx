'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import type { Account, Balance, BankTransaction } from '@/lib/ledger';
import type { User } from '@/lib/auth';
import type { CardRecord } from '@/lib/cards';
import type { ExternalBankAccount } from '@/lib/external-bank-accounts';
import type { Payment } from '@/lib/payments';
import OwnerDashboard from './owner-dashboard';

type HoldView = { stripe_authorization_id: string; authorized_amount_cents: string; remaining_hold_cents: string; status: string };
type Props = { user: User | null; account: Account | null; balance: Balance | null; transactions: BankTransaction[]; card: CardRecord | null; holds: HoldView[]; sandbox: boolean; plaidSandbox: boolean; signupEnabled: boolean; externalAccounts: ExternalBankAccount[]; payments: Payment[] };

export default function Dashboard({ user, account, balance, transactions, card, holds, sandbox, plaidSandbox, signupEnabled, externalAccounts, payments }: Props) {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [businessName, setBusinessName] = useState('');
  const [ownerName, setOwnerName] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [mode, setMode] = useState<'signin' | 'register'>('signin');
  const [error, setError] = useState('');
  const [requesting, setRequesting] = useState(false);
  // router.refresh() keeps client state, so the request flag must be cleared on success;
  // the transition keeps controls disabled until the refreshed page has arrived.
  const [refreshing, startRefresh] = useTransition();
  const busy = requesting || refreshing;
  const [showPassword, setShowPassword] = useState(false);

  async function send(url: string, body?: object) {
    setRequesting(true); setError('');
    try {
      const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? 'Request failed');
      if (data.role === 'OPERATIONS') { router.replace('/operations'); return; }
      startRefresh(() => router.refresh());
      setRequesting(false);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Request failed'); setRequesting(false); }
  }

  if (user && account) return <OwnerDashboard user={user} account={account} balance={balance} transactions={transactions} card={card} holds={holds} sandbox={sandbox} plaidSandbox={plaidSandbox} externalAccounts={externalAccounts} payments={payments} />;

  const switchMode = (next: 'signin' | 'register') => { setMode(next); setError(''); setShowPassword(false); };
  const passwordField = (label: string, value: string, onChange: (value: string) => void, autoComplete: string, hint?: string) => <label className="auth-field">{label}
    <span className="auth-password"><input className="auth-input" type={showPassword ? 'text' : 'password'} value={value} onChange={event => onChange(event.target.value)} autoComplete={autoComplete} minLength={autoComplete === 'new-password' ? 12 : undefined} maxLength={128} required /><button type="button" className="auth-reveal" onClick={() => setShowPassword(shown => !shown)} aria-label={showPassword ? 'Hide password' : 'Show password'}>{showPassword ? 'Hide' : 'Show'}</button></span>
    {hint && <small>{hint}</small>}</label>;

  return <div className="owner-app auth-page">
    <div className="auth-shell">
      <aside className="auth-brand" aria-hidden="true">
        <span className="auth-brand-mark"><b>Corgi</b> Banking</span>
        <div><span className="auth-brand-kicker">CORGI BANKING · BUSINESS</span><p className="auth-brand-title">Business banking that keeps every cent accounted for.</p></div>
        <div className="virtual-card auth-brand-card"><div className="virtual-card-top"><span>✣</span><span>◖)))</span></div><div className="virtual-card-bottom"><span>BUSINESS CHECKING<small>VIRTUAL CARD</small></span><strong>•••• ••••</strong></div></div>
        <ul className="auth-brand-points"><li>Balances backed by a double-entry ledger</li><li>Virtual cards through Stripe Issuing</li><li>ACH payouts through Plaid</li></ul>
        <span className="sandbox-pill">Sandbox environment</span>
      </aside>
      <main className="auth-panel">
        {!user ? <>
          <div className="auth-switch" role="tablist" aria-label="Sign in or create a login"><button type="button" role="tab" aria-selected={mode === 'signin'} className={`auth-tab${mode === 'signin' ? ' selected' : ''}`} onClick={() => switchMode('signin')}>Sign in</button>{signupEnabled && <button type="button" role="tab" aria-selected={mode === 'register'} className={`auth-tab${mode === 'register' ? ' selected' : ''}`} onClick={() => switchMode('register')}>Create a business login</button>}</div>
          {mode === 'signin' ? <>
            <span className="owner-kicker">WELCOME BACK</span><h1>Sign in to Corgi Banking</h1><p className="auth-lede">Manage your business account, cards and payments.</p>
            <form className="auth-form" onSubmit={event => { event.preventDefault(); send('/api/auth/login', { email, password }); }}>
              <label className="auth-field">Email<input className="auth-input" type="email" autoComplete="email" value={email} onChange={event => setEmail(event.target.value)} placeholder="you@business.com" required /></label>
              {passwordField('Password', password, setPassword, 'current-password')}
              <button className="money-submit" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
            </form>
          </> : <>
            <span className="owner-kicker">GET STARTED</span><h1>Create your business login</h1><p className="auth-lede">Start a demo business profile. You’ll choose whether to open a USD checking account after signing in.</p>
            <form className="auth-form" onSubmit={event => { event.preventDefault(); if (password !== confirmPassword) { setError('Passwords do not match'); return; } send('/api/auth/register', { businessName, ownerName, email, password }); }}>
              <div className="auth-row"><label className="auth-field">Business name<input className="auth-input" value={businessName} onChange={event => setBusinessName(event.target.value)} maxLength={100} autoComplete="organization" placeholder="Example LLC" required /></label><label className="auth-field">Your name<input className="auth-input" value={ownerName} onChange={event => setOwnerName(event.target.value)} maxLength={100} autoComplete="name" placeholder="Alex Rivera" required /></label></div>
              <label className="auth-field">Work email<input className="auth-input" type="email" value={email} onChange={event => setEmail(event.target.value)} autoComplete="email" placeholder="you@business.com" required /></label>
              {passwordField('Password', password, setPassword, 'new-password', 'At least 12 characters.')}
              {passwordField('Confirm password', confirmPassword, setConfirmPassword, 'new-password')}
              <button className="money-submit" disabled={busy}>{busy ? 'Creating login…' : 'Create login'}</button>
            </form>
          </>}
        </> : <>
          <div className="auth-panel-top"><span className="owner-kicker">NEXT STEP</span><button className="owner-signout" onClick={() => send('/api/auth/logout')} disabled={busy}>Sign out</button></div>
          <h1>Welcome, {user.name}</h1><p className="auth-lede">Your business profile is ready. Open one USD checking account when you’re ready.</p>
          <ul className="auth-checklist"><li><span aria-hidden="true">✓</span>Business profile created</li><li><span aria-hidden="true">2</span>Open business checking. Recorded and available balances start at $0.00.</li><li><span aria-hidden="true">3</span>Add funds, create a virtual card and link a bank</li></ul>
          <button className="money-submit" disabled={busy} onClick={() => send('/api/accounts')}>{busy ? 'Opening account…' : 'Open account'}</button>
        </>}
        {error && <p role="alert" className="money-status error"><span aria-hidden="true">!</span>{error}</p>}
      </main>
    </div>
  </div>;
}
