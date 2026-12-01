import { backendRoute } from '@/runtime/backend-route';
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import { db } from '@/db';
import { settings } from '@/db/schema';
import { owner } from '@/lib/auth';
import { originGuard, respond, readJSON } from '@/lib/api';
import { vaultWriteLock } from '@/db/lock';
import {
  DEFAULT_TRASH_RETENTION_DAYS,
  MAX_TRASH_RETENTION_DAYS,
  trashRetentionDays,
} from '@/lib/trash-retention';
async function cloudGET() {
  return respond(async () => {
    const user = await owner();
    const [prefs] = await db()
      .select()
      .from(settings)
      .where(eq(settings.ownerId, user.id));
    return {
      settings: {
        maxUploadBytes: prefs?.maxUploadBytes ?? null,
        storageQuotaBytes: prefs?.storageQuotaBytes ?? null,
        warningBytes: prefs?.warningBytes ?? null,
        trashRetentionDays: trashRetentionDays(prefs?.trashRetentionDays),
      },
      uploadLimit: Math.min(
        Number(process.env.MAX_UPLOAD_BYTES || 1073741824),
        5 * 1024 ** 3,
      ),
      user: { name: user.name, email: user.email },
    };
  });
}
const schema = z.object({
  maxUploadBytes: z.number().int().positive().nullable(),
  storageQuotaBytes: z.number().int().positive().nullable(),
  warningBytes: z.number().int().positive().nullable(),
  trashRetentionDays: z.preprocess(
    (value) => value ?? DEFAULT_TRASH_RETENTION_DAYS,
    z.number().int().min(1).max(MAX_TRASH_RETENTION_DAYS),
  ),
});
async function cloudPOST(request: Request) {
  return respond(async () => {
    originGuard(request);
    const user = await owner();
    const input = schema.parse(await readJSON(request));
    await db().transaction(async (tx) => {
      await tx.execute(vaultWriteLock);
      await tx
        .insert(settings)
        .values({ ownerId: user.id, ...input })
        .onConflictDoUpdate({
          target: settings.ownerId,
          set: { ...input, updatedAt: new Date() },
        });
    });
    return { success: true };
  });
}

export async function GET(request: Request) {
  return backendRoute(request, () => cloudGET());
}

export async function POST(request: Request) {
  return backendRoute(request, () => cloudPOST(request));
}
