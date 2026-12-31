import { Linking, Platform, Settings } from 'react-native';
import type { CacheManager } from 'react-native-cache-video';

// `scripts/origin/server.mjs` on the development machine.
export const ORIGIN = 'http://127.0.0.1:8899';
// The core refuses a private origin unless the app lists its host.
export const PRIVATE_HOSTS = ['127.0.0.1'];

// A value the demo was launched with: `-RNCV_<NAME> <value>` (iOS) or
// `rncv://demo?<name>=<value>` (Android).
export async function demoValue(name: string): Promise<string | undefined> {
  if (Platform.OS === 'ios') {
    const setting = Settings.get(`RNCV_${name.toUpperCase()}`);
    return setting == null ? undefined : String(setting);
  }
  const url = await Linking.getInitialURL();
  return url?.startsWith('rncv://demo')
    ? url.match(new RegExp(`[?&]${name}=([^&]*)`))?.[1]
    : undefined;
}

export const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function waitFor(
  done: () => boolean,
  ms = 30000
): Promise<boolean> {
  const limit = Date.now() + ms;
  while (!done() && Date.now() < limit) {
    await sleep(100);
  }
  return done();
}

// `preCacheFor` returns when the core accepts the address, not when the file
// is there.
export async function cachedFile(
  cacheManager: CacheManager,
  url: string,
  ms = 30000
): Promise<string | undefined> {
  const limit = Date.now() + ms;
  let file = await cacheManager.getCachedFileAsync(url);
  while (!file && Date.now() < limit) {
    await sleep(100);
    file = await cacheManager.getCachedFileAsync(url);
  }
  return file;
}

// The same for a playlist: waits until the cache lists `files` files of it.
export async function listedFiles(
  cacheManager: CacheManager,
  url: string,
  files: number,
  ms = 30000
): Promise<boolean> {
  const { key } = await cacheManager.explainKey(url);
  const limit = Date.now() + ms;
  while (Date.now() < limit) {
    const listed = await cacheManager.dump();
    if (listed.some((entry) => entry.key === key && entry.files >= files)) {
      return true;
    }
    await sleep(100);
  }
  return false;
}

// A proxy address of the Rust core carries its secret, which no log may hold.
export const withoutSecret = (value: string | number) =>
  String(value).replace(/(__rncv_secret=)[0-9a-f]+/g, '$1hidden');

export async function report(values: Record<string, string | number>) {
  const query = Object.entries(values)
    .map(
      ([name, value]) => `${name}=${encodeURIComponent(withoutSecret(value))}`
    )
    .join('&');
  await fetch(`${ORIGIN}/rncv/report?${query}`).catch(() => {});
}
