import { spawn } from 'node:child_process';
import {
  cp,
  mkdir,
  mkdtemp,
  writeFile,
  rename,
  rm,
  stat,
  readFile,
} from 'node:fs/promises';
import { existsSync } from 'node:fs';
import {
  dirname,
  join,
  relative,
  resolve,
  isAbsolute,
  basename,
} from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import sharp from 'sharp';
import { setTimeout as pause } from 'node:timers/promises';
import {
  repairWindowsExternalPackages,
  windowsRuntimeAsset,
} from './windows-runtime-assets.mjs';

const project = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outputRoot = join(project, 'dist', 'windows');
const destination = join(
  outputRoot,
  process.argv.includes('--side-by-side') ? 'VaultSpace-Phone' : 'VaultSpace',
);
const marker = '.vaultspace-release';
let savedSettings = {
  DataDirectory: join(project, 'vaultspace-data'),
  Port: 43127,
  PhoneAccess: true,
  PhoneAddress: '',
};
if (existsSync(join(destination, 'launcher.json'))) {
  const existing = JSON.parse(
    await readFile(join(destination, 'launcher.json'), 'utf8'),
  );
  savedSettings = {
    DataDirectory: existing.DataDirectory ?? savedSettings.DataDirectory,
    Port: existing.Port ?? savedSettings.Port,
    PhoneAccess: existing.PhoneAccess ?? true,
    PhoneAddress: existing.PhoneAddress ?? '',
  };
}
if (process.platform !== 'win32' || process.arch !== 'x64')
  throw new Error('Build the Windows x64 launcher on Windows x64.');
if (Number(process.versions.node.split('.')[0]) !== 24)
  throw new Error(
    'Build with Node.js 24 so the bundled runtime matches the tested app.',
  );

function insideOutput(path) {
  const rel = relative(outputRoot, resolve(path));
  if (!rel || rel.startsWith('..') || isAbsolute(rel))
    throw new Error('Refusing to modify a path outside dist/windows.');
}
async function run(command, args, options = {}) {
  await new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: project,
      windowsHide: true,
      stdio: 'inherit',
      ...options,
    });
    child.once('error', reject);
    child.once('exit', (code) =>
      code === 0
        ? resolve()
        : reject(new Error(`${basename(command)} exited with ${code}.`)),
    );
  });
}
async function moveRelease(source, target) {
  insideOutput(source);
  insideOutput(target);
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(source, target);
      return;
    } catch (error) {
      if (!['EPERM', 'EBUSY', 'EACCES'].includes(error.code) || attempt === 12)
        throw error;
      await pause(500);
    }
  }
}

const compiler = [
  join(
    process.env.WINDIR || 'C:\\Windows',
    'Microsoft.NET',
    'Framework64',
    'v4.0.30319',
    'csc.exe',
  ),
  join(
    process.env.WINDIR || 'C:\\Windows',
    'Microsoft.NET',
    'Framework',
    'v4.0.30319',
    'csc.exe',
  ),
].find(existsSync);
if (!compiler)
  throw new Error(
    'The .NET Framework C# compiler is missing. Install the Windows .NET Framework development tools.',
  );

await mkdir(outputRoot, { recursive: true });
const staging = await mkdtemp(join(outputRoot, '.build-'));
insideOutput(staging);
const buildEnv = { ...process.env };
for (const key of Object.keys(buildEnv))
  if (/^(R2_|AWS_)/i.test(key)) buildEnv[key] = '';
for (const key of [
  'DATABASE_URL',
  'BETTER_AUTH_SECRET',
  'VAULTSPACE_DEPLOYMENT',
  'VERCEL',
  'NETLIFY',
  'AWS_LAMBDA_FUNCTION_NAME',
  'AWS_EXECUTION_ENV',
  'K_SERVICE',
  'RAILWAY_PROJECT_ID',
  'RENDER_SERVICE_ID',
  'FLY_APP_NAME',
  'WEBSITE_INSTANCE_ID',
  'NODE_OPTIONS',
  'NODE_PATH',
])
  buildEnv[key] = '';
