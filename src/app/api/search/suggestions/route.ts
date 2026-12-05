import { backendRoute } from '@/runtime/backend-route';
import {
  fileDiscoverySQL,
  folderDiscoverySQL,
} from '@/features/files/discovery-query';
import { folderScope, folderParentAccessSQL } from '@/lib/folder-access';
import { and, eq, isNull, desc, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/db';
import { files, folders } from '@/db/schema';
import { owner } from '@/lib/auth';
import { respond } from '@/lib/api';
async function cloudGET(request: Request) {
  return respond(async () => {
    const user = await owner();
    const q = z
      .string()
      .trim()
      .min(2)
      .max(500)
      .parse(new URL(request.url).searchParams.get('q') ?? '');
    const pattern = '%' + q.replace(/[%_\\]/g, '\\$&') + '%';
    const scope = await folderScope(user.id);
    const [matches, folderMatches] = await Promise.all([
      db()
        .select({
          id: files.id,
          displayName: files.displayName,
          mimeType: files.mimeType,
          sizeBytes: files.sizeBytes,
        })
        .from(files)
        .where(
          and(
            eq(files.ownerId, user.id),
            fileDiscoverySQL(),
            eq(files.uploadStatus, 'complete'),
            isNull(files.deletedAt),
            sql`(${files.displayName} ilike ${pattern} or ${files.originalFilename} ilike ${pattern} or ${files.extension} ilike ${pattern} or ${files.mimeType} ilike ${pattern})`,
          ),
        )
        .orderBy(desc(files.createdAt), desc(files.id))
        .limit(5),
      db()
        .select({
          id: folders.id,
          name: folders.name,
          protected: sql<boolean>`${folders.passwordHash} is not null`,
        })
        .from(folders)
        .where(
          and(
            eq(folders.ownerId, user.id),
            isNull(folders.deletedAt),
            folderDiscoverySQL(),
            folderParentAccessSQL(scope.sessionId),
            sql`${folders.name} ilike ${pattern}`,
          ),
        )
        .orderBy(folders.name, folders.id)
        .limit(5),
    ]);
    return { files: matches, folders: folderMatches };
  });
}

export async function GET(request: Request) {
  return backendRoute(request, () => cloudGET(request));
}
