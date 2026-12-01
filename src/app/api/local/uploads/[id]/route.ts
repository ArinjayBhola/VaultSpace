import { backendRoute } from '@/runtime/backend-route';
export const runtime = 'nodejs';
export const maxDuration = 300;
export async function PUT(request: Request) {
  return backendRoute(request, async () =>
    Response.json({ error: { message: 'Not found.' } }, { status: 404 }),
  );
}
