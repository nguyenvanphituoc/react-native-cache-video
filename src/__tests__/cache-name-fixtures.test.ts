/**
 * The shared name fixtures, read by this test and by
 * `rust/tests/cache_name.rs`: both proxies must name a cache file alike.
 */
import * as CacheKeyPolicy from '../Utils/cacheKeyPolicy';
import fixtures from '../../test-fixtures/cache-names.json';

type Fixture = {
  why: string;
  url: string;
  denylistParams?: string[];
  name: string | null;
};

describe('shared cache name fixtures', () => {
  it.each(fixtures as Fixture[])(
    '$why',
    ({ url, denylistParams, name }: Fixture) => {
      const result = CacheKeyPolicy.normalizeCacheKey(
        url,
        denylistParams ? { denylistParams } : undefined
      );

      // no name means no key: the proxy answers 400
      expect(result.usedFailSafe ? null : result.filePath).toBe(name);
    }
  );

  it('covers a locale order that differs from byte order', () => {
    const names = ['b', 'B', 'a', '_x', 'é', 'f'];

    expect([...names].sort((a, b) => a.localeCompare(b))).not.toEqual(
      [...names].sort()
    );
  });
});
