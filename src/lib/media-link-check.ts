import { fileTypeFromBuffer } from 'file-type';
import { resolveMediaLink } from './media-link-resolver';
import {
  openPublicResource,
  RemoteMediaError,
  type PublicResource,
} from './remote-media';
import { mediaProviderInput, type OEmbedProvider } from './media-provider';
import { HLS_VIDEO_MIME } from './linked-media';

export async function inspectMediaFile(
  file: { url: string; resource?: PublicResource },
  signal: AbortSignal,
  maxBytes = Infinity,
) {
  const { response } =
    file.resource ?? (await openPublicResource(file.url, signal));
  try {
    if (Number(response.headers['content-length']) > maxBytes)
      throw new RemoteMediaError(
        'This file is larger than your upload limit. Try a smaller version.',
      );
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of response) {
      signal.throwIfAborted();
      const bytes = Buffer.from(chunk).subarray(0, 8192 - size);
      chunks.push(bytes);
      size += bytes.length;
      if (size >= 8192) break;
    }
    const headerMime = response.headers['content-type']
      ?.split(';')[0]
      .trim()
      .toLowerCase();
    const body = Buffer.concat(chunks);
    if (
      headerMime === HLS_VIDEO_MIME ||
      body.toString('utf8', 0, 16).startsWith('#EXTM3U')
    )
      return { kind: 'video' as const, mimeType: HLS_VIDEO_MIME };
    const detected = await fileTypeFromBuffer(body);
    if (detected?.mime.startsWith('image/'))
      return { kind: 'image' as const, mimeType: detected.mime };
    if (detected?.mime.startsWith('video/'))
      return { kind: 'video' as const, mimeType: detected.mime };
    throw new RemoteMediaError(
      'We could not find an image or video at this link.',
    );
  } finally {
    response.destroy();
  }
}

/** Check a link without saving media or downloading its full contents. */
export async function checkMediaLink(
  url: string,
  signal: AbortSignal,
  appOrigin: string,
  providers: OEmbedProvider[],
  maxBytes = Infinity,
) {
  const result = await resolveMediaLink(url, signal, appOrigin, providers);
  const kind =
    result.kind === 'file'
      ? (await inspectMediaFile(result, signal, maxBytes)).kind
      : 'video';
  const provider = mediaProviderInput.safeParse(result.discoveredProvider);
  return { kind, provider: provider.success ? provider.data : undefined };
}
