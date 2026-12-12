// The Rust core behind the `rustPlayback` option: when it serves, the calls
// that start and stop it, and what it exchanges with the cache index. Every
// value from the native side is checked here.
import { CacheVideoHttpProxy } from './nativeProxy';
import type {
  CoreAccessBatchItem,
  CoreCandidate,
  CoreConfig,
  CoreErrorCode,
  CoreEvictionRequest,
  CoreKeyRule,
  CoreLogEvent,
  CoreLogLevel,
} from '../types/type';
import {
  DEFAULT_DENYLIST_PARAMS,
  getDefaultCacheKeyPolicy,
} from '../Utils/cacheKeyPolicy';
import { KEY_PREFIX } from '../Utils/constants';

/** The core cannot run a consumer's `urlKeyExtractor`, so JavaScript serves
 * an app that has one. */
export function rustCoreCanServe(): boolean {
  return !getDefaultCacheKeyPolicy()?.urlKeyExtractor;
}

// 128 bits as hex, what the core makes.
const isSecret = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{32}$/.test(value);

/** Resolves with the bound port and the secret every request to it must
 * carry; rejects when the core cannot start or gives no secret. */
export async function startRustCore(
  port: number,
  cacheFolder: string
): Promise<{ port: number; secret: string }> {
  const denylist =
    getDefaultCacheKeyPolicy()?.denylistParams ?? DEFAULT_DENYLIST_PARAMS;
  // inside an async function: a binary without the method rejects too
  const bound = await CacheVideoHttpProxy.rustServe(
    port,
    cacheFolder,
    denylist.map((name) => `${name}\n`).join('')
  );
  const secret: unknown = await CacheVideoHttpProxy.rustSecret();
  if (!isSecret(secret)) {
    // the value is not quoted: it must not reach a log
    throw new Error('the Rust core gave no secret');
  }
  return { port: bound, secret };
}

export function stopRustCore(): void {
  CacheVideoHttpProxy.rustStop();
}

/** Something the core did. `file` and `owner` are file names in the cache
 * folder; `owner` is the playlist file of the video the file belongs to. */
export type RustCoreReport =
  | {
      kind: 'playlist';
      file: string;
      status: 'MISS' | 'STALE-FALLBACK';
      /** Present when the file is there to be listed. */
      bytes?: number;
    }
  | {
      kind: 'file';
      owner: string;
      file: string;
      bytes: number;
      /** For a part of a resource: the length of the whole of it. */
      total?: number;
    }
  // The index evicted a video: its playlist or main file, and every file it
  // deleted. Only while the core's index runs.
  | { kind: 'evicted'; owner: string; files: string[]; bytes: number }
  // Something the index has to tell, once per `id`.
  | { kind: 'notice'; id: number; code: string; detail?: string };

export interface RustCorePoll {
  /** 0 when the core no longer serves. */
  port: number;
  /** Playlist files of the videos something is being fetched for. */
  busy: string[];
  reports: RustCoreReport[];
  /** A request for the developer's policy, once per request. */
  evictionRequest?: CoreEvictionRequest;
  /** The reads of each video since the last poll. */
  accessBatch?: CoreAccessBatchItem[];
  /** The events of the core's ring, and the total pushed out of it. */
  log?: { events: CoreLogEvent[]; lost: number };
}

// A name the core may give: of the cache folder, never a path out of it.
function isCacheFileName(name: unknown): name is string {
  return (
    typeof name === 'string' &&
    name.startsWith(`${KEY_PREFIX}-`) &&
    !/[/\\]/.test(name)
  );
}

const isSize = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

function isReport(value: unknown): value is RustCoreReport {
  const report = value as { [key in string]?: unknown } | null;
  if (report?.kind === 'evicted') {
    return (
      isCacheFileName(report.owner) &&
      Array.isArray(report.files) &&
      report.files.every(isCacheFileName) &&
      isSize(report.bytes)
    );
  }
  if (report?.kind === 'notice') {
    return (
      typeof report.code === 'string' &&
      report.code !== '' &&
      isSize(report.id) &&
      (report.detail === undefined || typeof report.detail === 'string')
    );
  }
  if (!report || !isCacheFileName(report.file)) {
    return false;
  }
  if (report.kind === 'playlist') {
    return (
      (report.status === 'MISS' || report.status === 'STALE-FALLBACK') &&
      (report.bytes === undefined || isSize(report.bytes))
    );
  }
  return (
    report.kind === 'file' &&
    isCacheFileName(report.owner) &&
    isSize(report.bytes) &&
    (report.total === undefined || isSize(report.total))
  );
}

function parseJson(json: unknown): any {
  try {
    return typeof json === 'string' ? JSON.parse(json) : undefined;
  } catch (error) {
    return undefined;
  }
}

const namesIn = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter(isCacheFileName) : [];

/** The cache key of the file called `name`: what `keyFor` gives its url. */
export function cacheKeyOfFile(name: string): string {
  return name.slice(KEY_PREFIX.length + 1).split('.')[0]!;
}

/** What the core did since the last call; `undefined` when it cannot say.
 * Never rejects. A report with a missing or wrong field is left out. */
