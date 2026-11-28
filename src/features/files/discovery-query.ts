import 'server-only';
import { sql } from 'drizzle-orm';

// Unlocking permits direct access, but never opts private files into discovery.
export function fileDiscoverySQL(folderId?: string | null, table = 'files') {
  const folder = sql`${sql.identifier(table)}.${sql.identifier('folder_id')}`;
  return folderId
    ? sql`${folder} = ${folderId}::uuid`
    : sql`not vault_folder_protected(${folder})`;
}

// Show the private folder entry itself, while hiding its descendants outside it.
export function folderDiscoverySQL(parentId?: string | null) {
  return parentId
    ? sql`folders.parent_id = ${parentId}::uuid`
    : sql`not vault_folder_protected(folders.parent_id)`;
}

export function activityDiscoverySQL(ownerId: string) {
  return sql`(activity_events.file_id is null or exists(select 1 from files where files.id=activity_events.file_id and files.owner_id=${ownerId} and ${fileDiscoverySQL()}))`;
}
