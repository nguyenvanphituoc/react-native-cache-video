import { URL, URLSearchParams } from 'react-native-url-polyfill';
import {
  LOCALHOST,
  MAX_PORT,
  MIN_PORT,
  QUERY_ORIGIN_PATH,
  VIDEO_EXTENSIONS,
} from './constants';
import * as CacheKeyPolicy from './cacheKeyPolicy';
// TASK-009 (UC-CleanModuleBoundary): isNull/getExtensionIfNeed/hashFileName
// moved to the leaf module `pathPrimitives.ts` to break the util.ts <->
// cacheKeyPolicy.ts require cycle. Re-exported below so the public surface
// (`util.ts` / `src/index.tsx`) stays stable for external callers.
import { isNull, getExtensionIfNeed, hashFileName } from './pathPrimitives';

export { isNull, getExtensionIfNeed, hashFileName };
// MD5 - start
/**
function md5cycle(x: number[], k: number[]) {
  var a = x[0]!,
    b = x[1]!,
    c = x[2]!,
    d = x[3]!;

  a = ff(a, b, c, d, k[0]!, 7, -680876936);
  d = ff(d, a, b, c, k[1]!, 12, -389564586);
  c = ff(c, d, a, b, k[2]!, 17, 606105819);
  b = ff(b, c, d, a, k[3]!, 22, -1044525330);
  // ... More operations ...

  x[0] = add32(a, x[0]!);
  x[1] = add32(b, x[1]!);
  x[2] = add32(c, x[2]!);
  x[3] = add32(d, x[3]!);
}

function md5blk(s: string) {
  var md5blks = [],
    i; // array of 16x 32-bit integers

  for (i = 0; i < 64; i += 4) {
    md5blks[i >> 2] =
      s.charCodeAt(i) +
      (s.charCodeAt(i + 1) << 8) +
      (s.charCodeAt(i + 2) << 16) +
      (s.charCodeAt(i + 3) << 24);
  }
  return md5blks;
}

function cmn(q: number, a: number, b: number, x: number, s: number, t: number) {
  a = add32(add32(a, q), add32(x, t));
  return add32((a << s) | (a >>> (32 - s)), b);
}

function ff(
  a: number,
  b: number,
  c: number,
  d: number,
  x: number,
  s: number,
  t: number
) {
  return cmn((b & c) | (~b & d), a, b, x, s, t);
}

function add32(x: number, y: number) {
  return (x + y) & 0xffffffff;
}

function md5(str: string) {
  var n = str.length,
    state = [1732584193, -271733879, -1732584194, 271733878],
    i;
  for (i = 64; i <= str.length; i += 64) {
    md5cycle(state, md5blk(str.substring(i - 64, i)));
  }
  str = str.substring(i - 64);
  var tail = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (i = 0; i < str.length; i++)
    tail[i >> 2] |= str.charCodeAt(i) << (i % 4 << 3);
  tail[i >> 2] |= 0x80 << (i % 4 << 3);
  if (i > 55) {
    md5cycle(state, tail);
    for (i = 0; i < 16; i++) tail[i] = 0;
  }

  tail[14] = n * 8;
  md5cycle(state, tail);
  return state;
}
//
function rhex(n: number) {
  var hex_chr = '0123456789abcdef'.split('');
  var s = '',
    j = 0;
  for (; j < 4; j++)
    s += hex_chr[(n >> (j * 8 + 4)) & 0x0f]! + hex_chr[(n >> (j * 8)) & 0x0f];
  return s;
}

function hex(x: any[]) {
  for (var i = 0; i < x.length; i++) x[i] = rhex(x[i]!);
  return x.join('');
}

export function hashFileName(fileName: string) {
  return hex(md5(fileName));
}
*/
// MD5 - end
// MARK: - Utils
/**
  If you want to avoid using BigInt,
  you can use a 32-bit FNV-1a hash algorithm twice,
  once for the first half of the string and once for the second half.
  This will give you two 32-bit hashes which you can concatenate to get a 64-bit hash.
  */