export async function pollRustCore(): Promise<RustCorePoll | undefined> {
  try {
    const answer = parseJson(await CacheVideoHttpProxy.rustPoll());
    if (!answer || !isSize(answer.port)) {
      return undefined;
    }
    const poll: RustCorePoll = {
      port: answer.port,
      busy: namesIn(answer.busy),
      reports: Array.isArray(answer.reports)
        ? answer.reports.filter(isReport)
        : [],
    };
    const request = toEvictionRequest(answer.evictionRequest);
    if (request) {
      poll.evictionRequest = request;
    }
    if (Array.isArray(answer.accessBatch)) {
      poll.accessBatch = answer.accessBatch.filter(isAccessItem);
    }
    const log = toLog(answer.log);
    if (log) {
      poll.log = log;
    }
    return poll;
  } catch (error) {
    return undefined;
  }
}

/**
 * Stops the core from writing the video whose playlist file is `playlistFile`
 * (`''`: every video), with `listed` also the playlists it lists, and resolves
 * with the names of its files. The native call is made before this returns.
 * Never rejects: a core that cannot be asked names nothing.
 */
export async function cancelInRustCore(
  playlistFile: string,
  listed: boolean
): Promise<string[]> {
  try {
    return namesIn(
      parseJson(await CacheVideoHttpProxy.rustCancel(playlistFile, listed))
    );
  } catch (error) {
    return [];
  }
}

/** Hands the core the totals of the parts the index lists. */
export function saveRustCoreTotals(
  cacheFolder: string,
  totals: ReadonlyMap<string, number>
): void {
  let lines = '';
  totals.forEach((total, path) => {
    const name = path.slice(cacheFolder.length);
    if (
      path.startsWith(cacheFolder) &&
      isCacheFileName(name) &&
      isSize(total)
    ) {
      lines += `${total}\t${name}\n`;
    }
  });
  if (!lines) {
    return;
  }
  try {
    CacheVideoHttpProxy.rustSaveTotals(cacheFolder, lines);
  } catch (error) {
    // a binary without the method cannot start the core either
  }
}

// - MARK: the cache index of the core
// A video is owned by the name of its main file (the playlist, or the MP4):
// `react-native-cache-video-<hash>.<ext>`. The bridge keeps the order of calls:
// one made before another reaches the core before it.

/** What the core's index decides by; the codes of `rncv_core_index_start`. */
export type RustIndexPolicy = 0 | 1 | 2; // free, count of videos, bytes

/** Something the index tells the app. `id` is unique: take each once. */
export interface RustIndexNotice {
  id: number;
  code: string;
  detail?: string;
}

export type RustIndexStart =
  | { started: true; notices: RustIndexNotice[] }
  | {
      started: false;
      /** `bad-limit`, `unwritable`, `bad-argument`, or `unavailable` when the
       * core cannot be asked. */
      reason: string;
    };

function isNotice(value: unknown): value is RustIndexNotice {
  return isReport({ kind: 'notice', ...(value as object) });
}

/** The name of a file in `cacheFolder`, from a path; `undefined` when the
 * path is not directly in it, or is not a cached file's name. */
export function cacheFileName(
  cacheFolder: string,
  path: string
): string | undefined {
  const name = path.startsWith(cacheFolder)
    ? path.slice(cacheFolder.length)
    : path;
  return isCacheFileName(name) ? name : undefined;
}

/** Opens the index of `cacheFolder`, which then decides what is kept there.
 * Never rejects: a core that cannot be asked, or refuses, is `started: false`
 * and no index runs. */
export async function startRustIndex(
  cacheFolder: string,
  policy: RustIndexPolicy,
  capacity: number
): Promise<RustIndexStart> {
  try {
    const answer = parseJson(
      await CacheVideoHttpProxy.rustIndexStart(
        cacheFolder,
        policy,
        capacity,
        true
      )
    );
    if (answer?.code === 0) {
      return {
        started: true,
        notices: Array.isArray(answer.notices)
          ? answer.notices.filter(isNotice)
          : [],
      };
    }
    return {
      started: false,
      reason: typeof answer?.error === 'string' ? answer.error : 'unavailable',
    };
  } catch (error) {
    return { started: false, reason: 'unavailable' };
  }
}

/** Closes the index; it writes itself once more. Nothing to do without one. */
export function stopRustIndex(): void {
  try {
    CacheVideoHttpProxy.rustIndexStop();
  } catch (error) {
    // a binary without the method never started one
  }
}

/** One file of a video, verified by JavaScript. */
export interface RustIndexFile {
  name: string;
  /** Above zero; the core counts the size on disk. */
  bytes: number;
  /** For a part of a resource: the length of the whole of it. */
  total?: number;
}

/** Lists verified files under `owner`. Resolves with how many the core
 * indexed; `-1` when it cannot be asked. Never rejects. */
