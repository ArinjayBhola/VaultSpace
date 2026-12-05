import { networkInterfaces, userInfo } from 'node:os';
import { createServer } from 'node:https';
import { request as httpRequest } from 'node:http';
import { X509Certificate } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import selfsigned from 'selfsigned';

export function privateIPv4(ip) {
  const bytes = ip?.split('.').map(Number);
  return (
    bytes?.length === 4 &&
    bytes.every((n) => Number.isInteger(n) && n >= 0 && n <= 255) &&
    (bytes[0] === 10 ||
      (bytes[0] === 172 && bytes[1] >= 16 && bytes[1] <= 31) ||
      (bytes[0] === 192 && bytes[1] === 168))
  );
}
export function sameSubnet(remote, address, mask) {
  remote = remote?.replace(/^::ffff:/, '');
  return (
    privateIPv4(remote) &&
    remote
      .split('.')
      .every(
        (n, i) =>
          (Number(n) & Number(mask.split('.')[i])) ===
          (Number(address.split('.')[i]) & Number(mask.split('.')[i])),
      )
  );
}
export function networkAddress(preferred) {
  const addresses = Object.values(networkInterfaces())
    .flat()
    .filter(
      (a) => a && !a.internal && a.family === 'IPv4' && privateIPv4(a.address),
    );
  if (preferred && !addresses.some((a) => a.address === preferred))
    throw new Error(
      'PhoneAddress must be a private IPv4 address assigned to this laptop.',
    );
  return preferred
    ? addresses.find((a) => a.address === preferred)
    : addresses[0];
}

export async function phoneCertificate(root, address) {
  const directory = join(root, 'runtime', 'tls');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  if (process.platform === 'win32') {
    const user = `${process.env.USERDOMAIN}\\${userInfo().username}`;
    execFileSync(
      'icacls.exe',
      [
        directory,
        '/inheritance:r',
        '/grant:r',
        `${user}:(OI)(CI)F`,
        '*S-1-5-18:(OI)(CI)F',
      ],
      { windowsHide: true, stdio: 'pipe' },
    );
  }
  const caPath = join(directory, 'ca.json');
  let ca;
  try {
    ca = JSON.parse(await readFile(caPath, 'utf8'));
    if (
      Date.parse(new X509Certificate(ca.cert).validTo) <
      Date.now() + 86400000
    )
      throw new Error(
        'The phone certificate authority expired. Remove runtime/tls after stopping VaultSpace and pair your phone again.',
      );
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    ca = await selfsigned.generate(
      [{ name: 'commonName', value: 'VaultSpace Phone Access CA' }],
      {
        algorithm: 'sha256',
        keySize: 2048,
        notAfterDate: new Date(Date.now() + 5 * 365 * 86400000),
        extensions: [
          {
            name: 'basicConstraints',
            cA: true,
            pathLenConstraint: 0,
            critical: true,
          },
          {
            name: 'keyUsage',
            keyCertSign: true,
            cRLSign: true,
            critical: true,
          },
        ],
      },
    );
    await writeFile(caPath, JSON.stringify(ca), { mode: 0o600, flag: 'wx' });
  }
  const authority = new X509Certificate(ca.cert);
  await writeFile(join(directory, 'phone-ca.cer'), authority.raw, {
    mode: 0o600,
  });
  const leafPath = join(directory, `server-${address}.json`);
  let leaf;
  try {
    leaf = JSON.parse(await readFile(leafPath, 'utf8'));
    const certificate = new X509Certificate(leaf.cert);
    if (
      !certificate.checkIP(address) ||
      Date.parse(certificate.validTo) < Date.now() + 86400000
    )
      leaf = undefined;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  if (!leaf) {
    leaf = await selfsigned.generate([{ name: 'commonName', value: address }], {
      algorithm: 'sha256',
      keySize: 2048,
      ca: { key: ca.private, cert: ca.cert },
      notAfterDate: new Date(Date.now() + 365 * 86400000),
      extensions: [
        { name: 'basicConstraints', cA: false, critical: true },
        {
          name: 'keyUsage',
          digitalSignature: true,
          keyEncipherment: true,
          critical: true,
        },
        { name: 'extKeyUsage', serverAuth: true },
        { name: 'subjectAltName', altNames: [{ type: 7, ip: address }] },
      ],
    });
    await writeFile(leafPath, JSON.stringify(leaf), { mode: 0o600 });
  }
  return {
    key: leaf.private,
    cert: leaf.cert.trim() + '\n' + ca.cert.trim() + '\n',
    fingerprint: authority.fingerprint256,
  };
}

export function phoneGateway({
  address,
  netmask,
  port,
  backendPort,
  token,
  key,
  cert,
}) {
  const host = `${address}:${port}`;
  const server = createServer(
    { key, cert, minVersion: 'TLSv1.2' },
    (request, response) => {
      if (
        !sameSubnet(request.socket.remoteAddress, address, netmask) ||
        request.headers.host !== host ||
        !request.url.startsWith('/') ||
        request.url.startsWith('//') ||
        (request.headers.origin &&
          request.headers.origin !== `https://${host}`) ||
        request.headers['sec-fetch-site'] === 'cross-site'
      ) {
        response
          .writeHead(403, { 'Cache-Control': 'no-store' })
          .end('Use your VaultSpace address on the same Wi-Fi network.');
        return;
      }
      const headers = { ...request.headers };
      for (const name of Object.keys(headers))
        if (
          name.startsWith('x-forwarded-') ||
          name.startsWith('x-vaultspace-') ||
          [
            'forwarded',
            'connection',
            'upgrade',
            'proxy-authorization',
          ].includes(name)
        )
          delete headers[name];
      headers.host = host;
      headers['x-vaultspace-gateway'] = token;
      headers['x-forwarded-proto'] = 'https';
      const upstream = httpRequest(
        {
          hostname: '127.0.0.1',
          port: backendPort,
          method: request.method,
          path: request.url,
          headers,
        },
        (result) => {
          response.writeHead(result.statusCode, {
            ...result.headers,
            'Cache-Control': 'no-store',
            'Referrer-Policy': 'no-referrer',
            'X-Content-Type-Options': 'nosniff',
          });
          result.pipe(response);
          result.on('error', () => response.destroy());
        },
      );
      upstream.on('error', () => {
        if (!response.headersSent)
          response.writeHead(502, { 'Cache-Control': 'no-store' });
        response.end('VaultSpace is starting or unavailable.');
      });
      request.on('aborted', () => upstream.destroy());
      response.on('close', () => upstream.destroy());
      request.pipe(upstream);
    },
  );
  server.headersTimeout = 30000;
  server.requestTimeout = 10 * 60_000;
  server.on('connection', (socket) => {
    if (!sameSubnet(socket.remoteAddress, address, netmask)) socket.destroy();
  });
  return server;
}
