import type { CoreKeyRule } from '../../types/type';
import { isPlainObject } from './guards';
import { coreError } from './errors';
import { invalid, nameList } from './configGuards';

export function parseKeyRules(value: unknown): CoreKeyRule[] {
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
