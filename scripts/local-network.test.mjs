import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { request } from 'node:https';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { checkServerIdentity } from 'node:tls';
import { randomBytes, X509Certificate } from 'node:crypto';
import {
  privateIPv4,
  sameSubnet,
  networkAddress,
  phoneCertificate,
  phoneGateway,
} from './local-network.mjs';

test('phone gateway restricts private addresses to the selected subnet', () => {
  assert.ok(privateIPv4('192.168.1.59'));
  assert.ok(privateIPv4('10.0.0.1'));
  for (const ip of ['127.0.0.1', '8.8.8.8', '169.254.1.1', '192.168.1.999'])
    assert.ok(!privateIPv4(ip));
  assert.ok(sameSubnet('::ffff:192.168.1.2', '192.168.1.59', '255.255.255.0'));
  assert.ok(!sameSubnet('192.168.2.2', '192.168.1.59', '255.255.255.0'));
});

test('trusted HTTPS streams ranges, strips forged headers, and rejects cross-origin access', async (t) => {
  const network = networkAddress();
  if (!network) return t.skip('No private network adapter');
  const root = await mkdtemp(join(tmpdir(), 'vaultspace-phone-'));
  let gateway;
  const backend = createServer((req, res) => {
    assert.equal(req.headers['x-vaultspace-gateway'], token);
    assert.equal(req.headers['x-forwarded-for'], undefined);
    assert.equal(req.headers.range, 'bytes=0-3');
    res.writeHead(206, {
      'Content-Range': 'bytes 0-3/8',
      'Content-Length': '4',
    });
    res.end('test');
  });
  const token = randomBytes(32).toString('hex');
  try {
    const certificate = await phoneCertificate(root, network.address);
    const ca = new X509Certificate(
      await readFile(join(root, 'runtime', 'tls', 'phone-ca.cer')),
    );
    assert.equal(certificate.fingerprint, ca.fingerprint256);
    assert.equal(
      (await phoneCertificate(root, network.address)).fingerprint,
      certificate.fingerprint,
      'trust survives restarts',
    );
    backend.listen(0, '127.0.0.1');
    await once(backend, 'listening');
    // Reserve an ephemeral port before constructing the exact Host allowlist.
    const reservation = createServer();
    reservation.listen(0, network.address);
    await once(reservation, 'listening');
    const port = reservation.address().port;
    await new Promise((resolve) => reservation.close(resolve));
    gateway = phoneGateway({
      ...certificate,
      address: network.address,
      netmask: network.netmask,
      port,
      backendPort: backend.address().port,
      token,
    });
    gateway.listen(port, network.address);
    await once(gateway, 'listening');
    const call = (headers = {}, trusted = true) =>
      new Promise((resolve, reject) => {
        const req = request(
          `https://${network.address}:${port}/api/files/test/content`,
          {
            ca: trusted ? ca.toString() : undefined,
            checkServerIdentity: (_hostname, cert) =>
              checkServerIdentity(network.address, cert),
            headers: {
              range: 'bytes=0-3',
              'x-vaultspace-gateway': 'forged',
              'x-forwarded-for': '8.8.8.8',
              ...headers,
            },
          },
          (res) => {
            let body = '';
            res.on('data', (chunk) => {
              body += chunk;
            });
            res.on('end', () =>
              resolve({ status: res.statusCode, headers: res.headers, body }),
            );
          },
        );
        req.on('error', reject);
        req.end();
      });
    await assert.rejects(call({}, false), /certificate|self.signed/i);
    const result = await call();
    assert.equal(result.status, 206);
    assert.equal(result.body, 'test');
    assert.equal(result.headers['cache-control'], 'no-store');
    assert.equal((await call({ origin: 'https://evil.example' })).status, 403);
    assert.equal((await call({ host: 'evil.example' })).status, 403);
  } finally {
    gateway?.closeAllConnections();
    if (gateway?.listening)
      await new Promise((resolve) => gateway.close(resolve));
    backend.closeAllConnections();
    if (backend.listening)
      await new Promise((resolve) => backend.close(resolve));
    await rm(root, { recursive: true, force: true });
  }
});
