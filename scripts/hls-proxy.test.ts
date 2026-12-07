import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import type { IncomingMessage } from 'node:http';
import { hlsProxyResponse } from '../src/persistence/local/hls-proxy';
import { HLS_VIDEO_MIME } from '../src/lib/linked-media';

const playlist =
  ' #EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="keys/key.bin"\n#EXTINF:4,\nsegments/seg-1.ts\n#EXTINF:4,\nhttps://cdn.example/seg-2.ts\n';
function response(
  statusCode: number,
  headers: Record<string, string>,
  body: string | Buffer,
) {
  return Object.assign(Readable.from([body]), {
    statusCode,
    headers,
  }) as IncomingMessage;
}

test('HLS proxy rewrites playlist keys and segments to authenticated local URLs', async () => {
  const source = 'https://video.example/path/master.m3u8';
  const proxy = await hlsProxyResponse(
    new Request('http://localhost/api/files/file-id/content?media=1'),
    { mimeType: HLS_VIDEO_MIME, externalMedia: { kind: 'video', url: source } },
    async (target, _signal, _accept, range) => {
      assert.equal(target, source);
      assert.equal(range, undefined);
      return {
        response: response(200, { 'content-type': HLS_VIDEO_MIME }, playlist),
        url: new URL(source),
      };
    },
  );
  assert.equal(proxy.status, 200);
  const body = await proxy.text();
  assert.match(
    body,
    /resource=https%3A%2F%2Fvideo\.example%2Fpath%2Fkeys%2Fkey\.bin/,
  );
  assert.match(
    body,
    /resource=https%3A%2F%2Fvideo\.example%2Fpath%2Fsegments%2Fseg-1\.ts/,
  );
  assert.match(body, /resource=https%3A%2F%2Fcdn\.example%2Fseg-2\.ts/);
});

test('HLS proxy streams segments with upstream content type and bounded response', async () => {
  const segment = await hlsProxyResponse(
    new Request(
      'http://localhost/api/files/file-id/content?hls=1&resource=https%3A%2F%2Fvideo.example%2Fpath%2Fseg.ts',
    ),
    {
      mimeType: HLS_VIDEO_MIME,
      externalMedia: {
        kind: 'video',
        url: 'https://video.example/path/master.m3u8',
      },
    },
    async (target, _signal, _accept, range) => {
      assert.equal(target, 'https://video.example/path/seg.ts');
      assert.equal(range, undefined);
      return {
        response: response(
          200,
          { 'content-type': 'video/mp2t', 'content-length': '3' },
          Buffer.from('ts!'),
        ),
        url: new URL(target),
      };
    },
  );
  assert.equal(segment.status, 200);
  assert.equal(segment.headers.get('content-type'), 'video/mp2t');
  assert.equal(await segment.text(), 'ts!');
});
