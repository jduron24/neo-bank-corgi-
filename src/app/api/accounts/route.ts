import { requireOwner, requireUser } from '@/lib/auth';
import { errorResponse } from '@/lib/http';
import { createAccount, getAccountForBusiness } from '@/lib/ledger';
import { connection } from 'next/server';
export async function POST() {
  try { const businessId = requireOwner(await requireUser()); return Response.json(await createAccount(businessId), { status: 201 }); }
  catch (error) { return errorResponse(error); }
}
export async function GET() {
  await connection();
  try { const businessId = requireOwner(await requireUser()); return Response.json(await getAccountForBusiness(businessId)); }
  catch (error) { return errorResponse(error); }
}
