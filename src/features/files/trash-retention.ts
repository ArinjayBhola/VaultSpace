import 'server-only';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { db } from '@/db';
import { files, folders, processingJobs, settings } from '@/db/schema';
import { vaultWriteLock } from '@/db/lock';
import { trashRetentionDays } from '@/lib/trash-retention';

type Transaction = Parameters<
  Parameters<ReturnType<typeof db>['transaction']>[0]
>[0];

export async function queueExpiredTrash(tx: Transaction, ownerId: string) {
  // Serialize with restore, manual deletion, and changes to the retention policy.
  await tx.execute(vaultWriteLock);
  const [preferences] = await tx
    .select({ days: settings.trashRetentionDays })
    .from(settings)
    .where(eq(settings.ownerId, ownerId));
  const days = trashRetentionDays(preferences?.days);
  const cutoff = sql`now() - (${days} * interval '24 hours')`;
  const expired = await tx
    .select({ id: files.id, version: files.processingVersion })
    .from(files)
    .where(
      and(
        eq(files.ownerId, ownerId),
        eq(files.uploadStatus, 'complete'),
        sql`${files.deletedAt} <= ${cutoff}`,
        sql`${files.processingStatus} != 'deleting'`,
      ),
    )
    .orderBy(files.deletedAt, files.id)
    .limit(100);
  if (expired.length) {
    await tx.insert(processingJobs).values(
      expired.map((file) => ({
        fileId: file.id,
        jobType: 'delete',
        generation: file.version + 1,
      })),
    );
    await tx
      .update(files)
      .set({
        processingStatus: 'deleting',
        processingVersion: sql`${files.processingVersion} + 1`,
        updatedAt: new Date(),
      })
      .where(
        inArray(
          files.id,
          expired.map((file) => file.id),
        ),
      );
  }
  const marked = await tx
    .update(folders)
    .set({ purgeRequestedAt: new Date() })
    .where(
      and(
        eq(folders.ownerId, ownerId),
        sql`${folders.deletedAt} <= ${cutoff}`,
        sql`${folders.purgeRequestedAt} is null`,
      ),
    )
    .returning({ id: folders.id });
  let removedFolders = 0;
  // Never detach surviving files/children. Storage deletion must finish first.
  for (let pass = 0; pass < 100; pass++) {
    const removed = await tx.execute(sql`
      delete from folders f where f.owner_id=${ownerId}
      and f.deleted_at is not null and f.purge_requested_at is not null
      and not exists(select 1 from files x where x.folder_id=f.id)
      and not exists(select 1 from folders c where c.parent_id=f.id)
      returning f.id
    `);
    removedFolders += removed.rows.length;
    if (!removed.rows.length) break;
  }
  return {
    changed: Boolean(expired.length || marked.length || removedFolders),
  };
}
