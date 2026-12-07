import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import { searchFilters } from '@/lib/validation';
import { typeLabel, isGalleryVideo, rasterTypes } from '@/lib/file-types';
import { HLS_VIDEO_MIME } from '@/lib/linked-media';
import type { FileResponse } from '@/types';
import type { LocalSession } from '@/security/local-session';
import { localRepository as repo } from './repository';
import type { LocalFile, LocalFolder, Preferences } from './models';

export class LocalError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public folder?: { id: string; name: string },
  ) {
    super(message);
  }
}
export function preferences(): Preferences {
  return (
    repo.get<Preferences>('settings', 'settings') ?? {
      id: 'settings',
      maxUploadBytes: null,
      storageQuotaBytes: null,
      warningBytes: null,
      trashRetentionDays: 30,
    }
  );
}
export function uploadLimit() {
  return Math.min(
    Number(process.env.MAX_UPLOAD_BYTES || 1073741824),
    5 * 1024 ** 3,
    preferences().maxUploadBytes ?? Infinity,
  );
}
export function folderPath(id: string | null) {
  const path: LocalFolder[] = [],
    seen = new Set<string>();
  while (id) {
    if (seen.has(id)) throw new Error('Folder hierarchy is corrupt.');
    seen.add(id);
    const folder = repo.get<LocalFolder>('folder', id);
    if (!folder) throw new LocalError(404, 'NOT_FOUND', 'Folder not found.');
    path.unshift(folder);
    id = folder.parentId;
  }
  return path;
}
export function folderProtected(id: string | null) {
  return folderPath(id).some((folder) => Boolean(folder.passwordHash));
}
export function assertFolder(id: string | null, session: LocalSession) {
  const locked = folderPath(id).find(
    (folder) => folder.passwordHash && !session.unlockedFolders.has(folder.id),
  );
  if (locked)
    throw new LocalError(
      423,
      'FOLDER_LOCKED',
      'Unlock the protected folder to access its contents.',
      { id: locked.id, name: locked.name },
    );
}
export function assertDestination(id: string | null, session: LocalSession) {
  assertFolder(id, session);
  if (folderPath(id).some((folder) => folder.deletedAt))
    throw new LocalError(404, 'NOT_FOUND', 'Destination folder is in Trash.');
}
export function fileById(
  id: string,
  session: LocalSession,
  includeTrash = false,
) {
  const file = repo.get<LocalFile>('file', id);
  if (
    !file ||
    file.uploadStatus !== 'complete' ||
    (!includeTrash && file.deletedAt)
  )
    throw new LocalError(404, 'NOT_FOUND', 'File not found.');
  assertFolder(file.folderId, session);
  return visibleFile(file);
}
export function visibleFile(file: LocalFile) {
  const hlsBookmark =
    file.externalMedia?.kind === 'bookmark' &&
    /\.m3u8(?:[?#]|$)/i.test(file.sourceUrl ?? file.externalMedia.url);
  const externalMedia = hlsBookmark
    ? {
        kind: 'video' as const,
        url: file.sourceUrl ?? file.externalMedia!.url,
        mimeType: HLS_VIDEO_MIME,
      }
    : file.externalMedia;
  return {
    ...file,
    ...(hlsBookmark
      ? {
          mimeType: HLS_VIDEO_MIME,
          originalFilename: file.originalFilename.replace(/\.url$/i, '.m3u8'),
          externalMedia,
        }
      : {}),
    hasThumbnail: Boolean(
      file.thumbnailKey ||
      file.externalMedia?.kind === 'image' ||
      file.externalMedia?.posterUrl,
    ),
    canCaptureThumbnail: externalMedia?.kind === 'video',
    thumbnailVersion: file.processingVersion,
    folderProtected: folderProtected(file.folderId),
    activeShareCount: 0,
  };
}
export function activity(event: string, fileId?: string) {
  repo.put('activity', {
    id: randomUUID(),
    event,
    fileId: fileId ?? null,
    createdAt: new Date().toISOString(),
  });
}
export function descendants(id: string) {
  return repo
    .list<LocalFolder>('folder')
    .filter((f) => folderPath(f.id).some((p) => p.id === id));
}
export function localWorkspace(
  query: z.infer<typeof searchFilters>,
  session: LocalSession,
): FileResponse {
  try {
    if (query.folder) assertFolder(query.folder, session);
  } catch (error) {
    if (error instanceof LocalError && error.folder)
      return {
        files: [],
        folders: [],
        collections: [],
        count: 0,
        folderCount: 0,
        collectionCount: 0,
        currentCollection: null,
        fileTypes: [],
        cleanup: null,
        breadcrumbs: [error.folder],
        page: query.page,
        limit: query.limit,
        updatedAt: new Date().toISOString(),
        lockedFolder: error.folder,
      };
    throw error;
  }
  const all = repo
    .list<LocalFile>('file')
    .filter((f) => f.uploadStatus === 'complete');
  const scope = (f: LocalFile) =>
    query.folder
      ? query.includeSubfolders === 'true'
        ? folderPath(f.folderId).some((p) => p.id === query.folder) &&
          !folderPath(f.folderId)
            .slice(folderPath(query.folder).length)
            .some((p) => p.passwordHash)
        : f.folderId === query.folder
      : !folderProtected(f.folderId);
  let files = all.filter(
    (f) => Boolean(f.deletedAt) === (query.view === 'trash') && scope(f),
  );
  if (query.view === 'root' && !query.folder)
    files = files.filter((f) => !f.folderId);
  if (query.view === 'starred' || query.starred === 'true')
    files = files.filter((f) => f.starredAt);
  if (query.starred === 'false') files = files.filter((f) => !f.starredAt);
  if (query.view === 'gallery')
    files = files.filter(
      (f) =>
        rasterTypes.includes(f.mimeType) ||
        isGalleryVideo(f.originalFilename, f.mimeType),
    );
  const types = new Map<
    string,
    { value: string; label: string; count: number }
  >();
  for (const file of files) {
    const value = file.extension || 'mime:' + file.mimeType;
    const previous = types.get(value);
    types.set(value, {
      value,
      label: typeLabel(file.extension, file.mimeType),
      count: (previous?.count ?? 0) + 1,
    });
  }
  if (query.excludeFolder)
    files = files.filter((f) => f.folderId !== query.excludeFolder);
  if (query.type.length)
    files = files.filter((f) =>
      query.type.some((t) =>
        t === 'pdf'
          ? f.mimeType === 'application/pdf'
          : t === 'images'
            ? rasterTypes.includes(f.mimeType)
            : t.startsWith('mime:')
              ? f.mimeType === t.slice(5)
              : f.extension === t,
      ),
    );
  if (query.q) {
    const q = query.q.toLowerCase();
    files = files.filter((f) =>
      [f.displayName, f.originalFilename, f.extension, f.mimeType].some((v) =>
        v.toLowerCase().includes(q),
      ),
    );
  }
  if (query.minSize !== undefined)
    files = files.filter((f) => f.sizeBytes >= query.minSize!);
  if (query.maxSize !== undefined)
    files = files.filter((f) => f.sizeBytes <= query.maxSize!);
  if (query.after) files = files.filter((f) => f.createdAt >= query.after!);
  if (query.before) files = files.filter((f) => f.createdAt <= query.before!);
  if (query.status)
    files = files.filter((f) => f.processingStatus === query.status);
  const sort = (file: LocalFile) =>
    query.sort === 'name'
      ? file.displayName.toLowerCase()
      : query.sort === 'size'
        ? file.sizeBytes
        : query.sort === 'type'
          ? file.mimeType
          : query.sort === 'modified'
            ? file.updatedAt
            : file.createdAt;
  files.sort((a, b) => {
    const left = sort(a),
      right = sort(b);
    return (
      (left < right ? -1 : left > right ? 1 : a.id.localeCompare(b.id)) *
      (query.direction === 'asc' ? 1 : -1)
    );
  });
  const allFolders = repo.list<LocalFolder>('folder');
  const filesById = new Map(all.map((file) => [file.id, file]));
  const itemCounts = new Map<string, number>();
  for (const file of all)
    if (!file.deletedAt && file.folderId)
      itemCounts.set(file.folderId, (itemCounts.get(file.folderId) ?? 0) + 1);
  for (const folder of allFolders)
    if (!folder.deletedAt && folder.parentId)
      itemCounts.set(
        folder.parentId,
        (itemCounts.get(folder.parentId) ?? 0) + 1,
      );
  const folders = allFolders
    .filter(
      (f) =>
        Boolean(f.deletedAt) === (query.view === 'trash') &&
        ((query.folderSearch === 'true' && !query.folder) ||
          f.parentId === (query.folder ?? null)) &&
        (!folderProtected(f.parentId) || Boolean(query.folder)) &&
        (!query.q || f.name.toLowerCase().includes(query.q.toLowerCase())),
    )
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  return {
    currentFolder: query.folder
      ? (() => {
          const folder = allFolders.find((entry) => entry.id === query.folder);
          if (!folder || folder.deletedAt) return undefined;
          const image = folder.coverFileId
            ? filesById.get(folder.coverFileId)
            : undefined;
          const cover =
            image &&
            image.folderId === folder.id &&
            !image.deletedAt &&
            rasterTypes.includes(image.mimeType) &&
            (!image.externalMedia || image.externalMedia.kind === 'image')
              ? image
              : null;
          return {
            id: folder.id,
            name: folder.name,
            canSetCover: true,
            hasCustomCover: Boolean(folder.coverFileId),
            coverFile: cover
              ? {
                  id: cover.id,
                  thumbnailVersion: cover.processingVersion,
                  processingStatus: cover.processingStatus,
                }
              : null,
          };
        })()
      : undefined,
    files: files
      .slice((query.page - 1) * query.limit, query.page * query.limit)
      .map(visibleFile),
    count: files.length,
    page: query.page,
    limit: query.limit,
    folders: folders
      .slice(
        (query.folderPage - 1) * query.folderLimit,
        query.folderPage * query.folderLimit,
      )
      .map((f) => {
        const locked = Boolean(
          f.passwordHash && !session.unlockedFolders.has(f.id),
        );
        const image =
          !locked && !f.deletedAt && f.coverFileId
            ? filesById.get(f.coverFileId)
            : undefined;
        const cover =
          image &&
          image.folderId === f.id &&
          !image.deletedAt &&
          rasterTypes.includes(image.mimeType) &&
          (!image.externalMedia || image.externalMedia.kind === 'image')
            ? image
            : null;
        return {
          ...f,
          passwordHash: undefined,
          coverFileId: undefined,
          canSetCover: true,
          hasCustomCover: !locked && !f.deletedAt && Boolean(f.coverFileId),
          coverFile: cover
            ? {
                id: cover.id,
                thumbnailVersion: cover.processingVersion,
                processingStatus: cover.processingStatus,
              }
            : null,
          protected: Boolean(f.passwordHash),
          locked,
          itemCount:
            f.passwordHash && !session.unlockedFolders.has(f.id)
              ? null
              : (itemCounts.get(f.id) ?? 0),
        };
      }),
    folderCount: folders.length,
    collections: [],
    collectionCount: 0,
    currentCollection: null,
    breadcrumbs: folderPath(query.folder ?? null).map((f) => ({
      id: f.id,
      name: f.name,
    })),
    fileTypes: [...types.values()],
    cleanup:
      query.view === 'trash'
        ? {
            available: true,
            failed: false,
            retentionDays: preferences().trashRetentionDays ?? 30,
          }
        : null,
    updatedAt: new Date().toISOString(),
  };
}
