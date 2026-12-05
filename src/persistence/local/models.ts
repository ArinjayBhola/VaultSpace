import type { VaultFile, VaultFolder } from '@/types';
export type LocalFile = VaultFile & {
  ownerId: string;
  extension: string;
  r2ObjectKey: string;
  thumbnailKey: string | null;
  thumbnailBytes: number;
  checksum: string | null;
  uploadStatus: string;
  processingVersion: number;
  deletionRootId: string | null;
};
export type LocalFolder = VaultFolder & {
  coverFileId?: string | null;
  passwordHash: string | null;
  deletionRootId: string | null;
};
export type LocalOwner = {
  id: string;
  name: string;
  email: string;
  createdAt: string;
};
export type LocalUpload = {
  id: string;
  fileId: string;
  objectKey: string;
  expectedSize: number;
  expectedMimeType: string;
  expiresAt: number;
  status: string;
  parts: Record<string, number>;
};
export type Preferences = {
  id: string;
  maxUploadBytes: number | null;
  storageQuotaBytes: number | null;
  warningBytes: number | null;
  trashRetentionDays: number | null;
};
