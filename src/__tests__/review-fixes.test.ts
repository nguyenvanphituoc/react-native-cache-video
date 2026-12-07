/**
 * Regressions from the review of the 0.5.2 patch.
 */
import { URL } from 'react-native-url-polyfill';
import RNFetchBlob from '../__mock__/react-native-blob-util';
import { FileSystemManager } from '../Libs/fileSystem';
import { CacheManager } from '../ProxyCacheManager';
import { absoluteFilePath, getOriginURL, reverseProxyURL } from '../Utils/util';
import { keyFor, normalizeCacheKey } from '../Utils/cacheKeyPolicy';
import { resetTestHarness } from '../__mock__/harness';

describe('absoluteFilePath with a byte range', () => {
  const range = { Range: 'bytes=0-1023' };
  const folder = '/data/user/0/com.example.app/cache/';

  it('leaves dots in folder names alone when the name has no extension', () => {
    expect(absoluteFilePath(`${folder}pre-1A2B`, range)).toBe(
      `${folder}pre-1A2B-0-1023`
    );
  });

  it('puts the range before the extension', () => {
    expect(absoluteFilePath(`${folder}pre-1A2B.ts`, range)).toBe(
      `${folder}pre-1A2B-0-1023.ts`
    );
  });
});

describe('request handler registration', () => {
  beforeEach(() => {
    resetTestHarness();
  });

  it('registers the GET handler once across stop and start', async () => {
    const manager = new CacheManager('register-once', true);
    const server = (manager as any)._bridgeServer;

    for (let i = 0; i < 3; i++) {
      await manager.enableBridgeServer(51300 + i);
      manager.disableBridgeServer('backgrounded');
    }

    expect(server.callbacks).toHaveLength(1);
  });
});

describe('reading a cached file for the proxy', () => {
  beforeEach(() => {
    resetTestHarness();
  });

  it('reads it in one call, without the chunked native stream', async () => {
    RNFetchBlob.__seedFile('/mock/CacheDir/seg.ts', 'U0VHTUVOVA==');
    const callback = jest.fn();

    await new FileSystemManager().readStream('/mock/CacheDir/seg.ts', callback);

    expect(callback).toHaveBeenCalledWith('U0VHTUVOVA==');
    expect(RNFetchBlob.fs.readStream).not.toHaveBeenCalled();
  });

  it('reports a missing file as an error', async () => {
    const callback = jest.fn();

    await new FileSystemManager().readStream('/mock/CacheDir/none', callback);

    expect(callback).toHaveBeenCalledWith('', expect.any(Error));
  });
});

describe('proxy address round trip for an origin containing %', () => {
  const PORT = 51310;
  const origins = [
    'https://cdn.example.com/v/a.m3u8?title=100%25',
    'https://cdn.example.com/v/my%20clip.m3u8?q=a%26b',
  ];

  it.each(origins)(
    'gives back %s unchanged, with a derivable key',
    (origin) => {
      const proxied = new URL(reverseProxyURL(origin, PORT));
      const back = getOriginURL(proxied.pathname + proxied.search, PORT);

      expect(back).toBe(origin);
      expect(normalizeCacheKey(back).usedFailSafe).toBe(false);
      expect(keyFor(back)).toBe(keyFor(origin));
    }
  );
});
