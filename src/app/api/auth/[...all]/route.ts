import { backendRoute } from '@/runtime/backend-route';
import { auth } from '@/lib/auth';
import { respond } from '@/lib/api';
import { invalidatePrivateBrowserCache } from '@/lib/private-cache';
async function cloudGET(req: Request) {
  try {
    return await auth().handler(req);
  } catch (e) {
    return respond(async () => {
      throw e;
    });
  }
}
async function cloudPOST(req: Request) {
  try {
    const response = await auth().handler(req);
    const path = new URL(req.url).pathname;
    return /\/(sign-out|sign-in\/email|change-password|revoke-session|revoke-sessions|revoke-other-sessions)$/.test(
      path,
    )
      ? invalidatePrivateBrowserCache(response)
      : response;
  } catch (e) {
    return respond(async () => {
      throw e;
    });
  }
}

export async function GET(req: Request) {
  return backendRoute(req, () => cloudGET(req));
}

export async function POST(req: Request) {
  return backendRoute(req, () => cloudPOST(req));
}
