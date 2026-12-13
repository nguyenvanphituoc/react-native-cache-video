import { KEY_PREFIX } from '../../Utils/constants';

// Small checks every part of the Rust core bridge shares.
// A name the core may give: of the cache folder, never a path out of it.
export function isCacheFileName(name: unknown): name is string {
  return (
    typeof name === 'string' &&
    name.startsWith(`${KEY_PREFIX}-`) &&
    !/[/\\]/.test(name)
  );
}

export const isSize = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

export function parseJson(json: unknown): any {
  try {
    return typeof json === 'string' ? JSON.parse(json) : undefined;
  } catch (error) {
    return undefined;
  }
}

export const namesIn = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter(isCacheFileName) : [];

/** The cache key of the file called `name`: what `keyFor` gives its url. */
export function cacheKeyOfFile(name: string): string {
  return name.slice(KEY_PREFIX.length + 1).split('.')[0]!;
}

export const LOG_LEVELS = ['error', 'warn', 'info', 'debug'];

export const isPlainObject = (
  value: unknown
): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
