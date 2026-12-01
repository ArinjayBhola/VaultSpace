import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { uploadInput } from '../contracts/upload-input';
import { localRepository as repo } from './repository';
import { storage as localStorage } from '@/storage';
import { uploadMime, extensionOf, needsThumbnail } from '@/lib/file-types';
import { verifiedMime } from '@/lib/file-verification';
import { validFile } from '@/lib/validation';
import {
  activity,
  assertFolder,
  assertDestination,
  folderProtected,
  LocalError,
  preferences,
  uploadLimit,
} from './files';
import { boundedJSON } from './http';
import type { LocalSession } from '@/security/local-session';
import type { LocalFile, LocalUpload } from './models';
const PART_SIZE = 16 * 1024 * 1024;
function uploadURL(upload: LocalUpload, part?: number) {
  return `/api/local/uploads/${upload.id}${part ? `?part=${part}` : ''}`;
}
export async function localUploads(request: Request, session: LocalSession) {
  if (request.method === 'GET') {
    const ids = new URL(request.url).searchParams.get('ids');
    if (!ids) return { maxBytes: uploadLimit() };
    return repo
      .list<LocalFile>('file')
      .filter(
        (f) => ids.split(',').includes(f.id) && f.uploadStatus === 'complete',
      )
      .map((f) => {
        assertFolder(f.folderId, session);
        return { id: f.id, status: f.processingStatus, deleted: f.deletedAt };
      });
  }
  const input = uploadInput.parse(await boundedJSON(request));
  if (input.action === 'create') {
    const mime = uploadMime(input.name, input.mime);
    if (!validFile(input.name, mime, input.size, uploadLimit()))
      throw new LocalError(
        400,
        'INVALID_FILE',
        'Choose a file within your upload size policy.',
      );
    assertDestination(input.folderId, session);
    const quota = preferences().storageQuotaBytes,
      used = repo
        .list<LocalFile>('file')
        .filter((f) => f.uploadStatus !== 'cancelled')
        .reduce((n, f) => n + f.sizeBytes + f.thumbnailBytes, 0);
    if (quota && used + input.size > quota)
      throw new LocalError(413, 'QUOTA_EXCEEDED', 'Storage quota exceeded.');
    if (input.checksum && input.duplicatePolicy === 'ask') {
      const duplicate = repo
        .list<LocalFile>('file')
        .find(
          (f) =>
            f.checksum === input.checksum &&
            !f.deletedAt &&
            f.uploadStatus === 'complete' &&
            !folderProtected(f.folderId),
        );
      if (duplicate)
        return { duplicate: { id: duplicate.id, name: duplicate.displayName } };
    }
    const fileId = randomUUID(),
      uploadId = randomUUID(),
      now = new Date().toISOString();
    const file: LocalFile = {
      id: fileId,
      ownerId: session.userId,
      folderId: input.folderId,
      displayName: input.name,
      originalFilename: input.name,
      mimeType: mime,
      extension: extensionOf(input.name),
      sizeBytes: input.size,
      r2ObjectKey: `originals/${fileId}`,
      checksum: input.checksum,
      thumbnailKey: null,
      thumbnailBytes: 0,
      uploadStatus: 'pending',
      processingStatus: 'pending',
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
    const upload: LocalUpload = {
      id: uploadId,
      fileId,
      objectKey: `staging/${uploadId}`,
      expectedSize: input.size,
      expectedMimeType: mime,
      expiresAt: Date.now() + 86400000,
      status: 'pending',
      parts: {},
    };
    repo.transaction(() => {
      repo.put('file', file);
      repo.put('upload', upload);
    });
    const multipart = input.size >= 32 * 1024 * 1024;
    return {
      id: uploadId,
      fileId,
      multipart,
      partSize: PART_SIZE,
      url: multipart ? null : uploadURL(upload),
    };
  }
  const upload = repo.get<LocalUpload>('upload', input.id);
  if (!upload) throw new LocalError(404, 'NOT_FOUND', 'Upload not found.');
  const file = repo.get<LocalFile>('file', upload.fileId);
  if (!file) throw new LocalError(404, 'NOT_FOUND', 'File not found.');
  assertFolder(file.folderId, session);
  if (upload.status === 'complete' && input.action === 'complete')
    return {
      success: true,
      fileId: file.id,
      processingStatus: file.processingStatus,
    };
  if (input.action === 'cancel') {
    if (upload.status === 'complete')
      throw new LocalError(409, 'COMPLETE', 'Upload is already complete.');
    await localStorage.remove(upload.objectKey);
    for (const part of Object.keys(upload.parts))
      await localStorage.remove(`parts/${upload.id}/${part}`);
    repo.transaction(() => {
      repo.put('upload', { ...upload, status: 'cancelled' });
      repo.put('file', { ...file, uploadStatus: 'cancelled' });
    });
    return { success: true };
  }
  if (upload.status !== 'pending' || upload.expiresAt < Date.now())
    throw new LocalError(410, 'EXPIRED', 'Start a new upload.');
  if (input.action === 'retry-url') return { url: uploadURL(upload) };
  if (input.action === 'part') {
    if (input.part > Math.ceil(upload.expectedSize / PART_SIZE))
      throw new LocalError(400, 'INVALID_PART', 'Invalid upload part.');
    return { url: uploadURL(upload, input.part) };
  }
  const partCount = Math.ceil(upload.expectedSize / PART_SIZE);
  if (upload.expectedSize >= 32 * 1024 * 1024) {
    for (let i = 1; i <= partCount; i++)
      if (
        upload.parts[String(i)] !==
        Math.min(PART_SIZE, upload.expectedSize - (i - 1) * PART_SIZE)
      )
        throw new LocalError(
          409,
          'PARTS_MISSING',
          'Some upload parts are missing.',
        );
    async function* parts() {
      for (let i = 1; i <= partCount; i++) {
        const part = await localStorage.read(`parts/${upload!.id}/${i}`);
        for await (const chunk of Readable.fromWeb(
          part.stream as import('node:stream/web').ReadableStream<Uint8Array>,
        ))
          yield Buffer.from(chunk);
      }
    }
    await localStorage.write(
      upload.objectKey,
      parts(),
      upload.expectedMimeType,
      upload.expectedSize,
    );
  }
  const metadata = await localStorage.head(upload.objectKey);
  if (metadata.size !== upload.expectedSize)
    throw new LocalError(400, 'SIZE_MISMATCH', 'Upload size does not match.');
  const sample = await localStorage.read(
    upload.objectKey,
    `bytes=0-${Math.min(8191, metadata.size - 1)}`,
  );
  const mime = await verifiedMime(
    new Uint8Array(await new Response(sample.stream).arrayBuffer()),
    upload.expectedMimeType,
    file.originalFilename,
  );
  const original = await localStorage.read(upload.objectKey);
  await localStorage.write(
    file.r2ObjectKey,
    Readable.fromWeb(
      original.stream as import('node:stream/web').ReadableStream<Uint8Array>,
    ),
    mime,
    upload.expectedSize,
  );
  repo.transaction(() => {
    repo.put('file', {
      ...file,
      mimeType: mime,
      uploadStatus: 'complete',
      processingStatus: needsThumbnail(mime) ? 'pending' : 'ready',
      createdAt: new Date().toISOString(),
    });
    repo.put('upload', { ...upload, status: 'complete' });
    activity('file_uploaded', file.id);
  });
  await localStorage.remove(upload.objectKey);
  for (const part of Object.keys(upload.parts))
    await localStorage.remove(`parts/${upload.id}/${part}`);
  return {
    success: true,
    fileId: file.id,
    processingStatus: needsThumbnail(mime) ? 'pending' : 'ready',
  };
}
export async function acceptUpload(request: Request, session: LocalSession) {
  const url = new URL(request.url),
    upload = repo.get<LocalUpload>('upload', url.pathname.split('/').at(-1)!);
  if (!upload || upload.status !== 'pending' || upload.expiresAt < Date.now())
    throw new LocalError(410, 'EXPIRED', 'Upload is unavailable.');
  if (request.method !== 'PUT')
    throw new LocalError(405, 'METHOD_NOT_ALLOWED', 'Use PUT.');
  const file = repo.get<LocalFile>('file', upload.fileId)!;
  assertFolder(file.folderId, session);
  if (!request.body)
    throw new LocalError(400, 'BODY_REQUIRED', 'Upload body required.');
  const part = url.searchParams.get('part');
  let size = upload.expectedSize;
  if (part) {
    const index = Number(part);
    if (
      !Number.isInteger(index) ||
      index < 1 ||
      index > Math.ceil(size / PART_SIZE)
    )
      throw new LocalError(400, 'INVALID_PART', 'Invalid upload part.');
    size = Math.min(PART_SIZE, size - (index - 1) * PART_SIZE);
  }
  await localStorage.write(
    part ? `parts/${upload.id}/${part}` : upload.objectKey,
    Readable.fromWeb(
      request.body as import('node:stream/web').ReadableStream<Uint8Array>,
    ),
    upload.expectedMimeType,
    size,
  );
  // Concurrent parts merge against the latest committed session.
  if (part) {
    const current = repo.get<LocalUpload>('upload', upload.id)!;
    if (current.status !== 'pending')
      throw new LocalError(409, 'CANCELLED', 'Upload was cancelled.');
    repo.put('upload', {
      ...current,
      parts: { ...current.parts, [part]: size },
    });
  }
  return new Response(null, {
    status: 204,
    headers: { 'Cache-Control': 'no-store' },
  });
}
