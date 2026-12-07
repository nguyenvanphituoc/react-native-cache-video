/**
 * Regression: `isMemoryCachePolicyInterface` must answer false — not throw —
 * for a value that is not an object.
 *
 * `cachePolicy` is optional on <CacheManagerProvider>, and the provider passes
 * it straight to this guard. The guard called
 * `Object.getOwnPropertyDescriptor(undefined, …)`, so a provider mounted
 * without a policy threw a TypeError in its effect.
 */
import { isMemoryCachePolicyInterface } from '../user-defined-guard';
import { LFUPolicy } from '../Provider';

describe('isMemoryCachePolicyInterface', () => {
  it.each([
    ['undefined', undefined],
    ['null', null],
    ['a number', 5],
    ['a string', 'lfu'],
    ['a boolean', true],
  ])('returns false for %s without throwing', (_label, value) => {
    expect(() => isMemoryCachePolicyInterface(value)).not.toThrow();
    expect(isMemoryCachePolicyInterface(value)).toBe(false);
  });

  it('returns false for an object without the policy members', () => {
    expect(isMemoryCachePolicyInterface({})).toBe(false);
    expect(isMemoryCachePolicyInterface({ onAccess() {}, onEvict() {} })).toBe(
      false
    );
  });

  it('returns true for the shipped LFU policy', () => {
    expect(isMemoryCachePolicyInterface(new LFUPolicy(5))).toBe(true);
  });

  it('returns true for a subclass of a shipped policy', () => {
    class AppPolicy extends LFUPolicy {}
    expect(isMemoryCachePolicyInterface(new AppPolicy(5))).toBe(true);
  });
});
