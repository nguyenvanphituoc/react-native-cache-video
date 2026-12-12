// The probe of `scripts/acceptance/rust-bad-values.sh`: it calls the native
// methods of the Rust core with each argument in turn null, of a wrong type and
// missing (with every argument after it), and with no argument at all, and says
// how each call ended. It starts when the app is launched with
// `-RNCV_BAD_VALUES 1` (iOS) or opened with `rncv://bad-values` (Android).

import {
  Linking,
  Platform,
  Settings,
  TurboModuleRegistry,
  type TurboModule,
} from 'react-native';

// longest wait for a promise to settle
const ANSWER_LIMIT_MS = 5000;
// a fault on the native thread ends the app after the call has returned
const SETTLE_MS = 1000;

export async function badValuesRequested(): Promise<boolean> {
  if (Platform.OS === 'ios') {
    return String(Settings.get('RNCV_BAD_VALUES')) === '1';
  }
  const url = await Linking.getInitialURL();
  return url?.startsWith('rncv://bad-values') === true;
}

type Method =
  | 'rustStart'
  | 'rustServe'
  | 'rustCancel'
  | 'rustSaveTotals'
  | 'rustSecret'
  | 'rustInit'
  | 'rustEvictionStart'
  | 'rustEvictionProtect'
  | 'rustEvictionStop'
  | 'rustEvictionReply'
  | 'rustIndexDump'
  | 'rustLogConfigure'
  | 'rustPrefetchConfigure'
  | 'rustPrefetch'
  | 'rustPrefetchAppState'
  | 'rustPrefetchStatus'
  | 'rustKeyRules'
  | 'rustExplainKey';
type Core = TurboModule & Record<Method, (...values: unknown[]) => unknown>;

// [name, a good value, a value of a wrong type]
type Argument = [string, unknown, unknown];

const port: Argument = ['port', 0, '5'];
const folder: Argument = ['cacheFolder', '/rncv-bad-values/', 5];

const METHODS: [Method, Argument[]][] = [
  ['rustStart', [port]],
  ['rustServe', [port, folder, ['denylist', 'token\n', 5]]],
  [
    'rustCancel',
    [
      ['playlistFile', 'rncv-none.m3u8', 5],
      ['listed', false, 'true'],
    ],
  ],
  ['rustSaveTotals', [folder, ['totals', '1\trncv-none.ts\n', 5]]],
  ['rustSecret', []],
  // the methods of the Rust core as the default engine
  ['rustInit', []],
  ['rustEvictionStart', [['timeoutMs', 2000, '5']]],
  ['rustEvictionProtect', [['keys', '[]', 5]]],
  ['rustEvictionStop', []],
  [
    'rustEvictionReply',
    [
      ['requestId', 1, '5'],
      ['victims', '[]', 5],
    ],
  ],
  ['rustIndexDump', []],
  [
    'rustLogConfigure',
    [
      ['level', 'off', 5],
      ['ringSize', 256, '5'],
    ],
  ],
  [
    'rustPrefetchConfigure',
    [
      ['window', 3, '5'],
      ['concurrency', 1, '5'],
      ['background', true, 'true'],
    ],
  ],
  ['rustPrefetch', [['addresses', '[]', 5]]],
  ['rustPrefetchAppState', [['background', false, 'false']]],
  ['rustPrefetchStatus', []],
  ['rustKeyRules', [['rules', '[]', 5]]],
  ['rustExplainKey', [['address', 'http://127.0.0.1:8899/none.m3u8', 5]]],
];

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

// `threw`, `rejected`, `resolved`, `returned` (no promise) or `pending`
async function outcomeOf(call: () => unknown): Promise<string> {
  let answer: unknown;
  try {
    answer = call();
  } catch (error) {
    return 'threw';
  }
  const promise = answer as Promise<unknown> | undefined;
  if (typeof promise?.then !== 'function') {
    return 'returned';
  }
  return Promise.race([
    promise.then(
      () => 'resolved',
      () => 'rejected'
    ),
    sleep(ANSWER_LIMIT_MS).then(() => 'pending'),
  ]);
}

export async function callWithBadValues(
  report: (values: Record<string, string>) => Promise<void>
): Promise<void> {
  const core = TurboModuleRegistry.getEnforcing<Core>('CacheVideoHttpProxy');
  for (const [method, args] of METHODS) {
    // no argument at all
    const none = await outcomeOf(() => core[method]());
    await sleep(SETTLE_MS);
    await report({ call: `${method}.none`, outcome: none });
    for (const [index, [name, , wrong]] of args.entries()) {
      for (const [kind, bad] of [
        ['null', null],
        ['wrong-type', wrong],
        ['missing', undefined],
      ] as const) {
        const given = kind === 'missing' ? index : args.length;
        const values = args
          .map(([, good], at) => (at === index ? bad : good))
          .slice(0, given);
        const outcome = await outcomeOf(() => core[method](...values));
        await sleep(SETTLE_MS);
        await report({ call: `${method}.${name}.${kind}`, outcome });
      }
    }
  }
}
