import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  captureVideoFrame,
  ensureVideoThumbnail,
} from '../src/lib/video-thumbnail';

test('local direct video links capture through the authenticated source and upload the frame; hosted/cloud links are skipped', async () => {
  const originalDocument = Object.getOwnPropertyDescriptor(
    globalThis,
    'document',
  );
  const originalMedia = Object.getOwnPropertyDescriptor(
    globalThis,
    'HTMLMediaElement',
  );
  const originalFetch = globalThis.fetch;
  const decoded: { url: string; cors: string }[] = [];
  const uploaded: string[] = [];
  class Video extends EventTarget {
    src = '';
    crossOrigin = '';
    muted = false;
    playsInline = false;
    preload = '';
    videoWidth = 640;
    videoHeight = 360;
    duration = 10;
    readyState = 2;
    error = null;
    set currentTime(_value: number) {
      queueMicrotask(() => this.dispatchEvent(new Event('seeked')));
    }
    load() {
      if (this.src) {
        decoded.push({ url: this.src, cors: this.crossOrigin });
        queueMicrotask(() => this.dispatchEvent(new Event('loadedmetadata')));
      }
    }
    pause() {}
    removeAttribute(name: string) {
      if (name === 'src') this.src = '';
    }
  }
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      createElement: (name: string) =>
        name === 'video'
          ? new Video()
          : {
              width: 0,
              height: 0,
              getContext: () => ({
                drawImage: (video: Video) =>
                  assert.equal(
                    video.crossOrigin,
                    video.src.startsWith('https:') ? 'anonymous' : '',
                  ),
              }),
              toBlob: (done: (blob: Blob) => void) =>
                done(new Blob(['frame'], { type: 'image/jpeg' })),
            },
    },
  });
  Object.defineProperty(globalThis, 'HTMLMediaElement', {
    configurable: true,
    value: { HAVE_CURRENT_DATA: 2 },
  });
  globalThis.fetch = async (input, options) => {
    uploaded.push(String(input));
    assert.equal(options?.method, 'POST');
    assert.equal((options?.body as Blob).type, 'image/jpeg');
    return new Response(null, { status: 200 });
  };
  try {
    const url = 'https://developer.mozilla.org/shared-assets/videos/flower.mp4';
    const frame = await captureVideoFrame(url);
    assert.deepEqual(
      { width: frame.width, height: frame.height },
      { width: 640, height: 360 },
    );
    assert.deepEqual(decoded, [{ url, cors: 'anonymous' }]);
    const file = {
      id: 'linked-video',
      originalFilename: 'flower.mp4',
      mimeType: 'video/mp4',
      externalMedia: { kind: 'video' as const, url },
    };
    assert.equal(
      await ensureVideoThumbnail(file),
      false,
      'cloud links do not opt into local thumbnail storage',
    );
    assert.equal(
      await ensureVideoThumbnail({ ...file, canCaptureThumbnail: true }),
      true,
    );
    assert.equal(decoded.length, 2);
    assert.deepEqual(decoded[1], {
      url: '/api/files/linked-video/content?capture=1',
      cors: '',
    });
    assert.match(
      uploaded[0],
      /^\/api\/files\/linked-video\/thumbnail\?width=640&height=360$/,
    );
    assert.equal(
      await ensureVideoThumbnail({
        ...file,
        canCaptureThumbnail: true,
        hasThumbnail: true,
      }),
      false,
    );
    assert.equal(
      await ensureVideoThumbnail({
        ...file,
        id: 'hosted-video',
        canCaptureThumbnail: true,
        externalMedia: {
          kind: 'embed',
          url: 'https://www.youtube.com/embed/YE7VzlLtp-4',
        },
      }),
      false,
    );
    assert.equal(uploaded.length, 1);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalDocument)
      Object.defineProperty(globalThis, 'document', originalDocument);
    else Reflect.deleteProperty(globalThis, 'document');
    if (originalMedia)
      Object.defineProperty(globalThis, 'HTMLMediaElement', originalMedia);
    else Reflect.deleteProperty(globalThis, 'HTMLMediaElement');
  }
});
