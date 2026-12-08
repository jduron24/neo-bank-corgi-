'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { usePlaidLink, type PlaidLinkOnSuccessMetadata } from 'react-plaid-link';
import type { ExternalBankAccount } from '@/lib/external-bank-accounts';

type Candidate = { id: string; name: string; mask: string | null; subtype: string };

export default function ExternalBankAccounts({ accounts, enabled }: { accounts: ExternalBankAccount[]; enabled: boolean }) {
  const router = useRouter();
  const [linkToken, setLinkToken] = useState<string | null>(null);
  const [publicToken, setPublicToken] = useState<string | null>(null);
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const openedToken = useRef<string | null>(null);

  const onSuccess = useCallback((token: string | null, metadata: PlaidLinkOnSuccessMetadata) => {
    const eligible = metadata.accounts.filter(account => account.type === 'depository' && (account.subtype === 'checking' || account.subtype === 'savings'));
    if (!token || eligible.length === 0) { setError('Plaid did not return an eligible checking or savings account.'); return; }
    setCandidates(eligible.map(account => ({ id: account.id, name: account.name, mask: account.mask, subtype: account.subtype })));
    setSelectedId(eligible[0].id);
    setPublicToken(token);
  }, []);
  const { open, ready } = usePlaidLink({ token: linkToken, onSuccess, onExit: error => { if (error) setError(error.display_message || 'Plaid Link was closed with an error.'); } });

  useEffect(() => {
    if (ready && linkToken && openedToken.current !== linkToken) {
      openedToken.current = linkToken;
      open();
    }
  }, [ready, linkToken, open]);

  async function connect() {
    setBusy(true); setError(''); setPublicToken(null); setCandidates([]);
    try {
      const response = await fetch('/api/plaid/link-token', { method: 'POST' });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? 'Could not start Plaid Link');
      setLinkToken(body.linkToken);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not start Plaid Link'); }
    finally { setBusy(false); }
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!publicToken || !selectedId) return;
    setBusy(true); setError('');
    try {
      const response = await fetch('/api/plaid/exchange-token', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ publicToken, plaidAccountId: selectedId }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? 'Could not save bank account');
      setPublicToken(null); setCandidates([]); setLinkToken(null);
      router.refresh();
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not save bank account'); setBusy(false); }
  }

  return <section className="panel" id="bank-accounts"><h2>External bank accounts</h2><p>Plaid sandbox connection only. Connecting an account does not move funds or change your balance.</p>
    {accounts.length ? <div className="tablewrap"><table><thead><tr><th>Institution</th><th>Account</th><th>Type</th><th>Status</th></tr></thead><tbody>{accounts.map(account => <tr key={account.id}><td>{account.institution_name}</td><td>{account.account_name} {account.account_mask ? `•••• ${account.account_mask}` : '(masked)'}</td><td>{account.account_type}</td><td><span className={`badge ${account.status.toLowerCase()}`}>{account.status}</span></td></tr>)}</tbody></table></div> : <p>No external bank account connected.</p>}
    <button type="button" disabled={!enabled || busy} onClick={connect}>Connect a test bank account</button>
    {publicToken && <form onSubmit={save}><label>Choose an account<select value={selectedId} onChange={event => setSelectedId(event.target.value)}>{candidates.map(candidate => <option key={candidate.id} value={candidate.id}>{candidate.name} {candidate.mask ? `•••• ${candidate.mask}` : ''} · {candidate.subtype}</option>)}</select></label><button disabled={busy || !selectedId}>Save bank account</button></form>}
    {error && <p role="alert" className="error">{error}</p>}
  </section>;
}
