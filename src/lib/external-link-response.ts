import { externalLinkUrl, type ExternalMedia } from './linked-media';
import { linkedVideoPage } from './linked-video-page';

const escape = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (character) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        character
      ]!,
  );
export function externalLinkResponse(
  media: ExternalMedia,
  sourceUrl: string,
  name: string,
  headers: Headers,
  thumbnail = false,
  appOrigin?: string,
) {
  if (thumbnail || media.kind === 'image' || media.kind === 'video') {
    const target = thumbnail
      ? media.kind === 'image'
        ? media.url
        : media.posterUrl
      : media.url;
    if (!target) return new Response(null, { status: 404 });
    return new Response(null, {
      status: 302,
      headers: {
        Location: externalLinkUrl(target).href,
        'Cache-Control': 'private, no-store',
        Vary: 'Cookie',
        'Referrer-Policy': 'no-referrer',
      },
    });
  }
  if (media.kind === 'embed')
    return linkedVideoPage(
      JSON.stringify({
        version: 1,
        embedUrl: media.url,
        sourceUrl,
        title: name,
        provider: media.provider || new URL(sourceUrl).hostname,
      }),
      headers,
      appOrigin,
    );
  const responseHeaders = new Headers(headers);
  responseHeaders.set('Content-Type', 'text/html; charset=utf-8');
  responseHeaders.set(
    'Content-Security-Policy',
    "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'",
  );
  return new Response(
    `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(name)}</title><style>body{font:16px system-ui;margin:0;padding:24px;overflow-wrap:anywhere;background:#f7f9fc;color:#172033}main{max-width:600px;margin:auto}a{display:inline-block;padding:12px 16px;border-radius:8px;background:#3568ed;color:white;text-decoration:none}p{line-height:1.6}</style></head><body><main><h2>${escape(name)}</h2><p>Saved link. A preview is not available for this page.</p><p>${escape(sourceUrl)}</p><a href="${escape(externalLinkUrl(sourceUrl).href)}" target="_blank" rel="noopener noreferrer">Open saved link</a></main></body></html>`,
    { headers: responseHeaders },
  );
}