Object.assign(buildEnv, {
  VAULTSPACE_WINDOWS_BUILD: '1',
  VAULTSPACE_MODE: 'local',
  VAULTSPACE_HOME: join(staging, '.build-vault'),
  BETTER_AUTH_URL: 'http://127.0.0.1:43127',
  NEXT_PUBLIC_APP_URL: 'http://127.0.0.1:43127',
  NEXT_TELEMETRY_DISABLED: '1',
  TEMP: join(staging, '.temp'),
  TMP: join(staging, '.temp'),
});
await mkdir(buildEnv.TEMP, { recursive: true });

try {
  console.log(
    'Building the standalone app (local package, no cloud credentials)...',
  );
  await run(process.execPath, ['scripts/pdf-worker.mjs'], { env: buildEnv });
  await run(process.execPath, ['node_modules/next/dist/bin/next', 'build'], {
    env: buildEnv,
  });
  const app = join(staging, 'app');
  // Dereference Windows junctions so the package has no links back to this checkout.
  await cp(join(project, '.next', 'standalone'), app, {
    recursive: true,
    dereference: true,
    filter: (path) =>
      windowsRuntimeAsset(path) &&
      !/^\.env(?:\.|$)/i.test(basename(path)) &&
      !['dist', 'vaultspace-data', '.vaultspace', '.git'].includes(
        relative(join(project, '.next', 'standalone'), path).split(/[\\/]/)[0],
      ),
  });
  await cp(join(project, '.next', 'static'), join(app, '.next', 'static'), {
    recursive: true,
    dereference: true,
  });
  await cp(join(project, 'public'), join(app, 'public'), {
    recursive: true,
    dereference: true,
  });
  // createRequire and PDF.js discover these at runtime, beyond static tracing.
  for (const dependency of [
    '@signalapp/sqlcipher',
    'node-gyp-build',
    'pdfjs-dist',
    '@img/sharp-win32-x64',
    '@napi-rs/canvas-win32-x64-msvc',
  ])
    await cp(
      join(project, 'node_modules', dependency),
      join(app, 'node_modules', dependency),
      { recursive: true, dereference: true, filter: windowsRuntimeAsset },
    );
  await mkdir(join(staging, 'runtime'), { recursive: true });
  for (const script of ['local-server.mjs', 'local-network.mjs'])
    await cp(join(project, 'scripts', script), join(app, script));
  // The HTTPS gateway runs outside Next's traced server entrypoint.
  const copied = new Set();
  async function copyDependency(name, from) {
    const requireFrom = createRequire(join(from, 'package.json'));
    let source = dirname(requireFrom.resolve(name));
    while (
      !existsSync(join(source, 'package.json')) ||
      JSON.parse(await readFile(join(source, 'package.json'), 'utf8')).name !==
        name
    ) {
      const parent = dirname(source);
      if (parent === source) throw new Error(`Cannot locate ${name}`);
      source = parent;
    }
    if (copied.has(source)) return;
    copied.add(source);
    const metadata = JSON.parse(
      await readFile(join(source, 'package.json'), 'utf8'),
    );
    await cp(source, join(app, 'node_modules', name), {
      recursive: true,
      dereference: true,
    });
    for (const dependency of Object.keys(metadata.dependencies ?? {}))
      await copyDependency(dependency, source);
  }
  await copyDependency('selfsigned', project);
  const externalPackages = await repairWindowsExternalPackages(project, app);
  console.log(
    `Verified entry points for ${externalPackages.length} relocated runtime packages.`,
  );
  await cp(process.execPath, join(staging, 'runtime', 'node.exe'));
  const license = [
    join(dirname(process.execPath), 'LICENSE'),
    join(dirname(process.execPath), 'LICENSE.txt'),
  ].find(existsSync);
  if (license) await cp(license, join(staging, 'runtime', 'LICENSE.txt'));
  await writeFile(
    join(staging, 'runtime', 'NOTICE.txt'),
    `Bundled Node.js ${process.version} (${process.platform}-${process.arch}).\nNode.js license and third-party notices: https://github.com/nodejs/node/blob/${process.version}/LICENSE\nOther dependencies retain their license files under app/node_modules.\nThis package includes @signalapp/sqlcipher (AGPL-3.0-only).\n`,
  );

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><rect width="64" height="64" rx="16" fill="#243246"/><g fill="none" stroke="#91b7ff" stroke-width="3.5" stroke-linejoin="round" stroke-linecap="round"><path d="M13 24 32 14 51 24 32 34Z"/><path d="m13 33 19 10 19-10M13 42l19 10 19-10"/></g></svg>`;
  const png = await sharp(Buffer.from(svg)).png().toBuffer();
  const iconHeader = Buffer.alloc(22);
  iconHeader.writeUInt16LE(1, 2);
  iconHeader.writeUInt16LE(1, 4);
  iconHeader[6] = 64;
  iconHeader[7] = 64;
  iconHeader.writeUInt16LE(1, 10);
  iconHeader.writeUInt16LE(32, 12);
  iconHeader.writeUInt32LE(png.length, 14);
  iconHeader.writeUInt32LE(22, 18);
  await writeFile(
    join(staging, 'VaultSpace.ico'),
    Buffer.concat([iconHeader, png]),
  );
  console.log('Compiling the windowless Windows launcher...');
  await run(compiler, [
    '/nologo',
    '/target:winexe',
    '/platform:x64',
    '/optimize+',
    '/reference:System.Windows.Forms.dll',
    '/reference:System.Drawing.dll',
    '/reference:System.Web.Extensions.dll',
    `/win32icon:${join(staging, 'VaultSpace.ico')}`,
    `/out:${join(staging, 'VaultSpace.exe')}`,
    join(project, 'desktop', 'windows', 'Launcher.cs'),
  ]);
  await writeFile(
    join(staging, 'launcher.json'),
    JSON.stringify(savedSettings, null, 2) + '\n',
  );
  await cp(
    join(project, 'desktop', 'windows', 'README.txt'),
    join(staging, 'README.txt'),
  );
  await cp(
    join(project, 'desktop', 'windows', 'Enable-PhoneAccess.ps1'),
    join(staging, 'Enable-PhoneAccess.ps1'),
  );
  await writeFile(
    join(staging, marker),
    JSON.stringify({
      version: 1,
      node: process.version,
      builtAt: new Date().toISOString(),
    }) + '\n',
  );
  // Prove native modules load using the bundled runtime, rather than the system Node.
  await run(
    join(staging, 'runtime', 'node.exe'),
    [
      '-e',
      "require('@signalapp/sqlcipher'); require('sharp'); require('@napi-rs/canvas'); console.log('Native encryption and rendering modules loaded.');",
    ],
    { cwd: app, env: buildEnv },
  );
  for (const path of ['.temp', '.build-vault']) {
    const absolute = join(staging, path);
    insideOutput(absolute);
    await rm(absolute, { recursive: true, force: true });
  }
  let previous;
  if (existsSync(destination)) {
    insideOutput(destination);
    if (!existsSync(join(destination, marker)))
      throw new Error(
        'dist/windows/VaultSpace is not a generated release. Move it before rebuilding.',
      );
    previous = join(outputRoot, `.previous-${Date.now()}`);
    await moveRelease(destination, previous);
  }
  try {
    await moveRelease(staging, destination);
  } catch (error) {
    if (previous) await moveRelease(previous, destination);
    throw error;
  }
  if (previous) {
    insideOutput(previous);
    await rm(previous, { recursive: true, maxRetries: 5, retryDelay: 500 });
  }
  const exe = await stat(join(destination, 'VaultSpace.exe'));
  console.log(
    `\nReady: ${join(destination, 'VaultSpace.exe')} (${exe.size} bytes)`,
  );
  console.log(
    `Vault data: ${join(project, 'vaultspace-data')} (outside the generated release).`,
  );
  console.log(
    'Run npm run test:windows to verify the packaged launcher and encrypted upload lifecycle.',
  );
} catch (error) {
  insideOutput(staging);
  if (existsSync(join(staging, marker)))
    console.error(`Completed package preserved for recovery: ${staging}`);
  else await rm(staging, { recursive: true, force: true });
  throw error;
}
