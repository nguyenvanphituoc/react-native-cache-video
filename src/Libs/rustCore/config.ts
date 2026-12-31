import type {
  CoreConfig,
  CoreKeyRule,
  CoreLogLevel,
  CoreOriginHeaderRule,
} from '../../types/type';
import { isPlainObject, LOG_LEVELS } from './guards';
import { coreError, MIGRATION_GUIDE } from './errors';
import {
  booleanOf,
  functionOf,
  invalid,
  MAX_PROTECTED_KEYS,
  nameList,
  sectionOf,
  wholeNumber,
} from './configGuards';
import { parseKeyRules } from './keyRules';
import { parseOriginHeaders } from './originHeaders';
import type { RustIndexPolicy } from './cacheIndex';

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
  prefetch: {
    window: number;
    concurrency: number;
    runInBackground: boolean;
    /** Set only when the app named it: the core's own default is 3. */
    segmentCount?: number;
  };
  keyRules: CoreKeyRule[];
  signingParams?: string[];
  originHeaders: CoreOriginHeaderRule[];
  /** The core checks that each is one exact host. */
  allowPrivateHosts: string[];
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
  'signingParams',
  'origin',
  'logging',
  'clear',
  ...REMOVED_OPTIONS,
];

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
    'segmentCount',
  ]);
  const prefetch: ParsedCoreConfig['prefetch'] = {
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

  if (prefetchIn.segmentCount !== undefined) {
    prefetch.segmentCount = wholeNumber(
      prefetchIn.segmentCount,
      'prefetch.segmentCount',
      0
    );
  }

  const keyRules =
    config.keyRules === undefined ? [] : parseKeyRules(config.keyRules);
  const signingParams =
    config.signingParams === undefined
      ? undefined
      : nameList(config.signingParams, 'signingParams');

  const originIn = sectionOf(config, 'origin', [
    'headers',
    'allowPrivateHosts',
  ]);
  if (legacyJsProxy && config.origin !== undefined) {
    throw invalid('origin', 'absent with legacyJsProxy', config.origin);
  }
  const originHeaders =
    originIn.headers === undefined ? [] : parseOriginHeaders(originIn.headers);
  const allowPrivateHosts =
    originIn.allowPrivateHosts === undefined
      ? []
      : nameList(originIn.allowPrivateHosts, 'origin.allowPrivateHosts');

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
    signingParams,
    originHeaders,
    allowPrivateHosts,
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
