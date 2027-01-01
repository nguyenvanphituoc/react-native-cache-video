// A video named by its address: `rncv_core_lookup` and `rncv_core_remove_url`.
// The answers are those of rust/src/view/dto/cache.rs.
import { CacheVideoHttpProxy } from '../nativeProxy';
import { ownerKeyOf, requireText } from './commands';
import { isSize } from './guards';
import { nativeAnswer, refusal } from './native';

export interface CoreLookup {
  /** The key playback gives the address, spelled as `dump` lists it. */
  key: string;
  cached: boolean;
  /** The video's main file, only when `cached`. */
  path?: string;
  /** Its size, only when `cached`. */
  bytes?: number;
}

/** Whether the video at `address` is cached. Rejects for an address the core
 * refuses, and when no caching server runs. */
export async function lookupInCore(address: unknown): Promise<CoreLookup> {
  const text = requireText(address, 'url');
  const answer = await nativeAnswer(() => CacheVideoHttpProxy.rustLookup(text));
  if (answer.code !== 0 || typeof answer.key !== 'string') {
    throw refusal(answer);
  }
  const key = ownerKeyOf(answer.key);
  return answer.cached === true &&
    typeof answer.path === 'string' &&
    isSize(answer.bytes)
    ? { key, cached: true, path: answer.path, bytes: answer.bytes }
    : { key, cached: false };
}

/** Deletes the files of the video at `address`; an address that is not cached
 * removes nothing. Rejects as `lookupInCore` does. */
export async function removeUrlInCore(address: unknown): Promise<void> {
  const text = requireText(address, 'url');
  const answer = await nativeAnswer(() =>
    CacheVideoHttpProxy.rustRemoveUrl(text)
  );
  if (answer.code !== 0) {
    throw refusal(answer);
  }
}
