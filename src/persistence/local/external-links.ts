import { randomUUID } from 'node:crypto';
import { externalLinkInput } from '../contracts/external-link-input';
import { externalLinkUrl } from '@/lib/linked-media';
import { prepareExternalLink } from '@/lib/resolve-external-link';
import { extensionOf } from '@/lib/file-types';
import { sessionFromCookie, type LocalSession } from '@/security/local-session';
import { localRepository as repo } from './repository';
import { activity, assertDestination } from './files';
import { boundedJSON } from './http';
import type { LocalFile } from './models';

export async function localImportLink(request: Request, session: LocalSession) {
  const input = externalLinkInput.parse(await boundedJSON(request));
  assertDestination(input.folderId, session);
  const url = externalLinkUrl(input.url);
  const prepared = await prepareExternalLink(
    url,
    input.bookmarkOnly,
    AbortSignal.any([request.signal, AbortSignal.timeout(45000)]),
    new URL(request.url).origin,
    [],
    input.allowUnverifiedDirectMedia,
  );
  if ('warning' in prepared) return { requiresConfirmation: true, ...prepared };

  // Locking can revoke a session while a remote preview check is in flight.
  const currentSession = sessionFromCookie(request.headers.get('cookie'));
  assertDestination(input.folderId, currentSession);
  const { linked } = prepared;
  const fileId = randomUUID(),
    now = new Date().toISOString();
  const file: LocalFile = {
    id: fileId,
    ownerId: currentSession.userId,
    folderId: input.folderId,
    displayName:
      input.name ??
      linked.title
        .replace(/[\x00-\x1f/\\]/g, '_')
        .trim()
        .slice(0, 240),
    originalFilename: linked.filename,
    sourceUrl: url.href,
    externalMedia: linked.externalMedia,
    mimeType: linked.mimeType,
    extension: extensionOf(linked.filename),
    sizeBytes: 0,
    // Links have no stored original. This reserved logical key is never written.
    r2ObjectKey: `links/${fileId}`,
    checksum: null,
    thumbnailKey: null,
    thumbnailBytes: 0,
    uploadStatus: 'complete',
    processingStatus: 'ready',
    processingVersion: 0,
    createdAt: now,
    updatedAt: now,
    lastAccessedAt: null,
    deletedAt: null,
    deletionRootId: null,
    starredAt: null,
    description: '',
    pageCount: null,
    width: null,
    height: null,
    hasThumbnail: false,
    relevance: 0,
  };
  repo.transaction(() => {
    repo.put('file', file);
    activity('link_saved', fileId);
  });
  return { success: true, fileId, kind: linked.externalMedia.kind };
}
