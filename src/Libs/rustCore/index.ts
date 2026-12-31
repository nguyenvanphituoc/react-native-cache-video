// The Rust core behind the `rustPlayback` option: when it serves, the calls
// that start and stop it, and what it exchanges with the cache index. Every
// value from the native side is checked in the files of this folder; this file
// is the one import path (`Libs/rustCore`) the rest of the library uses.
export {
  rustCoreCanServe,
  startRustCore,
  stopRustCore,
  probeRustCore,
  sendCoreConfig,
  sendAppStateToCore,
} from './session';
export { cacheKeyOfFile, isPlainObject } from './guards';
export {
  pollRustCore,
  cancelInRustCore,
  saveRustCoreTotals,
  type RustCoreReport,
  type RustCorePoll,
} from './poll';
export {
  cacheFileName,
  startRustIndex,
  stopRustIndex,
  registerInRustIndex,
  holdInRustIndex,
  removeFromRustIndex,
  clearRustIndex,
  setRustIndexLimit,
  type RustIndexPolicy,
  type RustIndexNotice,
  type RustIndexStart,
  type RustIndexFile,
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
export { logWanted, answerEviction, type CoreLogInput } from './eviction';
export { lookupInCore, removeUrlInCore, type CoreLookup } from './lookup';
export {
  newCorePrefetch,
  isWebAddress,
  nearestFirst,
  sendWindow,
  sendAdds,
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
