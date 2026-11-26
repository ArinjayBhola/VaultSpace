import { z } from 'zod';

function validPublicUrl(value: string) {
  try {
    const url = new URL(value);
    return (
      ['http:', 'https:'].includes(url.protocol) &&
      !url.username &&
      !url.password &&
      !url.port &&
      !url.hash
    );
  } catch {
    return false;
  }
}
const websiteUrl = z
  .string()
  .trim()
  .min(1)
  .max(2048)
  .refine(
    validPublicUrl,
    'Enter an HTTP or HTTPS website URL without credentials, a custom port, or a fragment.',
  );
const endpointUrl = z
  .string()
  .trim()
  .min(1)
  .max(2048)
  .refine(
    (value) => validPublicUrl(value.replace('{format}', 'json')),
    'Enter a valid public oEmbed endpoint URL.',
  );
const scheme = z
  .string()
  .trim()
  .min(1)
  .max(1024)
  .refine(
    (value) =>
      validPublicUrl(value.replaceAll('*', 'example')) &&
      (value.match(/\*/g)?.length ?? 0) <= 12,
    'Use an HTTP or HTTPS link pattern, such as https://video.example/watch/*.',
  );

export const mediaProviderInput = z
  .object({
    name: z.string().trim().min(1).max(120),
    websiteUrl,
    endpointUrl,
    schemes: z.array(scheme).max(20).default([]),
    enabled: z.boolean().default(true),
  })
  .transform((value) => ({
    ...value,
    websiteUrl: new URL(value.websiteUrl).href,
    endpointUrl: new URL(value.endpointUrl).href.replace(
      /%7Bformat%7D/gi,
      '{format}',
    ),
    schemes: [
      ...new Set(
        value.schemes.length
          ? value.schemes
          : [`${new URL(value.websiteUrl).origin}/*`],
      ),
    ],
  }));

export type MediaProvider = z.output<typeof mediaProviderInput> & {
  id: string;
};
export type OEmbedProvider = {
  provider_name: string;
  provider_url: string;
  endpoints: { schemes?: string[]; url: string; formats?: string[] }[];
};
export function providerDefinitions(
  providers: MediaProvider[],
): OEmbedProvider[] {
  return providers
    .filter((provider) => provider.enabled)
    .map((provider) => ({
      provider_name: provider.name,
      provider_url: provider.websiteUrl,
      endpoints: [
        {
          schemes: provider.schemes,
          url: provider.endpointUrl,
          formats: ['json'],
        },
      ],
    }));
}
