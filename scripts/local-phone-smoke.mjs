import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { request } from 'node:https';
import { mkdtemp, readFile, rm, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';
import { networkAddress } from './local-network.mjs';
import { X509Certificate } from 'node:crypto';

const project = resolve(import.meta.dirname, '..');
const release = join(project, 'dist', 'windows', 'VaultSpace-Phone');
const temporaryRoot = join(project, '.vaultspace');
await mkdir(temporaryRoot, { recursive: true });
const root = await mkdtemp(join(temporaryRoot, 'phone-smoke-'));
const address = networkAddress();
assert.ok(
  address,
  'Connect to private Wi-Fi before running the phone smoke test.',
);
const port = 36000 + Math.floor(Math.random() * 1000);
const origin = `http://127.0.0.1:${port}`;
const mobile = `https://${address.address}:${port + 1}`;
const env = {
  ...process.env,
  PORT: String(port),
  VAULTSPACE_HOME: root,
  VAULTSPACE_PHONE_ADDRESS: address.address,
  VAULTSPACE_PHONE_ACCESS: '1',
  VAULTSPACE_PHONE_PORT: String(port + 1),
};
for (const name of [
  'DATABASE_URL',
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
  env[name] = '';
const server = spawn(
  join(release, 'runtime', 'node.exe'),
  ['local-server.mjs'],
  {
    cwd: join(release, 'app'),
    env,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  },
);
let output = '';
server.stdout.on('data', (data) => {
  output += data;
});
server.stderr.on('data', (data) => {
  output += data;
});
let laptopCookie = '',
  phoneCookie = '';
let ca;
const password = 'isolated mobile smoke-test password';
async function laptop(path, body) {
  const response = await fetch(origin + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      origin,
      cookie: laptopCookie,
      'content-type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'manual',
  });
  const cookie = response.headers.get('set-cookie');
  if (cookie) laptopCookie = cookie.split(';')[0];
  return response;
}
function phone(path, body) {
  return new Promise((resolve, reject) => {
    const req = request(
      mobile + path,
      {
        ca,
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          origin: mobile,
          cookie: phoneCookie,
          'content-type': 'application/json',
        },
      },
      (response) => {
        const chunks = [];
        response.on('data', (chunk) => chunks.push(chunk));
        response.on('end', () => {
          const text = Buffer.concat(chunks).toString();
          if (response.headers['set-cookie'])
            phoneCookie = response.headers['set-cookie'][0].split(';')[0];
          resolve({
            status: response.statusCode,
            headers: response.headers,
            text,
            json: () => JSON.parse(text),
          });
        });
      },
    );
    req.on('error', reject);
    if (body !== undefined) req.write(JSON.stringify(body));
    req.end();
  });
}
try {
  let ready = false;
  for (let i = 0; i < 150; i++) {
    if (server.exitCode !== null) throw new Error(output);
    try {
      if ((await laptop('/api/vault')).ok) {
        ready = true;
        break;
      }
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  assert.ok(ready, output);
  ca = new X509Certificate(
    await readFile(join(root, 'runtime', 'tls', 'phone-ca.cer')),
  ).toString();
  assert.equal(
    (
      await laptop('/api/vault', {
        action: 'setup',
        password,
        confirmation: password,
        name: 'Phone Smoke Owner',
        email: 'phone@example.test',
      })
    ).status,
    200,
  );
  const unlocked = await phone('/api/vault', { action: 'unlock', password });
  assert.equal(unlocked.status, 200, unlocked.text);
  assert.match(unlocked.headers['set-cookie'][0], /; Secure/);
  assert.equal(
    (await phone('/api/settings')).json().user.name,
    'Phone Smoke Owner',
  );
  assert.equal(
    (await phone('/gallery')).status,
    200,
    'Gallery renders through trusted HTTPS',
  );
  assert.equal((await phone('/settings?section=security')).status, 200);
  assert.equal((await phone('/api/vault?certificate=1')).status, 403);
  assert.equal(
    (await phone('/api/vault', { action: 'initialize-local' })).status,
    403,
  );
  assert.equal((await laptop('/api/auth/sign-out', {})).status, 200);
  assert.equal(
    (await phone('/api/settings')).status,
    200,
    'Laptop sign-out leaves phone connected',
  );
  assert.equal((await laptop('/api/settings')).status, 401);
  assert.equal(
    (await laptop('/api/vault', { action: 'unlock', password })).status,
    200,
  );
  assert.equal((await phone('/api/auth/sign-out', {})).status, 200);
  assert.equal(
    (await laptop('/api/settings')).status,
    200,
    'Phone sign-out leaves laptop connected',
  );
  assert.equal((await phone('/api/settings')).status, 401);
  assert.equal(
    (await phone('/api/vault', { action: 'unlock', password })).status,
    200,
  );
  assert.equal((await laptop('/api/vault', { action: 'lock' })).status, 200);
  assert.equal((await phone('/api/settings')).status, 401);
  assert.equal((await laptop('/api/settings')).status, 401);
  console.log(
    'PASS: packaged HTTPS, trusted CA, Secure cookies, Gallery SSR, independent device sign-out, and lock-all.',
  );
} finally {
  const exited = once(server, 'exit');
  if (server.connected) server.send('shutdown');
  if (server.exitCode === null) await exited;
  await rm(root, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 200,
  });
}
