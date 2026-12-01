import { randomUUID } from 'node:crypto';
import { hashPassword } from 'better-auth/crypto';
import { fileMutation } from '../contracts/file-mutation';
import { localRepository as repo } from './repository';
import {
  activity,
  assertFolder,
  assertDestination,
  descendants,
  fileById,
  folderPath,
  LocalError,
} from './files';
import { splitFileName } from '@/lib/file-name';
import type { LocalSession } from '@/security/local-session';
import type { LocalFile, LocalFolder } from './models';
import type { Collection } from '@/types';
import { storage as localStorage } from '@/storage';

async function deleteFile(file: LocalFile) {
  await localStorage.remove(file.r2ObjectKey);
  if (file.thumbnailKey) await localStorage.remove(file.thumbnailKey);
  for (const kind of [
    'upload',
    'annotation',
    'bookmark',
    'progress',
    'membership',
    'share',
  ])
    for (const item of repo.list<{ id: string; fileId: string }>(kind))
      if (item.fileId === file.id) {
        if (kind === 'upload') {
          await localStorage.remove(`staging/${item.id}`);
          for (const object of repo.list<{ id: string }>('object'))
            if (object.id.startsWith(`parts/${item.id}/`))
              await localStorage.remove(object.id);
        }
        repo.remove(kind, item.id);
      }
  repo.remove('file', file.id);
  repo.remove('processing-error', file.id);
}
export async function localFileMutation(raw: unknown, session: LocalSession) {
  const input = fileMutation.parse(raw),
    now = new Date().toISOString();
  if (input.operation === 'rename') {
    const file = fileById(input.id, session);
    if (
      splitFileName(file.displayName).extension !==
      splitFileName(input.name).extension
    )
      throw new LocalError(
        400,
        'EXTENSION_LOCKED',
        'The extension cannot be changed.',
      );
    repo.transaction(() => {
      repo.put('file', {
        ...file,
        displayName: input.name,
        description: input.description ?? file.description,
        updatedAt: now,
      });
      activity('file_renamed', file.id);
    });
    return { success: true };
  }
  if (input.operation === 'folder-create') {
    assertDestination(input.parentId, session);
    if (
      repo
        .list<LocalFolder>('folder')
        .some(
          (f) =>
            !f.deletedAt &&
            f.parentId === input.parentId &&
            f.name.toLowerCase() === input.name.toLowerCase(),
        )
    )
      throw new LocalError(409, 'CONFLICT', 'This folder name already exists.');
    const folder: LocalFolder = {
      id: randomUUID(),
      parentId: input.parentId,
      name: input.name,
      description: input.description,
      passwordHash: input.password ? await hashPassword(input.password) : null,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
      purgeRequestedAt: null,
      deletionRootId: null,
      protected: Boolean(input.password),
      locked: Boolean(input.password),
    };
    repo.put('folder', folder);
    activity('folder_created');
    return { id: folder.id, name: folder.name };
  }
  if (input.operation === 'folder-action') {
    const folder = folderPath(input.id).at(-1)!;
    assertFolder(input.id, session);
    const tree = descendants(folder.id),
      ids = new Set(tree.map((f) => f.id));
    for (const item of tree) assertFolder(item.id, session);
    if (input.action === 'move') {
      assertDestination(input.parentId ?? null, session);
      if (input.parentId && ids.has(input.parentId))
        throw new LocalError(
          409,
          'FOLDER_CYCLE',
          'A folder cannot contain itself.',
        );
    }
    if (['rename', 'move'].includes(input.action)) {
      const parent =
          input.action === 'move' ? (input.parentId ?? null) : folder.parentId,
        newName =
          input.action === 'rename' ? (input.name ?? folder.name) : folder.name;
      if (
        repo
          .list<LocalFolder>('folder')
          .some(
            (f) =>
              f.id !== folder.id &&
              !f.deletedAt &&
              f.parentId === parent &&
              f.name.toLowerCase() === newName.toLowerCase(),
          )
      )
        throw new LocalError(
          409,
          'CONFLICT',
          'This folder name already exists.',
        );
      repo.put('folder', {
        ...folder,
        parentId: parent,
        name: newName,
        updatedAt: now,
      });
    } else
      repo.transaction(() => {
        for (const child of tree)
          if (
            input.action === 'trash'
              ? !child.deletedAt
              : child.deletionRootId === folder.id
          )
            repo.put('folder', {
              ...child,
              deletedAt: input.action === 'trash' ? now : null,
              deletionRootId: input.action === 'trash' ? folder.id : null,
              updatedAt: now,
            });
        for (const file of repo.list<LocalFile>('file'))
          if (
            file.folderId &&
            ids.has(file.folderId) &&
            (input.action === 'trash'
              ? !file.deletedAt
              : file.deletionRootId === folder.id)
          )
            repo.put('file', {
              ...file,
              deletedAt: input.action === 'trash' ? now : null,
              deletionRootId: input.action === 'trash' ? folder.id : null,
            });
      });
    if (input.action === 'trash' || input.action === 'move')
      revokeAffectedShares();
    activity('folder_' + input.action);
    return { success: true };
  }
  if (input.operation === 'bulk') {
    const files = input.ids.map((value) => fileById(value, session, true));
    if (input.action === 'move')
      assertDestination(input.folderId ?? null, session);
    for (const file of files) {
      if (input.action === 'move' && input.unfiledOnly && file.folderId)
        continue;
      if (file.deletedAt && !['restore', 'delete'].includes(input.action))
        throw new LocalError(
          409,
          'FILE_TRASHED',
          'Restore this file before modifying it.',
        );
      if (input.action === 'delete') {
        if (!file.deletedAt)
          throw new LocalError(
            409,
            'TRASH_FIRST',
            'Move this file to Trash first.',
          );
        await deleteFile(file);
        activity('file_permanently_deleted');
        continue;
      }
      repo.put('file', {
        ...file,
        updatedAt: now,
        ...(input.action === 'star'
          ? { starredAt: now }
          : input.action === 'unstar'
            ? { starredAt: null }
            : input.action === 'trash'
              ? { deletedAt: now, deletionRootId: file.id }
              : input.action === 'restore'
                ? {
                    deletedAt: null,
                    deletionRootId: null,
                    folderId:
                      file.folderId &&
                      folderPath(file.folderId).some((f) => f.deletedAt)
                        ? null
                        : file.folderId,
                  }
                : input.action === 'move'
                  ? { folderId: input.folderId ?? null }
                  : input.action === 'reprocess'
                    ? { processingStatus: 'pending' }
                    : {}),
      });
      activity('file_' + input.action, file.id);
    }
    if (input.action === 'trash' || input.action === 'move')
      revokeAffectedShares();
    return { success: true, count: files.length };
  }
  if (
    input.operation === 'empty-trash' ||
    input.operation === 'folder-delete'
  ) {
    const selected =
      input.operation === 'folder-delete'
        ? descendants(input.id)
        : repo.list<LocalFolder>('folder').filter((f) => f.deletedAt);
    for (const folder of selected) assertFolder(folder.id, session);
    const ids = new Set(selected.map((f) => f.id));
    for (const file of repo
      .list<LocalFile>('file')
      .filter(
        (f) =>
          f.deletedAt &&
          (input.operation === 'empty-trash' ||
            Boolean(f.folderId && ids.has(f.folderId))),
      )) {
      assertFolder(file.folderId, session);
      await deleteFile(file);
    }
    repo.transaction(() => {
      for (const folder of [...selected].reverse())
        if (folder.deletedAt) repo.remove('folder', folder.id);
    });
    activity('trash_emptied');
    return { success: true };
  }
  if (input.operation === 'collection-create') {
    const collection = {
      id: randomUUID(),
      name: input.name,
      description: input.description,
      count: 0,
    };
    repo.put('collection', collection);
    activity('collection_created');
    return collection;
  }
  const collectionId =
    input.operation === 'collection-membership' ? input.collectionId : input.id;
  const collection = repo.get<Collection>('collection', collectionId);
  if (!collection)
    throw new LocalError(404, 'NOT_FOUND', 'Collection not found.');
  if (input.operation === 'collection-delete')
    repo.transaction(() => {
      repo.remove('collection', collectionId);
      for (const entry of repo.list<{ id: string; collectionId: string }>(
        'membership',
      ))
        if (entry.collectionId === collectionId)
          repo.remove('membership', entry.id);
    });
  if (input.operation === 'collection-update')
    repo.put('collection', {
      ...collection,
      name: input.name,
      description: input.description,
    });
  if (input.operation === 'collection-membership') {
    input.ids.forEach((value) => fileById(value, session));
    repo.transaction(() => {
      for (const fileId of input.ids) {
        const membership = {
          id: `${collectionId}/${fileId}`,
          collectionId,
          fileId,
        };
        if (input.remove) repo.remove('membership', membership.id);
        else repo.put('membership', membership);
      }
    });
  }
  return { success: true };
}
function revokeAffectedShares() {
  for (const share of repo.list<{
    id: string;
    fileId: string;
    revokedAt: string | null;
  }>('share')) {
    const file = repo.get<LocalFile>('file', share.fileId);
    if (
      file &&
      !share.revokedAt &&
      (file.deletedAt ||
        folderPath(file.folderId).some((folder) => folder.passwordHash))
    )
      repo.put('share', { ...share, revokedAt: new Date().toISOString() });
  }
}
export { deleteFile };
