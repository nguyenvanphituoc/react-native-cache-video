/**
 * With the Rust core serving, cache status events, the server state and
 * pre-cached MP4 playback are what they are without it.
 */
import {
  CacheManager,
  CACHE_STATUS_EVENT,
  getServerState,
  __resetServerStateForTests,
} from '../ProxyCacheManager';
import { FreePolicy } from '../Provider/MemoryCacheFreePolicy';
import { KEY_PREFIX } from '../Utils/constants';
import * as CacheKeyPolicy from '../Utils/cacheKeyPolicy';
import NativeProxyMock from '../__mock__/native-cache-video-http-proxy';
import BlobUtilMock from '../__mock__/react-native-blob-util';
import { recordEvents, resetTestHarness } from '../__mock__/harness';

const PORT = 50432;
const VIDEO = 'https://cdn.example.com/v/index.m3u8';
const MP4 = 'https://cdn.example.com/v/clip.mp4';

const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('status with the Rust core serving', () => {
  let manager: CacheManager;

  const key = () => CacheKeyPolicy.keyFor(VIDEO);
  const name = () => `${KEY_PREFIX}-${key()}.m3u8`;
  const sync = () => (manager as any).syncRustCore() as Promise<void>;
  const report = (status: string) => ({
    kind: 'playlist',
    file: name(),
    status,
    bytes: 50,
  });

  async function start() {
    await manager.enableBridgeServer(PORT);
  }

  beforeEach(() => {
    resetTestHarness();
    __resetServerStateForTests();
    CacheKeyPolicy.setDefaultCacheKeyPolicy({});
    manager = new CacheManager('rust-status', true);
    manager.rustPlayback = true;
  });

  afterEach(async () => {
    manager.disableBridgeServer();
    await flush();
  });

  it('emits MISS for a fresh playlist and STALE-FALLBACK for the stored one', async () => {
    manager.enableMemoryCache(new FreePolicy());
    await start();
    const events = recordEvents(CACHE_STATUS_EVENT);
    NativeProxyMock.__setRustReports([
      report('MISS'),
      report('STALE-FALLBACK'),
      // the origin failed and nothing was stored
      { kind: 'playlist', file: name(), status: 'MISS' },
    ]);

    await sync();

    expect(events.events).toEqual([
      { key: key(), status: 'MISS' },
      { key: key(), status: 'STALE-FALLBACK' },
      { key: key(), status: 'MISS' },
    ]);
  });

  it('with no cache policy: serves, and deletes nothing for being unlisted', async () => {
    const stored = `${manager.cacheFolder}${name()}`;
    const segment = `${manager.cacheFolder}${KEY_PREFIX}-AA11.ts`;
    BlobUtilMock.__seedFile(stored, 'x');
    BlobUtilMock.__seedFile(segment, 'x');
    await start();
    expect(manager.serverState).toEqual({ status: 'ready', port: PORT });
    const events = recordEvents(CACHE_STATUS_EVENT);
    NativeProxyMock.__setRustReports([
      report('MISS'),
      {
        kind: 'file',
        owner: name(),
        file: `${KEY_PREFIX}-AA11.ts`,
        bytes: 1,
      },
    ]);

    await sync();
    manager.disableBridgeServer();
    await flush();

    expect(events.events).toHaveLength(1);
    expect(BlobUtilMock.fs.unlink).not.toHaveBeenCalled();
    expect(NativeProxyMock.rustCancel).not.toHaveBeenCalled();
    expect(await BlobUtilMock.fs.exists(stored)).toBe(true);
    expect(await BlobUtilMock.fs.exists(segment)).toBe(true);
  });

  it('plays a pre-cached MP4 from the cached file', async () => {
    manager.enableMemoryCache(new FreePolicy());
    await start();
    const file = CacheKeyPolicy.filePathFor(
      MP4,
      manager.cacheFolder,
      KEY_PREFIX
    );
    BlobUtilMock.__setFetchResponse({
      data: 'video',
      headers: { 'Content-Length': '5' },
    });

    await manager.preCacheFor(MP4);
    await sync();

    await expect(manager.getCachedFileAsync(MP4)).resolves.toBe(file);
    // an MP4 address never goes through the proxy
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    expect(manager.reverseProxyURL(MP4)).toBe(MP4);
    warn.mockRestore();
  });

  it('leaves ready when the core stops unasked', async () => {
    await start();
    await sync();
    expect(getServerState()).toEqual({ status: 'ready', port: PORT });

    NativeProxyMock.__stopRustCoreUnasked();
    await sync();

    expect(manager.serverState).toEqual({ status: 'failed', port: null });
    expect(getServerState()).toEqual({ status: 'failed', port: null });
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    expect(manager.reverseProxyURL(VIDEO)).toBe(VIDEO);
    warn.mockRestore();
  });

  it('keeps its state when a late answer belongs to an earlier start', async () => {
    await start();
    const late = sync();
    manager.disableBridgeServer('backgrounded');
    await late;

    expect(manager.serverState).toEqual({ status: 'idle', port: null });
  });
});