export async function registerInRustIndex(
  owner: string,
  files: RustIndexFile[]
): Promise<number> {
  const lines = files
    .filter(
      (file) =>
        isCacheFileName(file.name) &&
        Number.isSafeInteger(file.bytes) &&
        file.bytes > 0
    )
    .map((file) => `${file.bytes}\t${file.total ?? ''}\t${file.name}\n`)
    .join('');
  if (!lines || !isCacheFileName(owner)) {
    return 0;
  }
  try {
    const count: unknown = await CacheVideoHttpProxy.rustIndexRegister(
      owner,
      lines
    );
    return typeof count === 'number' ? count : -1;
  } catch (error) {
    return -1;
  }
}

/** Marks a video as in use (`true`) or ends one mark (`false`). */
export function holdInRustIndex(owner: string, inUse: boolean): void {
  if (!isCacheFileName(owner)) {
    return;
  }
  try {
    if (inUse) {
      CacheVideoHttpProxy.rustIndexMark(owner);
    } else {
      CacheVideoHttpProxy.rustIndexRelease(owner);
    }
  } catch (error) {
    // a binary without the method has no index
  }
}

async function namesOrUndefined(
  call: () => Promise<string>
): Promise<string[] | undefined> {
  try {
    const answer = parseJson(await call());
    return Array.isArray(answer) ? namesIn(answer) : undefined;
  } catch (error) {
    return undefined;
  }
}

/** Takes a video out of the index; the core deletes its files. Resolves with
 * their names, or `undefined` when the core cannot do it (no index runs). */
export function removeFromRustIndex(
  owner: string
): Promise<string[] | undefined> {
  return namesOrUndefined(() => CacheVideoHttpProxy.rustIndexRemove(owner));
}

/** As `removeFromRustIndex`, for every video. */
export function clearRustIndex(): Promise<string[] | undefined> {
  return namesOrUndefined(() => CacheVideoHttpProxy.rustIndexClear());
}

/** Changes the limit of the running index: a count of videos, or bytes, as it
 * started with. `true` when the core took it. */
export async function setRustIndexLimit(capacity: number): Promise<boolean> {
  try {
    return (await CacheVideoHttpProxy.rustIndexSetLimit(capacity)) === 0;
  } catch (error) {
    return false;
  }
}

// - MARK: What the poll carries besides reports
function isAccessItem(value: unknown): value is CoreAccessBatchItem {
  const item = value as { [key in string]?: unknown } | null;
  return (
    !!item &&
    typeof item.key === 'string' &&
    item.key !== '' &&
    isSize(item.count)
  );
}

function isCandidate(value: unknown): value is CoreCandidate {
  const item = value as { [key in string]?: unknown } | null;
  return (
    !!item &&
    typeof item.key === 'string' &&
    item.key !== '' &&
    isSize(item.size) &&
    isSize(item.count) &&
    isSize(item.lastAccess)
  );
}

function toEvictionRequest(value: unknown): CoreEvictionRequest | undefined {
  const request = value as { [key in string]?: unknown } | null;
  if (!request || !isSize(request.id) || !Array.isArray(request.candidates)) {
    return undefined;
  }
  return {
    id: request.id,
    policy: typeof request.policy === 'string' ? request.policy : '',
    capacity: isSize(request.capacity) ? request.capacity : 0,
    entries: isSize(request.entries) ? request.entries : 0,
    bytes: isSize(request.bytes) ? request.bytes : 0,
    candidates: request.candidates.filter(isCandidate),
    protected: Array.isArray(request.protected)
      ? request.protected.filter((key) => typeof key === 'string')
      : [],
  };
}

const LOG_LEVELS = ['error', 'warn', 'info', 'debug'];

function toLog(
  value: unknown
): { events: CoreLogEvent[]; lost: number } | undefined {
  const log = value as { [key in string]?: unknown } | null;
  if (!log || !Array.isArray(log.events)) {
    return undefined;
  }
  const events: CoreLogEvent[] = [];
  log.events.forEach((raw) => {
    const event = raw as { [key in string]?: unknown } | null;
    if (
      event &&
      typeof event.event === 'string' &&
      typeof event.level === 'string' &&
      LOG_LEVELS.includes(event.level)
    ) {
      events.push({
        ...event,
        ts:
          typeof event.ts === 'number' || typeof event.ts === 'string'
            ? event.ts
            : 0,
        module: typeof event.module === 'string' ? event.module : 'core',
      } as CoreLogEvent);
    }
  });
  return { events, lost: isSize(log.lost) ? log.lost : 0 };
}

// - MARK: Errors with a stable code
export type CoreError = Error & {
  code: CoreErrorCode | string;
  /** The config field or the argument at fault. */
  field?: string;
  /** For OPTION_REMOVED: where the replacement is written. */
  migration?: string;
};

export const MIGRATION_GUIDE = 'docs/migration-rust-core.md';
/** DeviceEventEmitter event with a `{ code, message }` for a host app that
 * shows why the core is not running. */
export const CORE_ERROR_EVENT = 'RNCV_CORE_ERROR';

export function coreError(
  code: CoreErrorCode | string,
  message: string,
  extra: { field?: string; migration?: string } = {}
): CoreError {
  const error = new Error(message) as CoreError;
  error.code = code;
  if (extra.field !== undefined) {
    error.field = extra.field;
  }
  if (extra.migration !== undefined) {
    error.migration = extra.migration;
  }
  return error;
}

