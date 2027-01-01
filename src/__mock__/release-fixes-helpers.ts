/** Shared fixtures of the release-fixes tests. */
import NativeProxyMock from './native-cache-video-http-proxy';
import { resetTestHarness } from './harness';
import { mount } from './mini-react';

export const mock = NativeProxyMock as any;
export const HLS = 'https://cdn.example.com/v/index.m3u8';
export const MP4 = 'https://cdn.example.com/v/movie.mp4';
export const PORT = 50327;

/** Runs `ms` of timers, then lets every chain of promises come to its end. */
export async function tick(ms = 0) {
  await jest.advanceTimersByTimeAsync(ms);
  for (let i = 0; i < 5; i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}
export const calls = (name: string): any[][] => mock[name].mock.calls;

/** The addresses handed to `rustPrefetchAdd`, call by call. */
export const adds = (): string[][] =>
  calls('rustPrefetchAdd').map((call) => JSON.parse(call[0]));

export const lib = () => require('../index') as typeof import('../index');

export function newManager() {
  const { CacheManager } = lib();
  return new CacheManager();
}

export async function started(config: any = {}) {
  const manager = newManager();
  await manager.configure(config);
  await manager.enableBridgeServer(PORT);
  return manager;
}

export function provider(props: Record<string, unknown> = {}) {
  const view = mount(lib().CacheManagerProvider, { children: null, ...props });
  return Object.assign(view, {
    manager: () => view.out.props.value.cacheManager,
    set: (next: Record<string, unknown>) =>
      view.update({ children: null, ...next }),
  });
}

export function setUp() {
  jest.useFakeTimers({
    doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'],
  });
  resetTestHarness();
  require('../ProxyCacheManager').__resetServerStateForTests();
  mock.__enableRustIndex();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
}

export function tearDown() {
  jest.restoreAllMocks();
  jest.useRealTimers();
}
