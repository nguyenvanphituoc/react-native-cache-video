/** core-config — origin.headers: headers the core sends to origin servers, by host. */
import type { CoreOriginHeaderRule } from '../types/type';
import NativeProxyMock from '../__mock__/native-cache-video-http-proxy';
import { resetTestHarness } from '../__mock__/harness';
import { PORT, newManager, rejection } from '../__mock__/core-config-helpers';

const { __resetServerStateForTests } =
  require('../ProxyCacheManager') as typeof import('../ProxyCacheManager');
const CacheKeyPolicy =
  require('../Utils/cacheKeyPolicy') as typeof import('../Utils/cacheKeyPolicy');

const mock = NativeProxyMock as any;
beforeEach(() => {
  resetTestHarness();
  __resetServerStateForTests();
  CacheKeyPolicy.setDefaultCacheKeyPolicy({});
  mock.__enableRustIndex();
  jest.restoreAllMocks();
});

const RULES: CoreOriginHeaderRule[] = [
  { host: 'cdn.example.com', headers: { Authorization: 'Bearer abc' } },
  { host: '*.example.com', headers: { 'X-Token': 't' } },
];

describe('origin.headers', () => {
  it('reaches the core when the server starts', async () => {
    const manager = newManager();
    await manager.configure({ origin: { headers: RULES } });
    await manager.enableBridgeServer(PORT);

    expect(mock.__rustConfiguration().originHeaders).toEqual(RULES);
    expect(mock.__contractViolations).toEqual([]);
    manager.disableBridgeServer();
  });

  it('is empty when the app gives none', async () => {
    const manager = newManager();
    await manager.configure({});
    await manager.enableBridgeServer(PORT);

    expect(mock.__rustConfiguration().originHeaders).toEqual([]);
    manager.disableBridgeServer();
  });

  it('a later configure replaces the list, and [] removes it', async () => {
    const manager = newManager();
    await manager.configure({ origin: { headers: RULES } });
    await manager.enableBridgeServer(PORT);
    const next = [{ host: 'a.test', headers: { 'X-Token': 'new' } }];

    await manager.configure({ origin: { headers: next } });
    expect(mock.__rustConfiguration().originHeaders).toEqual(next);
    await manager.configure({ origin: { headers: [] } });
    expect(mock.__rustConfiguration().originHeaders).toEqual([]);
    manager.disableBridgeServer();
  });

  it.each([
    ['origin', { origin: [] }, 'origin'],
    ['origin.headers', { origin: { headers: 'x' } }, 'origin.headers'],
    ['origin.headers', { origin: { headers: {} } }, 'origin.headers'],
    ['origin.headers[0]', { origin: { headers: [1] } }, 'origin.headers[0]'],
    [
      'origin.headers[0].host',
      { origin: { headers: [{ headers: {} }] } },
      'origin.headers[0].host',
    ],
    [
      'origin.headers[0].host',
      { origin: { headers: [{ host: '', headers: {} }] } },
      'origin.headers[0].host',
    ],
    [
      'origin.headers[0].headers',
      { origin: { headers: [{ host: 'a', headers: 'x' }] } },
      'origin.headers[0].headers',
    ],
    [
      'a value that is not a string',
      { origin: { headers: [{ host: 'a', headers: { A: 1 } }] } },
      'origin.headers[0].headers.A',
    ],
    [
      'an unknown field in a rule',
      { origin: { headers: [{ host: 'a', headers: { A: 'b' }, x: 1 }] } },
      'origin.headers[0].x',
    ],
    ['an unknown field in origin', { origin: { header: [] } }, 'origin.header'],
  ])('%s is refused, naming the field', async (_name, config, field) => {
    const manager = newManager();

    const error = await rejection(manager.configure(config as any));

    expect(error.code).toBe('CONFIG_INVALID');
    expect(error.field).toBe(field);
    expect(mock.rustOriginHeaders).not.toHaveBeenCalled();
  });

  it('is refused with legacyJsProxy, which would not send it', async () => {
    const manager = newManager();

    const error = await rejection(
      manager.configure({
        legacyJsProxy: true,
        origin: { headers: RULES },
      } as any)
    );

    expect(error.code).toBe('CONFIG_INVALID');
    expect(error.field).toBe('origin');
  });

  it("shows the core's refusal with its field", async () => {
    const manager = newManager();
    mock.rustOriginHeaders.mockImplementationOnce(() =>
      Promise.resolve(
        JSON.stringify({
          code: -7,
          error: 'bad-config',
          field: 'origin.headers[0].headers',
          reason: 'a header the core sets itself',
        })
      )
    );

    const error = await rejection(
      manager.configure({
        origin: { headers: [{ host: 'a', headers: { Range: 'x' } }] },
      })
    );

    expect(error.code).toBe('CORE_REFUSED');
    expect(error.field).toBe('origin.headers[0].headers');
  });
});
