import { login } from '@/lib/auth';
import { errorResponse, jsonObject } from '@/lib/http';
import { BankError } from '@/lib/ledger';
export async function POST(request: Request) {
  try {
    const body = await jsonObject(request);
    if (typeof body.email !== 'string' || typeof body.password !== 'string') throw new BankError('Email and password are required');
    return Response.json(await login(body.email, body.password));
  } catch (error) { return errorResponse(error); }
}
