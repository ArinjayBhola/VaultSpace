import { fileTypeFromBuffer } from 'file-type';
import { resolveMediaLink } from './media-link-resolver';
import { openPublicResource, RemoteMediaError } from './remote-media';
import { mediaProviderInput, type OEmbedProvider } from './media-provider';

/** Check a link without saving media or downloading its full contents. */
export async function checkMediaLink(
  url: string,
  signal: AbortSignal,
  appOrigin: string,
  providers: OEmbedProvider[],
  maxBytes: number,
) {
  const result = await resolveMediaLink(url, signal, appOrigin, providers);
  let kind: 'image' | 'video' = 'video';
  if (result.kind === 'file') {
    const { response } =
      result.resource ?? (await openPublicResource(result.url, signal));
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
      const detected = await fileTypeFromBuffer(Buffer.concat(chunks));
      if (detected?.mime.startsWith('image/')) kind = 'image';
      else if (!detected?.mime.startsWith('video/'))
        throw new RemoteMediaError(
          'We could not find an image or video at this link. Try a direct media link or upload the file.',
        );
    } finally {
      response.destroy();
    }
  }
  const provider = mediaProviderInput.safeParse(result.discoveredProvider);
  return { kind, provider: provider.success ? provider.data : undefined };
}
