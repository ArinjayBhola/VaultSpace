import { lstat, readdir, rm } from 'node:fs/promises';
import { resolve, relative, isAbsolute, join } from 'node:path';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  readRuntimeConfig,
  writeRuntimeConfig,
  vaultPaths,
  type VaultMode,
} from '@/runtime/config';
import { cloudDeployment, modeStatus, withSourceMode } from '@/runtime/mode';
import { exclusiveVaultOperation } from '@/runtime/lifecycle';
import { lockLocalVault } from '@/security/local-session';
import { verifyMasterPassword, localVaultExists } from './unlock-service';
import { attemptBudget } from './rate-limit';
import { LocalError } from '@/persistence/local/files';

async function verifySource(
  source: VaultMode,
  password: string,
  expectedOwner?: string,
) {
  attemptBudget('mode-switch');
  return withSourceMode(source, async () => {
    if (source === 'local') {
      await verifyMasterPassword(password);
      if (expectedOwner && expectedOwner !== 'local-owner')
        throw new LocalError(403, 'FORBIDDEN', 'Owner verification failed.');
      return 'local-owner';
    }
    const { db } = await import('@/db'),
      { account, user } = await import('@/db/schema');
    const { and, eq } = await import('drizzle-orm'),
      { verifyPassword } = await import('better-auth/crypto');
    // Single-owner vault: password verification remains possible after an
    // expired browser session or an environment-driven mode mismatch.
    const [owner] = await db()
      .select({ id: user.id })
      .from(user)
      .where(expectedOwner ? eq(user.id, expectedOwner) : undefined)
      .limit(1);
    if (!owner)
      throw new LocalError(
        401,
        'UNAUTHORIZED',
        'The current cloud account is unavailable.',
      );
    const [credential] = await db()
      .select()
      .from(account)
      .where(
        and(eq(account.userId, owner.id), eq(account.providerId, 'credential')),
      );
    if (
      !credential?.password ||
      !(await verifyPassword({ hash: credential.password, password }))
    )
      throw new LocalError(
        403,
        'WRONG_PASSWORD',
        'Incorrect current account password.',
      );
    return owner.id;
  });
}
async function assertSafeDataDirectory() {
  const { root, data } = vaultPaths(),
    target = resolve(data),
    rel = relative(resolve(root), target);
  if (
    !rel ||
    rel.startsWith('..') ||
    isAbsolute(rel) ||
    target !== join(resolve(root), 'data')
  )
    throw new Error('Unsafe vault data path.');
  // Never follow a link/junction to user-selected directories during deletion.
  const rootStat = await lstat(root);
  if (rootStat.isSymbolicLink())
    throw new Error('Vault root cannot be a symbolic link.');
  const walk = async (path: string): Promise<void> => {
    let stat;
    try {
      stat = await lstat(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    if (stat.isSymbolicLink())
      throw new Error(
        'Vault data contains a symbolic link. Remove the link before resetting.',
      );
    if (stat.isDirectory())
      for (const entry of await readdir(path)) await walk(join(path, entry));
  };
  await walk(target);
  return target;
}
export async function eraseLocalVaultData() {
  const directory = await assertSafeDataDirectory();
  lockLocalVault();
  await rm(directory, { recursive: true, force: true });
}
export async function switchVault(
  request: Request,
  target: VaultMode,
  password: string,
) {
  if (cloudDeployment())
    throw new LocalError(
      403,
      'CLOUD_FORCED',
      'Mode switching is disabled in cloud deployments.',
    );
  return exclusiveVaultOperation(async () => {
    let config = readRuntimeConfig();
    const status = modeStatus();
    const source =
      config.transition?.from ?? config.active ?? status.active ?? status.mode;
    if (target === source && !config.transition)
      throw new LocalError(409, 'SAME_MODE', 'Choose the other mode.');
    if (config.transition && target !== config.transition.to)
      throw new LocalError(
        409,
        'SWITCH_PENDING',
        'Complete the existing reset first.',
      );
    const receipt = request.headers
      .get('cookie')
      ?.split(';')
      .map((value) => value.trim())
      .find((value) => value.startsWith('vaultspace_reset='))
      ?.slice('vaultspace_reset='.length);
    const receiptHash = receipt
      ? createHash('sha256').update(receipt).digest('hex')
      : undefined;
    const receiptValid = Boolean(
      config.transition?.recoveryHash &&
      receiptHash &&
      timingSafeEqual(
        Buffer.from(config.transition.recoveryHash),
        Buffer.from(receiptHash),
      ),
    );
    const sourceIdentityExists =
      source === 'local'
        ? localVaultExists()
        : await withSourceMode('cloud', async () => {
            const { db } = await import('@/db'),
              { user } = await import('@/db/schema');
            return Boolean(
              (await db().select({ id: user.id }).from(user).limit(1)).length,
            );
          });
    const ownerId =
      receiptValid && !sourceIdentityExists
        ? config.transition!.ownerId
        : await verifySource(source, password, config.transition?.ownerId);
    if (
      target === 'cloud' &&
      (!process.env.DATABASE_URL ||
        !process.env.BETTER_AUTH_URL ||
        !process.env.BETTER_AUTH_SECRET ||
        !process.env.R2_BUCKET_NAME ||
        !process.env.R2_ACCOUNT_ID ||
        !process.env.R2_ACCESS_KEY_ID ||
        !process.env.R2_SECRET_ACCESS_KEY)
    )
      throw new LocalError(
        409,
        'CLOUD_UNCONFIGURED',
        'Configure Neon, R2, and Better Auth before switching.',
      );
    if (target === 'cloud')
      await withSourceMode('cloud', async () => {
        const { db } = await import('@/db'),
          { user } = await import('@/db/schema');
        if ((await db().select({ id: user.id }).from(user).limit(1)).length)
          throw new LocalError(
            409,
            'TARGET_NOT_EMPTY',
            'The destination cloud database already has an account. Use empty cloud resources.',
          );
        const { HeadBucketCommand } = await import('@aws-sdk/client-s3');
        const { r2 } = await import('@/lib/storage');
        await r2().send(
          new HeadBucketCommand({ Bucket: process.env.R2_BUCKET_NAME }),
        );
      });
    if (target === 'local') {
      // Validate native SQLCipher before destroying cloud data.
      const { createRequire } = await import('node:module');
      const nativeBinding = createRequire(import.meta.url)(
        '@signalapp/sqlcipher',
      );
      const Constructor = nativeBinding.default ?? nativeBinding;
      const probe = new Constructor(':memory:');
      try {
        if (!probe.prepare('PRAGMA cipher_version').get()?.cipher_version)
          throw new Error('SQLCipher is unavailable.');
      } finally {
        probe.close();
      }
    }
    if (!config.transition) {
      const recoveryToken = randomBytes(32).toString('hex');
      config = {
        ...config,
        active: source,
        transition: {
          from: source,
          to: target,
          ownerId,
          startedAt: Date.now(),
          notBefore: source === 'cloud' ? Date.now() + 11 * 60_000 : Date.now(),
          recoveryHash: createHash('sha256')
            .update(recoveryToken)
            .digest('hex'),
        },
      };
      writeRuntimeConfig(config);
      // Return the receipt before erasing anything, so interrupted finalization
      // can resume even after the source account or key envelope is gone.
      return {
        pending: true,
        notBefore: config.transition!.notBefore,
        recoveryToken,
        message:
          source === 'cloud'
            ? 'The vault is blocked while existing cloud upload signatures expire. Return here to finish the reset.'
            : 'Reset verified. Confirm once more to erase the source and activate the other mode.',
      };
    }
    const transition = config.transition!;
    if (Date.now() < transition.notBefore)
      return {
        pending: true,
        notBefore: transition.notBefore,
        message:
          'The vault is blocked while existing cloud upload signatures expire. Return here to finish the reset.',
      };
    await withSourceMode(source, async () => {
      if (source === 'local') await eraseLocalVaultData();
      else
        await (
          await import('@/persistence/cloud/wipe')
        ).wipeCloudVault(ownerId);
    });
    writeRuntimeConfig({ version: 1, active: target, override: target });
    return {
      pending: false,
      mode: target,
      redirect: '/login',
    };
  });
}
