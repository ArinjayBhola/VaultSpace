import {
  argon2,
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
} from 'node:crypto';
import { promisify } from 'node:util';
import { z } from 'zod';
const argon = promisify(argon2);
const envelopeSchema = z.object({
  version: z.literal(1),
  salt: z.string().regex(/^[a-f0-9]{32}$/),
  memory: z.literal(65536),
  passes: z.literal(3),
  parallelism: z.literal(4),
  nonce: z.string().regex(/^[a-f0-9]{24}$/),
  tag: z.string().regex(/^[a-f0-9]{32}$/),
  wrapped: z.string().regex(/^[a-f0-9]{64}$/),
});
export type KeyEnvelope = z.infer<typeof envelopeSchema>;
const context = Buffer.from('VaultSpace key envelope v1');
export async function passwordKey(password: string, salt: Buffer) {
  if (Buffer.byteLength(password) > 1024 || password.length < 12)
    throw new Error('Use a master password of 12–1024 characters.');
  return Buffer.from(
    await argon('argon2id', {
      message: password,
      nonce: salt,
      memory: 65536,
      passes: 3,
      parallelism: 4,
      tagLength: 32,
    }),
  );
}
export function subkey(secret: Buffer, purpose: string) {
  return Buffer.from(
    hkdfSync('sha256', secret, Buffer.alloc(0), `VaultSpace/v1/${purpose}`, 32),
  );
}
export async function wrapSecret(
  password: string,
  secret: Buffer,
): Promise<KeyEnvelope> {
  const salt = randomBytes(16),
    nonce = randomBytes(12);
  const key = await passwordKey(password, salt);
  try {
    const cipher = createCipheriv('aes-256-gcm', key, nonce);
    cipher.setAAD(context);
    const wrapped = Buffer.concat([cipher.update(secret), cipher.final()]);
    return {
      version: 1,
      salt: salt.toString('hex'),
      memory: 65536,
      passes: 3,
      parallelism: 4,
      nonce: nonce.toString('hex'),
      tag: cipher.getAuthTag().toString('hex'),
      wrapped: wrapped.toString('hex'),
    };
  } finally {
    key.fill(0);
  }
}
export async function unwrapSecret(password: string, input: unknown) {
  const envelope = envelopeSchema.parse(input);
  const key = await passwordKey(password, Buffer.from(envelope.salt, 'hex'));
  try {
    const decipher = createDecipheriv(
      'aes-256-gcm',
      key,
      Buffer.from(envelope.nonce, 'hex'),
    );
    decipher.setAAD(context);
    decipher.setAuthTag(Buffer.from(envelope.tag, 'hex'));
    return Buffer.concat([
      decipher.update(Buffer.from(envelope.wrapped, 'hex')),
      decipher.final(),
    ]);
  } catch {
    throw new Error('Incorrect master password or damaged vault.');
  } finally {
    key.fill(0);
  }
}
