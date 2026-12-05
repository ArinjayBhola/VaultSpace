import { z } from 'zod';
import { parseMediaUrl } from './remote-media';
import { externalLinkUrl } from './linked-media';

const descriptorSchema = z.object({
  version: z.literal(1),
  embedUrl: z.string().max(8192),
  sourceUrl: z.string().max(8192),
  title: z.string().max(500),
  provider: z.string().max(200),
});
const escape = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (character) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        character
      ]!,
  );

/** Render only a validated player URL; never execute provider-supplied HTML. */
export function linkedVideoPage(
  bytes: string,
  headers: Headers,
  appOrigin = process.env.BETTER_AUTH_URL,
) {
  const descriptor = descriptorSchema.parse(JSON.parse(bytes));
  const player = parseMediaUrl(descriptor.embedUrl);
  const source = parseMediaUrl(descriptor.sourceUrl);
  if (
    player.protocol !== 'https:' ||
    (appOrigin && player.origin === new URL(appOrigin).origin)
  )
    throw new Error('Invalid external player');
  const responseHeaders = new Headers(headers);
  responseHeaders.set('Content-Type', 'text/html; charset=utf-8');
  responseHeaders.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  responseHeaders.set(
    'Content-Security-Policy',
    `default-src 'none'; frame-src ${player.origin}; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'`,
  );
  return new Response(
    `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(descriptor.title)}</title><style>html,body{margin:0;height:100%;background:#080d17;color:#fff;font:14px system-ui}main{height:100%;display:flex;flex-direction:column}iframe{border:0;width:100%;flex:1;min-height:200px}p{margin:0;padding:8px 12px;font-size:12px}a{color:#b9d7ff}</style></head><body><main><iframe title="${escape(descriptor.title)}" src="${escape(player.href)}" allow="autoplay; fullscreen; picture-in-picture; encrypted-media" allowfullscreen referrerpolicy="strict-origin-when-cross-origin" sandbox="allow-scripts allow-same-origin allow-presentation allow-popups"></iframe><p>Played by ${escape(descriptor.provider)}. <a href="${escape(source.href)}" target="_blank" rel="noopener noreferrer">Open source if playback is unavailable</a></p></main></body></html>`,
    { headers: responseHeaders },
  );
}

export function downloadLinkedVideo(source: string, name: string) {
  const url = externalLinkUrl(source);
  return new Response(`[InternetShortcut]\r\nURL=${url.href}\r\n`, {
    headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name.replace(/\.url$/i, '') + '.url')}`,
      'Cache-Control': 'private, no-store',
    },
  });
}
