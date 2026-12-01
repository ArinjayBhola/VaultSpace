import { backendRoute } from '@/runtime/backend-route';
import { z } from 'zod';
import { eq, sql } from 'drizzle-orm';
import { db } from '@/db';
import { mediaProviders } from '@/db/schema';
import { vaultWriteLock } from '@/db/lock';
import { owner } from '@/lib/auth';
import { originGuard, readJSON, respond } from '@/lib/api';
import { listMediaProviders } from '@/features/media-providers/service';
import { providerDefinitions } from '@/lib/media-provider';
import { checkMediaLink } from '@/lib/media-link-check';

export const maxDuration = 60;
async function cloudPOST(request: Request) {
  return respond(async () => {
    originGuard(request);
    const user = await owner();
    const { url } = z
      .object({ url: z.string().trim().min(1).max(8192) })
      .parse(await readJSON(request));
    const providers = await listMediaProviders(user.id);
    let result: Awaited<ReturnType<typeof checkMediaLink>>;
    try {
      result = await checkMediaLink(
        url,
        AbortSignal.any([request.signal, AbortSignal.timeout(45000)]),
        new URL(request.url).origin,
        providerDefinitions(providers),
      );
    } catch {
      return {
        kind: 'bookmark',
        message:
          'A preview is not available. You can still save this URL as a bookmark.',
        providers,
      };
    }
    let saved = false;
    if (result.provider) {
      const provider = result.provider;
      saved = await db().transaction(async (tx) => {
        await tx.execute(vaultWriteLock);
        const [count] = await tx
          .select({ value: sql<number>`count(*)::int` })
          .from(mediaProviders)
          .where(eq(mediaProviders.ownerId, user.id));
        if (count.value >= 100) return false;
        const inserted = await tx
          .insert(mediaProviders)
          .values({ ownerId: user.id, ...provider })
          .onConflictDoNothing()
          .returning({ id: mediaProviders.id });
        return inserted.length > 0;
      });
    }
    return {
      kind: result.kind,
      message: saved
        ? 'Website detected and saved. No extra setup is needed.'
        : `This ${result.kind} link is ready to add. No setup is needed.`,
      providers: await listMediaProviders(user.id),
    };
  });
}

export async function POST(request: Request) {
  return backendRoute(request, () => cloudPOST(request));
}
