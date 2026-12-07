// A stored descriptor uses the same file, folder, privacy and sharing model.
// Its bytes describe a provider player; they are not a downloaded video.
export const LINKED_VIDEO_MIME = 'video/x-vaultspace-embed';
export const HLS_VIDEO_MIME = 'application/vnd.apple.mpegurl';
export const BOOKMARK_MIME = 'application/x-vaultspace-link';
export type ExternalMedia = {
  kind: 'image' | 'video' | 'embed' | 'bookmark';
  url: string;
  mimeType?: string;
  provider?: string;
  posterUrl?: string;
};
export function externalLinkUrl(value: string) {
  const url = new URL(value);
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password
  )
    throw new Error(
      'Use an HTTP or HTTPS link without a username or password.',
    );
  return url;
}
export type LinkedVideo = {
  version: 1;
  embedUrl: string;
  sourceUrl: string;
  title: string;
  provider: string;
};
