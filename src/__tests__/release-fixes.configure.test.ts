/** A `configure` call merges; the provider's `config` replaces. */
import {
  PORT,
  calls,
  mock,
  provider,
  setUp,
  started,
  tearDown,
  tick,
} from '../__mock__/release-fixes-helpers';
import { emitAppStateChange } from '../__mock__/harness';

jest.mock('react', () => require('../__mock__/mini-react').mockReact());

const sent = (name: string) => JSON.parse(calls(name).at(-1)![0]);
const rules = (value: string) => [
  { host: 'cdn.example.com', headers: { Authorization: value } },
];
const FULL = {
  cache: { maxVideos: 5, protect: ['k1'] },
  keyRules: [{ rule: 'dropParams' as const, params: ['session'] }],
  origin: { headers: rules('old'), allowPrivateHosts: ['192.168.1.20'] },
  prefetch: { window: 7 },
};
const backAndForth = async () => {
  emitAppStateChange('background');
  await tick();
  emitAppStateChange('active');
  await tick();
};

beforeEach(setUp);
afterEach(tearDown);

describe('configure() called by the app', () => {
  it('rotating a token keeps every other option', async () => {
    const onLog = jest.fn();
    const manager = await started({
      ...FULL,
      logging: { level: 'info', onLog },
    });

    await manager.configure({ origin: { headers: rules('new') } });

    expect(sent('rustOriginHeaders')).toEqual(rules('new'));
    expect(sent('rustKeyRules')).toEqual(FULL.keyRules);
    expect(sent('rustAllowPrivateHosts')).toEqual(['192.168.1.20']);
    expect(sent('rustEvictionProtect')).toEqual(['k1']);
    expect(calls('rustLogConfigure').at(-1)).toEqual(['info', 256]);
    expect(calls('rustPrefetchConfigure').at(-1)![0]).toBe(7);

    manager.disableBridgeServer();
    await manager.enableBridgeServer(PORT);
    expect(calls('rustIndexStart').at(-1)!.slice(1, 3)).toEqual([1, 5]);
    manager.disableBridgeServer();
  });

  it('maxBytes drops maxVideos, maxVideos drops maxBytes; [] removes', async () => {
    const manager = await started(FULL);

    await manager.configure({ cache: { maxBytes: 1000 } });
    manager.disableBridgeServer();
    await manager.enableBridgeServer(PORT);
    expect(calls('rustIndexStart').at(-1)!.slice(1, 3)).toEqual([2, 1000]);

    await manager.configure({ cache: { maxVideos: 2 } });
    await manager.configure({ origin: { headers: [] }, keyRules: [] });
    expect(sent('rustOriginHeaders')).toEqual([]);
    expect(sent('rustKeyRules')).toEqual([]);
    manager.disableBridgeServer();
    await manager.enableBridgeServer(PORT);
    expect(calls('rustIndexStart').at(-1)!.slice(1, 3)).toEqual([1, 2]);
    manager.disableBridgeServer();
  });

  it('two calls at once both apply', async () => {
    const manager = await started(FULL);

    await Promise.all([
      manager.configure({ origin: { headers: rules('new') } }),
      manager.configure({ keyRules: [] }),
    ]);

    expect(sent('rustOriginHeaders')).toEqual(rules('new'));
    expect(sent('rustKeyRules')).toEqual([]);
    manager.disableBridgeServer();
  });

  it('refused by the core, the configuration in force is sent back', async () => {
    const manager = await started(FULL);
    mock.rustAllowPrivateHosts.mockImplementationOnce(async () =>
      JSON.stringify({ code: -7, error: 'bad-config', field: 'x' })
    );

    await expect(
      manager.configure({ origin: { headers: rules('new') } })
    ).rejects.toMatchObject({ code: 'CORE_REFUSED' });

    expect(sent('rustOriginHeaders')).toEqual(rules('old'));
    manager.disableBridgeServer();
  });
});

describe('the provider', () => {
  it('a changed config prop replaces the whole configuration', async () => {
    const view = provider({ config: FULL });
    await tick();

    view.set({ config: { origin: { headers: rules('new') } } });
    await tick();

    expect(sent('rustKeyRules')).toEqual([]);
    expect(sent('rustEvictionProtect')).toEqual([]);
    view.unmount();
  });

  it('keeps what the app configured across background', async () => {
    const view = provider({ config: FULL });
    await tick();
    await view.manager().configure({ origin: { headers: rules('new') } });

    await backAndForth();

    expect(sent('rustOriginHeaders')).toEqual(rules('new'));
    expect(sent('rustKeyRules')).toEqual(FULL.keyRules);
    view.unmount();
  });

  it('a refused update: the server still restarts, as configured', async () => {
    const onConfigError = jest.fn();
    const view = provider({ config: FULL, onConfigError });
    await tick();
    view.set({ config: { cache: { maxVideos: 0 } }, onConfigError });
    await tick();
    expect(onConfigError).toHaveBeenCalledTimes(1);

    await backAndForth();

    expect(view.manager().serverState.status).toBe('ready');
    expect(sent('rustKeyRules')).toEqual(FULL.keyRules);
    view.unmount();
  });

  it('a config refused at the mount still starts nothing', async () => {
    const view = provider({ config: { cache: { maxVideos: 0 } } });
    await tick();
    await backAndForth();

    expect(mock.rustServe).not.toHaveBeenCalled();
    view.unmount();
  });
});
