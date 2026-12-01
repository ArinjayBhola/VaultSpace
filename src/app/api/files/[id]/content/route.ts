import { backendRoute } from '@/runtime/backend-route';
import { safeInline } from '@/lib/file-types';
import {
  contentETag,
  matchesETag,
  privateContentHeaders,
} from '@/lib/private-cache';
import { owner } from '@/lib/auth';
import { ownedFile } from '@/features/files/service';
import { id } from '@/lib/validation';
import { getObject } from '@/lib/storage';
import { respond } from '@/lib/api';
import { db } from '@/db';
import { files } from '@/db/schema';
import { eq, and, sql } from 'drizzle-orm';
import { LINKED_VIDEO_MIME } from '@/lib/linked-media';
import { linkedVideoPage } from '@/lib/linked-video-page';
import { externalLinkResponse } from '@/lib/external-link-response';
export const dynamic = 'force-dynamic';
async function cloudGET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const user = await owner();
    const file = await ownedFile(user.id, id.parse((await context.params).id));
    const url = new URL(request.url);
    const thumbnail = url.searchParams.get('thumbnail') === '1';
    // The owner gallery requests video bytes explicitly. Opaque/unrecognized
    // formats remain attachments, even if their filename has a video extension.
    const inlineVideo =
      url.searchParams.get('media') === '1' &&
      file.mimeType.startsWith('video/');
    let range = request.headers.get('range');
    if (range && !/^bytes=\d+-\d*$/.test(range))
      return new Response(null, { status: 416 });
    const etag = contentETag(file, thumbnail);
    const cacheHeaders = privateContentHeaders(etag, file.folderProtected);
    const ifRange = request.headers.get('if-range');
    if (range && ifRange && ifRange !== etag) range = null;
    // Authentication and current file authorization happen before revalidation.
    if (!range && matchesETag(request.headers.get('if-none-match'), etag)) {
      return new Response(null, { status: 304, headers: cacheHeaders });
    }
    if (file.externalMedia && file.sourceUrl) {
      if (!thumbnail)
        await db()
          .update(files)
          .set({ lastAccessedAt: new Date() })
          .where(eq(files.id, file.id));
      return externalLinkResponse(
        file.externalMedia,
        file.sourceUrl,
        file.displayName,
        cacheHeaders,
        thumbnail,
      );
    }
    if (!file.r2ObjectKey) throw new Error('File content is unavailable');
    const object = await getObject(
      thumbnail && file.thumbnailKey ? file.thumbnailKey : file.r2ObjectKey,
      file.mimeType === LINKED_VIDEO_MIME && !thumbnail
        ? undefined
        : (range ?? undefined),
    );
    if (
      !thumbnail &&
      (!file.lastAccessedAt ||
        file.lastAccessedAt.getTime() < Date.now() - 300000)
    )
      await db()
        .update(files)
        .set({ lastAccessedAt: new Date() })
        .where(
          and(
            eq(files.id, file.id),
            sql`(${files.lastAccessedAt} is null or ${files.lastAccessedAt}<now()-interval '5 minutes')`,
          ),
        );
    if (!thumbnail && file.mimeType === LINKED_VIDEO_MIME) {
      if (!object.Body) throw new Error('Linked video is unavailable');
      return linkedVideoPage(
        await object.Body.transformToString(),
        cacheHeaders,
      );
    }
    const headers = new Headers({
      'Content-Type':
        thumbnail && file.thumbnailKey ? 'image/webp' : file.mimeType,
      'Cache-Control': cacheHeaders.get('Cache-Control') ?? 'private, no-store',
      Vary: 'Cookie',
      'Accept-Ranges': 'bytes',
      'Content-Disposition': `${url.searchParams.get('download') === '1' || (!thumbnail && !safeInline(file.mimeType) && !inlineVideo) ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(file.displayName)}`,
    });
    headers.set('ETag', etag);
    if (object.ContentLength !== undefined)
      headers.set('Content-Length', String(object.ContentLength));
    if (object.ContentRange) headers.set('Content-Range', object.ContentRange);
    if (!object.Body) throw new Error('Object body missing');
    return new Response(object.Body.transformToWebStream(), {
      status: object.ContentRange ? 206 : 200,
      headers,
    });
  } catch (e) {
    return respond(async () => {
      throw e;
    });
  }
}

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  return backendRoute(request, () => cloudGET(request, context));
}
