import { z } from 'zod';
import { modeStatus, cloudDeployment, withSourceMode } from '@/runtime/mode';
import {
  modeSchema,
  readRuntimeConfig,
  writeRuntimeConfig,
  vaultPaths,
} from '@/runtime/config';
import {
  localOrigin,
  boundedJSON,
  json,
  localFailure,
} from '@/persistence/local/http';
import { unlockVault, localVaultExists } from '@/features/vault/unlock-service';
import {
  localUnlocked,
  sessionFromCookie,
  createLocalSession,
  localCookie,
  lockLocalVault,
  LOCAL_COOKIE,
} from '@/security/local-session';
import { exclusiveVaultOperation } from '@/runtime/lifecycle';
import { attemptBudget } from '@/features/vault/rate-limit';
import { switchVault } from '@/features/vault/switch-service';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isMobileRequest, localRequestOrigin } from '@/security/local-network';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;
export async function GET(request: Request) {
  try {
    if (!cloudDeployment()) localOrigin(request);
    if (
      !cloudDeployment() &&
      new URL(request.url).searchParams.has('session')
    ) {
      sessionFromCookie(request.headers.get('cookie'), false);
      return json({ valid: true });
    }
    if (
      !cloudDeployment() &&
      new URL(request.url).searchParams.has('certificate')
    ) {
      sessionFromCookie(request.headers.get('cookie'));
      if (isMobileRequest(request))
        return json(
          { error: { message: 'Download the certificate on your laptop.' } },
          403,
        );
      return new Response(
        await readFile(
          join(vaultPaths().root, 'runtime', 'tls', 'phone-ca.cer'),
        ),
        {
          headers: {
            'Content-Type': 'application/pkix-cert',
            'Content-Disposition':
              'attachment; filename="VaultSpace-Phone-CA.cer"',
            'Cache-Control': 'no-store',
          },
        },
      );
    }
    const status = modeStatus();
    const transition = status.transition
      ? {
          from: status.transition.from,
          to: status.transition.to,
          notBefore: status.transition.notBefore,
        }
      : undefined;
    return json({
      ...status,
      transition,
      mobileUrl: process.env.VAULTSPACE_MOBILE_ORIGIN ?? null,
      certificateFingerprint: process.env.VAULTSPACE_CERT_FINGERPRINT ?? null,
      initialized: !status.forced && localVaultExists(),
      unlocked: !status.forced && localUnlocked(),
      canInitializeLocal:
        !status.forced &&
        !readRuntimeConfig().active &&
        !process.env.DATABASE_URL &&
        !existsSync(vaultPaths().data),
    });
  } catch (error) {
    return localFailure(error);
  }
}
const inputSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('setup'),
    password: z.string().min(12).max(1024),
    confirmation: z.string().min(12).max(1024),
    name: z.string().trim().min(1).max(100),
    email: z.email().max(254),
  }),
  z.object({
    action: z.literal('unlock'),
    password: z.string().min(1).max(1024),
  }),
  z.object({ action: z.literal('lock') }),
  z.object({ action: z.literal('initialize-local') }),
  z.object({
    action: z.literal('switch'),
    target: modeSchema,
    acknowledged: z.literal(true),
    confirmation: z.literal('DELETE MY VAULT'),
    password: z.string().min(1).max(1024),
  }),
]);
export async function POST(request: Request) {
  try {
    if (cloudDeployment())
      return json(
        {
          error: {
            code: 'CLOUD_FORCED',
            message:
              'Local mode and mode switching are disabled in cloud deployments.',
          },
        },
        403,
      );
    localOrigin(request);
    const input = inputSchema.parse(await boundedJSON(request));
    if (isMobileRequest(request) && !['unlock', 'lock'].includes(input.action))
      return json(
        { error: { message: 'Set up or reset your vault on the laptop.' } },
        403,
      );
    if (input.action === 'switch') {
      const result = await switchVault(request, input.target, input.password),
        response = json(result);
      if ('recoveryToken' in result && result.recoveryToken) {
        response.headers.set(
          'Set-Cookie',
          `vaultspace_reset=${result.recoveryToken}; Path=/api/vault; HttpOnly; SameSite=Strict; Max-Age=86400`,
        );
        // The receipt is a cookie-only capability, never exposed to client JS.
        const { recoveryToken: receipt, ...publicResult } = result;
        void receipt;
        return new Response(JSON.stringify(publicResult), {
          status: 200,
          headers: response.headers,
        });
      }
      if (!result.pending) {
        response.headers.set(
          'Clear-Site-Data',
          '"cache", "cookies", "storage"',
        );
        response.headers.set(
          'Set-Cookie',
          `${LOCAL_COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict`,
        );
      }
      return response;
    }
    if (input.action === 'initialize-local') {
      return await exclusiveVaultOperation(async () => {
        const config = readRuntimeConfig();
        // This bootstrap applies only to a fresh, unconfigured installation.
        if (
          config.active ||
          config.transition ||
          process.env.DATABASE_URL ||
          existsSync(vaultPaths().data)
        )
          return json(
            {
              error: {
                message:
                  'Use the confirmed Settings reset to change an existing vault.',
              },
            },
            409,
          );
        writeRuntimeConfig({ version: 1, active: 'local', override: 'local' });
        return json({ success: true });
      });
    }
    const status = modeStatus();
    const recovery =
      input.action === 'unlock' &&
      (status.transition?.from === 'local' ||
        (status.mismatch && status.active === 'local'));
    if (status.mode !== 'local' && !recovery)
      return json({ error: { message: 'Local mode is disabled.' } }, 403);
    if (input.action === 'lock') {
      sessionFromCookie(request.headers.get('cookie'));
      // Lock takes priority over active uploads and processing. Their next
      // database/key access fails closed once the keyring is discarded.
      lockLocalVault();
      const response = json({ success: true });
      response.headers.set('Clear-Site-Data', '"cache"');
      response.headers.set(
        'Set-Cookie',
        `${LOCAL_COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict`,
      );
      return response;
    }
    attemptBudget('unlock');
    return await exclusiveVaultOperation(async () => {
      if (
        input.action === 'setup' &&
        (localVaultExists() || input.password !== input.confirmation)
      )
        return json(
          {
            error: {
              message: 'Vault already exists or passwords do not match.',
            },
          },
          409,
        );
      await withSourceMode('local', () =>
        unlockVault(
          input.password,
          input.action === 'setup'
            ? { name: input.name, email: input.email }
            : undefined,
          Boolean(recovery),
        ),
      );
      const session = createLocalSession(
        'local-owner',
        request.headers.get('user-agent'),
      );
      const response = json({ success: true });
      response.headers.set(
        'Set-Cookie',
        localCookie(
          session.token,
          localRequestOrigin(request).startsWith('https:'),
        ),
      );
      return response;
    });
  } catch (error) {
    if ((error as { status?: number }).status === 429)
      return json({ error: { message: (error as Error).message } }, 429);
    return localFailure(error);
  }
}
