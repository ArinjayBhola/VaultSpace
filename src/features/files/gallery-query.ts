import 'server-only';
import { and, eq, inArray, or, sql } from 'drizzle-orm';
import { files } from '@/db/schema';
import { fileDiscoverySQL } from './discovery-query';
import {
  galleryImageExtensions,
  galleryVideoFallbackExtensions,
  rasterTypes,
} from '@/lib/file-types';

// Keep gallery counts, page contents and format facets on the same media scope.
export function galleryMediaSQL() {
  return or(
    and(
      inArray(files.extension, galleryImageExtensions),
      inArray(files.mimeType, rasterTypes),
    ),
    sql`${files.mimeType} like 'video/%'`,
    and(
      eq(files.mimeType, 'application/octet-stream'),
      inArray(files.extension, galleryVideoFallbackExtensions),
    ),
  )!;
}

// Privacy depends on the folder tree, never on whether this session unlocked it.
export function galleryVisibilitySQL(
  ownerId: string,
  folderId?: string,
  includeSubfolders = false,
) {
  if (!folderId || !includeSubfolders) return fileDiscoverySQL(folderId);
  // A private child remains private even when unlocked. Open it directly to
  // browse its media; ordinary children inherit the selected folder's scope.
  return sql`${files.folderId} in (
    with recursive tree as (
      select id from folders where id=${folderId}::uuid and owner_id=${ownerId} and deleted_at is null
      union all
      select f.id from folders f join tree t on f.parent_id=t.id
      where f.owner_id=${ownerId} and f.deleted_at is null and f.password_hash is null
    ) select id from tree
  )`;
}
