export const DEFAULT_TRASH_RETENTION_DAYS = 30;
export const MAX_TRASH_RETENTION_DAYS = 3650;

export function trashRetentionDays(value?: number | null) {
  return value ?? DEFAULT_TRASH_RETENTION_DAYS;
}

export function trashDeletionDate(
  deletedAt: string | Date | null,
  days: number,
) {
  return deletedAt
    ? new Date(new Date(deletedAt).getTime() + days * 86_400_000).toISOString()
    : null;
}
