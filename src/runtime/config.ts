import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
  openSync,
  fsyncSync,
  closeSync,
} from 'node:fs';
import { z } from 'zod';

export const modeSchema = z.enum(['cloud', 'local']);
export type VaultMode = z.infer<typeof modeSchema>;
const configSchema = z.object({
  version: z.literal(1),
  override: modeSchema.optional(),
  active: modeSchema.optional(),
  transition: z
    .object({
      from: modeSchema,
      to: modeSchema,
      ownerId: z.string(),
      startedAt: z.number(),
      notBefore: z.number(),
      recoveryHash: z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .optional(),
    })
    .optional(),
});
export type RuntimeConfig = z.infer<typeof configSchema>;
export function vaultPaths() {
  const root = resolve(
    /* turbopackIgnore: true */ process.env.VAULTSPACE_HOME ||
      (process.platform === 'win32'
        ? join(
            process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'),
            'VaultSpace',
          )
        : join(homedir(), '.local', 'share', 'vaultspace')),
  );
  return {
    root,
    config: join(root, 'config.json'),
    data: join(root, 'data'),
    envelope: join(root, 'data', 'vault.json'),
    database: join(root, 'data', 'database'),
    objects: join(root, 'data', 'objects'),
    staging: join(root, 'data', 'staging'),
  };
}
export function readRuntimeConfig(): RuntimeConfig {
  try {
    return configSchema.parse(
      JSON.parse(
        readFileSync(/* turbopackIgnore: true */ vaultPaths().config, 'utf8'),
      ),
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      return { version: 1 };
    throw new Error(
      'Vault mode configuration is invalid. Restore the configuration before opening the vault.',
      { cause: error },
    );
  }
}
export function writeRuntimeConfig(config: RuntimeConfig) {
  const paths = vaultPaths();
  mkdirSync(paths.root, { recursive: true, mode: 0o700 });
  const temporary = paths.config + '.pending';
  const descriptor = openSync(temporary, 'w', 0o600);
  try {
    writeFileSync(descriptor, JSON.stringify(configSchema.parse(config)));
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
  renameSync(temporary, paths.config);
}
