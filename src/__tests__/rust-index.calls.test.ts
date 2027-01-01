/**
 * The calls that need the core's index: removing and clearing when it does not
 * run. The core's side of the same rules is `rust/tests/index_policy.rs`.
 */
import {
  CacheManager,
  CACHE_INDEX_UNAVAILABLE,
  __resetServerStateForTests,
} from '../ProxyCacheManager';
import NativeProxyMock from '../__mock__/native-cache-video-http-proxy';
import { resetTestHarness } from '../__mock__/harness';

const PORT = 50444;
const MP4 = 'https://cdn.example.com/v/a.mp4';

const mock = NativeProxyMock as any;

describe('the core index owns the folder', () => {
  let manager: CacheManager;

  /** `resolved`, or `rejected` with the error's code. */
  async function outcome(call: () => Promise<unknown>) {
    try {
      await call();
      return 'resolved';
    } catch (error) {
      return `rejected ${(error as { code?: string }).code ?? ''}`.trim();
    }
  }

  beforeEach(async () => {
    resetTestHarness();
    mock.__enableRustIndex();
    __resetServerStateForTests();
    manager = new CacheManager();
    await manager.enableBridgeServer(PORT);
  });

  afterEach(() => manager.disableBridgeServer());

  describe('public calls (REQ-6)', () => {
    it('clears through the index', async () => {
      await expect(manager.clearCache()).resolves.toBeUndefined();
      expect(mock.rustIndexClear).toHaveBeenCalledTimes(1);
    });

    it('rejects with a stable code when the index does not run', async () => {
      mock.__stopRustIndexUnasked();

      const cleared = await outcome(() => manager.clearCache());
      manager.disableBridgeServer();
      const removed = await outcome(() => manager.removeCachedVideo(MP4));

      expect(cleared).toBe(`rejected ${CACHE_INDEX_UNAVAILABLE}`);
      expect(removed).toBe(`rejected ${CACHE_INDEX_UNAVAILABLE}`);
    });
  });
});
