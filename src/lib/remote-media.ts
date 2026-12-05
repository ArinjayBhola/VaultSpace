import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { get as httpGet, type IncomingMessage } from 'node:http';
import { get as httpsGet } from 'node:https';

export class RemoteMediaError extends Error {}
export class RemoteMediaHttpError extends RemoteMediaError {
  constructor(public readonly status: number) {
    super(`The source website returned HTTP ${status} to the preview request.`);
  }
}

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
  range?: string,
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
          ...(range ? { Range: range } : {}),
        },
        agent: false,
        signal,
      },
      (response) => {
        // The metadata reader may attach after the response arrives.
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
  range?: string,
): Promise<PublicResource> {
  if (range && !/^bytes=\d+-\d*$/.test(range))
    throw new RemoteMediaError('Invalid media byte range.');
  let url = parseMediaUrl(value);
  let response: IncomingMessage | undefined;
  for (let redirects = 0; redirects <= 5; redirects++) {
    response = await openMedia(url, signal, accept, range);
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
  if (
    !response ||
    (response.statusCode !== 200 && !(range && response.statusCode === 206))
  ) {
    const status = response?.statusCode;
    response?.destroy();
    if (status) throw new RemoteMediaHttpError(status);
    throw new RemoteMediaError(
      'The source website could not be reached for a preview.',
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
