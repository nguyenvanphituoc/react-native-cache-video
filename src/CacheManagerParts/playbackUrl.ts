import { FALLBACK_WARNINGS, type FallbackReason } from '../Utils/constants';
import { isHLSUrl, reverseProxyURL } from '../Utils/util';
import type { ManagerState } from './state';

// A plain video the Rust core serves from its own path: `.mp4` or `.m4v`,
// whatever the case, judged on the text before the query and the fragment. The
// string is tested, not `URL.pathname`: bare React Native's URL appends a slash
// to an address with no query, so `/v.mp4` becomes `/v.mp4/`.
const isCorePlainVideoUrl = (url: string): boolean =>
  /\.(mp4|m4v)$/i.test(url.replace(/[?#].*$/, ''));

// Every fallback is observable (ConsoleSurface RULE-07): exactly one
// reasoned warning per fallback event, then the original url unchanged —
// no code path returns the origin URL silently (INV-02).
function fallbackToOrigin(forUrl: string, reason: FallbackReason): string {
  console.warn(FALLBACK_WARNINGS[reason]);
  return forUrl;
}

/**
 * UC-ResolvePlaybackUrl (issue #8): ALWAYS returns a playable string — the
 * cache-proxied URL when the server is ready and the URL is a proxyable HLS
 * playlist, otherwise the ORIGINAL url plus exactly ONE console warning
 * naming the actual cause (INV-01/INV-02; the generic "invalid url or
 * port" is retired). Never throws, never returns null.
 */
export function playbackUrlFor(
  s: ManagerState,
  isDefaultContext: boolean,
  forUrl: string
): string {
  // 1. N8 guard: reached through the module-default context — no
  //    <CacheManagerProvider> is mounted above the caller.
  if (isDefaultContext) {
    return fallbackToOrigin(forUrl, 'PROVIDER_MISSING');
  }
  // 2. Only http(s) URLs can be proxied (non-string input degrades to the
  //    same defined fallback — TS-REQ-url-missing, no crash).
  if (typeof forUrl !== 'string' || !/^https?:\/\//i.test(forUrl)) {
    return fallbackToOrigin(forUrl, 'INVALID_URL');
  }
  // 3. S1 read — every non-ready status names its cause.
  const { status, port } = s.serverState;
  if (status === 'failed') {
    return fallbackToOrigin(forUrl, 'SERVER_START_FAILED');
  }
  if (status !== 'ready') {
    return fallbackToOrigin(
      forUrl,
      s.stoppedByBackground ? 'APP_BACKGROUNDED' : 'SERVER_NOT_STARTED'
    );
  }
  // 4/5. ready: proxy HLS playlists; anything else — including an
  //      http-prefixed string the URL parser rejects — still returns the
  //      original url (INV-01: playback never breaks).
  try {
    if (!isHLSUrl(forUrl)) {
      // The Rust core also serves a plain MP4 file (REQ-26): the fragment
      // stays on the player's side, the query goes to the origin.
      if (s.engine === 'core' && isCorePlainVideoUrl(forUrl)) {
        return reverseProxyURL(
          forUrl.replace(/#.*$/, ''),
          port!,
          s.proxySecret
        );
      }
      return fallbackToOrigin(forUrl, 'UNSUPPORTED_URL');
    }
    return reverseProxyURL(forUrl, port!, s.proxySecret);
  } catch (_error) {
    return fallbackToOrigin(forUrl, 'INVALID_URL');
  }
}
