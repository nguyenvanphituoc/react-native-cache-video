/**
 * Spike section: the JavaScript path from the example app to the native method
 * and back to a player.
 *
 * The repo has no React renderer, so the section is called as a function with a
 * minimal stand-in for React's hook state, and its element tree is read.
 */
import { NativeModules } from 'react-native';
import { resetTestHarness } from '../__mock__/harness';
import NativeProxyMock from '../__mock__/native-cache-video-http-proxy';

const hooks = { slots: [] as any[], index: 0, effects: [] as (() => void)[] };

jest.mock('react', () => {
  const actual = jest.requireActual('react');
  const slot = (initial: () => unknown) => {
    const i = hooks.index++;
    if (!(i in hooks.slots)) hooks.slots[i] = initial();
    return i;
  };
  return {
    ...actual,
    useRef: (initial: unknown) =>
      hooks.slots[slot(() => ({ current: initial }))],
    useState: (initial: unknown) => {
      const i = slot(() => initial);
      return [hooks.slots[i], (next: unknown) => (hooks.slots[i] = next)];
    },
    useCallback: (callback: unknown) => hooks.slots[slot(() => callback)],
    useEffect: (effect: () => void) => {
      hooks.effects.push(effect);
    },
  };
});
jest.mock('react-native-video', () => 'Video', { virtual: true });
jest.mock('react-native-cache-video', () => require('../index'), {
  virtual: true,
});

// The example app has its own copies of React and React Native. Point the ones
// the section resolves at the library's, so the mocks above and the preset apply.
for (const name of [
  'react',
  'react/jsx-runtime',
  'react/jsx-dev-runtime',
  'react-native',
]) {
  const fromExample = require.resolve(name, {
    paths: [`${__dirname}/../../example/src/components`],
  });
  if (fromExample !== require.resolve(name)) {
    jest.doMock(fromExample, () => require(name));
  }
}

const RustSpike = require('../../example/src/components/RustSpike').default;

const fetchMock = jest.fn((_url: string) => Promise.resolve());
const seek = jest.fn();
const flush = () => new Promise((resolve) => setImmediate(resolve));

type Element = { type: unknown; props: any; ref?: any };

const find = (
  node: any,
  match: (e: Element) => boolean
): Element | undefined => {
  if (Array.isArray(node)) {
    return node.map((n) => find(n, match)).find(Boolean);
  }
  if (!node?.props) return undefined;
  return match(node) ? node : find(node.props.children, match);
};

const render = () => {
  hooks.index = 0;
  const tree = RustSpike();
  hooks.effects.splice(0).forEach((effect) => effect());
  const byId = (id: string) => find(tree, (e) => e.props.testID === id)!;
  const video = find(tree, (e) => e.type === 'Video');
  // what React would do with the player's ref on mount
  const ref = (video as any)?.ref ?? video?.props.ref;
  if (ref) ref.current = { seek };
  return {
    button: byId('spike-play-button'),
    readout: byId('spike-readout'),
    player: byId('spike-player'),
    video,
  };
};

const progress = (currentTime: number) => {
  render().video!.props.onProgress({ currentTime });
};
const marks = () => fetchMock.mock.calls.map(([url]) => url);

beforeEach(() => {
  resetTestHarness();
  hooks.slots = [];
  hooks.effects = [];
  fetchMock.mockClear();
  seek.mockClear();
  (globalThis as any).fetch = fetchMock;
});

describe('rustSpikeStart', () => {
  it('is reachable from the package root and calls the native method', async () => {
    const { rustSpikeStart } = require('../index');

    await expect(rustSpikeStart('https://example.com/')).resolves.toEqual({
      port: 49200,
      certificate: 'ok HTTP/1.1 200 OK',
    });
    expect(NativeModules.CacheVideoHttpProxy.rustSpikeStart).toBe(
      NativeProxyMock.rustSpikeStart
    );
    expect(NativeProxyMock.rustSpikeStart).toHaveBeenCalledWith(
      'https://example.com/'
    );
    expect(NativeProxyMock.__contractViolations).toEqual([]);
  });
});

