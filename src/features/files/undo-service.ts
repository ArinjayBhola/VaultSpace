import { z } from 'zod';
import { isLocalMode } from '@/runtime/mode';
import { hkdfSync } from 'node:crypto';
import {
  rememberUndo,
  consumeUndo,
  assertUndoMatches,
  type UndoFile,
  type UndoFields,
} from './undo-store';
const inputSchema = z.union([
  z.object({
    operation: z.literal('rename'),
    id: z.uuid(),
    name: z.string(),
    description: z.string().optional(),
  }),
  z.object({
    operation: z.literal('bulk'),
    ids: z.array(z.uuid()).min(1).max(100),
    action: z.enum(['move', 'trash']),
    folderId: z.uuid().nullable().optional(),
  }),
]);
type Input = z.infer<typeof inputSchema>;
type Row = {
  id: string;
  displayName: string;
  description: string;
  folderId: string | null;
  deletedAt: Date | string | null;
  deletionRootId: string | null;
  processingStatus: string;
  updatedAt: Date | string;
};
async function undoKey() {
  if (isLocalMode()) {
    const { unlockedVault } = await import('@/security/local-session');
    return Buffer.from(
      hkdfSync(
        'sha256',
        unlockedVault().secret,
        Buffer.alloc(0),
        'VaultSpace undo v1',
        32,
      ),
    );
  }
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret) throw new Error('Authentication is not configured.');
  return Buffer.from(
    hkdfSync(
      'sha256',
      Buffer.from(secret),
      Buffer.alloc(0),
      'VaultSpace undo v1',
      32,
    ),
  );
}
function snapshot(rows: Row[], input: Input): UndoFile[] {
  return rows.map((row) => ({
    id: row.id,
    fields:
      input.operation === 'rename'
        ? {
            displayName: row.displayName,
            ...(input.description !== undefined
              ? { description: row.description }
              : {}),
          }
        : input.action === 'move'
          ? { folderId: row.folderId }
          : {
              deletedAt:
                row.deletedAt instanceof Date
                  ? row.deletedAt.toISOString()
                  : row.deletedAt,
              deletionRootId: row.deletionRootId,
            },
  }));
}
async function identity(request: Request) {
  if (isLocalMode()) {
    const { localOrigin } = await import('@/persistence/local/http');
    localOrigin(request);
    const { sessionFromCookie } = await import('@/security/local-session');
    const session = sessionFromCookie(request.headers.get('cookie'));
    return {
      ownerId: session.userId,
      sessionId: session.id,
      localSession: session,
    };
  }
  const { originGuard } = await import('@/lib/api');
  originGuard(request);
  const current = await (await import('@/lib/auth')).ownerSession();
  return {
    ownerId: current.user.id,
    sessionId: current.session.id,
    localSession: undefined,
  };
}
async function readFiles(ids: string[], ownerId: string): Promise<Row[]> {
  if (isLocalMode()) {
    const { localRepository: repo } =
      await import('@/persistence/local/repository');
    return ids
      .map((id) =>
        repo.get<import('@/persistence/local/models').LocalFile>('file', id),
      )
      .filter((file): file is import('@/persistence/local/models').LocalFile =>
        Boolean(file),
      );
  }
  const { db } = await import('@/db'),
    { files } = await import('@/db/schema'),
    { and, eq, inArray } = await import('drizzle-orm');
  return db()
    .select()
    .from(files)
    .where(and(eq(files.ownerId, ownerId), inArray(files.id, ids)));
}
async function readUndoInput(request: Request) {
  const reader = request.clone().body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.length;
      if (size > 262144) {
        void reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(part.value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}
export async function withFileUndo(
  request: Request,
  work: () => Promise<Response>,
) {
  if (
    request.method !== 'POST' ||
    new URL(request.url).pathname !== '/api/files'
  )
    return work();
  const parsed = inputSchema.safeParse(await readUndoInput(request));
  if (!parsed.success) return work();
  const input = parsed.data,
    who = await identity(request),
    ids = input.operation === 'rename' ? [input.id] : input.ids;
  const before = snapshot(await readFiles(ids, who.ownerId), input);
  const response = await work();
  if (!response.ok) return response;
  try {
    const rows = await readFiles(ids, who.ownerId),
      after = snapshot(rows, input);
    const expected = rows.every((row) =>
      input.operation === 'rename'
        ? row.displayName === input.name &&
          (input.description === undefined ||
            row.description === input.description)
        : input.action === 'move'
          ? row.folderId === (input.folderId ?? null)
          : Boolean(row.deletedAt),
    );
    if (
      !expected ||
      before.length !== ids.length ||
      after.length !== ids.length ||
      JSON.stringify(before) === JSON.stringify(after)
    )
      return response;
    const key = await undoKey();
    let undo;
    try {
      undo = rememberUndo(
        {
          ownerId: who.ownerId,
          sessionId: who.sessionId,
          before,
          after: after.map((item) => ({
            ...item,
            fields: {
              ...item.fields,
              updatedAt:
                rows.find((row) => row.id === item.id)!.updatedAt instanceof
                Date
                  ? (
                      rows.find((row) => row.id === item.id)!.updatedAt as Date
                    ).toISOString()
                  : String(rows.find((row) => row.id === item.id)!.updatedAt),
            },
          })),
          label:
            input.operation === 'rename'
              ? 'File renamed'
              : input.action === 'move'
                ? ids.length === 1
                  ? 'File moved'
                  : 'Files moved'
                : ids.length === 1
                  ? 'Moved to Trash'
                  : 'Files moved to Trash',
        },
        key,
      );
    } finally {
      key.fill(0);
    }
    const data = await response.clone().json(),
      headers = new Headers(response.headers);
    headers.delete('Content-Length');
    return new Response(JSON.stringify({ ...data, undo }), {
      status: response.status,
      headers,
    });
  } catch {
    return response;
  }
}
export async function undoFileAction(request: Request, token: string) {
  const who = await identity(request),
    key = await undoKey();
  let entry;
  try {
    entry = consumeUndo(token, who.ownerId, who.sessionId, key);
  } finally {
    key.fill(0);
  }
  const ids = entry.before.map((row) => row.id);
  if (isLocalMode()) {
    const { localRepository: repo } =
      await import('@/persistence/local/repository');
    const { assertFolder, assertDestination } =
      await import('@/persistence/local/files');
    const current = await readFiles(ids, who.ownerId);
    for (const row of current) {
      assertFolder(row.folderId, who.localSession!);
      if (row.processingStatus === 'deleting')
        throw new Error(
          'Permanent deletion has started. This action cannot be undone.',
        );
    }
    for (const old of entry.before)
      if ('folderId' in old.fields)
        assertDestination(old.fields.folderId ?? null, who.localSession!);
      else if (old.fields.deletedAt === null)
        assertDestination(
          current.find((row) => row.id === old.id)?.folderId ?? null,
          who.localSession!,
        );
    repo.transaction(() => {
      assertUndoMatches(
        current.map((row) => ({
          id: row.id,
          fields: fieldsLike(
            row,
            entry.after.find((item) => item.id === row.id)!.fields,
          ),
        })),
        entry.after,
      );
      for (const row of current)
        repo.put('file', {
          ...repo.get<import('@/persistence/local/models').LocalFile>(
            'file',
            row.id,
          )!,
          ...entry.before.find((old) => old.id === row.id)!.fields,
          updatedAt: new Date(
            Math.max(Date.now(), new Date(row.updatedAt).getTime() + 1),
          ).toISOString(),
        });
    });
  } else {
    const { db } = await import('@/db'),
      { files, activityEvents } = await import('@/db/schema'),
      { and, eq, inArray } = await import('drizzle-orm');
    const { assertFolderAccess } = await import('@/lib/folder-access'),
      { checkFolder } = await import('./service'),
      { vaultWriteLock } = await import('@/db/lock');
    await db().transaction(async (tx) => {
      await tx.execute(vaultWriteLock);
      const current = await tx
        .select()
        .from(files)
        .where(and(eq(files.ownerId, who.ownerId), inArray(files.id, ids)))
        .for('update');
      assertUndoMatches(
        current.map((row) => ({
          id: row.id,
          fields: fieldsLike(
            row,
            entry.after.find((item) => item.id === row.id)!.fields,
          ),
        })),
        entry.after,
      );
      for (const row of current) {
        await assertFolderAccess(who.ownerId, row.folderId);
        if (row.processingStatus === 'deleting')
          throw new Error(
            'Permanent deletion has started. This action cannot be undone.',
          );
      }
      for (const old of entry.before) {
        if ('folderId' in old.fields)
          await checkFolder(who.ownerId, old.fields.folderId ?? null);
        else if (old.fields.deletedAt === null)
          await checkFolder(
            who.ownerId,
            current.find((row) => row.id === old.id)?.folderId ?? null,
          );
        const { deletedAt, ...fields } = old.fields;
        await tx
          .update(files)
          .set({
            ...fields,
            ...('deletedAt' in old.fields
              ? { deletedAt: deletedAt ? new Date(deletedAt) : null }
              : {}),
            updatedAt: new Date(
              Math.max(
                Date.now(),
                ...current.map((row) => new Date(row.updatedAt).getTime() + 1),
              ),
            ),
          })
          .where(and(eq(files.id, old.id), eq(files.ownerId, who.ownerId)));
        await tx.insert(activityEvents).values({
          ownerId: who.ownerId,
          fileId: old.id,
          eventType: 'file_undo',
        });
      }
    });
  }
  return { success: true };
}
function fieldsLike(row: Row, template: UndoFields): UndoFields {
  const all = {
    displayName: row.displayName,
    description: row.description,
    folderId: row.folderId,
    deletedAt:
      row.deletedAt instanceof Date
        ? row.deletedAt.toISOString()
        : row.deletedAt,
    deletionRootId: row.deletionRootId,
    updatedAt:
      row.updatedAt instanceof Date
        ? row.updatedAt.toISOString()
        : row.updatedAt,
  };
  return Object.fromEntries(
    Object.keys(template).map((key) => [key, all[key as keyof UndoFields]]),
  );
}
