import { z } from 'zod';
import { localRepository as repo } from './repository';
import { sessionFromCookie } from '@/security/local-session';
import { id, searchFilters } from '@/lib/validation';
import {
  LocalError,
  localWorkspace,
  fileById,
  preferences,
  uploadLimit,
  assertFolder,
  folderPath,
  folderProtected,
} from './files';
import type { LocalFile, LocalOwner } from './models';
import type { LocalFolder } from './models';
import { storage as localStorage } from '@/storage';
import { localFileMutation } from './mutations';
import { localUploads, acceptUpload } from './uploads';
import { localPdf } from './pdf';
import { localOperations } from './processing';
import { localAuthRequest } from './local-auth';
import { localShares, publicShareRequest } from './shares';
import { verifyPassword } from 'better-auth/crypto';
import { localImportLink } from './external-links';
import { externalLinkResponse } from '@/lib/external-link-response';
import { downloadLinkedVideo } from '@/lib/linked-video-page';
import { localRequestOrigin } from '@/security/local-network';

export async function boundedJSON(request: Request) {
  if (!request.headers.get('content-type')?.includes('application/json'))
    throw new LocalError(415, 'JSON_REQUIRED', 'Send JSON.');
  const reader = request.body?.getReader();
  if (!reader)
    throw new LocalError(400, 'BODY_REQUIRED', 'Request body required.');
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.length;
      if (size > 262144) {
        await reader.cancel();
        throw new LocalError(
          413,
          'BODY_TOO_LARGE',
          'Request body is too large.',
        );
      }
      chunks.push(chunk.value);
    }
  } finally {
    reader.releaseLock();
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
}
export function localOrigin(request: Request) {
  let actual: string;
  try {
    actual = localRequestOrigin(request);
  } catch {
    throw new LocalError(
      403,
      'LOCAL_ONLY',
      'Use the configured secure phone address.',
    );
  }
  if (request.headers.get('sec-fetch-site') === 'cross-site')
    throw new LocalError(
      403,
      'INVALID_ORIGIN',
      'Cross-site requests are not allowed.',
    );
  if (
    !['GET', 'HEAD'].includes(request.method) &&
    request.headers.get('origin') !== actual
  )
    throw new LocalError(
      403,
      'INVALID_ORIGIN',
      'This request origin is not permitted.',
    );
}
export function json(value: unknown, status = 200) {
  return Response.json(value, {
    status,
    headers: { 'Cache-Control': 'no-store', Vary: 'Cookie' },
  });
}
export function localFailure(error: unknown) {
  if (
    error instanceof Error &&
    (error as Error & { status?: number }).status === 416
  )
    return json(
      {
        error: {
          code: 'INVALID_RANGE',
          message: 'Byte range is outside the file.',
        },
      },
      416,
    );
  if (error instanceof z.ZodError)
    return json(
      {
        error: {
          code: 'INVALID_INPUT',
          message: error.issues.map((i) => i.message).join('; '),
        },
      },
      400,
    );
  if (error instanceof LocalError)
    return json(
      {
        error: {
          code: error.code,
          message: error.message,
          folder: error.folder,
        },
      },
      error.status,
    );
  if (error instanceof Error && error.message === 'VAULT_LOCKED')
    return json(
      { error: { code: 'VAULT_LOCKED', message: 'Unlock your local vault.' } },
      401,
    );
  return json(
    {
      error: {
        code: 'LOCAL_ERROR',
        message:
          error instanceof Error ? error.message : 'Local operation failed.',
      },
    },
    500,
  );
}
export async function localRequest(request: Request): Promise<Response> {
  try {
    localOrigin(request);
    const url = new URL(request.url),
      path = url.pathname;
    if (path.startsWith('/api/public/'))
      return await publicShareRequest(request);
    const session = sessionFromCookie(request.headers.get('cookie'));
    if (path.startsWith('/api/auth/'))
      return await localAuthRequest(request, session);
    if (path.startsWith('/api/local/uploads/'))
      return await acceptUpload(request, session);
    if (path === '/api/uploads')
      return json(await localUploads(request, session));
    if (path === '/api/files') {
      if (request.method === 'GET')
        return json(
          localWorkspace(
            searchFilters.parse({
              ...Object.fromEntries(url.searchParams),
              type: url.searchParams.getAll('type'),
            }),
            session,
          ),
        );
      return json(await localFileMutation(await boundedJSON(request), session));
    }
    if (path === '/api/files/import' && request.method === 'POST')
      return json(await localImportLink(request, session));
    if (path.startsWith('/api/settings/media-providers')) {
      if (path === '/api/settings/media-providers' && request.method === 'GET')
        return json({ providers: [] });
      throw new LocalError(
        409,
        'LOCAL_PROVIDER_SETTINGS_UNAVAILABLE',
        'Custom media-provider settings are not available in Local mode. Direct media links and built-in website support are available.',
      );
    }
    if (path === '/api/settings') {
      if (request.method === 'POST') {
        const input = z
          .object({
            maxUploadBytes: z.number().int().positive().nullable(),
            storageQuotaBytes: z.number().int().positive().nullable(),
            warningBytes: z.number().int().positive().nullable(),
            trashRetentionDays: z.number().int().min(1).max(3650).nullable(),
          })
          .parse(await boundedJSON(request));
        repo.put('settings', { id: 'settings', ...input });
        return json({ success: true });
      }
      const owner = repo.get<LocalOwner>('owner', 'local-owner')!;
      return json({
        settings: preferences(),
        uploadLimit: uploadLimit(),
        user: { name: owner.name, email: owner.email },
        mode: 'local',
      });
    }
    if (path === '/api/operations') return json(await localOperations());
    if (path === '/api/shares')
      return json(await localShares(request, session));
    const fileMatch =
      /^\/api\/files\/([^/]+)(?:\/(content|download|thumbnail))?$/.exec(path);
    if (fileMatch) {
      const file = fileById(id.parse(fileMatch[1]), session),
        operation = fileMatch[2];
      if (!operation)
        return json({
          file: {
            ...file,
            thumbnailVersion: file.processingVersion,
          },
          processingError:
            repo.get<{ id: string; error: string }>('processing-error', file.id)
              ?.error ?? null,
        });
      if (operation === 'thumbnail') {
        const { captureThumbnail } = await import('./processing');
        return json(await captureThumbnail(request, file));
      }
      const thumbnail = url.searchParams.get('thumbnail') === '1';
      if (url.searchParams.get('capture') === '1') {
        if (file.mimeType === 'application/vnd.apple.mpegurl') {
          const { hlsProxyResponse } = await import('./hls-proxy');
          return await hlsProxyResponse(request, file);
        }
        const { videoThumbnailSource } = await import('./video-source');
        return await videoThumbnailSource(request, file);
      }
      if (
        file.externalMedia &&
        file.sourceUrl &&
        !(thumbnail && file.thumbnailKey)
      ) {
        if (
          file.mimeType === 'application/vnd.apple.mpegurl' &&
          !url.searchParams.has('download')
        ) {
          const { hlsProxyResponse } = await import('./hls-proxy');
          return await hlsProxyResponse(request, file);
        }
        repo.put('file', { ...file, lastAccessedAt: new Date().toISOString() });
        if (
          operation === 'download' ||
          url.searchParams.get('download') === '1'
        )
          return downloadLinkedVideo(file.sourceUrl, file.displayName);
        return externalLinkResponse(
          file.externalMedia,
          file.sourceUrl,
          file.displayName,
          new Headers({ 'Cache-Control': 'no-store', Vary: 'Cookie' }),
          thumbnail,
          localRequestOrigin(request),
        );
      }
      const object = await localStorage.read(
        thumbnail && file.thumbnailKey ? file.thumbnailKey : file.r2ObjectKey,
        request.headers.get('range') ?? undefined,
      );
      const { safeInline } = await import('@/lib/file-types');
      const disposition =
        operation === 'download' ||
        url.searchParams.get('download') === '1' ||
        (!thumbnail &&
          !safeInline(file.mimeType) &&
          url.searchParams.get('media') !== '1')
          ? 'attachment'
          : 'inline';
      const headers = new Headers({
        'Cache-Control': 'no-store',
        Vary: 'Cookie',
        'Content-Type': object.mime,
        'Content-Length': String(object.size),
        'Accept-Ranges': 'bytes',
        'Content-Disposition': `${disposition}; filename*=UTF-8''${encodeURIComponent(file.displayName)}`,
      });
      if (object.contentRange)
        headers.set('Content-Range', object.contentRange);
      repo.put('file', { ...file, lastAccessedAt: new Date().toISOString() });
      return new Response(object.stream, {
        status: object.contentRange ? 206 : 200,
        headers,
      });
    }
    const pdfMatch = /^\/api\/pdf\/([^/]+)$/.exec(path);
    if (pdfMatch)
      return json(
        await localPdf(request, fileById(id.parse(pdfMatch[1]), session)),
      );
    const folderMatch = /^\/api\/folders\/([^/]+)\/access$/.exec(path);
    if (folderMatch) {
      const folder = folderPath(id.parse(folderMatch[1])).at(-1)!;
      const input = z
        .discriminatedUnion('action', [
          z.object({ action: z.literal('lock') }),
          z.object({
            action: z.literal('unlock'),
            password: z.string().max(128),
          }),
        ])
        .parse(await boundedJSON(request));
      if (input.action === 'lock') {
        for (const item of [...session.unlockedFolders])
          if (folderPath(item).some((p) => p.id === folder.id))
            session.unlockedFolders.delete(item);
        return json({ success: true });
      }
      assertFolder(folder.parentId, session);
      const { attemptBudget } = await import('@/features/vault/rate-limit');
      attemptBudget('folder:' + session.id + ':' + folder.id);
      if (
        !folder.passwordHash ||
        !(await verifyPassword({
          hash: folder.passwordHash,
          password: input.password,
        }))
      )
        throw new LocalError(
          403,
          'WRONG_PASSWORD',
          'Incorrect folder password.',
        );
      session.unlockedFolders.add(folder.id);
      return json({ success: true });
    }
    if (path === '/api/search/suggestions') {
      const q = z
        .string()
        .trim()
        .min(2)
        .max(500)
        .parse(url.searchParams.get('q') ?? '')
        .toLowerCase();
      return json({
        folders: repo
          .list<LocalFolder>('folder')
          .filter(
            (folder) =>
              !folder.deletedAt &&
              !folderProtected(folder.parentId) &&
              folder.name.toLowerCase().includes(q),
          )
          .sort(
            (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
          )
          .slice(0, 5)
          .map((folder) => ({
            id: folder.id,
            name: folder.name,
            protected: Boolean(folder.passwordHash),
          })),
        files: repo
          .list<LocalFile>('file')
          .filter(
            (f) =>
              !f.deletedAt &&
              f.uploadStatus === 'complete' &&
              !folderProtected(f.folderId) &&
              [f.displayName, f.originalFilename, f.extension, f.mimeType].some(
                (value) => value.toLowerCase().includes(q),
              ),
          )
          .slice(0, 5)
          .map((f) => ({
            id: f.id,
            displayName: f.displayName,
            mimeType: f.mimeType,
            sizeBytes: f.sizeBytes,
          })),
      });
    }
    if (path === '/api/activity') {
      if (request.method === 'POST') {
        z.object({ action: z.literal('clear') }).parse(
          await boundedJSON(request),
        );
        const items = repo.list('activity');
        repo.transaction(() =>
          items.forEach((item) => repo.remove('activity', item.id)),
        );
        return json({ success: true, deletedCount: items.length });
      }
      const items = visibleActivity(),
        page = z.coerce
          .number()
          .int()
          .min(1)
          .parse(url.searchParams.get('page') ?? 1);
      return json({
        items: items.slice((page - 1) * 20, page * 20),
        page,
        total: items.length,
        pages: Math.max(1, Math.ceil(items.length / 20)),
      });
    }
    if (path === '/api/analytics') return json(localAnalytics(url));
    throw new LocalError(404, 'NOT_FOUND', 'Endpoint not found.');
  } catch (error) {
    return localFailure(error);
  }
}
function visibleActivity() {
  return repo
    .list<{
      id: string;
      event: string;
      fileId: string | null;
      createdAt: string;
    }>('activity')
    .filter((item) => {
      const file = item.fileId
        ? repo.get<LocalFile>('file', item.fileId)
        : undefined;
      return !file || !folderProtected(file.folderId);
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map((item) => ({
      ...item,
      fileName: item.fileId
        ? (repo.get<LocalFile>('file', item.fileId)?.displayName ?? null)
        : null,
    }));
}
function localAnalytics(url: URL) {
  const files = repo
      .list<LocalFile>('file')
      .filter(
        (f) => f.uploadStatus === 'complete' && !folderProtected(f.folderId),
      ),
    active = files.filter((f) => !f.deletedAt),
    trash = files.filter((f) => f.deletedAt);
  const sum = (
    items: LocalFile[],
    field: 'sizeBytes' | 'thumbnailBytes' = 'sizeBytes',
  ) => items.reduce((n, f) => n + f[field], 0);
  const distribution = [...new Set(active.map((f) => f.mimeType))].map(
    (type) => ({
      type,
      count: active.filter((f) => f.mimeType === type).length,
      bytes: sum(active.filter((f) => f.mimeType === type)),
    }),
  );
  const timeZone = url.searchParams.get('timezone') || 'Asia/Kolkata';
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const today = formatter.format(new Date()),
    month = today.slice(0, 7);
  const timeline = Array.from({ length: 30 }, (_, i) => {
    const day = new Date(Date.now() - (29 - i) * 86400000);
    const key = formatter.format(day),
      items = files.filter(
        (f) => formatter.format(new Date(f.createdAt)) === key,
      );
    return { day: key, count: items.length, bytes: sum(items) };
  });
  return {
    timeZone,
    totalFiles: active.length,
    images: active.filter((f) => f.mimeType.startsWith('image/')).length,
    pdfs: active.filter((f) => f.mimeType === 'application/pdf').length,
    activeBytes: sum(active),
    trashedBytes: sum(trash),
    derivedBytes: sum(files, 'thumbnailBytes'),
    trashedFiles: trash.length,
    thisMonth: active.filter((f) =>
      formatter.format(new Date(f.createdAt)).startsWith(month),
    ).length,
    distribution,
    timeline,
    largest: [...active]
      .sort((a, b) => b.sizeBytes - a.sizeBytes)
      .slice(0, 5)
      .map((f) => ({
        id: f.id,
        name: f.displayName,
        size: f.sizeBytes,
        mimeType: f.mimeType,
      })),
    activity: visibleActivity().slice(0, 8),
    warningReached: preferences().warningBytes
      ? sum(repo.list<LocalFile>('file')) >= preferences().warningBytes!
      : false,
    updatedAt: new Date().toISOString(),
    storageLabel:
      'Encrypted local storage. Private folders are excluded from this overview.',
  };
}
