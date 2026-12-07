import sharp from 'sharp';
import { join, sep } from 'node:path';
import { localRepository as repo } from './repository';
import { storage as localStorage } from '@/storage';
import { pdfThumbnail } from '@/lib/pdf-thumbnail';
import { LocalError, preferences } from './files';
import { deleteFile } from './mutations';
import type { LocalFile, LocalFolder, LocalUpload } from './models';
import { z } from 'zod';
import { HLS_VIDEO_MIME } from '@/lib/linked-media';
export async function captureThumbnail(request: Request, file: LocalFile) {
  if (
    request.method !== 'POST' ||
    (!file.mimeType.startsWith('video/') && file.mimeType !== HLS_VIDEO_MIME) ||
    (file.externalMedia && file.externalMedia.kind !== 'video')
  )
    throw new LocalError(
      400,
      'NOT_VIDEO',
      'Only videos accept captured thumbnails.',
    );
  if (request.headers.get('content-type')?.split(';')[0] !== 'image/jpeg')
    throw new LocalError(415, 'JPEG_REQUIRED', 'Send a JPEG frame.');
  const reader = request.body?.getReader();
  if (!reader) throw new LocalError(400, 'BODY_REQUIRED', 'Frame required.');
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.length;
      if (size > 1048576) {
        await reader.cancel();
        throw new LocalError(413, 'TOO_LARGE', 'Frame exceeds 1 MiB.');
      }
      chunks.push(chunk.value);
    }
  } finally {
    reader.releaseLock();
  }
  const dimensions = z
    .object({
      width: z.coerce.number().int().min(1).max(32768),
      height: z.coerce.number().int().min(1).max(32768),
    })
    .parse(Object.fromEntries(new URL(request.url).searchParams));
  const thumbnail = await sharp(Buffer.concat(chunks), {
    limitInputPixels: 1280 * 1280,
  })
    .rotate()
    .resize(640, 480, { fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 78 })
    .toBuffer();
  await saveThumbnail(file, thumbnail, dimensions);
  return { success: true, created: true };
}
async function saveThumbnail(
  file: LocalFile,
  thumbnail: Buffer,
  dimensions: { width: number | null; height: number | null },
  pageCount = file.pageCount,
) {
  const key = `derived/${file.id}/thumbnail.webp`;
  await localStorage.write(
    key,
    (async function* () {
      yield thumbnail;
    })(),
    'image/webp',
    thumbnail.length,
  );
  const current = repo.get<LocalFile>('file', file.id);
  if (!current) return;
  repo.put('file', {
    ...current,
    thumbnailKey: key,
    thumbnailBytes: thumbnail.length,
    ...dimensions,
    pageCount,
    processingVersion: current.processingVersion + 1,
    processingStatus: 'ready',
    updatedAt: new Date().toISOString(),
  });
}
export async function localOperations() {
  const now = Date.now();
  for (const upload of repo
    .list<LocalUpload>('upload')
    .filter((u) => u.expiresAt < now)) {
    await localStorage.remove(upload.objectKey);
    for (const part of Object.keys(upload.parts))
      await localStorage.remove(`parts/${upload.id}/${part}`);
    if (upload.status !== 'complete') {
      const file = repo.get<LocalFile>('file', upload.fileId);
      if (file) await deleteFile(file);
    }
    repo.remove('upload', upload.id);
  }
  const retention = (preferences().trashRetentionDays ?? 30) * 86400000;
  for (const file of repo
    .list<LocalFile>('file')
    .filter(
      (f) => f.deletedAt && new Date(f.deletedAt).getTime() < now - retention,
    ))
    await deleteFile(file);
  for (let pass = 0; pass < 100; pass++) {
    let changed = false;
    for (const folder of repo
      .list<LocalFolder>('folder')
      .filter(
        (f) => f.deletedAt && new Date(f.deletedAt).getTime() < now - retention,
      ))
      if (
        !repo.list<LocalFile>('file').some((f) => f.folderId === folder.id) &&
        !repo.list<LocalFolder>('folder').some((f) => f.parentId === folder.id)
      ) {
        repo.remove('folder', folder.id);
        changed = true;
      }
    if (!changed) break;
  }
  const file = repo
    .list<LocalFile>('file')
    .find(
      (f) =>
        !f.deletedAt &&
        f.uploadStatus === 'complete' &&
        f.processingStatus === 'pending',
    );
  let error: string | null = null;
  if (file) {
    try {
      const limit = Math.min(
        Number(process.env.MAX_PROCESSING_BYTES || 52428800),
        52428800,
      );
      if (file.sizeBytes > limit) {
        repo.put('file', { ...file, processingStatus: 'limit_exceeded' });
        throw new Error(
          'File exceeds the 50 MiB thumbnail processing limit. The original remains available.',
        );
      }
      const object = await localStorage.read(file.r2ObjectKey),
        bytes = new Uint8Array(await new Response(object.stream).arrayBuffer());
      if (file.mimeType === 'application/pdf') {
        const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
        const asset = (name: string) =>
          join(process.cwd(), 'node_modules', 'pdfjs-dist', name)
            .split(sep)
            .join('/') + '/';
        const loading = getDocument({
          data: bytes,
          useSystemFonts: true,
          disableFontFace: true,
          cMapUrl: asset('cmaps'),
          cMapPacked: true,
          standardFontDataUrl: asset('standard_fonts'),
          wasmUrl: asset('wasm'),
          iccUrl: asset('iccs'),
        });
        try {
          const document = await loading.promise,
            page = await document.getPage(1);
          try {
            await saveThumbnail(
              file,
              await pdfThumbnail(page),
              { width: null, height: null },
              document.numPages,
            );
          } finally {
            page.cleanup();
          }
        } finally {
          await loading.destroy();
        }
      } else if (file.mimeType.startsWith('image/')) {
        const image = sharp(bytes, {
            animated: false,
            limitInputPixels: 100000000,
          }),
          metadata = await image.metadata();
        const thumbnail = await image
          .rotate()
          .resize(640, 480, { fit: 'inside', withoutEnlargement: true })
          .webp({ quality: 78 })
          .toBuffer();
        await saveThumbnail(file, thumbnail, {
          width: metadata.width ?? null,
          height: metadata.height ?? null,
        });
      } else repo.put('file', { ...file, processingStatus: 'ready' });
      repo.remove('processing-error', file.id);
    } catch (cause) {
      error =
        cause instanceof Error ? cause.message : 'Thumbnail processing failed.';
      const current = repo.get<LocalFile>('file', file.id);
      if (current)
        repo.put('file', {
          ...current,
          processingStatus:
            current.processingStatus === 'limit_exceeded'
              ? 'limit_exceeded'
              : cause instanceof Error && cause.name === 'PasswordException'
                ? 'password_required'
                : 'failed',
        });
      repo.put('processing-error', { id: file.id, error });
    }
  }
  return {
    changed: Boolean(file),
    remaining: repo
      .list<LocalFile>('file')
      .filter((f) => !f.deletedAt && f.processingStatus === 'pending').length,
    error,
    retry: error && file ? { id: file.id, action: 'reprocess' } : null,
  };
}
