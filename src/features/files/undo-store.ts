import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { z } from 'zod';
export type UndoFields = Partial<{
  displayName: string;
  description: string;
  folderId: string | null;
  deletedAt: string | null;
  deletionRootId: string | null;
  updatedAt: string;
}>;
export type UndoFile = { id: string; fields: UndoFields };
const fields = z.object({
  displayName: z.string().max(240).optional(),
  description: z.string().max(10000).optional(),
  folderId: z.uuid().nullable().optional(),
  deletedAt: z.string().nullable().optional(),
  deletionRootId: z.uuid().nullable().optional(),
  updatedAt: z.string().optional(),
});
const record = z.object({ id: z.uuid(), fields });
const entrySchema = z.object({
  ownerId: z.string(),
  sessionId: z.string(),
  before: z.array(record).max(100),
  after: z.array(record).max(100),
  expiresAt: z.number(),
  label: z.string(),
});
export type UndoEntry = z.infer<typeof entrySchema>;
const aad = Buffer.from('VaultSpace undo v1');
// Encrypted receipts work across cloud function instances. No plaintext
// snapshots or encryption keys are persisted in browser or server storage.
export function rememberUndo(entry: Omit<UndoEntry, 'expiresAt'>, key: Buffer) {
  const expiresAt = Date.now() + 10_000,
    nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(aad);
  const encrypted = Buffer.concat([
    cipher.update(JSON.stringify({ ...entry, expiresAt })),
    cipher.final(),
  ]);
  return {
    token: Buffer.concat([nonce, cipher.getAuthTag(), encrypted]).toString(
      'base64url',
    ),
    expiresAt,
    label: entry.label,
  };
}
export function consumeUndo(
  token: string,
  ownerId: string,
  sessionId: string,
  key: Buffer,
): UndoEntry {
  try {
    const bytes = Buffer.from(token, 'base64url');
    if (bytes.length < 29) throw new Error('Invalid receipt');
    const decipher = createDecipheriv(
      'aes-256-gcm',
      key,
      bytes.subarray(0, 12),
    );
    decipher.setAAD(aad);
    decipher.setAuthTag(bytes.subarray(12, 28));
    const entry = entrySchema.parse(
      JSON.parse(
        Buffer.concat([
          decipher.update(bytes.subarray(28)),
          decipher.final(),
        ]).toString(),
      ),
    );
    if (
      entry.ownerId !== ownerId ||
      entry.sessionId !== sessionId ||
      entry.expiresAt < Date.now()
    )
      throw new Error('Expired receipt');
    return entry;
  } catch {
    throw new Error(
      'Undo is no longer available. You can still restore trashed files from Trash.',
    );
  }
}
export function assertUndoMatches(current: UndoFile[], expected: UndoFile[]) {
  if (
    current.length !== expected.length ||
    expected.some((file) => {
      const row = current.find((item) => item.id === file.id);
      return (
        !row ||
        Object.entries(file.fields).some(
          ([field, value]) => row.fields[field as keyof UndoFields] !== value,
        )
      );
    })
  )
    throw new Error(
      'This file changed since that action. Undo was cancelled to preserve the newer changes.',
    );
}
