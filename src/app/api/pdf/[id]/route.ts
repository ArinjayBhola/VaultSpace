import { backendRoute } from '@/runtime/backend-route';
import { pdfInput as schema } from '@/persistence/contracts/pdf-input';
import { and, eq, asc } from 'drizzle-orm';
import { db } from '@/db';
import {
  pdfAnnotations,
  pdfBookmarks,
  pdfReadingProgress,
  activityEvents,
} from '@/db/schema';
import { owner, ApiError } from '@/lib/auth';
import { originGuard, respond, readJSON } from '@/lib/api';
import { id } from '@/lib/validation';
import { ownedFile } from '@/features/files/service';
type Context = { params: Promise<{ id: string }> };
async function cloudGET(request: Request, context: Context) {
  return respond(async () => {
    const user = await owner();
    const file = await ownedFile(user.id, id.parse((await context.params).id));
    if (file.mimeType !== 'application/pdf')
      throw new ApiError(400, 'NOT_PDF', 'This file is not a PDF.');
    const [annotations, bookmarks, progress] = await Promise.all([
      db()
        .select()
        .from(pdfAnnotations)
        .where(eq(pdfAnnotations.fileId, file.id))
        .orderBy(asc(pdfAnnotations.pageNumber))
        .limit(5000),
      db()
        .select()
        .from(pdfBookmarks)
        .where(eq(pdfBookmarks.fileId, file.id))
        .orderBy(asc(pdfBookmarks.pageNumber))
        .limit(2000),
      db()
        .select()
        .from(pdfReadingProgress)
        .where(eq(pdfReadingProgress.fileId, file.id)),
    ]);
    return {
      file: {
        id: file.id,
        name: file.displayName,
        folderId: file.folderId,
        folderProtected: file.folderProtected,
        pageCount: file.pageCount,
        processingStatus: file.processingStatus,
      },
      annotations,
      bookmarks,
      progress: progress[0] ?? null,
    };
  });
}
async function cloudPOST(request: Request, context: Context) {
  return respond(async () => {
    originGuard(request);
    const user = await owner();
    const file = await ownedFile(user.id, id.parse((await context.params).id));
    if (file.mimeType !== 'application/pdf')
      throw new ApiError(400, 'NOT_PDF', 'This file is not a PDF.');
    const input = schema.parse(await readJSON(request));
    if (
      'pageNumber' in input &&
      file.pageCount &&
      input.pageNumber > file.pageCount
    )
      throw new ApiError(400, 'INVALID_PAGE', 'Page is outside this document.');
    if (input.action === 'annotate') {
      const { action, ...values } = input;
      void action;
      await db().transaction(async (tx) => {
        await tx.insert(pdfAnnotations).values({ fileId: file.id, ...values });
        await tx.insert(activityEvents).values({
          ownerId: user.id,
          fileId: file.id,
          eventType: 'pdf_annotation_created',
        });
      });
    }
    if (input.action === 'annotation-update')
      await db()
        .update(pdfAnnotations)
        .set({ note: input.note, color: input.color, updatedAt: new Date() })
        .where(
          and(
            eq(pdfAnnotations.id, input.id),
            eq(pdfAnnotations.fileId, file.id),
          ),
        );
    if (input.action === 'annotation-delete')
      await db()
        .delete(pdfAnnotations)
        .where(
          and(
            eq(pdfAnnotations.id, input.id),
            eq(pdfAnnotations.fileId, file.id),
          ),
        );
    if (input.action === 'bookmark')
      await db().insert(pdfBookmarks).values({
        fileId: file.id,
        pageNumber: input.pageNumber,
        label: input.label,
      });
    if (input.action === 'bookmark-update')
      await db()
        .update(pdfBookmarks)
        .set({ label: input.label })
        .where(
          and(eq(pdfBookmarks.id, input.id), eq(pdfBookmarks.fileId, file.id)),
        );
    if (input.action === 'bookmark-delete')
      await db()
        .delete(pdfBookmarks)
        .where(
          and(eq(pdfBookmarks.id, input.id), eq(pdfBookmarks.fileId, file.id)),
        );
    if (input.action === 'progress')
      await db()
        .insert(pdfReadingProgress)
        .values({
          fileId: file.id,
          pageNumber: input.pageNumber,
          zoomLevel: input.zoomLevel,
        })
        .onConflictDoUpdate({
          target: pdfReadingProgress.fileId,
          set: {
            pageNumber: input.pageNumber,
            zoomLevel: input.zoomLevel,
            updatedAt: new Date(),
          },
        });
    return { success: true };
  });
}

export async function GET(request: Request, context: Context) {
  return backendRoute(request, () => cloudGET(request, context));
}

export async function POST(request: Request, context: Context) {
  return backendRoute(request, () => cloudPOST(request, context));
}
