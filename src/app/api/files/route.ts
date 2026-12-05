import { backendRoute } from '@/runtime/backend-route';
import { fileMutation as mutation } from '@/persistence/contracts/file-mutation';
import { hashPassword } from 'better-auth/crypto';
import { assertFolderAccess } from '@/lib/folder-access';
import { splitFileName } from '@/lib/file-name';
import { workspaceData } from '@/features/files/workspace-query';
import { vaultWriteLock } from '@/db/lock';
import { and, eq, isNull } from 'drizzle-orm';
import { db } from '@/db';
import { files, folders, activityEvents } from '@/db/schema';
import { owner, ApiError } from '@/lib/auth';
import { respond, originGuard, readJSON } from '@/lib/api';
import { searchFilters } from '@/lib/validation';
import {
  mutateFiles,
  folderMutation,
  ownedFile,
} from '@/features/files/service';
import { emptyTrash } from '@/lib/trash';
import { invalidatePrivateBrowserCache } from '@/lib/private-cache';
async function cloudGET(request: Request) {
  return respond(async () => {
    const user = await owner();
    const params = new URL(request.url).searchParams;
    const query = searchFilters.parse({
      ...Object.fromEntries(params),
      type: params.getAll('type'),
    });
    return workspaceData(user.id, query);
  });
}
async function cloudPOST(request: Request) {
  let invalidateContent = false;
  const response = await respond(async () => {
    originGuard(request);
    const user = await owner();
    const input = mutation.parse(await readJSON(request));
    if (input.operation === 'folder-cover')
      throw new ApiError(
        409,
        'LOCAL_ONLY',
        'Folder covers are available in Local mode.',
      );
    invalidateContent =
      input.operation === 'rename' ||
      input.operation === 'empty-trash' ||
      input.operation === 'folder-delete' ||
      (input.operation === 'bulk' &&
        ['move', 'trash', 'restore', 'delete'].includes(input.action)) ||
      (input.operation === 'folder-action' && input.action !== 'rename');
    if (
      input.operation === 'empty-trash' ||
      input.operation === 'folder-delete'
    ) {
      const result = await emptyTrash(
        user.id,
        input.operation === 'folder-delete' ? input.id : undefined,
      );
      return {
        ...result,
        followUp: {
          delivered: true,
          message:
            'File preparation and cleanup continue while the app is open.',
        },
      };
    }
    if (input.operation === 'bulk') {
      const result = await mutateFiles(
        user.id,
        [...new Set(input.ids)],
        input.action,
        input.folderId,
        input.unfiledOnly,
      );
      if (['delete', 'reprocess', 'restore'].includes(input.action))
        return {
          ...result,
          followUp: {
            delivered: true,
            message:
              'File preparation and cleanup continue while the app is open.',
          },
        };
      return result;
    }
    if (input.operation === 'rename') {
      const file = await ownedFile(user.id, input.id);
      if (
        !file.externalMedia &&
        splitFileName(input.name).extension !==
          splitFileName(file.displayName).extension
      )
        throw new ApiError(
          400,
          'EXTENSION_LOCKED',
          'The file extension cannot be changed. Edit only the file name.',
        );
      if (
        input.name === file.displayName &&
        (input.description === undefined ||
          input.description === file.description)
      )
        return { success: true, changed: false };
      await db().transaction(async (tx) => {
        await tx
          .update(files)
          .set({
            displayName: input.name,
            description: input.description,
            updatedAt: new Date(),
          })
          .where(and(eq(files.id, input.id), eq(files.ownerId, user.id)));
        await tx.insert((await import('@/db/schema')).activityEvents).values({
          ownerId: user.id,
          fileId: input.id,
          eventType: 'file_renamed',
        });
      });
      return { success: true };
    }
    if (input.operation === 'folder-create') {
      await assertFolderAccess(user.id, input.parentId);
      const passwordHash = input.password
        ? await hashPassword(input.password)
        : null;
      return db().transaction(async (tx) => {
        await tx.execute(vaultWriteLock);
        if (input.parentId) {
          const [parent] = await tx
            .select()
            .from(folders)
            .where(
              and(
                eq(folders.id, input.parentId),
                eq(folders.ownerId, user.id),
                isNull(folders.deletedAt),
              ),
            );
          if (!parent)
            throw new ApiError(
              404,
              'FOLDER_NOT_FOUND',
              'Destination folder is unavailable.',
            );
        }
        await assertFolderAccess(user.id, input.parentId);
        const [folder] = await tx
          .insert(folders)
          .values({
            ownerId: user.id,
            parentId: input.parentId,
            passwordHash,
            name: input.name,
            description: input.description,
          })
          .returning();
        await tx
          .insert(activityEvents)
          .values({ ownerId: user.id, eventType: 'folder_created' });
        return { id: folder.id, name: folder.name };
      });
    }
    if (input.operation === 'folder-action') {
      if (input.action === 'rename' && !input.name)
        throw new ApiError(400, 'NAME_REQUIRED', 'Enter a folder name.');
      const result = await folderMutation(
        user.id,
        input.id,
        input.action,
        input.action === 'rename' ? input.name : input.parentId,
      );
      return result;
    }
    return { success: true };
  });
  return invalidateContent ? invalidatePrivateBrowserCache(response) : response;
}

export async function GET(request: Request) {
  return backendRoute(request, () => cloudGET(request));
}

export async function POST(request: Request) {
  return backendRoute(request, () => cloudPOST(request));
}
