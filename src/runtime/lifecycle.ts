import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { lockSync } from 'proper-lockfile';
import { cloudDeployment } from './mode';
import { vaultPaths } from './config';
import { lockLocalVault } from '@/security/local-session';
type Lifecycle = { active: number; exclusive: boolean };
const globalState = globalThis as typeof globalThis & {
  vaultLifecycle?: Lifecycle;
  vaultLeases?: Map<string, { release: () => void; compromised: boolean }>;
};
const state = (globalState.vaultLifecycle ??= { active: 0, exclusive: false });
const leases = (globalState.vaultLeases ??= new Map());
export function ensureRuntimeLease() {
  if (cloudDeployment()) return;
  const root = vaultPaths().root,
    existing = leases.get(root);
  if (existing) {
    if (existing.compromised)
      throw new Error('The vault process lock was lost. Restart the server.');
    return;
  }
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const lease = { release: () => {}, compromised: false };
  try {
    lease.release = lockSync(root, {
      realpath: false,
      lockfilePath: join(root, 'process.lock'),
      stale: 10000,
      update: 2000,
      onCompromised: () => {
        lease.compromised = true;
        lockLocalVault();
      },
    });
  } catch (error) {
    throw new Error(
      'Another server is using this vault. Stop it first; after a crash, allow 10 seconds for its lock to expire.',
      { cause: error },
    );
  }
  leases.set(root, lease);
}
export function releaseRuntimeLease(root = vaultPaths().root) {
  const lease = leases.get(root);
  if (!lease) return;
  lease.release();
  leases.delete(root);
}
export async function withVaultOperation<T>(
  work: () => Promise<T>,
): Promise<T> {
  ensureRuntimeLease();
  if (state.exclusive)
    throw new Error('Vault is busy switching mode. Retry after cleanup.');
  state.active++;
  try {
    return await work();
  } finally {
    state.active--;
  }
}
export async function exclusiveVaultOperation<T>(
  work: () => Promise<T>,
): Promise<T> {
  ensureRuntimeLease();
  if (state.exclusive || state.active)
    throw new Error(
      'Wait for active uploads and requests to finish, then retry.',
    );
  state.exclusive = true;
  try {
    return await work();
  } finally {
    state.exclusive = false;
  }
}
