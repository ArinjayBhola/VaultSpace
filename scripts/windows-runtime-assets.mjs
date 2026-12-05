import { cp, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const nativePackages = new Set([
  '@signalapp/sqlcipher',
  '@napi-rs/canvas',
  'sharp',
  'pdfjs-dist',
]);
export function windowsRuntimeAsset(path) {
  const match = /(?:^|[\\/])prebuilds[\\/]([^\\/]+)/.exec(path);
  return !match || match[1] === 'win32-x64';
}

// Turbopack relocates external packages into .next/node_modules with hashed
// names. Runtime-only requires can leave just package.json/prebuilds there,
// even though a separate, complete copy exists in app/node_modules.
export async function repairWindowsExternalPackages(projectRoot, appRoot) {
  const externalRoot = join(appRoot, '.next', 'node_modules');
  const requireExternal = createRequire(
    join(appRoot, '.next', 'server', 'asset-check.cjs'),
  );
  const repaired = [];
  async function inspect(directory, alias) {
    let metadata;
    try {
      metadata = JSON.parse(
        await readFile(join(directory, 'package.json'), 'utf8'),
      );
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
    if (!nativePackages.has(metadata.name)) return;
    const source = join(projectRoot, 'node_modules', metadata.name);
    const original = JSON.parse(
      await readFile(join(source, 'package.json'), 'utf8'),
    );
    if (original.version !== metadata.version)
      throw new Error(
        `Cannot repair ${alias}: installed package version differs from the traced version.`,
      );
    // Fill missing runtime JS/assets without replacing existing native binaries.
    await cp(source, directory, {
      recursive: true,
      dereference: true,
      force: false,
      filter: windowsRuntimeAsset,
    });
    requireExternal.resolve(alias);
    repaired.push({ alias, entry: requireExternal.resolve(alias) });
  }
  for (const item of await readdir(externalRoot, { withFileTypes: true })) {
    if (!item.isDirectory()) continue;
    const directory = join(externalRoot, item.name);
    if (item.name.startsWith('@')) {
      for (const scoped of await readdir(directory, { withFileTypes: true })) {
        if (scoped.isDirectory())
          await inspect(
            join(directory, scoped.name),
            `${item.name}/${scoped.name}`,
          );
      }
    } else await inspect(directory, item.name);
  }
  return repaired;
}
