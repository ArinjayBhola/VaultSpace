import { backendRoute } from '@/runtime/backend-route';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { db } from '@/db';
import { activityEvents, files } from '@/db/schema';
import { vaultWriteLock } from '@/db/lock';
import { checkFolder } from '@/features/files/service';
import { listMediaProviders } from '@/features/media-providers/service';
import { owner } from '@/lib/auth';
import { originGuard, readJSON, respond } from '@/lib/api';
import { extensionOf } from '@/lib/file-types';
import { id, name } from '@/lib/validation';
import { externalLinkUrl } from '@/lib/linked-media';
import { providerDefinitions } from '@/lib/media-provider';
import { prepareExternalLink } from '@/lib/resolve-external-link';

export const runtime = 'nodejs';
export const maxDuration = 60;
const inputSchema = z.object({
  url: z
    .string()
    .trim()
    .min(1)
    .max(8192)
    .refine((value) => {
      try {
        externalLinkUrl(value);
        return true;
      } catch {
        return false;
      }
    }, 'Enter a valid HTTP or HTTPS link without a username or password.'),
  name: name.optional(),
  folderId: id.nullable().default(null),
  bookmarkOnly: z.boolean().default(false),
  allowUnverifiedDirectMedia: z.boolean().default(false),
});

async function cloudPOST(request: Request) {
  return respond(async () => {
    originGuard(request);
    const user = await owner();
    const input = inputSchema.parse(await readJSON(request));
    await checkFolder(user.id, input.folderId);
    const url = externalLinkUrl(input.url);
    const prepared = await prepareExternalLink(
      url,
      input.bookmarkOnly,
      AbortSignal.any([request.signal, AbortSignal.timeout(45000)]),
      new URL(request.url).origin,
      input.bookmarkOnly
        ? []
        : providerDefinitions(await listMediaProviders(user.id, true)),
      input.allowUnverifiedDirectMedia,
    );
    if ('warning' in prepared)
      return { requiresConfirmation: true, ...prepared };
    const linked = prepared.linked;
    const fileId = randomUUID();
    await db().transaction(async (tx) => {
      await tx.execute(vaultWriteLock);
      await checkFolder(user.id, input.folderId);
      await tx.insert(files).values({
        id: fileId,
        ownerId: user.id,
        folderId: input.folderId,
        displayName:
          input.name ??
          linked.title
            .replace(/[\x00-\x1f/\\]/g, '_')
            .trim()
            .slice(0, 240),
        originalFilename: linked.filename,
        sourceUrl: url.href,
        externalMedia: linked.externalMedia,
        mimeType: linked.mimeType,
        extension: extensionOf(linked.filename),
        sizeBytes: 0,
        r2ObjectKey: null,
        uploadStatus: 'complete',
        processingStatus: 'ready',
      });
      await tx.insert(activityEvents).values({
        ownerId: user.id,
        fileId,
        eventType: 'link_saved',
        metadata: { kind: linked.externalMedia.kind },
      });
    });
    return { success: true, fileId, kind: linked.externalMedia.kind };
  });
}

export async function POST(request: Request) {
  return backendRoute(request, () => cloudPOST(request));
}