// function hash32(str: string) {
//   let h = 2166136261 >>> 0; // offset_basis
//   for (let i = 0; i < str.length; i++) {
//     h ^= str.charCodeAt(i);
//     h += (h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24);
//   }
//   return h >>> 0;
// }

// TASK-003 (UC-NormalizeCacheKey): retained ONLY as a backward-compatible
// wrapper — every production call site now derives keys/paths via
// `CacheKeyPolicy.keyFor`/`filePathFor` directly (src/Utils/cacheKeyPolicy.ts).
// This used to hash `resourceURL.pathname` ALONE (never the host, a
// cross-origin collision risk — util.ts:179) and had no try/catch around the
// URL parse (a raw `%` threw). Both gaps are fixed inside CacheKeyPolicy;
// this wrapper delegates so no caller derives a key independently.
export function cacheKey(
  resourceStr: string,
  folder: string,
  prefix: string = ''
): string {
  return CacheKeyPolicy.filePathFor(resourceStr, folder, prefix);
}

export function pathReplaceLast(url: string, newPath: string): string {
  const separator = '/';
  const pathComponents = url.split(separator).filter(Boolean);
  pathComponents.pop();
  pathComponents.push(newPath);
  const newPathname = pathComponents.join(separator);
  return new URL(newPathname).pathname;
}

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
// start (rust/src/server.rs); the JavaScript proxy has none.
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

export function getOriginURL(reqUrl: string, port: number) {
  // R1/R10 — TOTAL by contract: returns a string or null, never throws. A throw
  // here left the request handler with no response sent, which hangs the player.
  try {
    const url = new URL(`${LOCALHOST}:${port}` + reqUrl);
    // `searchParams.get` already decodes what `reverseProxyURL` encoded.
    // Decoding again altered the origin's own escapes (`%25`, `%20`, `%26`),
    // so the wrong address was fetched.
    return url.searchParams.get(QUERY_ORIGIN_PATH) || null;
  } catch {
    // Caller answers 400 — an error the player can act on, unlike a hang.
    return null;
  }
}

export function reverseProxyPlaylist(
  data: string,
  reqUrl: string,
  port: number
) {
  const Buffer = require('buffer').Buffer;
  try {
    const dataStr = Buffer.from(data, 'base64').toString('utf8');
    const newTextData = dataStr
      .split('\n')
      .map((line: string) => {
        const result = processPlaylistLine(line, reqUrl, port);
        return result;
      })
      .join('\n');

    const playlistStr = Buffer.from(newTextData, 'utf8');
    //

    return playlistStr.toString('base64') as string;
  } catch (error) {
    throw error;
  }
}

export function processPlaylistLine(
  line: string,
  reqUrl: string,
  port: number
): string {
  if (isNull(line)) {
    return line;
  }

  if (line.startsWith('#')) {
    return lineByReplacingURI(line, reqUrl, port);
  }

  const originalSegmentURL = absoluteURL(line, reqUrl);
  const reverseProxyURLObj = reverseProxyURL(originalSegmentURL, port);

  if (reverseProxyURLObj) {
    return reverseProxyURLObj.toString();
  }

  return line;
}

export function lineByReplacingURI(
  line: string,
  reqUrl: string,
  port: number
): string {
  const uriPattern = new RegExp(/URI="(.*)"/);
  const lineRange = { location: 0, length: line.length };
  const result = uriPattern.exec(
    line.substring(lineRange.location, lineRange.length)
  );
  const uri = result?.[1];

  if (!uri) {
    return line;
  }
  // convert from relative path to absolute path
  // example: /hls/playlist.m3u8 -> scheme://host/hls/playlist.m3u8
  const originalSegmentURL = absoluteURL(uri, reqUrl);
  // convert from absolute path to reverse proxy path
  // example: scheme://host/hls/playlist.m3u8 -> localhost:port/hls/playlist.m3u8
  const reverseProxyURLObj = reverseProxyURL(originalSegmentURL, port);

  if (!reverseProxyURLObj) {
    return line;
  }

  const template = `URI="${reverseProxyURLObj.toString()}"`;
  return (
    line.substring(0, result.index) +
    template +
    line.substring(result.index + result[0].length)
  );
}

