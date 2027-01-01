import { lookupInCore } from '../Libs/rustCore';
import { FALLBACK_WARNINGS, type FallbackReason } from '../Utils/constants';
import { isHLSUrl, reverseProxyURL } from '../Utils/util';
import { knownFile, rememberFile } from './knownFiles';
import { serverExpected, serverSettled } from './serverWait';
import { coreMissing, coreServes, type ManagerState } from './state';

// How long the video hook waits for the server before it plays the origin.
export const SERVER_WAIT_MS = 2000;

// A plain video the Rust core serves from its own path: `.mp4`, `.m4v`, `.mov`,
// `.webm`, `.avi` or `.wmv`, whatever the case, judged on the text before the query and the
// fragment. The string is tested, not `URL.pathname`: bare React Native's URL
// appends a slash to an address with no query, so `/v.mp4` becomes `/v.mp4/`.
const isCorePlainVideoUrl = (url: string): boolean =>
  /\.(mp4|m4v|mov|webm|avi|wmv)$/i.test(url.replace(/[?#].*$/, ''));

// Every fallback is observable (ConsoleSurface RULE-07): exactly one
// reasoned warning per fallback event, then the original url unchanged —
// no code path returns the origin URL silently (INV-02).
function fallbackToOrigin(forUrl: string, reason: FallbackReason): string {
  console.warn(FALLBACK_WARNINGS[reason]);
  return forUrl;
}

const isWebUrl = (url: unknown): boolean =>
  typeof url === 'string' && /^https?:\/\//i.test(url);

// No <CacheManagerProvider> above the caller. Said once: every such caller
// shares the one default manager.
export function warnProviderMissing(s: ManagerState): void {
  if (!s.providerMissingWarned) {
    s.providerMissingWarned = true;
    console.warn(FALLBACK_WARNINGS.PROVIDER_MISSING);
  }
}

export const warnCoreMissing = () =>
  console.warn(FALLBACK_WARNINGS.CORE_MISSING);

/**
 * The cached file of `url`, for a player. Only the core knows what it holds:
 * a starting server is waited for, and a stopped one's files are still looked
 * up. Anything else is a miss: the caller plays the origin.
 */
export async function getCachedFileAsync(
  s: ManagerState,
  url: string
): Promise<string | undefined> {
  // no url → defined no-op: caller keeps its (missing) origin source
  if (!url) {
    return undefined;
  }
  if (coreMissing(s)) {
    warnCoreMissing();
    return undefined;
  }
  if (!coreServes(s) && !s.stoppedByBackground && serverExpected(s)) {
    await serverSettled(s, SERVER_WAIT_MS);
  }
  try {
    const { path } = await lookupInCore(url);
    rememberFile(url, path);
    return path;
  } catch (_error) {
    // no server was ever started: what this app run already knows
    return coreServes(s) ? undefined : knownFile(url);
  }
}

/**
 * UC-ResolvePlaybackUrl (issue #8): ALWAYS returns a playable string — the
 * cache-proxied URL when the server is ready and the URL is a proxyable HLS
 * playlist or plain video, otherwise the ORIGINAL url plus exactly ONE console warning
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
    warnProviderMissing(s);
    return forUrl;
  }
  // 2. Only http(s) URLs can be proxied (non-string input degrades to the
  //    same defined fallback — TS-REQ-url-missing, no crash).
  if (!isWebUrl(forUrl)) {
    return fallbackToOrigin(forUrl, 'INVALID_URL');
  }
  // 3. S1 read — every non-ready status names its cause.
  const { status, port } = s.serverState;
  if (coreMissing(s)) {
    return fallbackToOrigin(forUrl, 'CORE_MISSING');
  }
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
      // The Rust core also serves a plain video file (REQ-26): the fragment
      // stays on the player's side, the query goes to the origin.
      if (isCorePlainVideoUrl(forUrl)) {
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

/** What the video hook asks of the manager for a plain video file. */
export interface PlainVideoCache {
  isDefaultContext: boolean;
  getCachedFileAsync: (url: string) => Promise<string | undefined>;
  preCacheFor: (url: string) => Promise<unknown>;
}

// The cached file, else the origin while it is fetched for the next time.
async function cachedOrOrigin(
  cache: PlainVideoCache,
  url: string
): Promise<string> {
  const file = await cache.getCachedFileAsync(url);
  if (file) {
    return file;
  }
  cache.preCacheFor(url).catch(() => {});
  return url;
}

/**
 * The address a player is given for `url`: the loopback address of a playlist,
 * the cached file of a video, else `url` with one warning naming why. Waits for
 * a starting server at most `SERVER_WAIT_MS`.
 */
export async function playableUrl(
  s: ManagerState,
  cache: PlainVideoCache,
  url: string
): Promise<string> {
  if (cache.isDefaultContext) {
    warnProviderMissing(s);
    return url;
  }
  let hls: boolean;
  try {
    if (!isWebUrl(url)) {
      return fallbackToOrigin(url, 'INVALID_URL');
    }
    hls = isHLSUrl(url);
  } catch (_error) {
    return fallbackToOrigin(url, 'INVALID_URL');
  }
  if (!hls && !isCorePlainVideoUrl(url)) {
    return fallbackToOrigin(url, 'UNSUPPORTED_URL');
  }
  // a video seen before plays from its file while no server answers
  const offline = () => (hls || coreServes(s) ? undefined : knownFile(url));
  const paused = s.stoppedByBackground ? offline() : undefined;
  if (paused) {
    return paused;
  }
  if (!coreMissing(s)) {
    await serverSettled(s, SERVER_WAIT_MS);
  }
  const file = offline();
  if (file) {
    return file;
  }
  if (hls || s.serverState.status !== 'ready') {
    return playbackUrlFor(s, false, url);
  }
  return cachedOrOrigin(cache, url);
}
