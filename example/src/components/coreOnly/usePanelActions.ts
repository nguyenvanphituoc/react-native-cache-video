import * as React from 'react';
import {
  getServerState,
  subscribeServerState,
  useProxyCacheManager,
  type ServerState,
} from 'react-native-cache-video';
import { VIDEOS, type Shown } from './config';
import {
  blockJavaScript,
  report,
  sleep,
  waitFor,
  type CoreOnlyRun,
} from './shared';

// The state of the panel and what its buttons and the scenarios do.
export function usePanelActions(
  run: CoreOnlyRun,
  shown: React.MutableRefObject<Shown>
) {
  const { cacheManager } = useProxyCacheManager();
  const [state, setState] = React.useState<ServerState>(getServerState);
  const [uri, setUri] = React.useState<string>();
  const [line, setLine] = React.useState('starting');
  const [busy, setBusy] = React.useState(run.busy);
  const [view, setView] = React.useState<Shown>(shown.current);
  const player = React.useRef({ time: 0, error: '' });

  const show = React.useCallback(
    (patch: Partial<Shown>) => {
      shown.current = { ...shown.current, ...patch };
      setView(shown.current);
    },
    [shown]
  );
  React.useEffect(() => subscribeServerState(setState), []);
  // the log arrives from outside this component: show what the holder has
  React.useEffect(() => {
    const timer = setInterval(() => {
      if (shown.current !== view) {
        setView(shown.current);
      }
    }, 500);
    return () => clearInterval(timer);
  }, [shown, view]);

  // U13: the switch keeps the JavaScript thread busy, 800 ms of every 850
  React.useEffect(() => {
    if (!busy) {
      return;
    }
    let live = true;
    const tick = () => {
      if (!live) {
        return;
      }
      blockJavaScript(800);
      setTimeout(tick, 50);
    };
    const timer = setTimeout(tick, 50);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [busy]);

  const dump = React.useCallback(async () => {
    const entries = await cacheManager.dump();
    show({ dump: entries });
    return entries;
  }, [cacheManager, show]);

  const explain = React.useCallback(async () => {
    const key = await cacheManager.explainKey(`${VIDEOS[0]}?token=abc&a=1`);
    const same = await cacheManager.explainKey(`${VIDEOS[0]}?a=1`);
    const text = `key ${key.key} rule ${
      key.rule ?? 'none'
    } (same key without the token: ${key.key === same.key ? 'yes' : 'no'})`;
    show({ explain: text });
    return { key, same, text };
  }, [cacheManager, show]);

  // plays `address` until it moves and reports it
  const play = React.useCallback(
    async (name: string, address: string, seconds = 3) => {
      setLine(name);
      setUri(undefined);
      await sleep(500);
      const now = { time: 0, error: '' };
      player.current = now;
      setUri(address);
      const ok =
        (await waitFor(() => now.time >= seconds || now.error !== '')) &&
        now.error === '';
      await report({
        step: 'played',
        source: name,
        ok: ok ? 1 : 0,
        at: now.time.toFixed(1),
        error: now.error,
      });
      setUri(undefined);
      await sleep(500);
      return ok;
    },
    []
  );

  // the core took `urls`, and the index stopped changing for about a second
  const prefetchAll = React.useCallback(
    async (urls: string[]) => {
      const taken = await cacheManager.prefetch(urls);
      const limit = Date.now() + 40000;
      let last = '';
      let still = 0;
      while (Date.now() < limit && still < 4) {
        await sleep(300);
        const entries = await cacheManager.dump();
        const now = entries.map((e) => `${e.key}:${e.files}`).join(',');
        still = now === last && now !== '' ? still + 1 : 0;
        last = now;
      }
      return { taken, finished: still >= 4 };
    },
    [cacheManager]
  );

  return {
    cacheManager,
    state,
    uri,
    line,
    setLine,
    busy,
    setBusy,
    view,
    player,
    dump,
    explain,
    play,
    prefetchAll,
  };
}
