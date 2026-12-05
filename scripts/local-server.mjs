import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import {
  networkAddress,
  phoneCertificate,
  phoneGateway,
} from './local-network.mjs';

const directory = dirname(fileURLToPath(import.meta.url));
const packaged = existsSync(join(directory, 'server.js'));
const project = packaged ? directory : resolve(directory, '..');
const backendPort = Number(process.env.PORT || 43127);
const phonePort = Number(process.env.VAULTSPACE_PHONE_PORT || backendPort + 1);
if (
  ![backendPort, phonePort].every(
    (n) => Number.isInteger(n) && n >= 1024 && n <= 65535,
  ) ||
  backendPort === phonePort
)
  throw new Error('Choose two different ports from 1024 to 65535.');
const root = resolve(
  process.env.VAULTSPACE_HOME ||
    (process.platform === 'win32'
      ? join(
          process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'),
          'VaultSpace',
        )
      : join(homedir(), '.local', 'share', 'vaultspace')),
);
const address =
  process.env.VAULTSPACE_PHONE_ACCESS === '0'
    ? undefined
    : networkAddress(process.env.VAULTSPACE_PHONE_ADDRESS);
const env = {
  ...process.env,
  VAULTSPACE_MODE: 'local',
  VAULTSPACE_HOME: root,
  HOSTNAME: '127.0.0.1',
  PORT: String(backendPort),
  VAULTSPACE_MOBILE_ORIGIN: '',
  VAULTSPACE_GATEWAY_TOKEN: '',
  VAULTSPACE_CERT_FINGERPRINT: '',
};
let gateway;
if (address) {
  const certificate = await phoneCertificate(root, address.address);
  env.VAULTSPACE_MOBILE_ORIGIN = `https://${address.address}:${phonePort}`;
  env.VAULTSPACE_GATEWAY_TOKEN = randomBytes(32).toString('hex');
  env.VAULTSPACE_CERT_FINGERPRINT = certificate.fingerprint;
  gateway = phoneGateway({
    ...certificate,
    address: address.address,
    netmask: address.netmask,
    port: phonePort,
    backendPort,
    token: env.VAULTSPACE_GATEWAY_TOKEN,
  });
  await new Promise((resolve, reject) => {
    gateway.once('error', reject);
    gateway.listen(phonePort, address.address, resolve);
  });
  console.log(
    `Phone: ${env.VAULTSPACE_MOBILE_ORIGIN} (install the certificate from Settings > Security first)`,
  );
} else
  console.log('Phone access is off: no private network address is available.');
const child = spawn(
  process.execPath,
  packaged
    ? ['server.js']
    : [
        'node_modules/next/dist/bin/next',
        'start',
        '--hostname',
        '127.0.0.1',
        '--port',
        String(backendPort),
      ],
  { cwd: project, env, windowsHide: true, stdio: 'inherit' },
);
function stop() {
  gateway?.closeAllConnections();
  gateway?.close();
  child.kill();
}
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
process.on('message', (message) => {
  if (message === 'shutdown') stop();
});
if (process.connected) process.once('disconnect', stop);
child.once('error', (error) => {
  console.error(error.message);
  stop();
  process.exitCode = 1;
});
child.once('exit', (code) => {
  gateway?.closeAllConnections();
  gateway?.close();
  process.exitCode = code ?? 1;
  if (process.connected) process.disconnect();
});
