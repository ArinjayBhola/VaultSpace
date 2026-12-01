import {
  modeSchema,
  readRuntimeConfig,
  vaultPaths,
  type VaultMode,
} from './config';
import { existsSync } from 'node:fs';
import { AsyncLocalStorage } from 'node:async_hooks';
const sourceMode = new AsyncLocalStorage<VaultMode>();
/** Used only by reset recovery to access the source while the target is pending. */
export function withSourceMode<T>(mode: VaultMode, work: () => T): T {
  return sourceMode.run(mode, work);
}
type ModeEnvironment = Readonly<Record<string, string | undefined>>;
export function cloudDeployment(env: ModeEnvironment = process.env) {
  return (
    env.VAULTSPACE_DEPLOYMENT === 'cloud' ||
    env.VERCEL === '1' ||
    env.NETLIFY === 'true' ||
    Boolean(
      env.AWS_LAMBDA_FUNCTION_NAME ||
      env.AWS_EXECUTION_ENV ||
      env.K_SERVICE ||
      env.RAILWAY_PROJECT_ID ||
      env.RENDER_SERVICE_ID ||
      env.FLY_APP_NAME ||
      env.WEBSITE_INSTANCE_ID,
    )
  );
}
export function resolveMode(env: ModeEnvironment, override?: VaultMode) {
  if (cloudDeployment(env))
    return {
      mode: 'cloud' as const,
      source: 'deployment' as const,
      forced: true,
    };
  if (override)
    return { mode: override, source: 'settings' as const, forced: false };
  return {
    mode: env.VAULTSPACE_MODE
      ? modeSchema.parse(env.VAULTSPACE_MODE)
      : ('cloud' as const),
    source: env.VAULTSPACE_MODE
      ? ('environment' as const)
      : ('default' as const),
    forced: false,
  };
}
export function modeStatus() {
  if (cloudDeployment())
    return {
      ...resolveMode(process.env),
      transition: undefined,
      mismatch: false,
      active: undefined,
    };
  const config = readRuntimeConfig();
  const result = resolveMode(process.env, config.override);
  // Existing installations predate config.json. Treat configured Neon resources
  // as an existing cloud vault until its owner confirms otherwise.
  const active =
    config.active ??
    (existsSync(/* turbopackIgnore: true */ vaultPaths().database)
      ? 'local'
      : process.env.DATABASE_URL
        ? 'cloud'
        : undefined);
  return {
    ...result,
    transition: config.transition,
    mismatch: Boolean(active && active !== result.mode),
    active,
  };
}
export function isLocalMode() {
  return (sourceMode.getStore() ?? modeStatus().mode) === 'local';
}
export function assertModeReady() {
  const state = modeStatus();
  if (state.transition || state.mismatch)
    throw new Error(
      'Vault mode change requires cleanup. Open the vault setup page to continue.',
    );
}
