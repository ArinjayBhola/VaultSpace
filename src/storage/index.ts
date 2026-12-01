import { isLocalMode, assertModeReady } from '@/runtime/mode';
import type { ObjectStorage } from './types';
export async function objectStorage(): Promise<ObjectStorage> {
  assertModeReady();
  return isLocalMode()
    ? (await import('./local')).localStorage
    : (await import('./cloud')).cloudStorage;
}
export const storage: ObjectStorage = {
  async head(key) {
    return (await objectStorage()).head(key);
  },
  async read(key, range) {
    return (await objectStorage()).read(key, range);
  },
  async write(key, body, mime, size) {
    return (await objectStorage()).write(key, body, mime, size);
  },
  async remove(key) {
    return (await objectStorage()).remove(key);
  },
};
