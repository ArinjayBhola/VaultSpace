import {
  assertFolderAccess,
  assertTreeAccess,
  folderScope,
  fileAccessSQL,
  folderParentAccessSQL,
  folderProtected,
} from '@/lib/folder-access';
import { vaultWriteLock } from '@/db/lock';
import {
  and,
  or,
  eq,
  isNull,
  sql,
  desc,
  asc,
  inArray,
  isNotNull,
  type SQL,
} from 'drizzle-orm';
import { db } from '@/db';
import {
  files,
  folders,
  collections,
  activityEvents,
  shareLinks,
  processingJobs,
} from '@/db/schema';
import { ApiError } from '@/lib/auth';
import { galleryMediaSQL, galleryVisibilitySQL } from './gallery-query';
import { fileDiscoverySQL, folderDiscoverySQL } from './discovery-query';
import { searchFilters, wouldCycle } from '@/lib/validation';
import { z } from 'zod';
export async function ownedFile(
  ownerId: string,
  fileId: string,
  includeTrash = false,
) {
  if ((await import('@/runtime/mode')).isLocalMode()) {
    const { headers } = await import('next/headers');
    const { sessionFromCookie } = await import('@/security/local-session');
    const { fileById, LocalError } = await import('@/persistence/local/files');
    try {
      const file = fileById(
        fileId,
        sessionFromCookie((await headers()).get('cookie')),
        includeTrash,
      );
      return {
        ...file,
        sourceUrl: file.sourceUrl ?? null,
        externalMedia: file.externalMedia ?? null,
        createdAt: new Date(file.createdAt),
        updatedAt: new Date(file.updatedAt),
        deletedAt: file.deletedAt ? new Date(file.deletedAt) : null,
        starredAt: file.starredAt ? new Date(file.starredAt) : null,
        lastAccessedAt: file.lastAccessedAt
          ? new Date(file.lastAccessedAt)
          : null,
      };
    } catch (error) {
      if (error instanceof LocalError && error.folder) {
        const { FolderLockedError } = await import('@/lib/folder-access');
        throw new FolderLockedError(error.folder.id, error.folder.name);
      }
      throw error;
    }
  }
  const [file] = await db()
    .select()
    .from(files)
    .where(
      and(
        eq(files.id, fileId),
        eq(files.ownerId, ownerId),
        includeTrash ? undefined : isNull(files.deletedAt),
      ),
    );
  if (!file || file.uploadStatus !== 'complete')
    throw new ApiError(404, 'NOT_FOUND', 'File not found.');
  await assertFolderAccess(ownerId, file.folderId);
  return { ...file, folderProtected: await folderProtected(file.folderId) };
}
export async function checkFolder(ownerId: string, folderId: string | null) {
  if (!folderId) return;
  const [folder] = await db()
    .select()
    .from(folders)
    .where(
      and(
        eq(folders.id, folderId),
        eq(folders.ownerId, ownerId),
        isNull(folders.deletedAt),
      ),
    );
  if (!folder)
    throw new ApiError(
      404,
      'FOLDER_NOT_FOUND',
      'Destination folder is unavailable.',
    );
  await assertFolderAccess(ownerId, folderId);
}
export async function event(
  ownerId: string,
  eventType: string,
  fileId?: string,
  metadata: Record<string, unknown> = {},
) {
  await db()
    .insert(activityEvents)
    .values({ ownerId, eventType, fileId, metadata });
}
export type FileRecord = typeof files.$inferSelect;
export async function listFiles(
  ownerId: string,
  input: z.infer<typeof searchFilters>,
) {
  const access = await folderScope(ownerId);
  if (input.folder) await assertFolderAccess(ownerId, input.folder);
  const conditions: SQL[] = [
    fileAccessSQL(access.sessionId),
    input.view === 'gallery'
      ? galleryVisibilitySQL(
          ownerId,
          input.folder,
          input.includeSubfolders === 'true',
        )
      : fileDiscoverySQL(input.folder),
    eq(files.ownerId, ownerId),
    eq(files.uploadStatus, 'complete'),
    input.view === 'trash'
      ? isNotNull(files.deletedAt)
      : isNull(files.deletedAt),
  ];
  if (input.folder && input.view !== 'gallery')
    conditions.push(eq(files.folderId, input.folder));
  else if (input.view === 'root') conditions.push(isNull(files.folderId));
  if (input.excludeFolder)
    conditions.push(
      sql`(${files.folderId} is null or ${files.folderId} <> ${input.excludeFolder})`,
    );
  if (input.view === 'starred' || input.starred === 'true')
    conditions.push(isNotNull(files.starredAt));
  if (input.starred === 'false') conditions.push(isNull(files.starredAt));
  if (input.view === 'documents')
    conditions.push(eq(files.mimeType, 'application/pdf'));
  if (input.view === 'gallery') conditions.push(galleryMediaSQL());
  if (input.type.length)
    conditions.push(
      sql`(${or(...input.type.map((type) => (type === 'pdf' ? eq(files.mimeType, 'application/pdf') : type === 'images' ? sql`${files.mimeType} like 'image/%'` : type.startsWith('mime:') ? eq(files.mimeType, type.slice(5)) : eq(files.extension, type))))})`,
    );
  if (input.collection)
    conditions.push(
      sql`exists(select 1 from collection_files cf join collections c on c.id=cf.collection_id where cf.file_id=${files.id} and cf.collection_id=${input.collection} and c.owner_id=${ownerId} and c.deleted_at is null)`,
    );
  if (input.minSize !== undefined)
    conditions.push(sql`${files.sizeBytes} >= ${input.minSize}`);
  if (input.maxSize !== undefined)
    conditions.push(sql`${files.sizeBytes} <= ${input.maxSize}`);
  if (input.after)
    conditions.push(sql`${files.createdAt} >= ${input.after}::timestamptz`);
  if (input.before)
    conditions.push(sql`${files.createdAt} <= ${input.before}::timestamptz`);
  if (input.status) conditions.push(eq(files.processingStatus, input.status));
  const q = input.q.trim();
  const pattern = '%' + q.replace(/[%_\\]/g, '\\$&') + '%';
  const lexical = sql`(${files.displayName} ilike ${pattern} or ${files.originalFilename} ilike ${pattern} or ${files.extension} ilike ${pattern} or ${files.mimeType} ilike ${pattern})`;
  const lexicalScore = sql`(case when lower(${files.displayName})=lower(${q}) then 3 when ${files.displayName} ilike ${pattern} then 2 else 1 end)`;
  if (q) conditions.push(lexical);
  const where = and(...conditions);
  const column =
    input.view === 'recent' && ['created', 'relevance'].includes(input.sort)
      ? sql`coalesce(${files.lastAccessedAt},${files.createdAt})`
      : {
          relevance: files.createdAt,
          name: files.displayName,
          created: files.createdAt,
          modified: files.updatedAt,
          size: files.sizeBytes,
          type: files.mimeType,
        }[input.sort];
  const ranking = lexicalScore;
  const [[{ count }], rows] = await Promise.all([
    db()
      .select({ count: sql<number>`count(*)::int` })
      .from(files)
      .where(where),
    db()
      .select({
        id: files.id,
        folderId: files.folderId,
        displayName: files.displayName,
        originalFilename: files.originalFilename,
        sourceUrl: files.sourceUrl,
        externalMedia: files.externalMedia,
        mimeType: files.mimeType,
        sizeBytes: files.sizeBytes,
        createdAt: files.createdAt,
        updatedAt: files.updatedAt,
        deletedAt: files.deletedAt,
        starredAt: files.starredAt,
        processingStatus: files.processingStatus,
        description: files.description,
        lastAccessedAt: files.lastAccessedAt,
        folderProtected: sql<boolean>`vault_folder_protected(${sql.identifier('files')}.${sql.identifier('folder_id')})`,
        pageCount: files.pageCount,
        width: files.width,
        height: files.height,
        // Column interpolation in single-table projections loses its table
        // qualifier. Keep the outer file ID qualified inside this subquery.
        activeShareCount: sql<number>`(select count(*)::int from share_links s where s.file_id=${sql.identifier('files')}.${sql.identifier('id')} and s.revoked_at is null and (s.expires_at is null or s.expires_at>now()))`,
        hasThumbnail: sql<boolean>`(${files.thumbnailKey} is not null or ${files.externalMedia}->>'kind' = 'image' or ${files.externalMedia}->>'posterUrl' is not null) is true`,
        thumbnailVersion: files.processingVersion,
        relevance: q ? ranking : sql<number>`0`,
      })
      .from(files)
      .where(where)
      .orderBy(
        q && input.sort === 'relevance'
          ? desc(ranking)
          : input.direction === 'asc'
            ? asc(column)
            : desc(column),
        desc(files.createdAt),
        desc(files.id),
      )
      .limit(input.limit)
      .offset((input.page - 1) * input.limit),
  ]);
  return {
    files: rows,
    count,
    page: input.page,
    limit: input.limit,
    updatedAt: new Date().toISOString(),
  };
}
export async function mutateFiles(
  ownerId: string,
  ids: string[],
  action:
    'star' | 'unstar' | 'trash' | 'restore' | 'move' | 'delete' | 'reprocess',
  folderId?: string | null,
  unfiledOnly = false,
) {
  const access = await folderScope(ownerId);
  const sources = await db()
    .select({ folderId: files.folderId })
    .from(files)
    .where(and(eq(files.ownerId, ownerId), inArray(files.id, ids)));
  for (const source of sources)
    await assertFolderAccess(ownerId, source.folderId);
  if (action === 'move') await checkFolder(ownerId, folderId ?? null);
  return db().transaction(async (tx) => {
    await tx.execute(vaultWriteLock);
    if (action === 'move') await checkFolder(ownerId, folderId ?? null);
    const rows = await tx
      .select()
      .from(files)
      .where(
        and(
          eq(files.ownerId, ownerId),
          inArray(files.id, ids),
          fileAccessSQL(access.sessionId),
        ),
      );
    if (rows.length !== ids.length)
      throw new ApiError(
        404,
        'NOT_FOUND',
        'Some files are no longer available.',
      );
    // Recheck under the move lock: another tab may have filed a picker selection.
    if (
      action === 'move' &&
      unfiledOnly &&
      rows.some((file) => file.folderId !== null)
    )
      throw new ApiError(
        409,
        'FILE_ALREADY_FILED',
        'A selected file is already in a folder. Remove it from that folder first, then select it again.',
      );
    for (const file of rows) {
      if (file.processingStatus === 'deleting' && action !== 'delete')
        throw new ApiError(
          409,
          'DELETION_IN_PROGRESS',
          'Permanent deletion has started. This file can no longer be restored or changed.',
        );
      if (file.deletedAt && !['restore', 'delete'].includes(action))
        throw new ApiError(
          409,
          'FILE_TRASHED',
          'Restore this file before changing or reprocessing it.',
        );
      if (action === 'delete' && !file.deletedAt)
        throw new ApiError(
          409,
          'NOT_TRASHED',
          'Move files to trash before permanently deleting them.',
        );
      if (action === 'delete' || action === 'reprocess') {
        if (action === 'delete') {
          const [existing] = await tx
            .select({ id: processingJobs.id })
            .from(processingJobs)
            .where(
              and(
                eq(processingJobs.fileId, file.id),
                eq(processingJobs.jobType, 'delete'),
                eq(processingJobs.generation, file.processingVersion),
                inArray(processingJobs.status, ['pending', 'running']),
              ),
            )
            .limit(1);
          if (existing) continue;
        }
        await tx.insert(processingJobs).values({
          fileId: file.id,
          jobType: action === 'delete' ? 'delete' : 'process',
          generation: file.processingVersion + 1,
        });
        await tx
          .update(files)
          .set({
            processingStatus: action === 'delete' ? 'deleting' : 'pending',
            processingVersion: file.processingVersion + 1,
            updatedAt: new Date(),
          })
          .where(eq(files.id, file.id));
      } else {
        const retryOnRestore =
          action === 'restore' &&
          ['pending', 'processing', 'failed'].includes(file.processingStatus);
        if (retryOnRestore)
          await tx.insert(processingJobs).values({
            fileId: file.id,
            jobType: 'process',
            generation: file.processingVersion + 1,
          });
        let restoreFolder = file.folderId;
        if (action === 'restore' && restoreFolder) {
          const [parent] = await tx
            .select()
            .from(folders)
            .where(
              and(eq(folders.id, restoreFolder), isNull(folders.deletedAt)),
            );
          if (!parent) restoreFolder = null;
        }
        await tx
          .update(files)
          .set({
            updatedAt: new Date(),
            ...(retryOnRestore
              ? {
                  processingStatus: 'pending',
                  processingVersion: file.processingVersion + 1,
                }
              : {}),
            ...(action === 'star'
              ? { starredAt: new Date() }
              : action === 'unstar'
                ? { starredAt: null }
                : action === 'trash'
                  ? { deletedAt: new Date(), deletionRootId: null }
                  : action === 'restore'
                    ? {
                        deletedAt: null,
                        deletionRootId: null,
                        folderId: restoreFolder,
                      }
                    : { folderId: folderId ?? null }),
          })
          .where(eq(files.id, file.id));
      }
      if (action === 'trash')
        await tx
          .update(shareLinks)
          .set({ revokedAt: new Date() })
          .where(eq(shareLinks.fileId, file.id));
      await tx
        .insert(activityEvents)
        .values({ ownerId, fileId: file.id, eventType: `file_${action}` });
    }
    await tx.execute(
      sql`update share_links s set revoked_at=now() from files f where s.file_id=f.id and f.owner_id=${ownerId} and s.revoked_at is null and vault_folder_protected(f.folder_id)`,
    );
    return { success: true, count: rows.length };
  });
}
export async function listFolders(
  ownerId: string,
  parentId: string | null,
  trash = false,
  page = 1,
  options: { query?: string; global?: boolean; limit?: number } = {},
) {
  await assertFolderAccess(ownerId, parentId);
  const access = await folderScope(ownerId);
  return db()
    .select({
      id: folders.id,
      ownerId: folders.ownerId,
      parentId: folders.parentId,
      purgeRequestedAt: folders.purgeRequestedAt,
      name: folders.name,
      description: sql<string>`case when vault_folder_access(${sql.identifier('folders')}.${sql.identifier('id')},${access.sessionId}) then ${folders.description} else '' end`,
      createdAt: folders.createdAt,
      updatedAt: folders.updatedAt,
      deletedAt: folders.deletedAt,
      deletionRootId: folders.deletionRootId,
      protected: sql<boolean>`${folders.passwordHash} is not null`,
      locked: sql<boolean>`not vault_folder_access(${sql.identifier('folders')}.${sql.identifier('id')},${access.sessionId})`,
    })
    .from(folders)
    .where(
      and(
        eq(folders.ownerId, ownerId),
        folderParentAccessSQL(access.sessionId),
        folderDiscoverySQL(parentId),
        trash ? isNotNull(folders.deletedAt) : isNull(folders.deletedAt),
        options.query
          ? sql`${folders.name} ilike ${'%' + options.query.replace(/[%_\\]/g, '\\$&') + '%'}`
          : undefined,
        trash || options.global
          ? undefined
          : parentId
            ? eq(folders.parentId, parentId)
            : isNull(folders.parentId),
      ),
    )
    .orderBy(desc(folders.createdAt), desc(folders.id))
    .limit(options.limit ?? 100)
    .offset((page - 1) * (options.limit ?? 100));
}
export async function listCollections(
  ownerId: string,
  collectionId?: string,
  page = 1,
  query = '',
) {
  return db()
    .select({
      id: collections.id,
      name: collections.name,
      description: collections.description,
      count: sql<number>`(select count(*)::int from collection_files cf join files f on f.id=cf.file_id where cf.collection_id=${sql.identifier('collections')}.${sql.identifier('id')} and f.deleted_at is null and f.upload_status='complete' and ${fileDiscoverySQL(null, 'f')})`,
    })
    .from(collections)
    .where(
      and(
        eq(collections.ownerId, ownerId),
        isNull(collections.deletedAt),
        collectionId ? eq(collections.id, collectionId) : undefined,
        query
          ? sql`${collections.name} ilike ${'%' + query.replace(/[%_\\]/g, '\\$&') + '%'}`
          : undefined,
      ),
    )
    .orderBy(desc(collections.createdAt), desc(collections.id))
    .limit(100)
    .offset((page - 1) * 100);
}
export async function folderMutation(
  ownerId: string,
  folderId: string,
  action: 'rename' | 'move' | 'trash' | 'restore',
  value?: string | null,
) {
  await assertFolderAccess(ownerId, folderId);
  if (action !== 'rename') await assertTreeAccess(ownerId, folderId);
  await db().transaction(async (tx) => {
    await tx.execute(vaultWriteLock);
    await assertFolderAccess(ownerId, folderId);
    if (action !== 'rename') await assertTreeAccess(ownerId, folderId);
    const [folder] = await tx
      .select()
      .from(folders)
      .where(and(eq(folders.id, folderId), eq(folders.ownerId, ownerId)));
    if (!folder) throw new ApiError(404, 'NOT_FOUND', 'Folder not found.');
    if (folder.purgeRequestedAt)
      throw new ApiError(
        409,
        'DELETION_IN_PROGRESS',
        'Permanent cleanup has started for this folder.',
      );
    if (action === 'move') {
      const descendants = await tx.execute<{ id: string }>(
        sql`with recursive tree as (select id from folders where id=${folderId} and owner_id=${ownerId} union all select f.id from folders f join tree t on f.parent_id=t.id where f.owner_id=${ownerId}) select id from tree`,
      );
      if (
        wouldCycle(
          folderId,
          value ?? null,
          descendants.rows.map((row) => row.id),
        )
      )
        throw new ApiError(
          409,
          'FOLDER_CYCLE',
          'A folder cannot be moved into itself or its descendants.',
        );
      await checkFolder(ownerId, value ?? null);
      await tx
        .update(folders)
        .set({ parentId: value ?? null, updatedAt: new Date() })
        .where(eq(folders.id, folderId));
    } else if (action === 'rename')
      await tx
        .update(folders)
        .set({ name: value ?? folder.name, updatedAt: new Date() })
        .where(eq(folders.id, folderId));
    else if (action === 'trash') {
      await tx.execute(
        sql`with recursive tree as (select id from folders where id=${folderId} and owner_id=${ownerId} and deleted_at is null union all select f.id from folders f join tree t on f.parent_id=t.id where f.deleted_at is null) update files set deleted_at=now(), deletion_root_id=${folderId} where folder_id in(select id from tree) and deleted_at is null`,
      );
      await tx.execute(
        sql`with recursive tree as (select id from folders where id=${folderId} and owner_id=${ownerId} and deleted_at is null union all select f.id from folders f join tree t on f.parent_id=t.id where f.deleted_at is null) update folders set deleted_at=now(),deletion_root_id=${folderId} where id in(select id from tree)`,
      );
      await tx.execute(
        sql`update share_links set revoked_at=now() where file_id in(select id from files where deletion_root_id=${folderId})`,
      );
    } else {
      const subtree = await tx.execute<{ id: string }>(
        sql`with recursive tree as(select id from folders where id=${folderId} and owner_id=${ownerId} union all select f.id from folders f join tree t on f.parent_id=t.id where f.owner_id=${ownerId}) select id from tree`,
      );
      const restoreIds = subtree.rows.map((row) => row.id);
      const batchRoot = folder.deletionRootId ?? folderId;
      const subtreeScope = and(
        eq(files.ownerId, ownerId),
        eq(files.deletionRootId, batchRoot),
        inArray(files.folderId, restoreIds),
        sql`${files.processingStatus} in ('pending','processing','failed')`,
      );
      await tx.execute(
        sql`insert into processing_jobs(file_id,job_type,generation) select id,'process',processing_version+1 from files where ${subtreeScope}`,
      );
      await tx
        .update(files)
        .set({
          processingStatus: 'pending',
          processingVersion: sql`${files.processingVersion}+1`,
        })
        .where(subtreeScope);
      if (folder.parentId) {
        const [parent] = await tx
          .select()
          .from(folders)
          .where(
            and(eq(folders.id, folder.parentId), isNull(folders.deletedAt)),
          );
        if (!parent)
          await tx
            .update(folders)
            .set({ parentId: null })
            .where(eq(folders.id, folderId));
      }
      await tx
        .update(folders)
        .set({ deletedAt: null, deletionRootId: null })
        .where(
          and(
            eq(folders.ownerId, ownerId),
            inArray(folders.id, restoreIds),
            sql`(${folders.deletionRootId}=${batchRoot} or ${folders.id}=${folderId})`,
            isNull(folders.purgeRequestedAt),
          ),
        );
      await tx
        .update(files)
        .set({ deletedAt: null, deletionRootId: null })
        .where(
          and(
            eq(files.ownerId, ownerId),
            eq(files.deletionRootId, batchRoot),
            inArray(files.folderId, restoreIds),
            sql`${files.processingStatus} != 'deleting'`,
          ),
        );
    }
    await tx.execute(
      sql`update share_links s set revoked_at=now() from files f where s.file_id=f.id and f.owner_id=${ownerId} and s.revoked_at is null and vault_folder_protected(f.folder_id)`,
    );
    await tx
      .insert(activityEvents)
      .values({ ownerId, eventType: `folder_${action}` });
  });
  return { success: true };
}
