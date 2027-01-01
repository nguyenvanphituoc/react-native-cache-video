/** Two providers, removal on screen, and iOS `inactive`. */
import {
  HLS,
  MP4,
  calls,
  lib,
  mock,
  provider,
  setUp,
  tearDown,
  tick,
} from '../__mock__/release-fixes-helpers';
import { mount } from '../__mock__/mini-react';
import { emitAppStateChange } from '../__mock__/harness';

jest.mock('react', () => require('../__mock__/mini-react').mockReact());

const rules = [{ host: 'cdn.example.com', headers: { A: 'b' } }];

beforeEach(setUp);
afterEach(tearDown);

describe('a second provider', () => {
  it.each([
    ['mounted later', true],
    ['mounted at once', false],
  ])('%s: unmounting it leaves the first one serving', async (_name, later) => {
    const first = provider({ config: { origin: { headers: rules } } });
    if (later) {
      await tick();
    }
    const second = provider();
    await tick();
    const url = first.manager().reverseProxyURL(HLS);
    expect(second.manager().reverseProxyURL(HLS)).toBe(url);

    second.unmount();
    await tick(3000);

    expect(first.manager().serverState.status).toBe('ready');
    expect(first.manager().reverseProxyURL(HLS)).toBe(url);
    expect(lib().getServerState().status).toBe('ready');
    expect(mock.rustServe).toHaveBeenCalledTimes(1);
    expect(mock.rustStop).not.toHaveBeenCalled();
    expect(mock.rustIndexStop).not.toHaveBeenCalled();
    expect(mock.__rustConfiguration().originHeaders).toEqual(rules);
    first.unmount();
    expect(mock.rustStop).toHaveBeenCalled();
    expect(mock.rustIndexStop).toHaveBeenCalled();
  });

  it.each([
    ['mounted later', true],
    ['mounted at once', false],
  ])(
    '%s with another limit: the first limit is not overwritten',
    async (_name, later) => {
      const first = provider({ config: { cache: { maxBytes: 500_000_000 } } });
      if (later) {
        await tick();
      }
      const second = provider({ config: { cache: { maxVideos: 10 } } });
      await tick(1000);
      await second.manager().configure({ cache: { maxVideos: 5 } });

      // a count sent to an index that counts bytes would empty it
      const limits = calls('rustIndexSetLimit').map((call) => call[0]);
      expect(limits.filter((limit) => limit !== 500_000_000)).toEqual([]);
      second.unmount();
      first.unmount();
    }
  );

  it('what the second one does not name stays as the first one set it', async () => {
    const first = provider({
      config: { cache: { protect: ['k'] }, origin: { headers: rules } },
    });
    await tick();
    const second = provider({ config: { logging: { level: 'info' } } });
    await tick(1000);

    expect(mock.__rustConfiguration().originHeaders).toEqual(rules);
    expect(calls('rustEvictionProtect').pop()).toEqual(['["k"]']);
    second.unmount();
    first.unmount();
  });

  it('the first one unmounted: the second keeps the server and polls', async () => {
    const onLog = jest.fn();
    const first = provider();
    await tick();
    const second = provider({
      config: { logging: { level: 'info', onLog } },
    });
    await tick();

    first.unmount();
    const event = { ts: 1, level: 'info', event: 'e', module: 'm' };
    mock.__setRustPollExtras({ log: { events: [event], lost: 0 } });
    await tick(600);

    expect(second.manager().serverState.status).toBe('ready');
    expect(onLog).toHaveBeenCalledWith(event);
    second.unmount();
    expect(mock.rustStop).toHaveBeenCalled();
  });

  it('both come back after the background with one server', async () => {
    const first = provider();
    const second = provider();
    await tick();
    emitAppStateChange('background');
    await tick();
    mock.rustServe.mockClear();
    emitAppStateChange('active');
    await tick(600);

    expect(mock.rustServe).toHaveBeenCalledTimes(1);
    expect(first.manager().serverState.status).toBe('ready');
    expect(second.manager().serverState.status).toBe('ready');
    second.unmount();
    first.unmount();
  });
});

it('a manager disabled while another starts the server does not stop it', async () => {
  const { CacheManager } = lib();
  const first = new CacheManager();
  const second = new CacheManager();
  await first.configure({});
  await second.configure({});
  const one = first.enableBridgeServer(50327);
  const two = second.enableBridgeServer(50328);
  second.disableBridgeServer();
  await Promise.all([one, two]);
  await tick(600);

  expect(mock.rustStop).not.toHaveBeenCalled();
  expect(first.serverState.status).toBe('ready');
  first.disableBridgeServer();
});

it('with no provider, getCachedFileAsync is answered at once', async () => {
  const { CacheManagerContext } = require('../Hooks/useProxyCacheProvider');
  const manager = CacheManagerContext._currentValue.cacheManager;
  let answer: unknown = 'waiting';
  manager.getCachedFileAsync(MP4).then((file: unknown) => (answer = file));
  await tick();

  expect(answer).toBeUndefined();
});

describe('removeVideoFromCache of the video on screen', () => {
  async function screen() {
    const view = provider();
    await tick();
    let api: any;
    const child = mount(
      () => {
        api = lib().useAsyncCache();
        return null;
      },
      {},
      view.out.props.value
    );
    const unmount = () => {
      child.unmount();
      view.unmount();
    };
    return { api: () => api, unmount };
  }

  it('the deleted file of a cached mp4 leaves the screen', async () => {
    mock.__setRustCached(MP4, 10);
    const { api, unmount } = await screen();
    api().setVideoPlayUrlBy(MP4);
    await tick(400);
    expect(api().cachedVideoUrl).toMatch(/\.mp4$/);
    expect(api().cachedVideoUrl).not.toBe(MP4);

    await api().removeVideoFromCache(MP4);
    await tick(400);

    expect(api().cachedVideoUrl).toBeUndefined();
    unmount();
  });

  it('removed while waiting to be shown, it is never shown', async () => {
    mock.__setRustCached(MP4, 10);
    const { api, unmount } = await screen();
    api().setVideoPlayUrlBy(MP4);
    await tick(100);

    await api().removeVideoFromCache(MP4);
    await tick(400);

    expect(api().cachedVideoUrl).toBeUndefined();
    unmount();
  });
});

describe('iOS inactive (Control Center, app switcher, a system dialog)', () => {
  it('keeps the server, its port and its secret', async () => {
    const view = provider();
    await tick();
    const url = view.manager().reverseProxyURL(HLS);

    emitAppStateChange('inactive');
    await tick();
    expect(view.manager().reverseProxyURL(HLS)).toBe(url);
    emitAppStateChange('active');
    await tick(600);

    expect(view.manager().reverseProxyURL(HLS)).toBe(url);
    expect(mock.rustServe).toHaveBeenCalledTimes(1);
    expect(mock.rustStop).not.toHaveBeenCalled();
    expect(calls('rustPrefetchAppState').map((c) => c[0])).toEqual([false]);
    view.unmount();
  });

  it('on the way back from the background, waits for active', async () => {
    const view = provider();
    await tick();
    emitAppStateChange('background');
    await tick();
    emitAppStateChange('inactive');
    await tick();

    expect(view.manager().serverState.status).toBe('idle');
    emitAppStateChange('active');
    await tick();
    expect(view.manager().serverState.status).toBe('ready');
    view.unmount();
  });
});
