import { Parser } from 'htmlparser2';
import { z } from 'zod';
import bundledProviders from './oembed-providers.json';
import {
  openPublicResource,
  parseMediaUrl,
  readPublicResource,
  RemoteMediaError,
  validatePublicMediaUrl,
  type PublicResource,
} from './remote-media';
import type { LinkedVideo } from './linked-media';
import type { OEmbedProvider } from './media-provider';

const providerSchema = z.array(
  z.object({
    provider_name: z.string(),
    provider_url: z.string(),
    endpoints: z.array(
      z.object({
        schemes: z.array(z.string().max(2048)).optional(),
        url: z.string(),
        formats: z.array(z.string()).optional(),
      }),
    ),
  }),
);
type Providers = z.infer<typeof providerSchema>;
let providers: Providers = bundledProviders;
let registryExpires = 0;
let registryRefresh: Promise<void> | undefined;

// Registry refresh changes site support without application code changes.
async function currentProviders() {
  if (Date.now() < registryExpires) return providers;
  registryRefresh ??= (async () => {
    const urls = [
      'https://oembed.com/providers.json',
      process.env.OEMBED_PROVIDERS_URL,
    ].filter((value): value is string => Boolean(value));
    const results = await Promise.allSettled(
      urls.map(async (url) => {
        const { body } = await readPublicResource(
          url,
          2 * 1024 * 1024,
          AbortSignal.timeout(6000),
          'application/json',
        );
        return providerSchema.parse(JSON.parse(body));
      }),
    );
    const primary = results[0];
    const custom = results[1];
    providers = [
      ...(custom?.status === 'fulfilled' ? custom.value : []),
      ...(primary.status === 'fulfilled' ? primary.value : bundledProviders),
    ];
    // Retry sooner after an outage; bundled providers keep established sites working.
    registryExpires =
      Date.now() +
      (results.every((entry) => entry.status === 'fulfilled')
        ? 86400000
        : 300000);
  })().finally(() => {
    registryRefresh = undefined;
  });
  await registryRefresh;
  return providers;
}

export function matchesProviderScheme(value: string, scheme: string) {
  if ((scheme.match(/\*/g)?.length ?? 0) > 12) return false;
  const pattern = scheme
    .replace(/^http:/, 'https:')
    .split('*')
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');
  const expression = new RegExp(`^${pattern}$`, 'i');
  const url = parseMediaUrl(value);
  url.protocol = 'https:';
  const candidates = [url.href];
  url.hostname = url.hostname.startsWith('www.')
    ? url.hostname.slice(4)
    : `www.${url.hostname}`;
  candidates.push(url.href);
  return candidates.some((candidate) => expression.test(candidate));
}

