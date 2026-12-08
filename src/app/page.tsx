import { currentUser, demoSignupEnabled } from '@/lib/auth';
import { getAccountBalance, getAccountForBusiness, getTransactionHistory } from '@/lib/ledger';
import Dashboard from './dashboard';
import { redirect } from 'next/navigation';
import { getCard } from '@/lib/cards';
import { query } from '@/lib/db';
import { Suspense } from 'react';
import { getExternalBankAccounts } from '@/lib/external-bank-accounts';
import { getPaymentHistory } from '@/lib/payments';
import type { User } from '@/lib/auth';
import type { Account } from '@/lib/ledger';
import { AppLoading, OwnerDashboardSkeleton } from './loading-screens';
export const instant = false;

export default function Home() {
  return <Suspense fallback={<AppLoading />}><HomeContent /></Suspense>;
}

async function HomeContent() {
  const user = await currentUser();
  if (!user) return <Dashboard user={null} account={null} balance={null} transactions={[]} card={null} holds={[]} sandbox={false} plaidSandbox={false} signupEnabled={demoSignupEnabled()} externalAccounts={[]} payments={[]} />;
  // Reviewers have no owner dashboard; send them straight to the financial review.
  if (user.role === 'OPERATIONS') redirect('/operations');
  const account = user.business_id ? await getAccountForBusiness(user.business_id) : null;
  if (!account) return <Dashboard user={user} account={null} balance={null} transactions={[]} card={null} holds={[]} sandbox={false} plaidSandbox={false} signupEnabled={demoSignupEnabled()} externalAccounts={[]} payments={[]} />;
  return <Suspense fallback={<OwnerDashboardSkeleton name={user.name} email={user.email} />}><OwnerContent user={user} account={account} /></Suspense>;
}

async function OwnerContent({ user, account }: { user: User; account: Account }) {
  // Independent reads run together so the dashboard appears sooner.
  const [balance, transactions, card, holds, externalAccounts, payments] = await Promise.all([
    getAccountBalance(account.id),
    getTransactionHistory(account.id),
    getCard(account.id),
    query<{ stripe_authorization_id: string; authorized_amount_cents: string; remaining_hold_cents: string; status: string }>('SELECT stripe_authorization_id,authorized_amount_cents,remaining_hold_cents,status FROM authorization_holds WHERE account_id=$1 ORDER BY created_at DESC LIMIT 20', [account.id]).then(result => result.rows),
    getExternalBankAccounts(account.id),
    getPaymentHistory(account.id),
  ]);
  return <Dashboard user={user} account={account} balance={balance} transactions={transactions} card={card} holds={holds} sandbox={process.env.STRIPE_SANDBOX_ENABLED === 'true'} plaidSandbox={process.env.PLAID_SANDBOX_ENABLED === 'true' && process.env.PLAID_ENV === 'sandbox'} signupEnabled={demoSignupEnabled()} externalAccounts={externalAccounts} payments={payments} />;
}
