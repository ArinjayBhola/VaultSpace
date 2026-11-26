import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { get as httpGet, type IncomingMessage } from 'node:http';
import { get as httpsGet } from 'node:https';
import { mkdtemp, rm, stat, readFile } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileTypeFromBuffer } from 'file-type';
import { extensionForMime, rasterTypes } from './file-types';
import sharp from 'sharp';

export class RemoteMediaError extends Error {}

const blocked = new BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3],
] as const)
  blocked.addSubnet(address, prefix, 'ipv4');
const globalIPv6 = new BlockList();
globalIPv6.addSubnet('2000::', 3, 'ipv6');
blocked.addSubnet('2001::', 23, 'ipv6');
blocked.addSubnet('2001:db8::', 32, 'ipv6');
blocked.addSubnet('2002::', 16, 'ipv6');
blocked.addSubnet('3fff::', 20, 'ipv6');

export function isPublicMediaAddress(address: string) {
  const family = isIP(address);
  return family === 4
    ? !blocked.check(address, 'ipv4')
    : family === 6 &&
        globalIPv6.check(address, 'ipv6') &&
        !blocked.check(address, 'ipv6');
}

export function parseMediaUrl(value: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new RemoteMediaError('Enter a valid public image or video URL.');
  }
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.port
  ) {
    throw new RemoteMediaError(
      'Use a public HTTP or HTTPS URL without credentials or a custom port.',
    );
  }
  url.hash = '';
  return url;
}

async function openMedia(
  url: URL,
  signal: AbortSignal,
  accept: string,
): Promise<IncomingMessage> {
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = isIP(hostname)
    ? [{ address: hostname, family: isIP(hostname) }]
    : await lookup(hostname, { all: true });
  if (
    !addresses.length ||
    addresses.some(({ address }) => !isPublicMediaAddress(address))
  ) {
    throw new RemoteMediaError(
      'The link must point to a public internet address.',
    );
  }
  signal.throwIfAborted();
  // Connect to the validated IP, keeping the original Host and TLS identity.
  // A second DNS resolution cannot redirect the request into a private network.
  const target = addresses.find((entry) => entry.family === 4) ?? addresses[0];
  return new Promise((resolve, reject) => {
    const get = url.protocol === 'https:' ? httpsGet : httpGet;
    const request = get(
      {
        protocol: url.protocol,
        hostname: target.address,
        servername: isIP(hostname) ? undefined : hostname,
        path: url.pathname + url.search,
        headers: {
          Host: url.host,
          Accept: accept,
          'Accept-Encoding': 'identity',
          'User-Agent': 'VaultSpace/1.0 (media link resolver)',
        },
        agent: false,
        signal,
      },
      (response) => {
        // A socket can fail while temporary storage is being allocated.
        response.on('error', () => {});
        resolve(response);
      },
    );
    request.on('error', reject);
    request.setTimeout(30000, () =>
      request.destroy(
        new RemoteMediaError('The media server stopped responding.'),
      ),
    );
  });
}

export async function validatePublicMediaUrl(
  value: string,
  signal: AbortSignal,
) {
  const url = parseMediaUrl(value);
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = isIP(hostname)
    ? [{ address: hostname }]
    : await lookup(hostname, { all: true });
  signal.throwIfAborted();
  if (
    !addresses.length ||
    addresses.some(({ address }) => !isPublicMediaAddress(address))
  ) {
    throw new RemoteMediaError(
      'The link must point to a public internet address.',
    );
  }
  return url;
}

export type PublicResource = { response: IncomingMessage; url: URL };
export async function openPublicResource(
  value: string,
  signal: AbortSignal,
  accept = 'image/*, video/*, text/html, application/json',
): Promise<PublicResource> {
  let url = parseMediaUrl(value);
  let response: IncomingMessage | undefined;
  for (let redirects = 0; redirects <= 5; redirects++) {
    response = await openMedia(url, signal, accept);
    if ([301, 302, 303, 307, 308].includes(response.statusCode ?? 0)) {
      const location = response.headers.location;
      response.destroy();
      if (!location || redirects === 5)
        throw new RemoteMediaError('The link redirects too many times.');
      url = parseMediaUrl(new URL(location, url).href);
      continue;
    }
    break;
  }
  if (!response || response.statusCode !== 200) {
    response?.destroy();
    throw new RemoteMediaError(
      'This media resource could not be reached. It may require sign-in or block external access.',
    );
  }
  return { response, url };
}

