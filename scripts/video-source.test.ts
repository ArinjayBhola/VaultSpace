import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import type { IncomingMessage } from 'node:http';
import { videoThumbnailSource } from '../src/persistence/local/video-source';
import {
  openPublicResource,
  RemoteMediaHttpError,
} from '../src/lib/remote-media';

function incoming(
  statusCode: number,
  headers: Record<string, string>,
  bytes = Buffer.from('video frame bytes'),
) {
  return Object.assign(Readable.from([bytes]), {
    statusCode,
    headers,
  }) as IncomingMessage;
}
const file = (url: string) => ({
  mimeType: 'video/mp4',
  externalMedia: { kind: 'video' as const, url },
});

test('saved videos on different hosts stream same-origin ranges without forwarding cookies', async () => {
  for (const url of [
    'https://cdn-one.example/path/clip.mp4',
    'https://cdn-two.example/key=signature/file.mp4?token=abc',
  ]) {
    let response: IncomingMessage | undefined;
    const proxy = await videoThumbnailSource(
      new Request('http://localhost:3000/api/files/id/content?capture=1', {
        headers: {
          Range: 'bytes=100-',
          Cookie: 'vaultspace_local=private',
          Authorization: 'private',
        },
      }),
      file(url),
      async (target, signal, accept, range) => {
        assert.equal(target, url);
        assert.equal(signal?.aborted, false);
        assert.equal(accept, 'video/*, application/octet-stream');
        assert.equal(range, 'bytes=100-8388707');
        response = incoming(206, {
          'content-type': 'video/mp4',
          'content-range': 'bytes 100-116/1000',
          'content-length': '17',
          'set-cookie': 'remote=private',
        });
        return { response, url: new URL(url) };
      },
    );
    assert.equal(proxy.status, 206);
    assert.equal(proxy.headers.get('content-range'), 'bytes 100-116/1000');
    assert.equal(proxy.headers.get('cache-control'), 'private, no-store');
    assert.equal(proxy.headers.get('set-cookie'), null);
    assert.equal(await proxy.text(), 'video frame bytes');
    assert.equal(response?.destroyed, true);
  }
});

test('preview requests reject malformed ranges and source error pages', async () => {
  for (const range of ['bytes=5-1', 'bytes=0-1,5-6', 'bytes=-10']) {
    const response = await videoThumbnailSource(
      new Request('http://localhost/api/files/id/content', {
        headers: { Range: range },
      }),
      file('https://example.com/video.mp4'),
      async () => {
        throw new Error('Must not fetch');
      },
    );
    assert.equal(response.status, 416);
  }
  const upstream = incoming(200, { 'content-type': 'text/html' });
  await assert.rejects(
    videoThumbnailSource(
      new Request('http://localhost/api/files/id/content'),
      file('https://example.com/expired.mp4'),
      async () => ({
        response: upstream,
        url: new URL('https://example.com/login'),
      }),
    ),
    /supported video/,
  );
  assert.equal(upstream.destroyed, true);
  const unavailable = await videoThumbnailSource(
    new Request('http://localhost/api/files/id/content'),
    file('https://example.com/video.mp4'),
    async () => {
      throw new RemoteMediaHttpError(416);
    },
  );
  assert.equal(unavailable.status, 416);
});

test('preview accepts small servers without range support and refuses oversized transfers', async () => {
  const request = new Request('http://localhost/api/files/id/content');
  const direct = file('https://example.com/video.mp4');
  const proxy = await videoThumbnailSource(request, direct, async () => ({
    response: incoming(200, { 'content-type': 'application/octet-stream' }),
    url: new URL(direct.externalMedia.url),
  }));
  assert.equal(proxy.status, 200);
  assert.equal(proxy.headers.get('content-type'), 'video/mp4');
  assert.equal(await proxy.text(), 'video frame bytes');
  const large = incoming(200, {
    'content-type': 'video/mp4',
    'content-length': String(65 * 1024 * 1024),
  });
  await assert.rejects(
    videoThumbnailSource(request, direct, async () => ({
      response: large,
      url: new URL(direct.externalMedia.url),
    })),
    /supported video/,
  );
  assert.equal(large.destroyed, true);
});

test('public resource reads reject private destinations and unsupported schemes before connecting', async () => {
  for (const url of [
    'http://127.0.0.1/video.mp4',
    'http://192.168.1.1/video.mp4',
    'http://[::1]/video.mp4',
    'file:///video.mp4',
  ]) {
    await assert.rejects(
      openPublicResource(
        url,
        AbortSignal.timeout(1000),
        'video/*',
        'bytes=0-1023',
      ),
      /public|HTTP/,
    );
  }
});
