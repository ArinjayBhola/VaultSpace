import { assertModeReady, isLocalMode } from './mode';
import { withVaultOperation } from './lifecycle';
import { withFileUndo } from '@/features/files/undo-service';
/** Existing cloud handlers are passed untouched; local handlers own their dialect. */
export async function backendRoute(
  request: Request,
  cloud: () => Promise<Response>,
) {
  try {
    assertModeReady();
    return await withVaultOperation(async () =>
      withFileUndo(request, async () =>
        isLocalMode()
          ? (await import('@/persistence/local/http')).localRequest(request)
          : cloud(),
      ),
    );
  } catch (error) {
    if (error instanceof Error && error.message === 'VAULT_LOCKED')
      return Response.json(
        {
          error: { code: 'VAULT_LOCKED', message: 'Unlock your local vault.' },
        },
        { status: 401, headers: { 'Cache-Control': 'no-store' } },
      );
    return Response.json(
      {
        error: {
          code: 'VAULT_UNAVAILABLE',
          message:
            error instanceof Error ? error.message : 'Vault unavailable.',
        },
      },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}
