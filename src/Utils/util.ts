import { URL, URLSearchParams } from './url';
import { LOCALHOST, MAX_PORT, MIN_PORT, QUERY_ORIGIN_PATH } from './constants';
import { getExtensionIfNeed } from './pathPrimitives';

export { getExtensionIfNeed };

export function getLastPath(url: string): string | undefined {
  const path = url;

  if (!path || path === '/') {
    return '';
  }

  const parts = path.split('/');
  const lastPart = parts[parts.length - 1];
  return lastPart;
}

export function portGenerate(): number {
  const port = Math.floor(Math.random() * (MAX_PORT - MIN_PORT + 1) + MIN_PORT);
  // return 58728;
  return port;
}

// MARK: http proxy server handle url
// The Rust core's server answers only requests that carry its secret of this
// start (rust/src/server.rs).
const QUERY_SECRET = '__rncv_secret';

export function reverseProxyURL(
  reqUrl: string,
  port: number,
  secret?: string
): string {
  if (!port) {
    return '';
  }

  const components = new URLSearchParams();
  components.set(QUERY_ORIGIN_PATH, reqUrl);
  if (secret) {
    components.set(QUERY_SECRET, secret);
  }

  const lastPath = new URL(reqUrl).pathname;
  const url = new URL(`${LOCALHOST}:${port}${lastPath}`);
  url.search = components.toString();

  return url.href;
}

export const isHLSUrl = (url: string) =>
  getExtensionIfNeed(new URL(url).pathname).toLowerCase() === 'm3u8';
