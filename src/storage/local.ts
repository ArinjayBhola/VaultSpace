import { open, rename, unlink, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { localRepository as repository } from '@/persistence/local/repository';
import { unlockedVault } from '@/security/local-session';
import { vaultPaths } from '@/runtime/config';
import {
  CHUNK_SIZE,
  HEADER_SIZE,
  objectHeader,
  headerSize,
  encryptChunk,
  decryptChunk,
} from './encrypted-format';
import type { ObjectMetadata, ObjectStorage } from './types';
type StoredObject = ObjectMetadata & { id: string; physical: string };
function metadata(key: string) {
  const result = repository.get<StoredObject>('object', key);
  if (!result)
    throw Object.assign(new Error('Object not found.'), { name: 'NoSuchKey' });
  if (!/^[a-f0-9-]{36}$/.test(result.physical))
    throw new Error('Invalid object identifier.');
  return result;
}
export const localStorage: ObjectStorage = {
  async head(key) {
    const { size, etag, mime } = metadata(key);
    return { size, etag, mime };
  },
  async write(key, body, mime, size) {
    const physical = randomUUID(),
      temporary = randomUUID(),
      paths = vaultPaths();
    await mkdir(paths.objects, { recursive: true, mode: 0o700 });
    const target = join(paths.objects, physical),
      pending = join(paths.objects, temporary);
    const file = await open(pending, 'wx', 0o600),
      header = objectHeader(size);
    let accepted = 0,
      index = 0,
      buffered = Buffer.alloc(0);
    try {
      await file.writeFile(header);
      for await (const bytes of body) {
        accepted += bytes.length;
        if (accepted > size) throw new Error('Upload exceeds expected size.');
        buffered = Buffer.concat([buffered, bytes]);
        while (buffered.length >= CHUNK_SIZE) {
          await file.writeFile(
            encryptChunk(
              unlockedVault().secret,
              physical,
              header,
              index++,
              buffered.subarray(0, CHUNK_SIZE),
            ),
          );
          buffered = buffered.subarray(CHUNK_SIZE);
        }
      }
      if (accepted !== size) throw new Error('Upload size does not match.');
      // Even empty objects have an authenticated record.
      if (buffered.length || !size)
        await file.writeFile(
          encryptChunk(
            unlockedVault().secret,
            physical,
            header,
            index,
            buffered,
          ),
        );
      await file.sync();
      await file.close();
      await rename(pending, target);
      const previous = repository.get<StoredObject>('object', key);
      repository.put('object', {
        id: key,
        physical,
        size,
        mime,
        etag: randomUUID(),
      });
      if (previous)
        await unlink(join(paths.objects, previous.physical)).catch(() => {});
    } catch (error) {
      await file.close().catch(() => {});
      await unlink(pending).catch(() => {});
      throw error;
    }
  },
  async read(key, range) {
    const item = metadata(key),
      path = join(vaultPaths().objects, item.physical);
    let start = 0,
      end = item.size - 1;
    if (range) {
      const match = /^bytes=(\d+)-(\d*)$/.exec(range);
      if (!match)
        throw Object.assign(new Error('Invalid byte range.'), { status: 416 });
      start = Number(match[1]);
      if (match[2]) end = Math.min(Number(match[2]), end);
      if (start > end || start >= item.size)
        throw Object.assign(new Error('Byte range is outside the object.'), {
          status: 416,
        });
    }
    const file = await open(path, 'r');
    const header = Buffer.alloc(HEADER_SIZE);
    try {
      await file.read(header, 0, HEADER_SIZE, 0);
      if (
        headerSize(header) !== item.size ||
        (await file.stat()).size !==
          HEADER_SIZE +
            item.size +
            Math.max(1, Math.ceil(item.size / CHUNK_SIZE)) * 16
      )
        throw new Error('Encrypted object is truncated or modified.');
    } catch (error) {
      await file.close();
      throw error;
    }
    const first = Math.floor(start / CHUNK_SIZE),
      last = Math.floor(Math.max(0, end) / CHUNK_SIZE);
    async function* chunks() {
      try {
        for (let index = first; index <= last; index++) {
          const plainSize = Math.min(
            CHUNK_SIZE,
            Math.max(0, item.size - index * CHUNK_SIZE),
          );
          const bytes = Buffer.alloc(plainSize + 16);
          const { bytesRead } = await file.read(
            bytes,
            0,
            bytes.length,
            HEADER_SIZE + index * (CHUNK_SIZE + 16),
          );
          if (bytesRead !== bytes.length)
            throw new Error('Encrypted object is truncated.');
          const plain = decryptChunk(
            unlockedVault().secret,
            item.physical,
            header,
            index,
            bytes,
          );
          yield plain.subarray(
            index === first ? start - index * CHUNK_SIZE : 0,
            index === last ? end - index * CHUNK_SIZE + 1 : undefined,
          );
        }
      } finally {
        await file.close();
      }
    }
    return {
      size: range ? end - start + 1 : item.size,
      etag: item.etag,
      mime: item.mime,
      contentRange: range ? `bytes ${start}-${end}/${item.size}` : undefined,
      stream: Readable.toWeb(
        Readable.from(chunks()),
      ) as ReadableStream<Uint8Array>,
    };
  },
  async remove(key) {
    const item = repository.get<StoredObject>('object', key);
    if (!item) return;
    await unlink(join(vaultPaths().objects, item.physical)).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    });
    repository.remove('object', key);
  },
};
