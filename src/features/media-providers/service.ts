import { and, asc, eq } from 'drizzle-orm';
import { db } from '@/db';
import { mediaProviders } from '@/db/schema';

export async function listMediaProviders(ownerId: string, enabledOnly = false) {
  return db()
    .select({
      id: mediaProviders.id,
      name: mediaProviders.name,
      websiteUrl: mediaProviders.websiteUrl,
      endpointUrl: mediaProviders.endpointUrl,
      schemes: mediaProviders.schemes,
      enabled: mediaProviders.enabled,
    })
    .from(mediaProviders)
    .where(
      and(
        eq(mediaProviders.ownerId, ownerId),
        enabledOnly ? eq(mediaProviders.enabled, true) : undefined,
      ),
    )
    .orderBy(asc(mediaProviders.createdAt));
}
