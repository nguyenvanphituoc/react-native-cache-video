/**
 * Integration across the dispatcher and safe file names: a forwarded POST
 * with no handler gets 405; a forwarded GET whose key cannot be derived gets
 * 400 and no file is written.
 */
import { DeviceEventEmitter } from 'react-native';
import { CacheManager } from '../ProxyCacheManager';
import { FreePolicy } from '../Provider/MemoryCacheFreePolicy';
import { setDefaultCacheKeyPolicy } from '../Utils/cacheKeyPolicy';
import { QUERY_ORIGIN_PATH } from '../Utils/constants';
import { resetTestHarness } from '../__mock__/harness';
import NativeProxyMock from '../__mock__/native-cache-video-http-proxy';

const EVENT = 'httpServerResponseReceived';
const PORT = 52301;
const GOOD = 'https://cdn.example.com/videos/a.mp4';

async function pollUntil(predicate: () => boolean, maxTicks = 200) {
  for (let i = 0; i < maxTicks && !predicate(); i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

async function startManager(name: string) {
  const manager = new CacheManager(name, true);
  manager.enableMemoryCache(new FreePolicy());
  await manager.enableBridgeServer(PORT);
  return manager;
}

beforeEach(() => {
  resetTestHarness();
});
afterEach(() => {
  setDefaultCacheKeyPolicy({});
});

describe('proxy refusals (integration)', () => {
  test('forwarded POST with no handler -> 405', async () => {
    await startManager('refusal-post');
    NativeProxyMock.respond.mockClear();
    DeviceEventEmitter.emit(EVENT, {
      requestId: 'int-post',
      postData: '{}',
      type: 'POST',
      url: '/',
    });
    await pollUntil(() => NativeProxyMock.respond.mock.calls.length > 0);

    expect(NativeProxyMock.respond).toHaveBeenCalledTimes(1);
    expect((NativeProxyMock.respond.mock.calls[0] as any[])[0]).toBe(
      'int-post'
    );
    expect((NativeProxyMock.respond.mock.calls[0] as any[])[1]).toBe(405);
  });

  test('forwarded GET with a throwing extractor -> 400 and no file written', async () => {
    const manager = await startManager('refusal-get');
    const dataTask = jest.fn();
    (manager as any)._sessionTask.dataTask = dataTask;
    setDefaultCacheKeyPolicy({
      urlKeyExtractor: () => {
        throw new Error('no key');
      },
    });
    const blobUtil = require('../__mock__/react-native-blob-util');
    const fs = (blobUtil.default ?? blobUtil).fs;
    const writeSpies = ['writeFile', 'writeStream', 'createFile', 'appendFile']
      .filter((m) => fs && typeof fs[m] === 'function')
      .map((m) => jest.spyOn(fs, m));

    NativeProxyMock.respond.mockClear();
    DeviceEventEmitter.emit(EVENT, {
      requestId: 'int-get',
      postData: '{}',
      type: 'GET',
      url: `/?${QUERY_ORIGIN_PATH}=${encodeURIComponent(GOOD)}`,
    });
    await pollUntil(() => NativeProxyMock.respond.mock.calls.length > 0);

    expect(NativeProxyMock.respond).toHaveBeenCalledTimes(1);
    expect((NativeProxyMock.respond.mock.calls[0] as any[])[1]).toBe(400);
    expect(dataTask).not.toHaveBeenCalled();
    for (const spy of writeSpies) {
      expect(spy).not.toHaveBeenCalled();
    }
  });
});
