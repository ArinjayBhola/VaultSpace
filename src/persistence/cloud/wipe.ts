import { eq, sql } from 'drizzle-orm';
import { db } from '@/db';
import {
  files,
  uploads,
  user,
  settings,
  mediaProviders,
  folders,
  collections,
  activityEvents,
  verification,
  rateLimit,
} from '@/db/schema';
import * as storage from '@/lib/storage';
import { resetCloudData } from '@/features/vault/reset-coordinator';
import {
  ListObjectsV2Command,
  ListMultipartUploadsCommand,
} from '@aws-sdk/client-s3';
const uuid = '[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}';
const managedKey = new RegExp(
  `^(?:staging/${uuid}|originals/${uuid}|derived/${uuid}/thumbnail\\.webp)$`,
  'i',
);
async function managedObjects() {
  const keys: string[] = [];
  for (const prefix of ['staging/', 'originals/', 'derived/']) {
    let continuation: string | undefined;
    do {
      const result = await storage
        .r2()
        .send(
          new ListObjectsV2Command({
            Bucket: process.env.R2_BUCKET_NAME,
            Prefix: prefix,
            ContinuationToken: continuation,
          }),
        );
      for (const object of result.Contents ?? [])
        if (object.Key && managedKey.test(object.Key)) keys.push(object.Key);
      continuation = result.IsTruncated
        ? result.NextContinuationToken
        : undefined;
      if (result.IsTruncated && !continuation)
        throw new Error('Storage listing is incomplete. Retry reset.');
    } while (continuation);
  }
  return keys;
}
async function abortManagedMultipart() {
  let keyMarker: string | undefined, uploadIdMarker: string | undefined;
  do {
    const result = await storage
      .r2()
      .send(
        new ListMultipartUploadsCommand({
          Bucket: process.env.R2_BUCKET_NAME,
          Prefix: 'staging/',
          KeyMarker: keyMarker,
          UploadIdMarker: uploadIdMarker,
        }),
      );
    for (const upload of result.Uploads ?? [])
      if (upload.Key && upload.UploadId && managedKey.test(upload.Key)) {
        try {
          await storage.abortMultipart(upload.Key, upload.UploadId);
        } catch (error) {
          if (!(error instanceof Error) || error.name !== 'NoSuchUpload')
            throw error;
        }
      }
    if (!result.IsTruncated) break;
    keyMarker = result.NextKeyMarker;
    uploadIdMarker = result.NextUploadIdMarker;
    if (!keyMarker)
      throw new Error('Multipart listing is incomplete. Retry reset.');
  } while (keyMarker);
}
/** Called only after authenticated, password-verified, confirmed reset. */
export async function wipeCloudVault(ownerId: string) {
  const fileRows = await db()
    .select()
    .from(files)
    .where(eq(files.ownerId, ownerId));
  const uploadRows = await db()
    .select()
    .from(uploads)
    .where(eq(uploads.ownerId, ownerId));
  const keys = new Set<string>();
  for (const file of fileRows) {
    if (file.r2ObjectKey) keys.add(file.r2ObjectKey);
    if (file.thumbnailKey) keys.add(file.thumbnailKey);
    if (!file.externalMedia) keys.add(`derived/${file.id}/thumbnail.webp`);
  }
  for (const upload of uploadRows) {
    keys.add(upload.objectKey);
    keys.add(`originals/${upload.fileId}`);
    if (upload.uploadSessionId)
      try {
        await storage.abortMultipart(upload.objectKey, upload.uploadSessionId);
      } catch (error) {
        if (!(error instanceof Error) || error.name !== 'NoSuchUpload')
          throw error;
      }
  }
  await resetCloudData(keys, {
    listObjects: managedObjects,
    abortMultipart: abortManagedMultipart,
    removeObject: async (key) => {
      await storage.deleteObject(key);
    },
    objectExists: async (key) => {
      try {
        await storage.headObject(key);
        return true;
      } catch (error) {
        if (
          error instanceof Error &&
          ['NotFound', 'NoSuchKey'].includes(error.name)
        )
          return false;
        throw error;
      }
    },
    eraseAccount: () => eraseAccount(ownerId),
  });
}
async function eraseAccount(ownerId: string) {
  await db().transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(862198713)`);
    const [owner] = await tx.select().from(user).where(eq(user.id, ownerId));
    if (!owner) return; // An authenticated reset receipt can resume after commit.
    await tx.delete(activityEvents).where(eq(activityEvents.ownerId, ownerId));
    await tx.delete(files).where(eq(files.ownerId, ownerId));
    await tx.delete(collections).where(eq(collections.ownerId, ownerId));
    await tx.delete(folders).where(eq(folders.ownerId, ownerId));
    await tx.delete(settings).where(eq(settings.ownerId, ownerId));
    await tx.delete(mediaProviders).where(eq(mediaProviders.ownerId, ownerId));
    await tx
      .delete(verification)
      .where(eq(verification.identifier, owner.email));
    // VaultSpace enforces a single owner; these are vault-wide auth budgets.
    await tx.delete(rateLimit);
    await tx.delete(user).where(eq(user.id, ownerId));
  });
}
