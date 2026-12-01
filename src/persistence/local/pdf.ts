import { randomUUID } from 'node:crypto';
import { localRepository as repo } from './repository';
import { pdfInput } from '../contracts/pdf-input';
import { boundedJSON } from './http';
import { LocalError, activity } from './files';
import type { LocalFile } from './models';
type PdfEntity = {
  id: string;
  fileId: string;
  pageNumber: number;
  [key: string]: unknown;
};
export async function localPdf(request: Request, file: LocalFile) {
  if (file.mimeType !== 'application/pdf')
    throw new LocalError(400, 'NOT_PDF', 'This file is not a PDF.');
  if (request.method === 'GET')
    return {
      file: {
        id: file.id,
        name: file.displayName,
        folderId: file.folderId,
        folderProtected: file.folderProtected,
        pageCount: file.pageCount,
        processingStatus: file.processingStatus,
      },
      annotations: repo
        .list<PdfEntity>('annotation')
        .filter((a) => a.fileId === file.id)
        .sort((a, b) => a.pageNumber - b.pageNumber),
      bookmarks: repo
        .list<PdfEntity>('bookmark')
        .filter((a) => a.fileId === file.id)
        .sort((a, b) => a.pageNumber - b.pageNumber),
      progress: repo.get('progress', file.id) ?? null,
    };
  const input = pdfInput.parse(await boundedJSON(request));
  if (
    'pageNumber' in input &&
    file.pageCount &&
    input.pageNumber > file.pageCount
  )
    throw new LocalError(400, 'INVALID_PAGE', 'Page is outside this document.');
  const now = new Date().toISOString();
  repo.transaction(() => {
    if (input.action === 'annotate') {
      const { action, ...values } = input;
      void action;
      repo.put('annotation', {
        id: randomUUID(),
        fileId: file.id,
        ...values,
        createdAt: now,
        updatedAt: now,
      });
      activity('pdf_annotation_created', file.id);
    }
    if (input.action === 'bookmark')
      repo.put('bookmark', {
        id: randomUUID(),
        fileId: file.id,
        pageNumber: input.pageNumber,
        label: input.label,
        createdAt: now,
      });
    if (input.action === 'progress')
      repo.put('progress', {
        id: file.id,
        fileId: file.id,
        pageNumber: input.pageNumber,
        zoomLevel: input.zoomLevel,
        updatedAt: now,
      });
    if ('id' in input) {
      const kind = input.action.startsWith('annotation')
          ? 'annotation'
          : 'bookmark',
        existing = repo.get<PdfEntity>(kind, input.id);
      if (!existing || existing.fileId !== file.id)
        throw new LocalError(
          404,
          'NOT_FOUND',
          'Annotation or bookmark not found.',
        );
      if (input.action.endsWith('delete')) repo.remove(kind, input.id);
      else
        repo.put(kind, {
          ...existing,
          ...('note' in input
            ? { note: input.note, color: input.color }
            : 'label' in input
              ? { label: input.label }
              : {}),
          updatedAt: now,
        });
    }
  });
  return { success: true };
}
