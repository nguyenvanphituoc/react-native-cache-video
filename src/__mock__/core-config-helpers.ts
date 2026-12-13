/** Shared fixtures of the core-config tests. */

const { CacheManager } =
  require('../ProxyCacheManager') as typeof import('../ProxyCacheManager');

export const PORT = 50323;

export const newManager = () => new CacheManager('core-config-test', true);

export async function rejection(promise: Promise<unknown>): Promise<any> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}
export const RULES = [
  { rule: 'dropParams', params: ['token', 'sig'] },
  { rule: 'keepHost', hosts: ['cdn.example.com'] },
  { rule: 'replacePathPart', pattern: 'v*', with: 'v' },
];