/** What a native rejection or a missing method says, with its own code. */
function fromNative(error: unknown): CoreError {
  const failure = error as { code?: unknown; message?: unknown } | null;
  if (typeof failure?.code === 'string') {
    return coreError(
      failure.code,
      typeof failure.message === 'string' ? failure.message : failure.code
    );
  }
  // a binary built before these methods has none of them
  if (error instanceof TypeError) {
    return coreError(
      'CORE_MISSING',
      'the native module has no Rust core methods: rebuild the app'
    );
  }
  return coreError('CORE_REFUSED', 'the Rust core did not answer');
}

// - MARK: The one configuration
export interface ParsedCoreConfig {
  legacyJsProxy: boolean;
  /** Kept for the JavaScript proxy only; set only with `legacyJsProxy`. */
  legacyOptions: {
    delegate?: unknown;
    urlKeyExtractor?: unknown;
    onAccess?: unknown;
    onEvict?: unknown;
  };
  cache: {
    maxBytes?: number;
    maxVideos?: number;
    chooseVictims?: NonNullable<CoreConfig['cache']>['chooseVictims'];
    onAccessBatch?: NonNullable<CoreConfig['cache']>['onAccessBatch'];
    /** Keys the core never evicts. */
    protect?: string[];
  };
  prefetch: { window: number; concurrency: number; runInBackground: boolean };
  keyRules: CoreKeyRule[];
  logging: {
    level: CoreLogLevel;
    ringSize: number;
    evictionTimeoutMs: number;
    onLog?: NonNullable<CoreConfig['logging']>['onLog'];
  };
  clearOnStart: boolean;
}

export const CORE_DEFAULTS = {
  prefetchWindow: 3,
  prefetchConcurrency: 1,
  prefetchInBackground: true,
  logLevel: 'off' as CoreLogLevel,
  logRingSize: 256,
  evictionTimeoutMs: 2000,
};

const REMOVED_OPTIONS = ['delegate', 'urlKeyExtractor', 'onAccess', 'onEvict'];
const TOP_LEVEL = [
  'legacyJsProxy',
  'cache',
  'prefetch',
  'keyRules',
  'logging',
  'clear',
  ...REMOVED_OPTIONS,
];

function describeValue(value: unknown): string {
  if (typeof value === 'string') {
    return JSON.stringify(value);
  }
  return value === null || typeof value !== 'object'
    ? String(value)
    : Array.isArray(value)
    ? 'an array'
    : 'an object';
}

function invalid(field: string, expected: string, value: unknown): CoreError {
  return coreError(
    'CONFIG_INVALID',
    `${
      field === 'config' ? field : `config.${field}`
    }: expected ${expected}, got ${describeValue(value)}`,
    { field }
  );
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function sectionOf(
  config: Record<string, unknown>,
  name: string,
  allowed: string[]
): Record<string, unknown> {
  const value = config[name];
  if (value === undefined) {
    return {};
  }
  if (!isPlainObject(value)) {
    throw invalid(name, 'an object', value);
  }
  Object.keys(value).forEach((key) => {
    if (!allowed.includes(key)) {
      throw coreError(
        'CONFIG_INVALID',
        `config.${name}.${key}: unknown field`,
        { field: `${name}.${key}` }
      );
    }
  });
  return value;
}

function wholeNumber(
  value: unknown,
  field: string,
  min: number,
  max?: number
): number {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < min ||
    (max !== undefined && value > max)
  ) {
    throw invalid(
      field,
      max === undefined
        ? `a whole number from ${min}`
        : `a whole number from ${min} to ${max}`,
      value
    );
  }
  return value;
}

function booleanOf(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') {
    throw invalid(field, 'true or false', value);
  }
  return value;
}

function functionOf<T>(value: unknown, field: string): T {
  if (typeof value !== 'function') {
    throw invalid(field, 'a function', value);
  }
  return value as T;
}

// The most keys `cache.protect` may hold (the core refuses more).
const MAX_PROTECTED_KEYS = 10_000;

function nameList(value: unknown, field: string): string[] {
  if (
    !Array.isArray(value) ||
    !value.every((item) => typeof item === 'string' && item !== '')
  ) {
    throw invalid(field, 'a list of non-empty strings', value);
  }
  return [...value];
}

