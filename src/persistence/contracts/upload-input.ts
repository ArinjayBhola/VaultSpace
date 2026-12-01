import { z } from 'zod';
import { id, name } from '@/lib/validation';
export const uploadInput = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('create'),
    name,
    mime: z.string().max(100),
    size: z.number().int().positive(),
    folderId: id.nullable().default(null),
    checksum: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .nullable()
      .default(null),
    duplicatePolicy: z.enum(['ask', 'keep']).default('ask'),
  }),
  z.object({
    action: z.literal('part'),
    id,
    part: z.number().int().min(1).max(10000),
  }),
  z.object({ action: z.literal('complete'), id }),
  z.object({ action: z.literal('cancel'), id }),
  z.object({ action: z.literal('retry-url'), id }),
]);