type PageMedia = {
  title: string;
  provider: string;
  oembed: string[];
  videos: string[];
  frames: string[];
  images: string[];
  videoPage: boolean;
};
// oEmbed discovery can be published in an HTTP Link header as well as HTML.
export function headerOembedLinks(
  value: string | string[] | undefined,
  base: string,
) {
  if (!value) return [];
  const links: string[] = [];
  for (const entry of (Array.isArray(value) ? value.join(',') : value).split(
    /,(?=\s*<)/,
  )) {
    const target = /^\s*<([^>]+)>/.exec(entry)?.[1];
    if (!target) continue;
    const parameters = new Map<string, string>();
    const rest = entry.slice(entry.indexOf('>') + 1);
    for (const match of rest.matchAll(
      /;\s*([a-z0-9_-]+)\s*=\s*(?:"([^"]*)"|([^;\s]+))/gi,
    ))
      parameters.set(
        match[1].toLowerCase(),
        (match[2] ?? match[3]).toLowerCase(),
      );
    if (
      !parameters.get('rel')?.split(/\s+/).includes('alternate') ||
      parameters.get('type') !== 'application/json+oembed'
    )
      continue;
    try {
      links.push(parseMediaUrl(new URL(target, base).href).href);
    } catch {
      /* Ignore malformed discovery URLs. */
    }
  }
  return [...new Set(links)].slice(0, 3);
}
export function pageMedia(html: string, base: string): PageMedia {
  const metadata = new Map<string, string[]>();
  const result: PageMedia = {
    title: '',
    provider: new URL(base).hostname,
    oembed: [],
    videos: [],
    frames: [],
    images: [],
    videoPage: false,
  };
  let title = false;
  let video = false;
  let json = false;
  let jsonText = '';
  const jsonBlocks: string[] = [];
  const resolve = (value?: string) => {
    if (!value) return '';
    try {
      return parseMediaUrl(new URL(value, base).href).href;
    } catch {
      return '';
    }
  };
  const parser = new Parser(
    {
      onopentag(tag, attributes) {
        if (tag === 'title') title = true;
        if (
          tag === 'script' &&
          attributes.type?.toLowerCase() === 'application/ld+json'
        ) {
          json = true;
          jsonText = '';
        }
        if (tag === 'meta') {
          const key = (
            attributes.property ||
            attributes.name ||
            ''
          ).toLowerCase();
          const value = attributes.content;
          if (key && value) {
            const values = metadata.get(key) ?? [];
            if (values.length < 8) metadata.set(key, [...values, value]);
          }
        }
        if (
          tag === 'link' &&
          attributes.type?.toLowerCase() === 'application/json+oembed'
        )
          result.oembed.push(resolve(attributes.href));
        if (
          tag === 'link' &&
          attributes.rel?.toLowerCase().split(/\s+/).includes('image_src')
        )
          result.images.push(resolve(attributes.href));
        if (tag === 'video') {
          video = true;
          result.videoPage = true;
          result.videos.push(resolve(attributes.src));
        }
        if (tag === 'source' && video)
          result.videos.push(resolve(attributes.src));
        if (
          tag === 'iframe' &&
          attributes.src &&
          ('allowfullscreen' in attributes ||
            /fullscreen|picture-in-picture/.test(attributes.allow || ''))
        ) {
          result.frames.push(resolve(attributes.src));
          result.videoPage = true;
        }
        if (
          tag === 'img' &&
          attributes.itemprop?.split(/\s+/).includes('image')
        )
          result.images.push(resolve(attributes.src));
      },
      ontext(text) {
        if (title && result.title.length < 500) result.title += text;
        if (json && jsonText.length < 256000)
          jsonText += text.slice(0, 256000 - jsonText.length);
      },
      onclosetag(tag) {
        if (tag === 'title') title = false;
        if (tag === 'video') video = false;
        if (tag === 'script' && json) {
          if (jsonBlocks.length < 20) jsonBlocks.push(jsonText);
          json = false;
        }
      },
    },
    { decodeEntities: true },
  );
  parser.end(html);
  const first = (key: string) => metadata.get(key)?.[0];
  result.title =
    first('og:title') || first('twitter:title') || result.title.trim();
  result.provider = first('og:site_name') || result.provider;
  result.videoPage ||= Boolean(
    first('og:type')?.startsWith('video') || first('twitter:card') === 'player',
  );
  for (const key of ['og:video:secure_url', 'og:video:url', 'og:video'])
    result.videos.push(...(metadata.get(key) ?? []).map(resolve));
  result.videos.push(
    ...(metadata.get('twitter:player:stream') ?? []).map(resolve),
  );
  result.frames.push(...(metadata.get('twitter:player') ?? []).map(resolve));
  if (first('og:video:type')?.includes('text/html'))
    result.frames.push(...result.videos);
  result.images.push(
    ...[
      'og:image:secure_url',
      'og:image',
      'og:image:url',
      'twitter:image',
      'twitter:image:src',
    ].flatMap((key) => (metadata.get(key) ?? []).map(resolve)),
  );
  let objects = 0;
  const visit = (value: unknown, depth = 0) => {
    if (!value || typeof value !== 'object' || depth > 8 || ++objects > 1000)
      return;
    if (Array.isArray(value)) {
      value.forEach((item) => visit(item, depth + 1));
      return;
    }
    const object = value as Record<string, unknown>;
    const types = Array.isArray(object['@type'])
      ? object['@type']
      : [object['@type']];
    if (types.includes('VideoObject')) {
      result.videoPage = true;
      if (typeof object.contentUrl === 'string')
        result.videos.push(resolve(object.contentUrl));
      if (typeof object.embedUrl === 'string')
        result.frames.push(resolve(object.embedUrl));
      const thumbnails = Array.isArray(object.thumbnailUrl)
        ? object.thumbnailUrl
        : [object.thumbnailUrl];
      result.images.push(
        ...thumbnails
          .filter((value): value is string => typeof value === 'string')
          .map(resolve),
      );
    }
    if (types.includes('ImageObject')) {
      const image = object.contentUrl || object.url;
      if (typeof image === 'string') result.images.push(resolve(image));
    }
    for (const child of Object.values(object)) visit(child, depth + 1);
  };
  for (const block of jsonBlocks) {
    try {
      visit(JSON.parse(block));
    } catch {
      /* Other metadata can still resolve the page. */
    }
  }
  result.oembed = [...new Set(result.oembed.filter(Boolean))].slice(0, 3);
  result.videos = [...new Set(result.videos.filter(Boolean))].slice(0, 4);
  result.frames = [...new Set(result.frames.filter(Boolean))].slice(0, 3);
  result.images = [...new Set(result.images.filter(Boolean))].slice(0, 4);
  return result;
}

