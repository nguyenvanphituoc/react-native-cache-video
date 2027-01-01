// The Rust core: the calls that start and stop it, and what it exchanges with
// JavaScript. Every value from the native side is checked in the files of this
// folder; this file is the one import path (`Libs/rustCore`) the rest of the
// library uses.
export {
  cacheDirectory,
  startRustCore,
  stopRustCore,
  probeRustCore,
  sendCoreConfig,
  sendAppStateToCore,
} from './session';
export { cacheKeyOfFile, isPlainObject } from './guards';
export { pollRustCore, type RustCoreReport, type RustCorePoll } from './poll';
export {
  startRustIndex,
  stopRustIndex,
  clearRustIndex,
  setRustIndexLimit,
  type RustIndexPolicy,
  type RustIndexNotice,
  type RustIndexStart,
} from './cacheIndex';
export {
  coreError,
  removedOption,
  MIGRATION_GUIDE,
  CORE_ERROR_EVENT,
  type CoreError,
} from './errors';
export {
  CORE_DEFAULTS,
  parseCoreConfig,
  coreIndexPlan,
  type ParsedCoreConfig,
} from './config';
export { mergeCoreConfig } from './configMerge';
export { logWanted, answerEviction, type CoreLogInput } from './eviction';
export { lookupInCore, removeUrlInCore, type CoreLookup } from './lookup';
export {
  newCorePrefetch,
  isWebAddress,
  nearestFirst,
  sendWindow,
  sendAdds,
  prefetchIdle,
  type CorePrefetch,
} from './prefetchWindow';
export {
  explainKeyInCore,
  dumpCore,
  statusOfCore,
  removeKeyInCore,
  clearInCore,
  prefetchInCore,
  type CoreExplainedKey,
  type CoreDumpEntry,
  type CorePolicyName,
  type CoreStatus,
} from './commands';
