import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { subkey } from '@/security/keyring';
export const CHUNK_SIZE = 1024 * 1024;
export const HEADER_SIZE = 32;
const magic = Buffer.from('VSPACE01');
export function objectHeader(size: number) {
  if (!Number.isSafeInteger(size) || size < 0)
    throw new Error('Invalid object size.');
  const header = Buffer.alloc(HEADER_SIZE);
  magic.copy(header);
  header.writeBigUInt64BE(BigInt(size), 8);
  header.writeUInt32BE(CHUNK_SIZE, 16);
  randomBytes(12).copy(header, 20);
  return header;
}
export function headerSize(header: Buffer) {
  if (
    header.length !== HEADER_SIZE ||
    !header.subarray(0, 8).equals(magic) ||
    header.readUInt32BE(16) !== CHUNK_SIZE
  )
    throw new Error('Invalid encrypted object header.');
  const size = Number(header.readBigUInt64BE(8));
  if (!Number.isSafeInteger(size) || size < 0)
    throw new Error('Invalid encrypted object size.');
  return size;
}
function chunkParameters(
  secret: Buffer,
  objectId: string,
  header: Buffer,
  index: number,
) {
  const nonce = Buffer.alloc(12);
  header.copy(nonce, 0, 20, 28);
  nonce.writeUInt32BE(index, 8);
  const aad = Buffer.concat([header, Buffer.from(objectId), nonce]);
  return {
    key: subkey(
      secret,
      `object/${objectId}/${header.subarray(20).toString('hex')}`,
    ),
    nonce,
    aad,
  };
}
export function encryptChunk(
  secret: Buffer,
  objectId: string,
  header: Buffer,
  index: number,
  bytes: Buffer,
) {
  const { key, nonce, aad } = chunkParameters(secret, objectId, header, index);
  try {
    const cipher = createCipheriv('aes-256-gcm', key, nonce);
    cipher.setAAD(aad);
    return Buffer.concat([
      cipher.update(bytes),
      cipher.final(),
      cipher.getAuthTag(),
    ]);
  } finally {
    key.fill(0);
  }
}
export function decryptChunk(
  secret: Buffer,
  objectId: string,
  header: Buffer,
  index: number,
  bytes: Buffer,
) {
  const { key, nonce, aad } = chunkParameters(secret, objectId, header, index);
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, nonce);
    decipher.setAAD(aad);
    decipher.setAuthTag(bytes.subarray(-16));
    return Buffer.concat([
      decipher.update(bytes.subarray(0, -16)),
      decipher.final(),
    ]);
  } finally {
    key.fill(0);
  }
}
