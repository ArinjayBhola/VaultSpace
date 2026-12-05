import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { hashPassword, verifyPassword } from 'better-auth/crypto';
import { id } from '@/lib/validation';
import { localRepository as repo } from './repository';
import { activity, fileById, folderProtected, LocalError } from './files';
import { boundedJSON, json } from './http';
import { unlockedVault, type LocalSession } from '@/security/local-session';
import { storage as localStorage } from '@/storage';
import type { LocalFile } from './models';
import { attemptBudget } from '@/features/vault/rate-limit';
import { externalLinkResponse } from '@/lib/external-link-response';
import { downloadLinkedVideo } from '@/lib/linked-video-page';
import { localRequestOrigin } from '@/security/local-network';
type Share = {
  id: string;
  fileId: string;
  token: string;
  passwordHash: string | null;
  createdAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
  accessCount: number;
  lastAccessedAt: string | null;
};
const active = (s: Share) =>
  !s.revokedAt && (!s.expiresAt || s.expiresAt > new Date().toISOString());
const inputSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('create'),
    fileId: id,
    expiresAt: z.iso.datetime().nullable(),
    password: z.string().min(8).max(128).nullable(),
  }),
  z.object({ action: z.literal('revoke'), id }),
  z.object({ action: z.literal('revoke-file'), fileId: id }),
]);
export async function localShares(request: Request, session: LocalSession) {
  const url = new URL(request.url);
  const origin = localRequestOrigin(request);
  if (request.method === 'GET') {
    const status = url.searchParams.get('status') ?? 'all',
      fileId = url.searchParams.get('fileId'),
      page = z.coerce
        .number()
        .int()
        .min(1)
        .max(100000)
        .parse(url.searchParams.get('page') ?? 1);
    const items = repo
      .list<Share>('share')
      .filter((s) => {
        const f = repo.get<LocalFile>('file', s.fileId);
        return (
          f && !folderProtected(f.folderId) && (!fileId || s.fileId === fileId)
        );
      })
      .map((s) => {
        const file = repo.get<LocalFile>('file', s.fileId)!;
        return {
          id: s.id,
          fileId: s.fileId,
          filename: file.displayName,
          mimeType: file.mimeType,
          createdAt: s.createdAt,
          expiresAt: s.expiresAt,
          revokedAt: s.revokedAt,
          accessCount: s.accessCount,
          lastAccessedAt: s.lastAccessedAt,
          active: active(s) && !file.deletedAt,
          activeViewers: 0,
          protected: Boolean(s.passwordHash),
          url: new URL('/s/' + s.token, origin).href,
          endedAt: s.revokedAt ?? s.expiresAt,
          visibleUntil: null,
        };
      })
      .filter(
        (s) =>
          status === 'all' ||
          (status === 'active' && s.active) ||
          (status === 'revoked' && s.revokedAt) ||
          (status === 'expired' && !s.revokedAt && !s.active),
      )
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return {
      items: items.slice((page - 1) * 25, page * 25),
      totals: {
        views: items.reduce((n, s) => n + s.accessCount, 0),
        activeLinks: items.filter((s) => s.active).length,
        activeViewers: 0,
      },
      count: items.length,
      page,
      limit: 25,
    };
  }
  const input = inputSchema.parse(await boundedJSON(request));
  if (input.action === 'create') {
    const file = fileById(input.fileId, session);
    if (folderProtected(file.folderId))
      throw new LocalError(
        403,
        'FOLDER_PROTECTED',
        'Move this file outside its protected folder before sharing.',
      );
    if (input.expiresAt && input.expiresAt <= new Date().toISOString())
      throw new LocalError(
        400,
        'INVALID_EXPIRY',
        'Choose a future expiration.',
      );
    if (
      repo.list<Share>('share').some((s) => s.fileId === file.id && active(s))
    )
      throw new LocalError(
        409,
        'SHARE_EXISTS',
        'This file already has an active link.',
      );
    const share: Share = {
      id: randomUUID(),
      fileId: file.id,
      token: randomBytes(32).toString('hex'),
      passwordHash: input.password ? await hashPassword(input.password) : null,
      createdAt: new Date().toISOString(),
      expiresAt: input.expiresAt,
      revokedAt: null,
      accessCount: 0,
      lastAccessedAt: null,
    };
    repo.put('share', share);
    activity('share_created', file.id);
    return { url: new URL('/s/' + share.token, origin).href };
  }
  for (const share of repo
    .list<Share>('share')
    .filter((s) =>
      input.action === 'revoke' ? s.id === input.id : s.fileId === input.fileId,
    )) {
    fileById(share.fileId, session, true);
    repo.put('share', { ...share, revokedAt: new Date().toISOString() });
  }
  return { success: true };
}
function grantKey(token: string, grant: string) {
  return createHash('sha256')
    .update(token + grant)
    .digest('hex');
}
export async function publicShareRequest(request: Request) {
  unlockedVault();
  const url = new URL(request.url),
    token = url.pathname.split('/')[3];
  const share = repo.list<Share>('share').find((s) => s.token === token);
  if (!share || !active(share))
    throw new LocalError(404, 'NOT_FOUND', 'Share unavailable.');
  const file = repo.get<LocalFile>('file', share.fileId);
  if (!file || file.deletedAt || folderProtected(file.folderId))
    throw new LocalError(404, 'NOT_FOUND', 'Share unavailable.');
  const cookieName = 'local_share_' + share.id;
  if (request.method === 'POST' && !url.pathname.endsWith('/presence')) {
    attemptBudget('share:' + share.id);
    const { password } = z
      .object({ password: z.string().max(128).default('') })
      .parse(await boundedJSON(request));
    if (
      share.passwordHash &&
      !(await verifyPassword({ hash: share.passwordHash, password }))
    )
      throw new LocalError(403, 'WRONG_PASSWORD', 'Incorrect share password.');
    const grant = randomBytes(32).toString('hex');
    repo.put('share-grant', {
      id: grantKey(token, grant),
      expiresAt: Date.now() + 300000,
    });
    repo.put('share', {
      ...share,
      accessCount: share.accessCount + 1,
      lastAccessedAt: new Date().toISOString(),
    });
    const response = json({
      name: file.displayName,
      mimeType: file.mimeType,
      size: file.sizeBytes,
      contentUrl: '/api/public/' + token,
      external: Boolean(file.externalMedia),
    });
    response.headers.set(
      'Set-Cookie',
      `${cookieName}=${grant}; Path=/api/public/${token}; HttpOnly; SameSite=Strict; Max-Age=300${localRequestOrigin(request).startsWith('https:') ? '; Secure' : ''}`,
    );
    return response;
  }
  const grant =
    request.headers
      .get('cookie')
      ?.split(';')
      .map((v) => v.trim())
      .find((v) => v.startsWith(cookieName + '='))
      ?.slice(cookieName.length + 1) ?? '';
  const permission = repo.get<{ id: string; expiresAt: number }>(
    'share-grant',
    grantKey(token, grant),
  );
  if (!permission || permission.expiresAt < Date.now())
    throw new LocalError(
      401,
      'GRANT_REQUIRED',
      'Open the share and authorize access again.',
    );
  if (url.pathname.endsWith('/presence')) return json({ success: true });
  if (file.externalMedia && file.sourceUrl) {
    if (url.searchParams.get('download') === '1')
      return downloadLinkedVideo(file.sourceUrl, file.displayName);
    return externalLinkResponse(
      file.externalMedia,
      file.sourceUrl,
      file.displayName,
      new Headers({ 'Cache-Control': 'no-store', Vary: 'Cookie' }),
      false,
      localRequestOrigin(request),
    );
  }
  const object = await localStorage.read(
    file.r2ObjectKey,
    request.headers.get('range') ?? undefined,
  );
  const { safeInline } = await import('@/lib/file-types');
  const headers = new Headers({
    'Cache-Control': 'no-store',
    'Content-Type': object.mime,
    'Content-Length': String(object.size),
    'Accept-Ranges': 'bytes',
    'Content-Disposition': `${safeInline(file.mimeType) ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(file.displayName)}`,
  });
  if (object.contentRange) headers.set('Content-Range', object.contentRange);
  return new Response(object.stream, {
    status: object.contentRange ? 206 : 200,
    headers,
  });
}
