/**
 * Regressions from the review of the 0.5.2 patch.
 */
import { CacheManager } from '../ProxyCacheManager';
import { absoluteFilePath } from '../Utils/util';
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
