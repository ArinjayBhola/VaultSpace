import { Readable } from 'node:stream';
import { HLS_VIDEO_MIME } from '@/lib/linked-media';
import { openPublicResource } from '@/lib/remote-media';
import { LocalError } from './files';
import type { LocalFile } from './models';

const MAX_PLAYLIST = 2 * 1024 * 1024;
const MAX_SEGMENT = 64 * 1024 * 1024;
function proxyUrl(id: string, target: URL) {
  return `/api/files/${id}/content?hls=1&resource=${encodeURIComponent(target.href)}`;
}
function rewritePlaylist(text: string, base: URL, id: string) {
  const rewrite = (value: string) => {
    try {
      return proxyUrl(id, new URL(value, base));
    } catch {
      return value;
    }
  };
  return text
    .replace(
      /URI="([^"]+)"/g,
      (_match, value: string) => `URI="${rewrite(value)}"`,
    )
    .split(/(\r?\n)/)
    .map((line) =>
      line.trim().startsWith('#') || !line.trim() ? line : rewrite(line.trim()),
    )
    .join('');
}
export async function hlsProxyResponse(
  request: Request,
  file: Pick<LocalFile, 'externalMedia' | 'mimeType'>,
  openResource = openPublicResource,
) {
  if (file.externalMedia?.kind !== 'video' || file.mimeType !== HLS_VIDEO_MIME)
    throw new LocalError(
      400,
      'NOT_HLS_VIDEO',
      'This file is not an HLS video.',
    );
  const url = new URL(request.url);
  const targetValue =
    url.searchParams.get('resource') || file.externalMedia.url;
  let target: URL;
  try {
    target = new URL(targetValue);
  } catch {
    throw new LocalError(400, 'INVALID_HLS_RESOURCE', 'Invalid HLS resource.');
  }
  if (!['http:', 'https:'].includes(target.protocol))
    throw new LocalError(400, 'INVALID_HLS_RESOURCE', 'Invalid HLS resource.');
  const range = request.headers.get('range') || undefined;
  const resource = await openResource(
    target.href,
    AbortSignal.any([request.signal, AbortSignal.timeout(30000)]),
    'application/vnd.apple.mpegurl, video/*, application/octet-stream',
    range,
  );
  const response = resource.response;
  const type =
    response.headers['content-type']?.split(';')[0].trim().toLowerCase() || '';
  const looksPlaylist =
    type === HLS_VIDEO_MIME || target.pathname.toLowerCase().endsWith('.m3u8');
  if (looksPlaylist) {
    let size = 0;
    const chunks: Buffer[] = [];
    try {
      for await (const chunk of response) {
        size += chunk.length;
        if (size > MAX_PLAYLIST) throw new Error('HLS playlist too large.');
        chunks.push(Buffer.from(chunk));
      }
    } finally {
      response.destroy();
    }
    const body = rewritePlaylist(
      Buffer.concat(chunks).toString('utf8'),
      resource.url,
      fileIdFromPath(url.pathname),
    );
    return new Response(body, {
      headers: {
        'Content-Type': HLS_VIDEO_MIME,
        'Cache-Control': 'private, no-store',
        Vary: 'Cookie',
      },
    });
  }
  const length = Number(response.headers['content-length']);
  if (Number.isFinite(length) && length > MAX_SEGMENT) {
    response.destroy();
    throw new LocalError(
      413,
      'HLS_SEGMENT_TOO_LARGE',
      'HLS segment is too large.',
    );
  }
  const stream = Readable.from(
    (async function* () {
      let size = 0;
      try {
        for await (const chunk of response) {
          size += chunk.length;
          if (size > MAX_SEGMENT) throw new Error('HLS segment too large.');
          yield chunk;
        }
      } finally {
        response.destroy();
      }
    })(),
  );
  const headers = new Headers({
    'Content-Type': type || 'video/mp2t',
    'Cache-Control': 'private, no-store',
    Vary: 'Cookie',
  });
  for (const key of ['content-length', 'content-range'] as const)
    if (response.headers[key])
      headers.set(key, response.headers[key] as string);
  return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, {
    status: response.statusCode === 206 ? 206 : 200,
    headers,
  });
}
function fileIdFromPath(pathname: string) {
  const match = /^\/api\/files\/([^/]+)\//.exec(pathname);
  if (!match)
    throw new LocalError(400, 'INVALID_FILE', 'Invalid file resource.');
  return match[1];
}