function parseKeyRules(value: unknown): CoreKeyRule[] {
  if (!Array.isArray(value)) {
    throw invalid('keyRules', 'a list of rules', value);
  }
  return value.map((rule, at) => {
    const field = `keyRules[${at}]`;
    if (!isPlainObject(rule)) {
      throw invalid(field, 'an object', rule);
    }
    const only = (names: string[]) =>
      Object.keys(rule).forEach((key) => {
        if (key !== 'rule' && !names.includes(key)) {
          throw coreError(
            'CONFIG_INVALID',
            `config.${field}.${key}: unknown field`,
            {
              field: `${field}.${key}`,
            }
          );
        }
      });
    switch (rule.rule) {
      case 'dropParams':
      case 'keepParams':
        only(['params']);
        return {
          rule: rule.rule,
          params: nameList(rule.params, `${field}.params`),
        };
      case 'dropHost':
        only(['hosts']);
        return rule.hosts === undefined
          ? { rule: 'dropHost' }
          : { rule: 'dropHost', hosts: nameList(rule.hosts, `${field}.hosts`) };
      case 'keepHost':
        only(['hosts']);
        return {
          rule: 'keepHost',
          hosts: nameList(rule.hosts, `${field}.hosts`),
        };
      case 'replacePathPart':
        only(['pattern', 'with']);
        if (typeof rule.pattern !== 'string' || rule.pattern === '') {
          throw invalid(`${field}.pattern`, 'a non-empty string', rule.pattern);
        }
        if (typeof rule.with !== 'string') {
          throw invalid(`${field}.with`, 'a string', rule.with);
        }
        return {
          rule: 'replacePathPart',
          pattern: rule.pattern,
          with: rule.with,
        };
      default:
        throw invalid(
          `${field}.rule`,
          'dropParams, keepParams, dropHost, keepHost or replacePathPart',
          rule.rule
        );
    }
  });
}

/**
 * Checks the one configuration object with hand-written guards and returns it
 * with its defaults filled in. Throws CONFIG_INVALID naming the field, or
 * OPTION_REMOVED naming the option. Changes nothing.
 */
export function parseCoreConfig(config: unknown): ParsedCoreConfig {
  if (!isPlainObject(config)) {
    throw invalid('config', 'an object', config);
  }
  Object.keys(config).forEach((key) => {
    if (!TOP_LEVEL.includes(key)) {
      throw coreError('CONFIG_INVALID', `config.${key}: unknown section`, {
        field: key,
      });
    }
  });
  const legacyJsProxy =
    config.legacyJsProxy === undefined
      ? false
      : booleanOf(config.legacyJsProxy, 'legacyJsProxy');
  const legacyOptions: ParsedCoreConfig['legacyOptions'] = {};
  REMOVED_OPTIONS.forEach((name) => {
    const value = config[name];
    if (value === undefined) {
      return;
    }
    if (!legacyJsProxy) {
      throw coreError(
        'OPTION_REMOVED',
        `config.${name} was removed: the Rust core cannot run it. See ${MIGRATION_GUIDE} for the replacement, or set legacyJsProxy: true (deprecated) to keep the JavaScript proxy.`,
        { field: name, migration: MIGRATION_GUIDE }
      );
    }
    (legacyOptions as Record<string, unknown>)[name] = value;
  });

  const cacheIn = sectionOf(config, 'cache', [
    'maxBytes',
    'maxVideos',
    'chooseVictims',
    'onAccessBatch',
    'protect',
  ]);
  const cache: ParsedCoreConfig['cache'] = {};
  if (cacheIn.maxBytes !== undefined) {
    cache.maxBytes = wholeNumber(cacheIn.maxBytes, 'cache.maxBytes', 1);
  }
  if (cacheIn.maxVideos !== undefined) {
    cache.maxVideos = wholeNumber(cacheIn.maxVideos, 'cache.maxVideos', 1);
  }
  if (cache.maxBytes !== undefined && cache.maxVideos !== undefined) {
    throw coreError(
      'CONFIG_INVALID',
      'config.cache.maxVideos: give a limit in bytes or in videos, not both',
      { field: 'cache.maxVideos' }
    );
  }
  if (cacheIn.chooseVictims !== undefined) {
    cache.chooseVictims = functionOf(
      cacheIn.chooseVictims,
      'cache.chooseVictims'
    );
  }
  if (cacheIn.onAccessBatch !== undefined) {
    cache.onAccessBatch = functionOf(
      cacheIn.onAccessBatch,
      'cache.onAccessBatch'
    );
  }

  if (cacheIn.protect !== undefined) {
    cache.protect = nameList(cacheIn.protect, 'cache.protect');
    if (cache.protect.length > MAX_PROTECTED_KEYS) {
      throw invalid(
        'cache.protect',
        `at most ${MAX_PROTECTED_KEYS} keys`,
        cacheIn.protect
      );
    }
  }

  const prefetchIn = sectionOf(config, 'prefetch', [
    'window',
    'concurrency',
    'runInBackground',
  ]);
  const prefetch = {
    window:
      prefetchIn.window === undefined
        ? CORE_DEFAULTS.prefetchWindow
        : wholeNumber(prefetchIn.window, 'prefetch.window', 0, 1000),
    concurrency:
      prefetchIn.concurrency === undefined
        ? CORE_DEFAULTS.prefetchConcurrency
        : wholeNumber(prefetchIn.concurrency, 'prefetch.concurrency', 1, 16),
    runInBackground:
      prefetchIn.runInBackground === undefined
        ? CORE_DEFAULTS.prefetchInBackground
        : booleanOf(prefetchIn.runInBackground, 'prefetch.runInBackground'),
  };

  const keyRules =
    config.keyRules === undefined ? [] : parseKeyRules(config.keyRules);

  const loggingIn = sectionOf(config, 'logging', [
    'level',
    'ringSize',
    'evictionTimeoutMs',
    'onLog',
  ]);
  const level = loggingIn.level ?? CORE_DEFAULTS.logLevel;
  if (typeof level !== 'string' || !['off', ...LOG_LEVELS].includes(level)) {
    throw invalid('logging.level', 'off, error, warn, info or debug', level);
  }
  const logging: ParsedCoreConfig['logging'] = {
    level: level as CoreLogLevel,
    ringSize:
      loggingIn.ringSize === undefined
        ? CORE_DEFAULTS.logRingSize
        : wholeNumber(loggingIn.ringSize, 'logging.ringSize', 1, 10000),
    evictionTimeoutMs:
      loggingIn.evictionTimeoutMs === undefined
        ? CORE_DEFAULTS.evictionTimeoutMs
        : wholeNumber(
            loggingIn.evictionTimeoutMs,
            'logging.evictionTimeoutMs',
            1,
            60000
          ),
  };
  if (loggingIn.onLog !== undefined) {
    logging.onLog = functionOf(loggingIn.onLog, 'logging.onLog');
  }

  const clearIn = sectionOf(config, 'clear', ['onStart']);
  const clearOnStart =
    clearIn.onStart === undefined
      ? false
      : booleanOf(clearIn.onStart, 'clear.onStart');

  return {
    legacyJsProxy,
    legacyOptions,
    cache,
    prefetch,
    keyRules,
    logging,
    clearOnStart,
  };
}

