import type { CoreConfig } from '../../types/type';
import { isPlainObject } from './guards';

type Section = Record<string, unknown>;

// `undefined` says nothing: the value in force stays.
const named = (section: Section): Section =>
  Object.fromEntries(
    Object.entries(section).filter(([, value]) => value !== undefined)
  );

/**
 * `next` over `base`, option by option within each section; a list is replaced
 * whole. A limit in videos drops the one in bytes, and the other way round.
 * Both have passed `parseCoreConfig`.
 */
export function mergeCoreConfig(
  base: CoreConfig,
  next: CoreConfig
): CoreConfig {
  const merged: Section = { ...(base as Section) };
  Object.entries(named(next as Section)).forEach(([name, value]) => {
    if (!isPlainObject(value)) {
      merged[name] = value;
      return;
    }
    const before = { ...((merged[name] ?? {}) as Section) };
    const options = named(value);
    if (name === 'cache' && ('maxBytes' in options || 'maxVideos' in options)) {
      delete before.maxBytes;
      delete before.maxVideos;
    }
    merged[name] = { ...before, ...options };
  });
  return merged as CoreConfig;
}