describe('spike section: the start succeeds', () => {
  it('starts once on its own, shows the result and feeds the player', async () => {
    const first = render();
    expect(first.readout.props.children).toBe('rust: not started');
    expect(first.readout.props['data-state']).toBe('idle');
    expect(first.player.props['data-state']).toBe('idle');
    expect(first.video).toBeUndefined();

    const loading = render();
    expect(loading.readout.props.children).toBe('rust: starting');
    expect(loading.button.props['data-state']).toBe('loading');
    await flush();
    const ready = render();

    expect(NativeProxyMock.rustSpikeStart).toHaveBeenCalledTimes(1);
    expect(NativeProxyMock.__contractViolations).toEqual([]);
    expect(ready.readout.props.children).toBe(
      'rust: port 49200\ncertificate: ok HTTP/1.1 200 OK'
    );
    expect(ready.readout.props['data-state']).toBe('success');
    expect(ready.button.props['data-state']).toBe('idle');
    expect(ready.player.props['data-state']).toBe('loading');
    expect(ready.video!.props.source).toEqual({
      uri: 'http://127.0.0.1:49200/sample/index.m3u8',
    });
  });

  it('plays HLS, seeks, then MP4, marking seek-ok only past the target', async () => {
    const origin = 'http://127.0.0.1:49200';
    render();
    await flush();

    progress(0);
    expect(marks()).toEqual([]);
    progress(0.25);
    expect(marks()).toEqual([`${origin}/__mark?hls-playing`]);
    expect(seek).toHaveBeenCalledWith(10);
    expect(render().player.props['data-state']).toBe('success');

    // before the seek lands, and on landing exactly on the target
    progress(0.5);
    progress(10);
    expect(marks()).toHaveLength(1);

    const hls = render().video!;
    progress(11.2);
    expect(marks()[1]).toBe(`${origin}/__mark?hls-seek-ok`);
    expect(render().video!.props.source).toEqual({
      uri: `${origin}/sample/video.mp4`,
    });

    // a late event of the HLS player counts for nothing
    hls.props.onProgress({ currentTime: 12 });
    expect(marks()).toHaveLength(2);

    progress(0.25);
    progress(11.5);
    progress(12);
    expect(marks().slice(2)).toEqual([
      `${origin}/__mark?mp4-playing`,
      `${origin}/__mark?mp4-seek-ok`,
    ]);
    expect(seek).toHaveBeenCalledTimes(2);
  });

  it('shows and marks a player error once', async () => {
    render();
    await flush();

    const { video } = render();
    video!.props.onError({ error: { code: -1 } });
    video!.props.onError({ error: { code: -1 } });
    const after = render();

    expect(marks()).toEqual(['http://127.0.0.1:49200/__mark?error-hls']);
    expect(after.readout.props.children).toContain(
      'player: error-hls {"code":-1}'
    );
    expect(after.readout.props['data-state']).toBe('error');
    expect(after.player.props['data-state']).toBe('error');
  });

  it('reports a failed certificate as an error and still plays', async () => {
    NativeProxyMock.__setRustSpikeResult({
      port: 50000,
      certificate: 'failed: untrusted root',
    });
    render();
    await flush();
    const after = render();

    expect(after.readout.props.children).toBe(
      'rust: port 50000\ncertificate: failed: untrusted root'
    );
    expect(after.readout.props['data-state']).toBe('error');
    expect(after.video!.props.source).toEqual({
      uri: 'http://127.0.0.1:50000/sample/index.m3u8',
    });
  });

  it('runs again from the button', async () => {
    render();
    await flush();

    render().button.props.children.props.onPress();
    expect(render().video).toBeUndefined();
    await flush();

    expect(NativeProxyMock.rustSpikeStart).toHaveBeenCalledTimes(2);
    expect(render().video).toBeDefined();
  });
});

describe('spike section: the start rejects', () => {
  it('names the code, gives the player no source and marks nothing', async () => {
    NativeProxyMock.__setRustSpikeRejection(
      Object.assign(new Error('sample not found'), {
        code: 'RUST_START_FAILED',
      })
    );
    render();
    await flush();
    const after = render();

    expect(after.readout.props.children).toBe('rust: failed RUST_START_FAILED');
    expect(after.readout.props['data-state']).toBe('error');
    expect(after.video).toBeUndefined();
    expect(after.player.props['data-state']).toBe('idle');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
