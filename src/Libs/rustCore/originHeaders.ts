import type { CoreOriginHeaderRule } from '../../types/type';
import { isPlainObject } from './guards';
import { coreError } from './errors';
import { invalid } from './configGuards';

/**
 * Checks the shape of `origin.headers`. The core checks the rest (host names,
 * header names and values, the headers it sets itself) and names the field.
 */
export function parseOriginHeaders(value: unknown): CoreOriginHeaderRule[] {
  if (!Array.isArray(value)) {
    throw invalid('origin.headers', 'a list of rules', value);
  }
  return value.map((rule, at) => {
    const field = `origin.headers[${at}]`;
    if (!isPlainObject(rule)) {
      throw invalid(field, 'an object', rule);
    }
    Object.keys(rule).forEach((key) => {
      if (key !== 'host' && key !== 'headers') {
        throw coreError(
          'CONFIG_INVALID',
          `config.${field}.${key}: unknown field`,
          { field: `${field}.${key}` }
        );
      }
    });
    if (typeof rule.host !== 'string' || rule.host === '') {
      throw invalid(`${field}.host`, 'a non-empty string', rule.host);
    }
    if (!isPlainObject(rule.headers)) {
      throw invalid(`${field}.headers`, 'an object', rule.headers);
    }
    const headers: { [name: string]: string } = {};
    Object.entries(rule.headers).forEach(([name, text]) => {
      if (typeof text !== 'string') {
        throw invalid(`${field}.headers.${name}`, 'a string', text);
      }
      headers[name] = text;
    });
    return { host: rule.host, headers };
  });
}
