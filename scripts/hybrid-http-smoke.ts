import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, isAbsolute } from 'node:path';
import assert from 'node:assert/strict';
const root = await mkdtemp(join(tmpdir(), 'vaultspace-http-'));
const port = String(32000 + Math.floor(Math.random() * 10000)),
  origin = `http://127.0.0.1:${port}`;
const server = spawn(
  process.execPath,
  [
    'node_modules/next/dist/bin/next',
    'start',
    '--hostname',
    '127.0.0.1',
    '--port',
    port,
  ],
  {
    env: {
      ...process.env,
      VAULTSPACE_HOME: root,
      VAULTSPACE_MODE: 'local',
      VAULTSPACE_DEPLOYMENT: '',
      DATABASE_URL: '',
      VERCEL: '',
      NETLIFY: '',
      AWS_LAMBDA_FUNCTION_NAME: '',
      AWS_EXECUTION_ENV: '',
      K_SERVICE: '',
      RAILWAY_PROJECT_ID: '',
      RENDER_SERVICE_ID: '',
      FLY_APP_NAME: '',
      WEBSITE_INSTANCE_ID: '',
    },
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  },
);
let output = '';
server.stdout.on('data', (chunk) => {
  output += chunk;
});
server.stderr.on('data', (chunk) => {
  output += chunk;
});
let cookie = '';
async function api(path: string, body?: unknown) {
  const response = await fetch(origin + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      Origin: origin,
      Cookie: cookie,
      'Content-Type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'manual',
  });
  const set = response.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0];
  return response;
}
try {
  let ready = false;
  for (let i = 0; i < 100; i++) {
    if (server.exitCode !== null) throw new Error(output);
    try {
      const response = await fetch(origin + '/api/vault');
      if (response.ok) {
        ready = true;
        break;
      }
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  assert.ok(ready, 'Server did not become ready: ' + output);
  const login = await fetch(origin + '/login', { redirect: 'manual' });
  assert.equal(login.status, 200, 'Local mode renders directly at /login');
  const loginHTML = await login.text();
  assert.match(loginHTML, /class="login"/);
  assert.match(loginHTML, /class="login-intro"/);
  assert.match(loginHTML, /class="login-form"/);
  const legacyUnlock = await fetch(origin + '/unlock', { redirect: 'manual' });
  assert.equal(
    legacyUnlock.status,
    404,
    '/unlock no longer exists or redirects',
  );
  assert.equal(legacyUnlock.headers.get('location'), null);
  const setup = await api('/api/vault', {
    action: 'setup',
    password: 'http smoke master password',
    confirmation: 'http smoke master password',
    name: 'HTTP Owner',
    email: 'http@localhost.test',
  });
  assert.equal(setup.status, 200, await setup.clone().text());
  assert.ok(cookie.startsWith('vaultspace_local='));
  const home = await fetch(origin + '/', {
    headers: { Cookie: cookie },
    redirect: 'manual',
  });
  assert.equal(home.status, 200, await home.clone().text());
  const settings = await api('/api/settings');
  assert.equal(settings.status, 200, await settings.clone().text());
  assert.equal((await settings.json()).user.name, 'HTTP Owner');
  const settingsPage = await fetch(origin + '/settings?section=storage', {
    headers: { Cookie: cookie },
  });
  assert.equal(settingsPage.status, 200);
  const bytes = Buffer.from('production route encrypted upload');
  const created = await api('/api/uploads', {
    action: 'create',
    name: 'private.txt',
    mime: 'text/plain',
    size: bytes.length,
    folderId: null,
    duplicatePolicy: 'keep',
  });
  assert.equal(created.status, 200, await created.clone().text());
  const upload = await created.json();
  const put = await fetch(origin + upload.url, {
    method: 'PUT',
    headers: { Origin: origin, Cookie: cookie },
    body: bytes,
  });
  assert.equal(put.status, 204, await put.text());
  const completed = await api('/api/uploads', {
    action: 'complete',
    id: upload.id,
  });
  assert.equal(completed.status, 200, await completed.clone().text());
  const download = await fetch(
    origin + `/api/files/${upload.fileId}/download`,
    { headers: { Cookie: cookie } },
  );
  assert.equal(download.status, 200, await download.clone().text());
  assert.equal(await download.text(), bytes.toString());
  const detailPage = await fetch(origin + `/files/${upload.fileId}`, {
    headers: { Cookie: cookie },
  });
  assert.equal(detailPage.status, 200, await detailPage.clone().text());
  const range = await fetch(origin + `/api/files/${upload.fileId}/content`, {
    headers: { Cookie: cookie, Range: 'bytes=2-8' },
  });
  assert.equal(range.status, 206);
  assert.equal(await range.text(), bytes.subarray(2, 9).toString());
  const invalidSwitch = await api('/api/vault', {
    action: 'switch',
    target: 'cloud',
    acknowledged: true,
    confirmation: 'wrong phrase',
    password: 'http smoke master password',
  });
  assert.equal(invalidSwitch.status, 400, await invalidSwitch.clone().text());
  const lock = await api('/api/vault', { action: 'lock' });
  assert.equal(lock.status, 200, await lock.clone().text());
  assert.equal((await api('/api/settings')).status, 401);
  const lockedHome = await fetch(origin + '/', { redirect: 'manual' });
  assert.equal(lockedHome.status, 307);
  assert.equal(
    new URL(lockedHome.headers.get('location')!, origin).pathname,
    '/login',
  );
  const unlock = await api('/api/vault', {
    action: 'unlock',
    password: 'http smoke master password',
  });
  assert.equal(unlock.status, 200, await unlock.clone().text());
  assert.equal((await api('/api/settings')).status, 200);
  assert.ok(
    (await readdir(join(root, 'data', 'objects'))).every((name) =>
      /^[a-f0-9-]{36}$/.test(name),
    ),
  );
  console.log(
    'Production HTTP smoke passed: setup, SSR, settings, encrypted upload/download, range, reset confirmation, lock, unlock.',
  );
} catch (error) {
  console.error(output);
  throw error;
} finally {
  server.kill();
  await once(server, 'exit').catch(() => {});
  const rel = relative(tmpdir(), root);
  assert.ok(rel && !rel.startsWith('..') && !isAbsolute(rel));
  await rm(root, { recursive: true, force: true });
}
