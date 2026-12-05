import { timingSafeEqual } from 'node:crypto';

/** Only the bundled HTTPS gateway can authenticate a LAN request. */
export function localRequestOrigin(request: Request) {
  const url = new URL(request.url);
  const host = request.headers.get('host') ?? url.host;
  const origin = process.env.VAULTSPACE_MOBILE_ORIGIN;
  const expected = process.env.VAULTSPACE_GATEWAY_TOKEN;
  const supplied = request.headers.get('x-vaultspace-gateway');
  if (
    origin &&
    expected &&
    supplied &&
    expected.length === supplied.length &&
    timingSafeEqual(Buffer.from(expected), Buffer.from(supplied)) &&
    host === new URL(origin).host
  )
    return origin;
  const actual = new URL(`${url.protocol}//${host}`);
  if (!['localhost', '127.0.0.1', '[::1]'].includes(actual.hostname))
    throw Object.assign(new Error('Use the configured secure phone address.'), {
      status: 403,
      code: 'LOCAL_ONLY',
    });
  return actual.origin;
}

export function isMobileRequest(request: Request) {
  return localRequestOrigin(request) === process.env.VAULTSPACE_MOBILE_ORIGIN;
}
