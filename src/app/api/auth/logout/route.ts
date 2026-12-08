import { logout } from '@/lib/auth';
export async function POST(request: Request) {
  await logout();
  if (request.headers.get('accept')?.includes('text/html')) return Response.redirect(new URL('/', request.url), 303);
  return Response.json({ ok: true });
}
