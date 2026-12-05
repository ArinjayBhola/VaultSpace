import type { ExternalMedia } from '@/lib/linked-media';
export type VaultFile = {
  externalMedia?: ExternalMedia | null;
  activeShareCount?: number;
  folderProtected?: boolean;
  lastAccessedAt: string | null;
  id: string;
  folderId: string | null;
  displayName: string;
  originalFilename: string;
  sourceUrl?: string | null;
  mimeType: string;
  sizeBytes: number;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  starredAt: string | null;
  processingStatus: string;
  description: string;
  pageCount: number | null;
  width: number | null;
  height: number | null;
  hasThumbnail: boolean;
  canCaptureThumbnail?: boolean;
  thumbnailVersion?: number;
  relevance: number;
};
export type VaultFolder = {
  itemCount?: number | null;
  coverFile?: Pick<
    VaultFile,
    'id' | 'thumbnailVersion' | 'processingStatus'
  > | null;
  canSetCover?: boolean;
  hasCustomCover?: boolean;
  protected: boolean;
  locked: boolean;
  purgeRequestedAt: string | null;
  createdAt: string;
  updatedAt: string;
  id: string;
  parentId: string | null;
  name: string;
  description: string;
  deletedAt: string | null;
};
export type Collection = {
  id: string;
  name: string;
  description: string;
  count: number;
};
export type FileResponse = {
  currentFolder?: Pick<
    VaultFolder,
    'id' | 'name' | 'canSetCover' | 'coverFile' | 'hasCustomCover'
  >;
  lockedFolder?: { id: string; name: string };
  fileTypes: { value: string; label: string; count: number }[];
  cleanup: {
    available: boolean;
    failed: boolean;
    retentionDays: number;
  } | null;
  collectionCount: number;
  currentCollection: Collection | null;
  folderCount: number;
  files: VaultFile[];
  folders: VaultFolder[];
  collections: Collection[];
  breadcrumbs: { id: string; name: string }[];
  count: number;
  page: number;
  limit: number;
  updatedAt: string;
};
export type Analytics = {
  timeZone: string;
  warningReached: boolean;
  totalFiles: number;
  images: number;
  pdfs: number;
  activeBytes: number;
  trashedBytes: number;
  derivedBytes: number;
  trashedFiles: number;
  thisMonth: number;
  distribution: { type: string; count: number; bytes: number }[];
  timeline: { day: string; count: number; bytes: number }[];
  largest: { id: string; name: string; size: number; mimeType: string }[];
  activity: { id: string; event: string; createdAt: string }[];
  updatedAt: string;
  storageLabel: string;
};
