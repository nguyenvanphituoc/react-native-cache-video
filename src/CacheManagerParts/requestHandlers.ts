import type { RequestInterface, ResponseInterface } from '../types/type';
import { KEY_PREFIX } from '../Utils/constants';
import * as CacheKeyPolicy from '../Utils/cacheKeyPolicy';
import { getOriginURL, isHLSUrl } from '../Utils/util';
import { addPlaylistHandler } from './playlistHandler';
import { addSegmentHandler } from './segmentHandler';
import { cacheFolder, runningPort, type ManagerState } from './state';

/**
 * True only for a well-formed absolute http(s) URL — what every transport in
 * this library assumes it is given. Deliberately strict and total: it never
 * throws, so it is safe as the very first gate on an attacker-or-typo-supplied
 * `__hls_origin_url` value.
 */
export function isAbsoluteHttpUrl(candidate: string): boolean {
  try {
    // the polyfill, matching Utils/cacheKeyPolicy — not the ambient global,
    // whose availability differs across RN versions and platforms
    const { URL: PolyfilledURL } = require('react-native-url-polyfill');
    const parsed = new PolyfilledURL(candidate);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

// ======= playlist parser
export function addRequestHandlers(s: ManagerState) {
  s.bridgeServer &&
    s.bridgeServer.get(
      '*',
      async (req: RequestInterface, res: ResponseInterface) => {
        const urlStr = getOriginURL(req.url, runningPort(s)!);

        if (!urlStr) {
          return res.send(400, 'text/plain', 'Bad Request');
        }

        // R1/R10 — reject a malformed origin HERE, before any transport
        // touches it. Measured on an iOS simulator: `__hls_origin_url=%` and
        // `__hls_origin_url=not-a-url` both reached react-native-blob-util,
        // whose promise then NEVER SETTLED — so no handler ever called
        // respond(), the GCDWebServer completion block never fired, and the
        // request hung until the client timed out (8s+, no bytes). A hang is
        // worse than an error: the player has no way to recover. Every other
        // error path already answers fast (missing param 400, CDN 404,
        // unreachable host 500) — this closes the one that did not.
        if (!isAbsoluteHttpUrl(urlStr)) {
          return res.send(400, 'text/plain', 'Bad Request');
        }

        // KEY_NOT_DERIVED: no cache key → nothing fetched, nothing written.
        if (CacheKeyPolicy.normalizeCacheKey(urlStr).usedFailSafe) {
          return res.send(400, 'text/plain', 'Bad Request');
        }

        const filePath = CacheKeyPolicy.filePathFor(
          urlStr,
          cacheFolder(s),
          KEY_PREFIX
        );
        //
        const defaultHeaders = Object.assign({}, req?.headers ?? {});
        // eslint-disable-next-line dot-notation
        delete defaultHeaders['Host'];
        // android
        delete defaultHeaders.host;
        delete defaultHeaders['http-client-ip'];
        delete defaultHeaders['remote-addr'];
        //
        if (isHLSUrl(urlStr)) {
          addPlaylistHandler(s, urlStr, filePath, defaultHeaders, res);
          //
        } else {
          //
          addSegmentHandler(s, urlStr, filePath, defaultHeaders, res);
        }
      }
    );
}