export function embedFromHtml(html: string, base: string) {
  let frame = '';
  let media = '';
  const parser = new Parser(
    {
      onopentag(tag, attributes) {
        if (!frame && tag === 'iframe') frame = attributes.src || '';
        if (!media && ['video', 'source'].includes(tag))
          media = attributes.src || '';
      },
    },
    { decodeEntities: true },
  );
  parser.end(html);
  const absolute = (value: string) =>
    value ? parseMediaUrl(new URL(value, base).href).href : '';
  return { frame: absolute(frame), media: absolute(media) };
}

export type ResolvedMediaLink = (
  | { kind: 'file'; url: string; resource?: PublicResource; title?: string }
  | { kind: 'embed'; video: LinkedVideo; thumbnail?: string }
) & {
  discoveredProvider?: {
    name: string;
    websiteUrl: string;
    endpointUrl: string;
    schemes: string[];
    enabled: boolean;
  };
};

export async function resolveMediaLink(
  source: string,
  signal: AbortSignal,
  appOrigin: string,
  customProviders: OEmbedProvider[] = [],
): Promise<ResolvedMediaLink> {
  const sourceUrl = await validatePublicMediaUrl(source, signal);
  if (sourceUrl.origin === appOrigin)
    throw new RemoteMediaError(
      'Use an external media link, or select an existing file from your vault.',
    );
  const frame = async (
    value: string,
    title: string,
    provider: string,
    thumbnail?: string,
  ): Promise<ResolvedMediaLink> => {
    const url = await validatePublicMediaUrl(value, signal);
    if (url.protocol !== 'https:' || url.origin === appOrigin)
      throw new RemoteMediaError(
        'The provider does not offer a secure external player.',
      );
    return {
      kind: 'embed',
      video: {
        version: 1,
        embedUrl: url.href,
        sourceUrl: sourceUrl.href,
        title: title.slice(0, 500) || 'Linked video',
        provider: provider.slice(0, 200),
      },
      thumbnail,
    };
  };
  let advertisedVideo = false;
  let providerIssue = '';
  const fromOembed = async (
    endpoint: string,
    provider: string,
    resourceUrl = sourceUrl.href,
  ): Promise<ResolvedMediaLink | null> => {
    try {
      const url = parseMediaUrl(endpoint.replace('{format}', 'json'));
      url.searchParams.set('url', resourceUrl);
      url.searchParams.set('format', 'json');
      url.searchParams.set('maxwidth', '1280');
      const { body } = await readPublicResource(
        url.href,
        512000,
        AbortSignal.any([signal, AbortSignal.timeout(10000)]),
        'application/json',
      );
      const data = z
        .object({
          type: z.string(),
          title: z.string().optional(),
          provider_name: z.string().optional(),
          url: z.string().optional(),
          html: z.string().optional(),
          thumbnail_url: z.string().optional(),
        })
        .parse(JSON.parse(body));
      advertisedVideo ||= data.type === 'video';
      if (data.type === 'photo' && data.url)
        return {
          kind: 'file',
          url: new URL(data.url, url).href,
          title: data.title,
        };
      if (['video', 'rich'].includes(data.type) && data.html) {
        const embed = embedFromHtml(data.html, resourceUrl);
        if (embed.frame)
          return await frame(
            embed.frame,
            data.title || 'Linked video',
            data.provider_name || provider,
            data.thumbnail_url,
          );
        if (embed.media)
          return { kind: 'file', url: embed.media, title: data.title };
      }
      providerIssue =
        'The website returned media information without a supported player or image URL.';
    } catch (error) {
      signal.throwIfAborted();
      providerIssue =
        error instanceof RemoteMediaError
          ? error.message
          : 'The website returned preview information that the app could not read.';
    }
    return null;
  };
  const registry = [...customProviders, ...(await currentProviders())];
  const tried = new Set<string>();
  for (const provider of registry) {
    for (const endpoint of provider.endpoints) {
      if (endpoint.formats && !endpoint.formats.includes('json')) continue;
      if (
        !endpoint.schemes?.some((scheme) =>
          matchesProviderScheme(sourceUrl.href, scheme),
        )
      )
        continue;
      tried.add(endpoint.url);
      const resolved = await fromOembed(endpoint.url, provider.provider_name);
      if (resolved) return resolved;
      if (tried.size >= 3) break;
    }
    if (tried.size >= 3) break;
  }
  const resource = await openPublicResource(sourceUrl.href, signal);
  const contentType =
    resource.response.headers['content-type']?.split(';')[0].toLowerCase() ??
    '';
  if (!['text/html', 'application/xhtml+xml'].includes(contentType))
    return { kind: 'file', url: resource.url.href, resource };
  let pageBytes = 0;
  const pageChunks: Buffer[] = [];
  try {
    for await (const chunk of resource.response) {
      signal.throwIfAborted();
      const bytes = Buffer.from(chunk);
      pageChunks.push(bytes.subarray(0, 2 * 1024 * 1024 - pageBytes));
      pageBytes += bytes.length;
      if (pageBytes >= 2 * 1024 * 1024) break;
    }
  } finally {
    resource.response.destroy();
  }
  const page = pageMedia(
    Buffer.concat(pageChunks).toString('utf8'),
    resource.url.href,
  );
  page.oembed = [
    ...new Set([
      ...headerOembedLinks(resource.response.headers.link, resource.url.href),
      ...page.oembed,
    ]),
  ].slice(0, 3);
  page.videoPage ||= advertisedVideo;
  for (const endpoint of page.oembed) {
    if (tried.has(endpoint)) continue;
    const resolved = await fromOembed(
      endpoint,
      page.provider,
      resource.url.href,
    );
    if (resolved) {
      const savedEndpoint = parseMediaUrl(endpoint);
      for (const parameter of ['url', 'format', 'maxwidth', 'maxheight'])
        savedEndpoint.searchParams.delete(parameter);
      return {
        ...resolved,
        discoveredProvider: {
          name: page.provider.trim().slice(0, 120) || resource.url.hostname,
          websiteUrl: resource.url.origin,
          endpointUrl: savedEndpoint.href,
          schemes: [`${resource.url.origin}/*`],
          enabled: true,
        },
      };
    }
  }
  page.videoPage ||= advertisedVideo;
  for (const value of page.frames) {
    try {
      return await frame(value, page.title, page.provider, page.images[0]);
    } catch {
      signal.throwIfAborted();
    }
  }
  for (const value of page.videos) {
    try {
      const video = await openPublicResource(value, signal);
      const type = video.response.headers['content-type']?.split(';')[0] ?? '';
      if (type.startsWith('video/') || type === 'application/octet-stream')
        return {
          kind: 'file',
          url: video.url.href,
          resource: video,
          title: page.title,
        };
      video.response.destroy();
      if (type === 'text/html')
        return await frame(value, page.title, page.provider, page.images[0]);
    } catch {
      signal.throwIfAborted();
    }
  }
  if (!page.videoPage && page.images[0])
    return { kind: 'file', url: page.images[0], title: page.title };
  throw new RemoteMediaError(
    providerIssue ||
      (page.frames.length || page.videos.length
        ? 'The page advertises media, but the app could not validate its preview.'
        : 'The app could not find readable preview information in the page response.'),
  );
}
