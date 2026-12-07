import type { MemoryCachePolicyInterface } from '../types/type';

export function isMemoryCachePolicyInterface(
  policy: any
): policy is MemoryCachePolicyInterface {
  // `cachePolicy` is optional on <CacheManagerProvider>, so this guard sees
  // undefined; Object.getOwnPropertyDescriptor(undefined, …) throws.
  if (policy === null || typeof policy !== 'object') {
    return false;
  }

  const own = Object.getOwnPropertyDescriptor(policy, 'dataSource');
  const proto = Object.getPrototypeOf(policy);
  const inherited = proto
    ? Object.getOwnPropertyDescriptor(proto, 'dataSource')
    : undefined;

  const hasDataSourceGet = Boolean(own?.get || inherited?.get);
  const hasDataSourceSet = Boolean(own?.set || inherited?.set);

  return (
    typeof policy.onAccess === 'function' &&
    typeof policy.onEvict === 'function' &&
    hasDataSourceGet &&
    hasDataSourceSet
  );
}
