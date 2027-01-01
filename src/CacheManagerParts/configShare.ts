import {
  coreIndexPlan,
  mergeCoreConfig,
  parseCoreConfig,
  sendCoreConfig,
  setRustIndexLimit,
  type ParsedCoreConfig,
} from '../Libs/rustCore';
import type { CoreConfig } from '../types/type';
import { serverOwner } from './serverShare';
import type { ManagerState } from './state';

// - MARK: The core has one configuration, however many managers use its server.

// What a configuration is merged over. The core is one: a manager that uses
// another's server builds on that one's options, and keeps them unless it names
// its own.
export function baseOf(s: ManagerState, replace?: boolean): CoreConfig {
  const own = replace ? {} : s.rawConfig;
  const owner = serverOwner();
  if (owner && owner !== s) {
    return mergeCoreConfig(owner.rawConfig ?? {}, own ?? {});
  }
  return own ?? {};
}

/** A manager that joins the running server: its own options over the owner's. */
export function joinConfig(s: ManagerState, owner: ManagerState) {
  s.indexPolicy = owner.indexPolicy;
  if (!s.ownConfig) {
    s.coreConfig = owner.coreConfig;
    s.rawConfig = owner.rawConfig;
    return;
  }
  s.rawConfig = mergeCoreConfig(owner.rawConfig ?? {}, s.rawConfig ?? {});
  s.coreConfig = parseCoreConfig(s.rawConfig);
}

// A limit in another unit than the index counts by waits for the next start.
export async function applyIndexLimit(
  s: ManagerState,
  config: ParsedCoreConfig
) {
  const { policy, capacity } = coreIndexPlan(config.cache);
  if (policy !== 0 && policy === s.indexPolicy) {
    await setRustIndexLimit(capacity);
  }
}

/** The core has one configuration: a manager that joins or keeps the shared
 * server puts its own in force. */
export async function resendConfig(s: ManagerState): Promise<void> {
  const config = s.coreConfig;
  if (!config) {
    return;
  }
  await sendCoreConfig(config, { serving: true, indexing: s.indexRunning });
  if (s.indexRunning) {
    await applyIndexLimit(s, config);
  }
}
