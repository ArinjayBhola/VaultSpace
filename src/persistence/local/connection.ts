import { createRequire } from 'node:module';
import type Database from '@signalapp/sqlcipher';
import { subkey } from '@/security/keyring';
import { unlockedVault } from '@/security/local-session';
import { vaultPaths } from '@/runtime/config';
import { initialSchema } from './migrations/0000';
import { ensureRuntimeLease } from '@/runtime/lifecycle';
const requireNative = createRequire(import.meta.url);
export function openSqlCipher(secret: Buffer) {
  ensureRuntimeLease();
  // Runtime-only require keeps the optional native addon out of cloud bundles.
  const nativeBinding = requireNative('@signalapp/sqlcipher');
  const Constructor = (nativeBinding.default ??
    nativeBinding) as typeof Database;
  const database = new Constructor(vaultPaths().database);
  const key = subkey(secret, 'database');
  try {
    if (!database.prepare('PRAGMA cipher_version').get()?.cipher_version)
      throw new Error('A genuine SQLCipher build is required.');
    database.exec(`PRAGMA key = "x'${key.toString('hex')}'";`);
    database.exec(
      'PRAGMA cipher_memory_security=ON; PRAGMA temp_store=MEMORY; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;',
    );
    database.prepare('SELECT count(*) FROM sqlite_master').get();
    database.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;');
    database.exec(initialSchema);
    return database;
  } catch (error) {
    database.close();
    throw error;
  } finally {
    key.fill(0);
  }
}
export function localDatabase() {
  return unlockedVault().database;
}