export function absoluteURL(line: string, reqUrl: string): string {
  if (line.startsWith('http://') || line.startsWith('https://')) {
    return line;
  }

  const originUrl = new URL(decodeURIComponent(reqUrl));
  const scheme = originUrl.protocol;
  const host = originUrl.host;

  if (!scheme || !host) {
    return line;
  }

  let path: string;

  if (line.startsWith('/')) {
    path = line;
  } else {
    path = pathReplaceLast(originUrl.href, line);
  }

  return `${scheme}//${host}${path}`;
}
// Custom condition: choose the larger value
export const mergeLargerNumber = (a: number, b: number) => Math.max(a, b);

export function mergeWithCustomCondition(
  origin: { [key in string]: number },
  dest: { [key in string]: number },
  condition: (a: number, b: number) => number
): { [key in string]: number } {
  const result = { ...origin };

  // ignore if dest is null
  // because we don't need to merge
  if (isNull(dest)) {
    return result;
  }

  Object.entries(dest).forEach(([key, value]) => {
    if (result.hasOwnProperty(key)) {
      result[key] = condition(result[key]!, value);
    } else {
      result[key] = value;
    }
  });

  return result;
}

export const isMediaUrl = (url: string) => {
  const urlObj = new URL(url);
  const pathName = urlObj.pathname;

  const fileExt = getExtensionIfNeed(pathName);

  return VIDEO_EXTENSIONS.some((ext) => ext.includes(fileExt.toLowerCase()));
};

export const isHLSUrl = (url: string) => {
  const urlObj = new URL(url);
  const pathName = urlObj.pathname;

  const fileExt = getExtensionIfNeed(pathName);

  return fileExt.toLowerCase() === 'm3u8';
};

/*  Turns segment byterange into a string suitable for use in
 *  HTTP Range requests
 */
export function byteRangeStr(byteRange: { offset: number; length: number }) {
  var byteRangeStart, byteRangeEnd;

  // Subtract 1 from byteRange end because length includes the 1st byte,
  // not the last one
  byteRangeEnd = byteRange.offset + byteRange.length - 1;
  byteRangeStart = byteRange.offset;
  return 'bytes=' + byteRangeStart + '-' + byteRangeEnd;
}

// One range with both ends, and nothing else: the only kind whose answer is
// kept, under a name of its own. `bytes=0-`, `bytes=-500`, several ranges and
// anything unreadable are the origin's to answer.
export const CLOSED_RANGE = /^\s*bytes=(\d+)-(\d+)\s*$/;

// True when the request names a range that a part file cannot stand for.
export function hasUnnamedRange(options?: {
  [key in string]?: string;
}): boolean {
  const range = options?.Range || options?.range || options?.RANGE;
  return !!range && !CLOSED_RANGE.test(range);
}

//
export function absoluteFilePath(
  filePath: string,
  options: {
    [key in string]: string;
  }
) {
  const range = options?.Range || options?.range || options?.RANGE;
  if (range) {
    const result = CLOSED_RANGE.exec(range);
    const offset = result?.[1];
    const length = result?.[2];

    if (offset && length) {
      // make new filePath in include byteRange
      // current file path have format: <folder>/<prefix>-<hashname>.<extension>
      // add byte range to file path before extension
      // Only the file name's own extension moves: a dot in a folder name (an
      // Android package) stays put, and a name without one gains no dot.
      const fileExt = getExtensionIfNeed(filePath);
      const suffix = fileExt ? `.${fileExt}` : '';
      const fileName = filePath.slice(0, filePath.length - suffix.length);
      const newFilePath = `${fileName}-${offset}-${length}${suffix}`;
      return newFilePath;
    }
  }

  return filePath;
}
