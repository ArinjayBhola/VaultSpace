import { Readable } from 'node:stream';
import * as r2 from '@/lib/storage';
import type { ObjectStorage } from './types';
export const cloudStorage: ObjectStorage = {
  async head(key) {
    const object = await r2.headObject(key);
    return {
      size: object.ContentLength ?? 0,
      etag: object.ETag ?? '',
      mime: object.ContentType ?? 'application/octet-stream',
    };
  },
  async read(key, range) {
    const object = await r2.getObject(key, range);
    if (!object.Body) throw new Error('Object body missing.');
    return {
      size: object.ContentLength ?? 0,
      etag: object.ETag ?? '',
      mime: object.ContentType ?? 'application/octet-stream',
      contentRange: object.ContentRange,
      stream: object.Body.transformToWebStream(),
    };
  },
  async write(key, body, mime, size) {
    await r2.putObject(key, Readable.from(body), mime, size);
  },
  async remove(key) {
    await r2.deleteObject(key);
  },
};
