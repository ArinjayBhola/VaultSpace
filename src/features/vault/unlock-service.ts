import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import {
  vaultPaths,
  readRuntimeConfig,
  writeRuntimeConfig,
} from '@/runtime/config';
import { assertModeReady, isLocalMode } from '@/runtime/mode';
import { unwrapSecret, wrapSecret } from '@/security/keyring';
import {
  installUnlocked,
  localUnlocked,
  unlockedVault,
  lockLocalVault,
} from '@/security/local-session';
import { openSqlCipher } from '@/persistence/local/connection';
import { localRepository } from '@/persistence/local/repository';
export function localVaultExists() {
  return (
    existsSync(vaultPaths().envelope) ||
    existsSync(vaultPaths().envelope + '.pending')
  );
}
function envelopePath() {
  const path = vaultPaths().envelope;
  return existsSync(path) ? path : path + '.pending';
}
export async function verifyMasterPassword(password: string) {
  const secret = await unwrapSecret(
    password,
    JSON.parse(readFileSync(envelopePath(), 'utf8')),
  );
  try {
    if (localUnlocked() && !timingSafeEqual(secret, unlockedVault().secret))
      throw new Error('Incorrect master password.');
  } finally {
    secret.fill(0);
  }
}
export async function unlockVault(
  password: string,
  setup?: { name: string; email: string },
  recovery = false,
) {
  if (!isLocalMode()) throw new Error('Local vault is disabled.');
  if (!recovery) assertModeReady();
  if (localUnlocked()) {
    await verifyMasterPassword(password);
    return;
  }
  const paths = vaultPaths();
  if (localVaultExists()) {
    const committed = existsSync(paths.envelope);
    if (committed && !existsSync(paths.database))
      throw new Error(
        'The encrypted database is missing. Restore a consistent vault backup.',
      );
    const secret = await unwrapSecret(
      password,
      JSON.parse(readFileSync(envelopePath(), 'utf8')),
    );
    try {
      installUnlocked(secret, openSqlCipher(secret));
      if (!localRepository.get('owner', 'local-owner')) {
        if (committed)
          throw new Error(
            'The owner record is missing. Restore a consistent vault backup.',
          );
        localRepository.put('owner', {
          id: 'local-owner',
          name: 'Owner',
          email: 'owner@localhost.test',
          createdAt: new Date().toISOString(),
        });
      }
    } catch (error) {
      lockLocalVault();
      secret.fill(0);
      throw error;
    }
    if (!existsSync(paths.envelope))
      renameSync(paths.envelope + '.pending', paths.envelope);
    return;
  }
  if (!setup) throw new Error('Set up a local vault first.');
  if (existsSync(paths.database))
    throw new Error(
      'Database exists without a key envelope. Restore the envelope before continuing.',
    );
  mkdirSync(paths.objects, { recursive: true, mode: 0o700 });
  mkdirSync(paths.staging, { recursive: true, mode: 0o700 });
  const secret = randomBytes(32);
  const envelope = await wrapSecret(password, secret);
  try {
    writeFileSync(paths.envelope + '.pending', JSON.stringify(envelope), {
      mode: 0o600,
      flag: 'wx',
    });
    installUnlocked(secret, openSqlCipher(secret));
    localRepository.put('owner', {
      id: 'local-owner',
      ...setup,
      createdAt: new Date().toISOString(),
    });
    renameSync(paths.envelope + '.pending', paths.envelope);
    writeRuntimeConfig({ ...readRuntimeConfig(), active: 'local' });
  } catch (error) {
    lockLocalVault();
    secret.fill(0);
    throw error;
  }
}
export async function changeMasterPassword(current: string, next: string) {
  await verifyMasterPassword(current);
  const envelope = await wrapSecret(next, unlockedVault().secret),
    paths = vaultPaths();
  writeFileSync(paths.envelope + '.pending', JSON.stringify(envelope), {
    mode: 0o600,
  });
  renameSync(paths.envelope + '.pending', paths.envelope);
}