export async function readPublicResource(
  value: string,
  maxBytes: number,
  signal: AbortSignal,
  accept?: string,
) {
  const { response, url } = await openPublicResource(value, signal, accept);
  try {
    let size = 0;
    const chunks: Buffer[] = [];
    for await (const chunk of response) {
      signal.throwIfAborted();
      const bytes = Buffer.from(chunk);
      size += bytes.length;
      if (size > maxBytes)
        throw new RemoteMediaError(
          'The page metadata is too large to resolve. Use a direct media URL.',
        );
      chunks.push(bytes);
    }
    return { body: Buffer.concat(chunks).toString('utf8'), url };
  } finally {
    response.destroy();
  }
}

/** Downloads to temporary storage, with limits enforced even without Content-Length. */
export async function downloadMedia(
  value: string,
  maxBytes: number,
  signal: AbortSignal,
  resource?: PublicResource,
) {
  const { response, url } =
    resource ?? (await openPublicResource(value, signal));
  const length = Number(response.headers['content-length']);
  if (length > maxBytes) {
    response.destroy();
    throw new RemoteMediaError('This media exceeds your upload size limit.');
  }
  let directory: string;
  try {
    directory = await mkdtemp(join(tmpdir(), 'vault-media-'));
  } catch (error) {
    response.destroy();
    throw error;
  }
  let path = join(directory, 'media');
  const cleanup = () =>
    rm(directory, {
      recursive: true,
      force: true,
      maxRetries: 3,
      retryDelay: 100,
    });
  let size = 0;
  let sample = Buffer.alloc(0);
  try {
    await pipeline(
      response,
      new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          size += chunk.length;
          if (size > maxBytes)
            return callback(
              new RemoteMediaError(
                'This media exceeds your upload size limit.',
              ),
            );
          if (sample.length < 8192)
            sample = Buffer.concat([
              sample,
              chunk.subarray(0, 8192 - sample.length),
            ]);
          callback(null, chunk);
        },
      }),
      createWriteStream(path),
      { signal },
    );
    const detected = await fileTypeFromBuffer(sample);
    if (
      !size ||
      !detected ||
      !(
        detected.mime.startsWith('image/') || detected.mime.startsWith('video/')
      )
    ) {
      throw new RemoteMediaError(
        'This URL does not contain a supported image or video. Paste a direct media file link, not a webpage.',
      );
    }
    let filename = '';
    try {
      filename = decodeURIComponent(url.pathname.split('/').at(-1) ?? '');
    } catch {
      /* Use a generated name. */
    }
    filename =
      filename
        .replace(/[\x00-\x1f/\\]/g, '_')
        .trim()
        .slice(0, 200) || 'Linked media';
    let mime = detected.mime;
    if (mime.startsWith('image/') && !rasterTypes.includes(mime)) {
      if (
        size >
        Math.min(Number(process.env.MAX_PROCESSING_BYTES || 52428800), 52428800)
      )
        throw new RemoteMediaError(
          'This image is too large to convert for preview. Try a JPEG, PNG, WebP, GIF, or AVIF version.',
        );
      const normalized = join(directory, 'image.webp');
      try {
        await sharp(await readFile(path), { limitInputPixels: 40000000 })
          .rotate()
          .webp({ quality: 90 })
          .toFile(normalized);
      } catch {
        throw new RemoteMediaError(
          'This image format could not be decoded. Try a PNG, JPEG, WebP, GIF, or AVIF version.',
        );
      }
      path = normalized;
      size = (await stat(path)).size;
      if (size > maxBytes)
        throw new RemoteMediaError(
          'The converted image exceeds your upload size limit.',
        );
      mime = 'image/webp';
    }
    const extension = extensionForMime(mime) || detected.ext;
    if (!filename.toLowerCase().endsWith(`.${extension}`))
      filename += `.${extension}`;
    return { path, size, mime, filename, cleanup };
  } catch (error) {
    response.destroy();
    await cleanup();
    throw error;
  }
}
