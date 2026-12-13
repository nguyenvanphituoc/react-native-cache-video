import { isPlainObject } from './guards';
import { coreError, type CoreError } from './errors';

export function describeValue(value: unknown): string {
  if (typeof value === 'string') {
    return JSON.stringify(value);
  }
  return value === null || typeof value !== 'object'
    ? String(value)
    : Array.isArray(value)
    ? 'an array'
    : 'an object';
}

export function invalid(
  field: string,
  expected: string,
  value: unknown
): CoreError {
  return coreError(
    'CONFIG_INVALID',
    `${
      field === 'config' ? field : `config.${field}`
    }: expected ${expected}, got ${describeValue(value)}`,
    { field }
  );
}

export function sectionOf(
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

export function wholeNumber(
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

export function booleanOf(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') {
    throw invalid(field, 'true or false', value);
  }
  return value;
}

export function functionOf<T>(value: unknown, field: string): T {
  if (typeof value !== 'function') {
    throw invalid(field, 'a function', value);
  }
  return value as T;
}

// The most keys `cache.protect` may hold (the core refuses more).
export const MAX_PROTECTED_KEYS = 10_000;

export function nameList(value: unknown, field: string): string[] {
  if (
    !Array.isArray(value) ||
    !value.every((item) => typeof item === 'string' && item !== '')
  ) {
    throw invalid(field, 'a list of non-empty strings', value);
  }
  return [...value];
}
