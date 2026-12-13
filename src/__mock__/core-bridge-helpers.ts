/** Shared fixtures of the core-bridge tests: the manager, the poll, the eviction request. */

const { CacheManager } =
  require('../ProxyCacheManager') as typeof import('../ProxyCacheManager');

export const PORT = 50324;
export const POLL_MS = 500;

export const newManager = () => new CacheManager('core-bridge-test', true);

export async function rejection(promise: Promise<unknown>): Promise<any> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

/** One poll of the core, as the manager makes it every half second. */
export const poll = () => jest.advanceTimersByTimeAsync(POLL_MS);

export const CANDIDATES = [
  {
    key: 'react-native-cache-video-aaa.m3u8',
    size: 10,
    count: 1,
    lastAccess: 1,
  },
  {
    key: 'react-native-cache-video-bbb.m3u8',
    size: 20,
    count: 2,
    lastAccess: 2,
  },
  {
    key: 'react-native-cache-video-ccc.mp4',
    size: 30,
    count: 3,
    lastAccess: 3,
  },
];

export const request = (id: number) => ({
  id,
  policy: 'lfu',
  capacity: 2,
  entries: 3,
  bytes: 60,
  candidates: CANDIDATES,
  protected: [],
});
export async function started(config: any) {
  const manager = newManager();
  await manager.configure(config);
  await manager.enableBridgeServer(PORT);
  return manager;
}
