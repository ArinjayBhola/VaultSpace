import { z } from 'zod';
import { id, name } from '@/lib/validation';
export const fileMutation = z.discriminatedUnion('operation', [
  z.object({ operation: z.literal('empty-trash') }),
  z.object({ operation: z.literal('folder-delete'), id }),
  z.object({
    operation: z.literal('bulk'),
    ids: z.array(id).min(1).max(100),
    action: z.enum([
      'star',
      'unstar',
      'trash',
      'restore',
      'move',
      'delete',
      'reprocess',
    ]),
    folderId: id.nullable().optional(),
    unfiledOnly: z.boolean().default(false),
  }),
  z.object({
    operation: z.literal('rename'),
    id,
    name,
    description: z.string().max(10000).optional(),
  }),
  z.object({
    operation: z.literal('folder-create'),
    password: z.string().min(8).max(128).optional(),
    name,
    parentId: id.nullable().default(null),
    description: z.string().max(2000).default(''),
  }),
  z.object({
    operation: z.literal('folder-action'),
    id,
    action: z.enum(['rename', 'move', 'trash', 'restore']),
    name: name.optional(),
    parentId: id.nullable().optional(),
  }),
  z.object({
    operation: z.literal('collection-create'),
    name,
    description: z.string().max(2000).default(''),
  }),
  z.object({
    operation: z.literal('collection-update'),
    id,
    name,
    description: z.string().max(2000).default(''),
  }),
  z.object({ operation: z.literal('collection-delete'), id }),
  z.object({
    operation: z.literal('collection-membership'),
    collectionId: id,
    ids: z.array(id).min(1).max(100),
    remove: z.boolean().default(false),
  }),
]);
