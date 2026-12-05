import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, readFile, readdir } from 'node:fs/promises';
import { dirname, join, resolve, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

const project = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const release = join(
  project,
  'dist',
  'windows',
  process.argv.includes('--phone') ? 'VaultSpace-Phone' : 'VaultSpace',
);
const temporaryRoot = join(project, '.vaultspace');
await mkdir(temporaryRoot, { recursive: true });
const temporary = await mkdtemp(join(temporaryRoot, 'windows-smoke-'));
const port = String(35000 + Math.floor(Math.random() * 1000));
const origin = 'http://127.0.0.1:' + port;
let server;
let output = '';
async function runExe(args) {
  const child = spawn(join(release, 'VaultSpace.exe'), args, {
    windowsHide: true,
    stdio: 'pipe',
  });
  let messages = '';
  child.stdout.on('data', (data) => {
    messages += data;
  });
  child.stderr.on('data', (data) => {
    messages += data;
  });
  const [code] = await once(child, 'exit');
  assert.equal(code, 0, 'Launcher smoke test failed: ' + messages);
}
try {
  if (!process.argv.includes('--server-only')) {
    await runExe([
      '--smoke-test',
      '--data-dir',
      join(temporary, 'exe-vault'),
      '--port',
      port,
    ]);
    console.log(
      'PASS: actual VaultSpace.exe starts and stops its packaged server without a browser.',
    );
    await assert.rejects(
      fetch(origin + '/api/vault'),
      'No orphan server after launcher exit.',
    );
  } else {
    console.log(
      'Launcher execution not tested (--server-only). Testing the packaged server directly.',
    );
  }

  const vault = join(temporary, 'vault');
  server = spawn(join(release, 'runtime', 'node.exe'), ['server.js'], {
    cwd: join(release, 'app'),
    windowsHide: true,
    stdio: 'pipe',
    env: {
      ...process.env,
      VAULTSPACE_MODE: 'local',
      VAULTSPACE_HOME: vault,
      VAULTSPACE_DEPLOYMENT: '',
      VERCEL: '',
      NETLIFY: '',
      AWS_EXECUTION_ENV: '',
      AWS_LAMBDA_FUNCTION_NAME: '',
      K_SERVICE: '',
      RAILWAY_PROJECT_ID: '',
      RENDER_SERVICE_ID: '',
      FLY_APP_NAME: '',
      WEBSITE_INSTANCE_ID: '',
      DATABASE_URL: '',
      HOSTNAME: '127.0.0.1',
      PORT: port,
      NODE_ENV: 'production',
      NODE_OPTIONS: '',
      NODE_PATH: '',
      NEXT_TELEMETRY_DISABLED: '1',
      TEMP: temporary,
      TMP: temporary,
    },
  });
  server.stdout.on('data', (data) => {
    output += data;
  });
  server.stderr.on('data', (data) => {
    output += data;
  });
  let ready = false;
  for (let i = 0; i < 200; i++) {
    if (server.exitCode !== null) throw new Error(output);
    try {
      if ((await fetch(origin + '/api/vault')).ok) {
        ready = true;
        break;
      }
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.ok(ready, output);
  let cookie = '';
  async function api(path, body) {
    const response = await fetch(origin + path, {
      method: body === undefined ? 'GET' : 'POST',
      redirect: 'manual',
      headers: {
        Cookie: cookie,
        Origin: origin,
        'Content-Type': 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (response.headers.get('set-cookie'))
      cookie = response.headers.get('set-cookie').split(';')[0];
    return response;
  }
  const status = await (await api('/api/vault')).json();
  assert.equal(status.mode, 'local');
  assert.equal(status.initialized, false);
  assert.equal((await api('/login')).status, 200);
  const password = randomBytes(24).toString('hex');
  const setup = await api('/api/vault', {
    action: 'setup',
    password,
    confirmation: password,
    name: 'Packaged Test Owner',
    email: 'package@localhost.test',
  });
  assert.equal(setup.status, 200, await setup.clone().text());
  const bytes = Buffer.from(
    'Packaged encrypted content ' + randomBytes(24).toString('hex'),
  );
  const create = await api('/api/uploads', {
    action: 'create',
    name: 'private-package.txt',
    mime: 'text/plain',
    size: bytes.length,
    folderId: null,
    duplicatePolicy: 'keep',
  });
  assert.equal(create.status, 200, await create.clone().text());
  const upload = await create.json();
  const put = await fetch(origin + upload.url, {
    method: 'PUT',
    headers: { Cookie: cookie, Origin: origin },
    body: bytes,
  });
  assert.equal(put.status, 204, await put.text());
  const complete = await api('/api/uploads', {
    action: 'complete',
    id: upload.id,
  });
  assert.equal(complete.status, 200, await complete.clone().text());
  const content = await api(`/api/files/${upload.fileId}/download`);
  assert.equal(content.status, 200, await content.clone().text());
  assert.deepEqual(Buffer.from(await content.arrayBuffer()), bytes);
  assert.notEqual(
    (await readFile(join(vault, 'data', 'database')))
      .subarray(0, 16)
      .toString(),
    'SQLite format 3\0',
  );
  for (const entry of await readdir(join(vault, 'data', 'objects'))) {
    assert.match(entry, /^[a-f0-9-]{36}$/);
    assert.equal(
      (await readFile(join(vault, 'data', 'objects', entry))).includes(bytes),
      false,
    );
  }
  console.log(
    'PASS: bundled Node + SQLCipher + encrypted UUID files; setup/upload/download all work on D:.',
  );
  await api('/api/vault', { action: 'lock' });
  assert.equal((await api('/api/settings')).status, 401);
  const wrong = await api('/api/vault', {
    action: 'unlock',
    password: 'incorrect password',
  });
  assert.equal(wrong.ok, false);
  assert.match((await wrong.json()).error.message, /Incorrect master password/);
  assert.equal((await api('/api/settings')).status, 401);
  const unlocked = await api('/api/vault', { action: 'unlock', password });
  assert.equal(unlocked.status, 200, await unlocked.clone().text());
  assert.equal((await api('/api/settings')).status, 200);
  console.log(
    'PASS: packaged vault locks, rejects incorrect passwords, and unlocks again.',
  );
} finally {
  if (server && server.exitCode === null) {
    const exited = once(server, 'exit');
    server.kill();
    await exited;
  }
  const rel = relative(temporaryRoot, temporary);
  if (rel && !rel.startsWith('..') && !isAbsolute(rel))
    await rm(temporary, { recursive: true, force: true });
}
