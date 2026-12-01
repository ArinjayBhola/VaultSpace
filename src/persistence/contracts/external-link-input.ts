import { z } from 'zod';
import { id, name } from '@/lib/validation';
import { externalLinkUrl } from '@/lib/linked-media';

export const externalLinkInput = z.object({
  url: z
    .string()
    .trim()
    .min(1)
    .max(8192)
    .refine((value) => {
      try {
        externalLinkUrl(value);
        return true;
      } catch {
        return false;
      }
    }, 'Enter a valid HTTP or HTTPS link without a username or password.'),
  name: name.optional(),
  folderId: id.nullable().default(null),
  bookmarkOnly: z.boolean().default(false),
  allowUnverifiedDirectMedia: z.boolean().default(false),
});
