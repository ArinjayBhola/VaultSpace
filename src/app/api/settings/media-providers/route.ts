import { backendRoute } from '@/runtime/backend-route';
import { z } from 'zod';
import { and, eq, sql } from 'drizzle-orm';
import { db } from '@/db';
import { mediaProviders } from '@/db/schema';
import { vaultWriteLock } from '@/db/lock';
import { listMediaProviders } from '@/features/media-providers/service';
import { owner, ApiError } from '@/lib/auth';
import { originGuard, readJSON, respond } from '@/lib/api';
import { id } from '@/lib/validation';
import { mediaProviderInput } from '@/lib/media-provider';
import { RemoteMediaError, validatePublicMediaUrl } from '@/lib/remote-media';

const inputSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('save'),
    id: id.optional(),
    provider: mediaProviderInput,
  }),
  z.object({ action: z.literal('toggle'), id, enabled: z.boolean() }),
  z.object({ action: z.literal('delete'), id }),
]);

async function cloudGET() {
  return respond(async () => {
    const user = await owner();
    return { providers: await listMediaProviders(user.id) };
  });
}
async function cloudPOST(request: Request) {
  return respond(async () => {
    originGuard(request);
    const user = await owner();
    const input = inputSchema.parse(await readJSON(request));
    if (input.action === 'save') {
      try {
        const signal = AbortSignal.any([
          request.signal,
          AbortSignal.timeout(10000),
        ]);
        await Promise.all([
          validatePublicMediaUrl(input.provider.websiteUrl, signal),
          validatePublicMediaUrl(
            input.provider.endpointUrl.replace('{format}', 'json'),
            signal,
          ),
        ]);
      } catch (error) {
        throw new ApiError(
          400,
          'INVALID_PROVIDER',
          error instanceof RemoteMediaError
            ? error.message
            : 'The provider website or endpoint could not be reached. Check the URLs and try again.',
        );
      }
      await db().transaction(async (tx) => {
        await tx.execute(vaultWriteLock);
        const [duplicate] = await tx
          .select({ id: mediaProviders.id })
          .from(mediaProviders)
          .where(
            and(
              eq(mediaProviders.ownerId, user.id),
              eq(mediaProviders.endpointUrl, input.provider.endpointUrl),
            ),
          )
          .limit(1);
        if (duplicate && duplicate.id !== input.id)
          throw new ApiError(
            409,
            'PROVIDER_EXISTS',
            'This oEmbed endpoint is already configured. Edit the existing provider instead.',
          );
        if (input.id) {
          const changed = await tx
            .update(mediaProviders)
            .set({ ...input.provider, updatedAt: new Date() })
            .where(
              and(
                eq(mediaProviders.id, input.id),
                eq(mediaProviders.ownerId, user.id),
              ),
            )
            .returning({ id: mediaProviders.id });
          if (!changed.length)
            throw new ApiError(404, 'NOT_FOUND', 'Provider not found.');
        } else {
          const [count] = await tx
            .select({ value: sql<number>`count(*)::int` })
            .from(mediaProviders)
            .where(eq(mediaProviders.ownerId, user.id));
          if (count.value >= 100)
            throw new ApiError(
              400,
              'PROVIDER_LIMIT',
              'You can save up to 100 custom providers.',
            );
          await tx
            .insert(mediaProviders)
            .values({ ownerId: user.id, ...input.provider });
        }
      });
    } else {
      const where = and(
        eq(mediaProviders.id, input.id),
        eq(mediaProviders.ownerId, user.id),
      );
      const changed =
        input.action === 'delete'
          ? await db()
              .delete(mediaProviders)
              .where(where)
              .returning({ id: mediaProviders.id })
          : await db()
              .update(mediaProviders)
              .set({ enabled: input.enabled, updatedAt: new Date() })
              .where(where)
              .returning({ id: mediaProviders.id });
      if (!changed.length)
        throw new ApiError(404, 'NOT_FOUND', 'Provider not found.');
    }
    return { providers: await listMediaProviders(user.id) };
  });
}

export async function GET(request: Request) {
  return backendRoute(request, () => cloudGET());
}

export async function POST(request: Request) {
  return backendRoute(request, () => cloudPOST(request));
}