/** The index start a `cache` section stands for: free, count or bytes. */
export function coreIndexPlan(cache: ParsedCoreConfig['cache']): {
  policy: RustIndexPolicy;
  capacity: number;
} {
  if (cache.maxBytes !== undefined) {
    return { policy: 2, capacity: cache.maxBytes };
  }
  if (cache.maxVideos !== undefined) {
    return { policy: 1, capacity: cache.maxVideos };
  }
  return { policy: 0, capacity: 1 };
}

// - MARK: Calls that reach the core, with typed answers
async function nativeAnswer(
  call: () => Promise<string>
): Promise<Record<string, unknown>> {
  let text: string;
  try {
    text = await call();
  } catch (error) {
    throw fromNative(error);
  }
  const answer = parseJson(text);
  if (!isPlainObject(answer) || typeof answer.code !== 'number') {
    throw coreError(
      'CORE_REFUSED',
      'the Rust core gave an answer that is not understood'
    );
  }
  return answer;
}

function refusal(answer: Record<string, unknown>): CoreError {
  const name = typeof answer.error === 'string' ? answer.error : 'refused';
  const field = typeof answer.field === 'string' ? answer.field : undefined;
  const reason = typeof answer.reason === 'string' ? `: ${answer.reason}` : '';
  return coreError(
    'CORE_REFUSED',
    `the Rust core refused${field ? ` ${field}` : ''} (${name})${reason}`,
    field === undefined ? {} : { field }
  );
}

/** Loads the core. Rejects CORE_MISSING (not in the build, or no method for
 * it) or CORE_INIT_FAILED (there, and its start-up failed); never starts it
 * silently as anything else. */
export async function probeRustCore(): Promise<void> {
  try {
    const ready: unknown = await CacheVideoHttpProxy.rustInit();
    if (ready !== true) {
      throw coreError('CORE_INIT_FAILED', 'the Rust core did not start');
    }
  } catch (error) {
    const failure = fromNative(error);
    if (
      failure.code === 'CORE_INIT_FAILED' ||
      failure.code === 'CORE_MISSING'
    ) {
      throw failure;
    }
    throw coreError(
      'CORE_MISSING',
      `the Rust core is not available: ${failure.message}`
    );
  }
}

/**
 * Sends what the core takes from the configuration. `serving`: a caching
 * server runs (prefetch lives in it); `indexing`: the index runs (the eviction
 * request lives in it). The core's refusal of a value the guards allowed is
 * thrown with its field.
 */
export async function sendCoreConfig(
  config: ParsedCoreConfig,
  scope: { serving: boolean; indexing: boolean }
): Promise<void> {
  const { level, ringSize, evictionTimeoutMs } = config.logging;
  const logged = await nativeAnswer(() =>
    CacheVideoHttpProxy.rustLogConfigure(level, ringSize)
  );
  if (logged.code !== 0) {
    throw refusal(logged);
  }
  const ruled = await nativeAnswer(() =>
    CacheVideoHttpProxy.rustKeyRules(JSON.stringify(config.keyRules))
  );
  if (ruled.code !== 0) {
    throw refusal(ruled);
  }
  if (scope.serving) {
    const { window, concurrency, runInBackground } = config.prefetch;
    const fetched = await nativeAnswer(() =>
      CacheVideoHttpProxy.rustPrefetchConfigure(
        window,
        concurrency,
        runInBackground
      )
    );
    if (fetched.code !== 0) {
      throw refusal(fetched);
    }
  }
  if (scope.indexing) {
    // the list lives with the index and replaces the one before
    const protectedKeys = await nativeAnswer(() =>
      CacheVideoHttpProxy.rustEvictionProtect(
        JSON.stringify(config.cache.protect ?? [])
      )
    );
    if (protectedKeys.code !== 0) {
      throw refusal(protectedKeys);
    }
    if (config.cache.chooseVictims) {
      const started = await nativeAnswer(() =>
        CacheVideoHttpProxy.rustEvictionStart(evictionTimeoutMs)
      );
      if (started.code !== 0) {
        throw refusal(started);
      }
    } else {
      try {
        CacheVideoHttpProxy.rustEvictionStop();
      } catch (error) {
        // an old binary has no developer policy to stop
      }
    }
  }
}

