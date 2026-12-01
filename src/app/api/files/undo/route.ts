import { z } from 'zod';
import { assertModeReady } from '@/runtime/mode';
import { withVaultOperation } from '@/runtime/lifecycle';
import { boundedJSON } from '@/persistence/local/http';
import { undoFileAction } from '@/features/files/undo-service';
import { invalidatePrivateBrowserCache } from '@/lib/private-cache';
export async function POST(request: Request) {
  try {
    assertModeReady();
    return await withVaultOperation(async () => {
      const { token } = z
        .object({ token: z.string().min(32).max(200000) })
        .parse(await boundedJSON(request));
      return invalidatePrivateBrowserCache(
        Response.json(await undoFileAction(request, token), {
          headers: { 'Cache-Control': 'no-store' },
        }),
      );
    });
  } catch (error) {
    return Response.json(
      {
        error: {
          code: 'UNDO_UNAVAILABLE',
          message:
            error instanceof Error ? error.message : 'Undo is unavailable.',
        },
      },
      { status: 409, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}
