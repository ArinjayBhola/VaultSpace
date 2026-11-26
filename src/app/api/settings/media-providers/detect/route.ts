import { z } from 'zod';
import { eq, sql } from 'drizzle-orm';
import { db } from '@/db';
import { mediaProviders, settings } from '@/db/schema';
import { vaultWriteLock } from '@/db/lock';
import { owner, ApiError } from '@/lib/auth';
import { originGuard, readJSON, respond } from '@/lib/api';
import { listMediaProviders } from '@/features/media-providers/service';
import { providerDefinitions } from '@/lib/media-provider';
import { checkMediaLink } from '@/lib/media-link-check';

export const maxDuration = 60;
export async function POST(request: Request) {
  return respond(async () => {
    originGuard(request);
    const user = await owner();
    const { url } = z
      .object({ url: z.string().trim().min(1).max(8192) })
      .parse(await readJSON(request));
    const [[preferences], providers] = await Promise.all([
      db().select().from(settings).where(eq(settings.ownerId, user.id)),
      listMediaProviders(user.id),
    ]);
    let result: Awaited<ReturnType<typeof checkMediaLink>>;
    try {
      result = await checkMediaLink(
        url,
        AbortSignal.any([request.signal, AbortSignal.timeout(45000)]),
        new URL(request.url).origin,
        providerDefinitions(providers),
        Math.min(
          Number(process.env.MAX_UPLOAD_BYTES || 1073741824),
          5 * 1024 ** 3,
          preferences?.maxUploadBytes ?? Infinity,
        ),
      );
    } catch {
      throw new ApiError(
        400,
        'LINK_UNAVAILABLE',
        'We could not read an image or video from this link. Make sure it opens without signing in, try a direct image/video link, or upload the file instead.',
      );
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