/** Tells the core whether the app is in the background: with
 * `prefetch.runInBackground` off, downloads pause at the end of the file they
 * are on, and go on when the app is back. The option has no effect while the
 * provider stops the server in the background. */
export async function sendAppStateToCore(background: boolean): Promise<void> {
  const answer = await nativeAnswer(() =>
    CacheVideoHttpProxy.rustPrefetchAppState(background)
  );
  if (answer.code !== 0) {
    throw refusal(answer);
  }
}

const LEVEL_RANK: { [level in string]?: number } = {
  error: 1,
  warn: 2,
  info: 3,
  debug: 4,
};

/** Whether an event of `level` is wanted under the configured `setting`. */
export function logWanted(setting: CoreLogLevel, level: string): boolean {
  return (
    setting !== 'off' && (LEVEL_RANK[level] ?? 5) <= (LEVEL_RANK[setting] ?? 0)
  );
}

type PolicyFn = NonNullable<CoreConfig['cache']>['chooseVictims'];

/** An event the JavaScript side makes: the time and module are added. */
export interface CoreLogInput {
  level: CoreLogEvent['level'];
  event: string;
  [field: string]: unknown;
}

/**
 * Gives one eviction request to the developer's policy and sends its answer
 * back with the request id. A policy that throws gets no reply (the core's
 * fallback decides); any other answer is sent as it is and the core accepts or
 * refuses it. What goes wrong becomes a log event through `log`.
 */
export async function answerEviction(
  request: CoreEvictionRequest,
  choose: NonNullable<PolicyFn>,
  log: (event: CoreLogInput) => void
): Promise<void> {
  let victims: unknown;
  try {
    victims = await choose(
      request.candidates.map((candidate) => ({ ...candidate })),
      request
    );
  } catch (error) {
    log({
      level: 'warn',
      event: 'eviction_policy_threw',
      requestId: request.id,
      message: error instanceof Error ? error.message : String(error),
    });
    return;
  }
  if (!Array.isArray(victims) || !victims.every((v) => typeof v === 'string')) {
    log({
      level: 'warn',
      event: 'eviction_policy_invalid',
      requestId: request.id,
      reason: 'the answer is not a list of keys',
    });
  } else {
    const known = new Set(request.candidates.map((candidate) => candidate.key));
    const unknown = victims.filter((key) => !known.has(key));
    if (unknown.length > 0) {
      log({
        level: 'warn',
        event: 'eviction_policy_invalid',
        requestId: request.id,
        reason: 'keys that are not candidates',
        keys: unknown,
      });
    }
  }
  const payload = JSON.stringify(victims === undefined ? null : victims);
  let answer: Record<string, unknown>;
  try {
    answer = await nativeAnswer(() =>
      CacheVideoHttpProxy.rustEvictionReply(request.id, payload ?? 'null')
    );
  } catch (error) {
    log({
      level: 'warn',
      event: 'eviction_reply_failed',
      requestId: request.id,
      message: (error as Error).message,
    });
    return;
  }
  if (answer.code === -8) {
    log({
      level: 'warn',
      event: 'eviction_reply_dropped',
      requestId: request.id,
    });
  } else if (answer.code === -9) {
    log({
      level: 'warn',
      event: 'eviction_reply_rejected',
      requestId: request.id,
    });
  }
}

const argument = (name: string, expected: string): CoreError =>
  coreError('INVALID_ARGUMENT', `${name}: expected ${expected}`, {
    field: name,
  });

function requireText(value: unknown, name: string): string {
  if (typeof value !== 'string' || value === '') {
    throw argument(name, 'a non-empty string');
  }
  return value;
}

// Every file the core stores starts with this; `dump` lists the file name and
// `remove` takes it, so `explainKey` answers with the same spelling.
const CORE_FILE_PREFIX = 'react-native-cache-video-';
const ownerKeyOf = (key: string): string =>
  key.startsWith(CORE_FILE_PREFIX) ? key : CORE_FILE_PREFIX + key;

export interface CoreExplainedKey {
  key: string;
  /** The first rule that changed the key, or null. */
  rule: string | null;
  applied: { index: number; rule: string }[];
}

