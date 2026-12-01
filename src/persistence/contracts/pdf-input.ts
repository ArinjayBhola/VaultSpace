import { z } from 'zod';
import { id } from '@/lib/validation';
const page = z.number().int().min(1).max(100000);
const annotation = z.object({
  pageNumber: page,
  annotationType: z.enum(['highlight', 'note']),
  selectedText: z.string().max(20000).nullable(),
  anchorData: z.record(z.string(), z.unknown()).nullable(),
  geometryData: z
    .array(
      z.object({
        x: z.number().finite().min(-100000).max(100000),
        y: z.number().finite().min(-100000).max(100000),
        width: z.number().min(0).max(100000),
        height: z.number().min(0).max(100000),
      }),
    )
    .max(500)
    .nullable(),
  color: z.enum(['#fde047', '#86efac', '#93c5fd', '#f9a8d4']),
  note: z.string().max(20000),
});
export const pdfInput = z.discriminatedUnion('action', [
  z.object({ action: z.literal('annotate'), ...annotation.shape }),
  z.object({
    action: z.literal('annotation-update'),
    id,
    note: z.string().max(20000),
    color: annotation.shape.color,
  }),
  z.object({ action: z.literal('annotation-delete'), id }),
  z.object({
    action: z.literal('bookmark'),
    pageNumber: page,
    label: z.string().trim().min(1).max(200),
  }),
  z.object({
    action: z.literal('bookmark-update'),
    id,
    label: z.string().trim().min(1).max(200),
  }),
  z.object({ action: z.literal('bookmark-delete'), id }),
  z.object({
    action: z.literal('progress'),
    pageNumber: page,
    zoomLevel: z.number().int().min(25).max(400),
  }),
]);
