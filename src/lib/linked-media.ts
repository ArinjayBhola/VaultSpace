// A stored descriptor uses the same file, folder, privacy and sharing model.
// Its bytes describe a provider player; they are not a downloaded video.
export const LINKED_VIDEO_MIME = 'video/x-vaultspace-embed';
export type LinkedVideo = {
  version: 1;
  embedUrl: string;
  sourceUrl: string;
  title: string;
  provider: string;
};
