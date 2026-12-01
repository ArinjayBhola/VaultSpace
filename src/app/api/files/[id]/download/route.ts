import { backendRoute } from '@/runtime/backend-route';
import { NextResponse } from 'next/server';
import { owner } from '@/lib/auth';
import { ownedFile } from '@/features/files/service';
import { signGet } from '@/lib/storage';
import { id } from '@/lib/validation';
import { respond } from '@/lib/api';
import { LINKED_VIDEO_MIME } from '@/lib/linked-media';
import { downloadLinkedVideo } from '@/lib/linked-video-page';
async function cloudGET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const user = await owner();
    const file = await ownedFile(user.id, id.parse((await context.params).id));
    if (
      (file.externalMedia || file.mimeType === LINKED_VIDEO_MIME) &&
      file.sourceUrl
    )
      return downloadLinkedVideo(file.sourceUrl, file.displayName);
    if (!file.r2ObjectKey) throw new Error('File content is unavailable');
    // Keep large downloads off the application server. The signed URL remains
    // valid for at least 90 seconds, beyond the redirect's 60-second cache TTL.
    return NextResponse.redirect(
      await signGet(file.r2ObjectKey, file.displayName, file.folderProtected),
      {
        status: 302,
        headers: {
          'Cache-Control': file.folderProtected
            ? 'private, no-cache, must-revalidate'
            : 'private, max-age=60, must-revalidate',
          Vary: 'Cookie',
          'Referrer-Policy': 'no-referrer',
        },
      },
    );
  } catch (error) {
    return respond(async () => {
      throw error;
    });
  }
}

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  return backendRoute(_request, () => cloudGET(_request, context));
}
