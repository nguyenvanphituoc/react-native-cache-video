import type { CoreErrorCode } from '../../types/type';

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

/** OPTION_REMOVED for the option or provider property `name`, written `where`. */
export function removedOption(name: string, where: string): CoreError {
  return coreError(
    'OPTION_REMOVED',
    `${where} was removed: the Rust core is the only engine. See ${MIGRATION_GUIDE} for the replacement.`,
    { field: name, migration: MIGRATION_GUIDE }
  );
}

/** What a native rejection or a missing method says, with its own code. */
export function fromNative(error: unknown): CoreError {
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
