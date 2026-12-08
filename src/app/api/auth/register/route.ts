import { currentUser, demoSignupEnabled, registerOwner } from '@/lib/auth';
import { BankError } from '@/lib/ledger';
import { errorResponse, jsonObject } from '@/lib/http';

export async function POST(request: Request) {
  try {
    if (!demoSignupEnabled()) throw new BankError('Demo registration is disabled', 403);
    if (await currentUser()) throw new BankError('Sign out before creating another business login', 409);
    const { businessName, ownerName, email, password } = await jsonObject(request);
    if (typeof businessName !== 'string' || typeof ownerName !== 'string' || typeof email !== 'string' || typeof password !== 'string') throw new BankError('Business name, your name, email, and password are required');
    return Response.json(await registerOwner(businessName, ownerName, email, password), { status: 201 });
  } catch (error) { return errorResponse(error); }
}
