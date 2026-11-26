import { resolveMediaLink } from './media-link-resolver';
import { inspectMediaFile } from './media-link-check';
import { rasterTypes, extensionForMime, extensionOf } from './file-types';
import {
  BOOKMARK_MIME,
  LINKED_VIDEO_MIME,
  type ExternalMedia,
} from './linked-media';
import { validatePublicMediaUrl, RemoteMediaError } from './remote-media';
import type { OEmbedProvider } from './media-provider';

export function bookmarkLink(url: URL) {
  return {
    externalMedia: { kind: 'bookmark', url: url.href } as ExternalMedia,
    mimeType: BOOKMARK_MIME,
    filename: 'Saved link.url',
    title: url.hostname,
  };
}
export async function prepareExternalLink(
  url: URL,
  bookmarkOnly: boolean,
  signal: AbortSignal,
  appOrigin: string,
  providers: OEmbedProvider[],
): Promise<{ linked: ReturnType<typeof bookmarkLink> } | { warning: string }> {
  if (bookmarkOnly) return { linked: bookmarkLink(url) };
  try {
    return {
      linked: await resolveExternalLink(url, signal, appOrigin, providers),
    };
  } catch (error) {
    const reason = signal.aborted
      ? 'The preview check timed out or was cancelled.'
      : error instanceof RemoteMediaError
        ? error.message
        : 'The preview check could not be completed.';
    return {
      warning: `${reason} You can still save the URL as a bookmark and open or copy it later. Save the link anyway?`,
    };
  }
}

export async function resolveExternalLink(
  url: URL,
  signal: AbortSignal,
  appOrigin: string,
  providers: OEmbedProvider[],
) {
  const result = await resolveMediaLink(url.href, signal, appOrigin, providers);
  if (result.kind === 'embed') {
    let posterUrl: string | undefined;
    if (result.thumbnail) {
      try {
        const poster = await validatePublicMediaUrl(
          new URL(result.thumbnail, url).href,
          signal,
        );
        if (poster.origin !== appOrigin) posterUrl = poster.href;
      } catch {
        /* A poster is optional. */
      }
    }
    return {
      externalMedia: {
        kind: 'embed',
        url: result.video.embedUrl,
        provider: result.video.provider,
        posterUrl,
      } as ExternalMedia,
      mimeType: LINKED_VIDEO_MIME,
      filename: 'Linked video.url',
      title: result.video.title,
    };
  }
  const media = await inspectMediaFile(result, signal);
  if (media.kind === 'image' && !rasterTypes.includes(media.mimeType))
    throw new RemoteMediaError(
      'This image format may not display in your browser.',
    );
  let filename = 'Linked media';
  try {
    filename = decodeURIComponent(
      new URL(result.url).pathname.split('/').at(-1) || filename,
    )
      .replace(/[\x00-\x1f/\\]/g, '_')
      .slice(0, 200);
  } catch {
    /* Use the default name. */
  }
  const extension =
    extensionForMime(media.mimeType) || extensionOf(filename) || media.kind;
  if (!filename.toLowerCase().endsWith(`.${extension}`))
    filename += `.${extension}`;
  return {
    externalMedia: {
      kind: media.kind,
      url: result.url,
      mimeType: media.mimeType,
    } as ExternalMedia,
    mimeType: media.mimeType,
    filename,
    title: result.title || filename,
  };
}
