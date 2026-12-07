import type { MemoryCachePolicyInterface } from '../types/type';

export function isMemoryCachePolicyInterface(
  policy: any
): policy is MemoryCachePolicyInterface {
  // `cachePolicy` is optional on <CacheManagerProvider>, so this guard sees
  // undefined; Object.getOwnPropertyDescriptor(undefined, …) throws.
  if (policy === null || typeof policy !== 'object') {
    return false;
  }

  // The accessor can sit anywhere up the chain (a subclass of a shipped policy).
  let dataSource: PropertyDescriptor | undefined;
  for (
    let target = policy;
    target && !dataSource;
    target = Object.getPrototypeOf(target)
  ) {
    dataSource = Object.getOwnPropertyDescriptor(target, 'dataSource');
  }

  const hasDataSourceGet = Boolean(dataSource?.get);
  const hasDataSourceSet = Boolean(dataSource?.set);

  return (
    typeof policy.onAccess === 'function' &&
    typeof policy.onEvict === 'function' &&
    hasDataSourceGet &&
    hasDataSourceSet
  );
}
