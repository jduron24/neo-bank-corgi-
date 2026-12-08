import { requireUser } from '@/lib/auth';
import { BankError } from '@/lib/ledger';
import { errorResponse } from '@/lib/http';
import { getReconciliationView, runReconciliation } from '@/lib/reconciliation';
import { connection } from 'next/server';

async function reviewerId() {
  const user = await requireUser();
  if (user.role !== 'OPERATIONS') throw new BankError('Operations access required', 403);
  return user.id;
}

export async function GET() {
  await connection();
  try { await reviewerId(); return Response.json(await getReconciliationView()); }
  catch (error) { return errorResponse(error); }
}

export async function POST() {
  try { return Response.json(await runReconciliation(await reviewerId())); }
  catch (error) { return errorResponse(error); }
}
