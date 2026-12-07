import { resolveMediaLink } from './media-link-resolver';
import { inspectMediaFile } from './media-link-check';
import {
  rasterTypes,
  extensionForMime,
  extensionOf,
  uploadMime,
} from './file-types';
import {
  BOOKMARK_MIME,
  HLS_VIDEO_MIME,
  LINKED_VIDEO_MIME,
  type ExternalMedia,
} from './linked-media';
import {
  validatePublicMediaUrl,
  RemoteMediaError,
  RemoteMediaHttpError,
} from './remote-media';
import type { OEmbedProvider } from './media-provider';

function previewFailure(error: unknown, signal: AbortSignal) {
  if (signal.aborted) return 'The preview check timed out or was cancelled.';
  if (error instanceof RemoteMediaError) return error.message;
  const failure = error as {
    code?: string;
    name?: string;
    cause?: { code?: string };
  } | null;
  const code = failure?.code ?? failure?.cause?.code;
  if (
    failure?.name === 'TimeoutError' ||
    ['ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT'].includes(code ?? '')
  )
    return 'The source website took too long to respond to the preview check.';
  if (['ENOTFOUND', 'EAI_AGAIN'].includes(code ?? ''))
    return 'Your laptop could not look up the source website. Check its internet connection and try again.';
  if (
    [
      'ECONNRESET',
      'ECONNREFUSED',
      'EHOSTUNREACH',
      'ENETUNREACH',
      'EPIPE',
    ].includes(code ?? '')
  )
    return 'The connection to the source website failed or was closed before the preview check finished.';
  if (
    [
      'CERT_HAS_EXPIRED',
      'CERT_NOT_YET_VALID',
      'DEPTH_ZERO_SELF_SIGNED_CERT',
      'SELF_SIGNED_CERT_IN_CHAIN',
      'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
      'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
      'ERR_TLS_CERT_ALTNAME_INVALID',
    ].includes(code ?? '')
  )
    return 'Your laptop could not verify the source website’s HTTPS certificate. Check your laptop’s date and time or try again later.';
  return 'The preview check could not be completed.';
}

export function bookmarkLink(url: URL) {
  return {
    externalMedia: { kind: 'bookmark', url: url.href } as ExternalMedia,
    mimeType: BOOKMARK_MIME,
    filename: 'Saved link.url',
    title: url.hostname,
  };
}

// A filename is a hint, not proof of media. Only use it with explicit consent.
export async function unverifiedDirectLink(
  url: URL,
  signal: AbortSignal,
  appOrigin: string,
) {
  const mimeType = uploadMime(url.pathname, '');
  const kind = rasterTypes.includes(mimeType)
    ? 'image'
    : ['video/mp4', 'video/webm', HLS_VIDEO_MIME].includes(mimeType)
      ? 'video'
      : null;
  if (!kind) return null;
  const validated = await validatePublicMediaUrl(url.href, signal);
  if (validated.origin === appOrigin) return null;
  let filename = validated.pathname.split('/').at(-1) || `Linked ${kind}`;
  try {
    filename = decodeURIComponent(filename);
  } catch {
    // Preserve malformed percent escapes as literal filename text.
  }
  filename = filename.replace(/[\x00-\x1f/\\]/g, '_').slice(0, 200);
  return {
    externalMedia: { kind, url: validated.href, mimeType } as ExternalMedia,
    mimeType,
    filename,
    title: filename,
  };
}
export async function prepareExternalLink(
  url: URL,
  bookmarkOnly: boolean,
  signal: AbortSignal,
  appOrigin: string,
  providers: OEmbedProvider[],
  allowUnverifiedDirectMedia = false,
): Promise<
  | { linked: ReturnType<typeof bookmarkLink> }
  | { warning: string; directMediaKind?: 'image' | 'video' }
> {
  if (bookmarkOnly) return { linked: bookmarkLink(url) };
  if (allowUnverifiedDirectMedia) {
    const linked = await unverifiedDirectLink(url, signal, appOrigin);
    if (!linked)
      throw new RemoteMediaError(
        'Use a direct image, MP4/WebM video, or HLS playlist URL.',
      );
    return { linked };
  }
  try {
    return {
      linked: await resolveExternalLink(url, signal, appOrigin, providers),
    };
  } catch (error) {
    if (error instanceof RemoteMediaHttpError && error.status === 403) {
      try {
        const direct = await unverifiedDirectLink(url, signal, appOrigin);
        if (direct) {
          const kind = direct.externalMedia.kind as 'image' | 'video';
          return {
            directMediaKind: kind,
            warning: `The source website refused our server's preview check (HTTP 403). This looks like a direct ${kind} link. You can save it as ${kind === 'image' ? 'an image' : 'a video'} and let your browser load it from the original website. Display is not verified and may still be blocked by the source. Nothing is copied to cloud storage.`,
          };
        }
      } catch {
        // An invalid/private target must never gain an unverified media option.
      }
    }
    const reason = previewFailure(error, signal);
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
