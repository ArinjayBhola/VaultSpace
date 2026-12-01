import { backendRoute } from '@/runtime/backend-route';
import { safeInline } from '@/lib/file-types';
import { cookies } from 'next/headers';
import { z } from 'zod';
import { eq, sql } from 'drizzle-orm';
import { db } from '@/db';
import { shareLinks } from '@/db/schema';
import { respond, originGuard, readJSON } from '@/lib/api';
import { ApiError } from '@/lib/auth';
import {
  resolveShare,
  throttleShare,
  grant,
  validGrant,
  checkSharePassword,
} from '@/lib/sharing';
import { getObject } from '@/lib/storage';
import { LINKED_VIDEO_MIME } from '@/lib/linked-media';
import { linkedVideoPage, downloadLinkedVideo } from '@/lib/linked-video-page';
import { externalLinkResponse } from '@/lib/external-link-response';
import {
  contentETag,
  matchesETag,
  privateContentHeaders,
} from '@/lib/private-cache';
type Context = { params: Promise<{ token: string }> };
async function cloudPOST(request: Request, context: Context) {
  return respond(async () => {
    originGuard(request);
    const { token } = await context.params;
    const row = await resolveShare(token);
    await throttleShare(row.share.id);
    const { password } = z
      .object({ password: z.string().max(128).default('') })
      .parse(await readJSON(request));
    if (
      row.share.passwordHash &&
      !checkSharePassword(password, row.share.passwordHash)
    )
      throw new ApiError(
        403,
        'WRONG_PASSWORD',
        'The share password is incorrect.',
      );
    (await cookies()).set(`share_${row.share.id}`, grant(row.share.id), {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'strict',
      path: `/api/public/${token}`,
      maxAge: 300,
    });
    await db()
      .update(shareLinks)
      .set({
        accessCount: sql`${shareLinks.accessCount}+1`,
        lastAccessedAt: new Date(),
      })
      .where(eq(shareLinks.id, row.share.id));
    return {
      name: row.file.displayName,
      mimeType: row.file.mimeType,
      size: row.file.sizeBytes,
      contentUrl: `/api/public/${token}`,
      external: Boolean(row.file.externalMedia),
    };
  });
}
async function cloudGET(request: Request, context: Context) {
  try {
    const row = await resolveShare((await context.params).token);
    const value = (await cookies()).get(`share_${row.share.id}`)?.value;
    if (!validGrant(value, row.share.id))
      throw new ApiError(
        401,
        'GRANT_REQUIRED',
        'Open the share and authorize access again.',
      );
    let range = request.headers.get('range');
    if (range && !/^bytes=\d+-\d*$/.test(range))
      return new Response(null, { status: 416 });
    const etag = contentETag(row.file);
    const cacheHeaders = privateContentHeaders(etag, true);
    const ifRange = request.headers.get('if-range');
    if (range && ifRange && ifRange !== etag) range = null;
    if (!range && matchesETag(request.headers.get('if-none-match'), etag))
      return new Response(null, { status: 304, headers: cacheHeaders });
    if (row.file.externalMedia && row.file.sourceUrl) {
      if (new URL(request.url).searchParams.get('download') === '1')
        return downloadLinkedVideo(row.file.sourceUrl, row.file.displayName);
      return externalLinkResponse(
        row.file.externalMedia,
        row.file.sourceUrl,
        row.file.displayName,
        cacheHeaders,
      );
    }
    if (!row.file.r2ObjectKey) throw new Error('File content is unavailable');
    const object = await getObject(
      row.file.r2ObjectKey,
      row.file.mimeType === LINKED_VIDEO_MIME
        ? undefined
        : (range ?? undefined),
    );
    if (row.file.mimeType === LINKED_VIDEO_MIME) {
      if (
        new URL(request.url).searchParams.get('download') === '1' &&
        row.file.sourceUrl
      )
        return downloadLinkedVideo(row.file.sourceUrl, row.file.displayName);
      if (!object.Body) throw new Error('Linked video is unavailable');
      return linkedVideoPage(
        await object.Body.transformToString(),
        cacheHeaders,
      );
    }
    if (!object.Body) throw new Error('File unavailable');
    const headers = new Headers({
      'Content-Type': row.file.mimeType,
      'Cache-Control': cacheHeaders.get('Cache-Control')!,
      ETag: etag,
      Vary: 'Cookie',
      'Accept-Ranges': 'bytes',
      'Content-Disposition': `${safeInline(row.file.mimeType) ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(row.file.displayName)}`,
    });
    if (object.ContentRange) headers.set('Content-Range', object.ContentRange);
    if (object.ContentLength !== undefined)
      headers.set('Content-Length', String(object.ContentLength));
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

export async function POST(request: Request, context: Context) {
  return backendRoute(request, () => cloudPOST(request, context));
}

export async function GET(request: Request, context: Context) {
  return backendRoute(request, () => cloudGET(request, context));
}
