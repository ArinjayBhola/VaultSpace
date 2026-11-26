import { randomUUID, createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/db';
import {
  activityEvents,
  files,
  processingJobs,
  settings,
  uploads,
} from '@/db/schema';
import { vaultWriteLock } from '@/db/lock';
import { checkFolder } from '@/features/files/service';
import { owner, ApiError } from '@/lib/auth';
import { originGuard, readJSON, respond } from '@/lib/api';
import { extensionOf, needsThumbnail } from '@/lib/file-types';
import { id, name } from '@/lib/validation';
import {
  downloadMedia,
  parseMediaUrl,
  RemoteMediaError,
} from '@/lib/remote-media';
import * as storage from '@/lib/storage';
import sharp from 'sharp';
import { resolveMediaLink } from '@/lib/media-link-resolver';
import { LINKED_VIDEO_MIME } from '@/lib/linked-media';
import { listMediaProviders } from '@/features/media-providers/service';
import { providerDefinitions } from '@/lib/media-provider';

export const runtime = 'nodejs';
export const maxDuration = 300;
const inputSchema = z.object({
  url: z.string().trim().min(1).max(8192),
  name: name.optional(),
  folderId: id.nullable().default(null),
});

export async function POST(request: Request) {
  return respond(async () => {
    originGuard(request);
    const user = await owner();
    const input = inputSchema.parse(await readJSON(request));
    await checkFolder(user.id, input.folderId);
    storage.r2();
    const [preferences] = await db()
      .select()
      .from(settings)
      .where(eq(settings.ownerId, user.id));
    const maxBytes = Math.min(
      Number(process.env.MAX_UPLOAD_BYTES || 1073741824),
      5 * 1024 ** 3,
      preferences?.maxUploadBytes ?? Infinity,
    );
    const signal = AbortSignal.any([
      request.signal,
      AbortSignal.timeout(240000),
    ]);
    let media: {
      path?: string;
      body?: Buffer;
      size: number;
      mime: string;
      filename: string;
      cleanup: () => Promise<void>;
    };
    let pageTitle: string | undefined;
    let posterUrl: string | undefined;
    let sourceUrl: string;
    try {
      sourceUrl = parseMediaUrl(input.url).href;
      const resolved = await resolveMediaLink(
        sourceUrl,
        signal,
        new URL(request.url).origin,
        providerDefinitions(await listMediaProviders(user.id, true)),
      );
      if (resolved.kind === 'embed') {
        const body = Buffer.from(JSON.stringify(resolved.video));
        pageTitle = resolved.video.title;
        posterUrl = resolved.thumbnail;
        media = {
          body,
          size: body.length,
          mime: LINKED_VIDEO_MIME,
          filename: 'Linked video.url',
          cleanup: async () => {},
        };
      } else {
        pageTitle = resolved.title;
        media = await downloadMedia(
          resolved.url,
          maxBytes,
          signal,
          resolved.resource,
        );
      }
    } catch (error) {
      if (error instanceof RemoteMediaError)
        throw new ApiError(400, 'INVALID_MEDIA_LINK', error.message);
      if (signal.aborted)
        throw new ApiError(
          408,
          'IMPORT_TIMEOUT',
          'Import timed out or was cancelled. Try a smaller file or upload it directly.',
        );
      throw new ApiError(
        400,
        'MEDIA_UNAVAILABLE',
        'The media server could not be reached. Check the link and try again.',
      );
    }
    const fileId = randomUUID();
    const uploadId = randomUUID();
    const key = `originals/${fileId}`;
    const stagingKey = `staging/${uploadId}`;
    try {
      const checksum = createHash('sha256');
      if (media.body) checksum.update(media.body);
      else
        // This path is a runtime download in the OS temporary directory.
        for await (const chunk of createReadStream(
          /* turbopackIgnore: true */ media.path!,
        ))
          checksum.update(chunk);
      const title = pageTitle
        ?.replace(/[\x00-\x1f/\\]/g, '_')
        .trim()
        .slice(0, 240);
      const prepare = needsThumbnail(media.mime);
      // Reserve quota before transferring the object; pending files count toward usage.
      await db().transaction(async (tx) => {
        await tx.execute(vaultWriteLock);
        await checkFolder(user.id, input.folderId);
        if (preferences?.storageQuotaBytes) {
          const [usage] = await tx
            .select({
              total: sql<number>`coalesce(sum(${files.sizeBytes}),0)::float8`,
            })
            .from(files)
            .where(
              and(
                eq(files.ownerId, user.id),
                sql`${files.uploadStatus} != 'cancelled'`,
              ),
            );
          if (usage.total + media.size > preferences.storageQuotaBytes)
            throw new ApiError(
              413,
              'QUOTA_EXCEEDED',
              'Your configured storage quota would be exceeded.',
            );
        }
        await tx.insert(files).values({
          id: fileId,
          ownerId: user.id,
          folderId: input.folderId,
          displayName: input.name ?? (title || media.filename),
          originalFilename: media.filename,
          sourceUrl,
          mimeType: media.mime,
          extension: extensionOf(media.filename),
          sizeBytes: media.size,
          r2ObjectKey: key,
          checksum: checksum.digest('hex'),
        });
        await tx.insert(uploads).values({
          id: uploadId,
          ownerId: user.id,
          fileId,
          targetFolderId: input.folderId,
          objectKey: stagingKey,
          expectedSize: media.size,
          expectedMimeType: media.mime,
          expiresAt: new Date(Date.now() + 3600000),
        });
      });
      await storage.putObject(
        stagingKey,
        media.body ?? createReadStream(/* turbopackIgnore: true */ media.path!),
        media.mime,
        media.size,
      );
      const stored = await storage.headObject(stagingKey);
      if (!stored.ETag || stored.ContentLength !== media.size)
        throw new ApiError(
          400,
          'IMPORT_INCOMPLETE',
          'The media transfer was incomplete. Try again.',
        );
      await storage.copyObject(stagingKey, key, stored.ETag, media.mime);
      let thumbnail:
        | {
            thumbnailKey: string;
            thumbnailBytes: number;
            width: number;
            height: number;
          }
        | undefined;
      if (posterUrl) {
        let poster: Awaited<ReturnType<typeof downloadMedia>> | undefined;
        try {
          poster = await downloadMedia(
            posterUrl,
            10 * 1024 * 1024,
            AbortSignal.any([signal, AbortSignal.timeout(10000)]),
          );
          if (poster.mime.startsWith('image/')) {
            const { data, info } = await sharp(await readFile(poster.path), {
              limitInputPixels: 40000000,
            })
              .rotate()
              .resize({
                width: 640,
                height: 480,
                fit: 'inside',
                withoutEnlargement: true,
              })
              .webp({ quality: 80 })
              .toBuffer({ resolveWithObject: true });
            const thumbnailKey = `derived/${fileId}/0/thumbnail.webp`;
            await storage.putObject(thumbnailKey, data, 'image/webp');
            thumbnail = {
              thumbnailKey,
              thumbnailBytes: data.length,
              width: info.width,
              height: info.height,
            };
          }
        } catch {
          /* An unavailable poster must not prevent saving a playable link. */
        } finally {
          await poster?.cleanup();
        }
      }
      await db().transaction(async (tx) => {
        await tx.execute(vaultWriteLock);
        // Recheck access after the download and object transfer.
        await checkFolder(user.id, input.folderId);
        await tx
          .update(files)
          .set({
            uploadStatus: 'complete',
            processingStatus: prepare ? 'pending' : 'ready',
            updatedAt: new Date(),
            ...thumbnail,
          })
          .where(eq(files.id, fileId));
        await tx
          .update(uploads)
          .set({
            status: 'complete',
            completedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(uploads.id, uploadId));
        if (prepare)
          await tx
            .insert(processingJobs)
            .values({ fileId, jobType: 'process' });
        await tx.insert(activityEvents).values({
          ownerId: user.id,
          fileId,
          eventType: 'file_uploaded',
          metadata: { source: 'link' },
        });
      });
      return {
        success: true,
        fileId,
        kind: media.mime === LINKED_VIDEO_MIME ? 'embed' : 'file',
      };
    } catch (error) {
      // Keep a cancelled record if storage cleanup needs to be retried later.
      await db()
        .update(files)
        .set({ uploadStatus: 'cancelled' })
        .where(eq(files.id, fileId));
      await db()
        .update(uploads)
        .set({
          status: 'cancelled',
          expiresAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(uploads.id, uploadId));
      await storage
        .deleteObject(key)
        .catch(() => console.error('media_import_cleanup_pending'));
      await storage
        .deleteObject(stagingKey)
        .catch(() => console.error('media_import_staging_cleanup_pending'));
      await storage
        .deleteObject(`derived/${fileId}/0/thumbnail.webp`)
        .catch(() => console.error('media_import_poster_cleanup_pending'));
      throw error;
    } finally {
      await media.cleanup();
    }
  });
}