export async function explainKeyInCore(
  address: unknown
): Promise<CoreExplainedKey> {
  const text = requireText(address, 'address');
  const answer = await nativeAnswer(() =>
    CacheVideoHttpProxy.rustExplainKey(text)
  );
  if (answer.code === -10) {
    throw argument('address', 'an address that has a cache key');
  }
  if (answer.code !== 0 || typeof answer.key !== 'string') {
    throw refusal(answer);
  }
  return {
    key: ownerKeyOf(answer.key),
    rule: typeof answer.rule === 'string' ? answer.rule : null,
    applied: Array.isArray(answer.applied)
      ? answer.applied.filter(
          (item): item is { index: number; rule: string } =>
            isPlainObject(item) &&
            isSize(item.index) &&
            typeof item.rule === 'string'
        )
      : [],
  };
}

export interface CoreDumpEntry {
  key: string;
  /** bytes */
  size: number;
  files: number;
  count: number;
  lastAccess: number;
  /** A file the previous version wrote that the index did not list. */
  loose: boolean;
}

export async function dumpCore(): Promise<CoreDumpEntry[]> {
  const answer = await nativeAnswer(() => CacheVideoHttpProxy.rustIndexDump());
  if (answer.code !== 0 || !Array.isArray(answer.entries)) {
    throw refusal(answer);
  }
  return answer.entries.filter(
    (entry): entry is CoreDumpEntry =>
      isPlainObject(entry) &&
      typeof entry.key === 'string' &&
      isSize(entry.size) &&
      isSize(entry.files) &&
      isSize(entry.count) &&
      isSize(entry.lastAccess) &&
      typeof entry.loose === 'boolean'
  );
}

/** The policy names the core's index status emits. */
export type CorePolicyName = 'free' | 'lfu' | 'lfu-size';
const CORE_POLICY_NAMES: readonly string[] = ['free', 'lfu', 'lfu-size'];

export interface CoreStatus {
  cache: {
    policy: CorePolicyName;
    capacity: number;
    entries: number;
    files: number;
    bytes: number;
  };
  prefetch: {
    queued: number;
    active: number;
    done: number;
    failed: number;
    paused: boolean;
  };
}

export async function statusOfCore(): Promise<CoreStatus> {
  let cacheText: string;
  try {
    cacheText = await CacheVideoHttpProxy.rustIndexStatus();
  } catch (error) {
    throw fromNative(error);
  }
  const cache = parseJson(cacheText);
  if (
    !isPlainObject(cache) ||
    typeof cache.policy !== 'string' ||
    !CORE_POLICY_NAMES.includes(cache.policy) ||
    !isSize(cache.capacity) ||
    !isSize(cache.entries) ||
    !isSize(cache.files) ||
    !isSize(cache.bytes)
  ) {
    throw coreError(
      'CORE_REFUSED',
      'the Rust core gave a status that is not understood'
    );
  }
  const fetched = await nativeAnswer(() =>
    CacheVideoHttpProxy.rustPrefetchStatus()
  );
  if (
    fetched.code !== 0 ||
    !isSize(fetched.queued) ||
    !isSize(fetched.active) ||
    !isSize(fetched.done) ||
    !isSize(fetched.failed) ||
    typeof fetched.paused !== 'boolean'
  ) {
    throw refusal(fetched);
  }
  return {
    cache: {
      policy: cache.policy as CorePolicyName,
      capacity: cache.capacity,
      entries: cache.entries,
      files: cache.files,
      bytes: cache.bytes,
    },
    prefetch: {
      queued: fetched.queued,
      active: fetched.active,
      done: fetched.done,
      failed: fetched.failed,
      paused: fetched.paused,
    },
  };
}

/** Takes a video, named by its key as `dump` lists it, out of the index; the
 * core deletes its files. `false` for a key the index does not list. */
export async function removeKeyInCore(key: unknown): Promise<boolean> {
  const owner = requireText(key, 'key');
  let text: string;
  try {
    text = await CacheVideoHttpProxy.rustIndexRemove(owner);
  } catch (error) {
    throw fromNative(error);
  }
  const names = parseJson(text);
  if (!Array.isArray(names)) {
    throw coreError(
      'CORE_REFUSED',
      'the Rust core gave a list that is not understood'
    );
  }
  return names.length > 0;
}

/** Deletes every cached video; the number of files deleted. */
export async function clearInCore(): Promise<number> {
  let text: string;
  try {
    text = await CacheVideoHttpProxy.rustIndexClear();
  } catch (error) {
    throw fromNative(error);
  }
  const names = parseJson(text);
  if (!Array.isArray(names)) {
    throw coreError(
      'CORE_REFUSED',
      'the Rust core gave a list that is not understood'
    );
  }
  return names.length;
}

/** Starts the first videos of `addresses` (as many as the window); resolves with
 * how many the core took. An empty list does nothing. */
export async function prefetchInCore(addresses: unknown): Promise<number> {
  if (
    !Array.isArray(addresses) ||
    !addresses.every((address) => typeof address === 'string' && address !== '')
  ) {
    throw argument('addresses', 'a list of non-empty strings');
  }
  if (addresses.length === 0) {
    return 0;
  }
  const answer = await nativeAnswer(() =>
    CacheVideoHttpProxy.rustPrefetch(JSON.stringify(addresses))
  );
  if (answer.code !== 0 || !isSize(answer.accepted)) {
    throw refusal(answer);
  }
  return answer.accepted;
}
