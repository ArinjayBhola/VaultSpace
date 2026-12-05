import { Readable } from 'node:stream';
import { openPublicResource, RemoteMediaHttpError } from '@/lib/remote-media';
import { LocalError } from './files';
import type { LocalFile } from './models';

// Only an authorized saved direct video can use this route; the client never
// supplies a target URL. DNS and redirects use the public-address checks.
export async function videoThumbnailSource(
  request: Request,
  file: Pick<LocalFile, 'externalMedia' | 'mimeType'>,
  openResource = openPublicResource,
) {
  if (file.externalMedia?.kind !== 'video')
    throw new LocalError(
      400,
      'NOT_DIRECT_VIDEO',
      'A saved direct video is required.',
    );
  const input = request.headers.get('range');
  const match = input?.match(/^bytes=(\d+)-(\d*)$/);
  if (input && !match) return new Response(null, { status: 416 });
  const start = match ? Number(match[1]) : 0;
  const requestedEnd = match?.[2] ? Number(match[2]) : Infinity;
  if (
    !Number.isSafeInteger(start) ||
    requestedEnd < start ||
    (requestedEnd !== Infinity && !Number.isSafeInteger(requestedEnd))
  )
    return new Response(null, { status: 416 });
  const end = Math.min(requestedEnd, start + 8 * 1024 * 1024 - 1);
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(30000)]);
  let resource;
  try {
    resource = await openResource(
      file.externalMedia.url,
      signal,
      'video/*, application/octet-stream',
      `bytes=${start}-${end}`,
    );
  } catch (error) {
    if (error instanceof RemoteMediaHttpError && error.status === 416)
      return new Response(null, { status: 416 });
    throw error;
  }
  const { response } = resource;
  const mime = response.headers['content-type']
    ?.split(';')[0]
    .trim()
    .toLowerCase();
  const limit = 64 * 1024 * 1024;
  if (
    (mime &&
      !mime.startsWith('video/') &&
      mime !== 'application/octet-stream') ||
    Number(response.headers['content-length']) > limit
  ) {
    response.destroy();
    throw new LocalError(
      422,
      'VIDEO_PREVIEW_UNAVAILABLE',
      'The source did not return a supported video preview.',
    );
  }
  const headers = new Headers({
    'Content-Type': mime?.startsWith('video/') ? mime : file.mimeType,
    'Cache-Control': 'private, no-store',
    Vary: 'Cookie',
    'Accept-Ranges': 'bytes',
    'X-Content-Type-Options': 'nosniff',
  });
  for (const name of ['content-length', 'content-range'] as const) {
    const value = response.headers[name];
    if (typeof value === 'string') headers.set(name, value);
  }
  const stream = Readable.from(
    (async function* () {
      let size = 0;
      try {
        for await (const chunk of response) {
          signal.throwIfAborted();
          size += chunk.length;
          if (size > limit)
            throw new Error('Video preview exceeds the transfer limit.');
          yield chunk;
        }
      } finally {
        response.destroy();
      }
    })(),
  );
  return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, {
    status: response.statusCode === 206 ? 206 : 200,
    headers,
  });
}
