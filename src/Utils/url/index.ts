// A small WHATWG-style `URL` for http and https, with no dependency.
//
// React Native's own `URL` throws "not implemented" for pathname, host,
// protocol and search, so the library cannot use it. This one implements what
// the library needs and nothing else: http/https only, no base URL, and setters
// for `search` and `hash` only. Anything it cannot parse throws a TypeError.
// Output matches the polyfill it replaced (tests: src/__tests__/url.test.ts),
// because a cache key hashes host and pathname.
import { percentEncode } from './encoding';
import { parseHost } from './host';
import { URLSearchParams } from './searchParams';

export { URLSearchParams };

const DEFAULT_PORT: Record<string, string> = { 'http:': '80', 'https:': '443' };
const USERINFO_SET = ' "#<>?`{}/:;=@[\\]^|';
const PATH_SET = ' "#<>?`{}';
const QUERY_SET = ' "#<>\'';
const FRAGMENT_SET = ' "<>`';
const DOUBLE_DOT = ['..', '.%2e', '%2e.', '%2e%2e'];
const SINGLE_DOT = ['.', '%2e'];

function invalid(input: string): never {
  throw new TypeError(`Invalid URL: ${input}`);
}

function parsePath(raw: string): string {
  const parts = raw === '' ? [''] : raw.replace(/\\/g, '/').split('/').slice(1);
  const out: string[] = [];
  parts.forEach((segment, index) => {
    const lower = segment.toLowerCase();
    const last = index === parts.length - 1;
    if (DOUBLE_DOT.includes(lower)) {
      out.pop();
      last && out.push('');
    } else if (SINGLE_DOT.includes(lower)) {
      last && out.push('');
    } else {
      out.push(percentEncode(segment, PATH_SET));
    }
  });
  return `/${out.join('/')}`;
}

export class URL {
  private scheme: string;
  private user = '';
  private pass = '';
  private hostName: string;
  private portText = '';
  private path: string;
  private query: string | null = null;
  private fragment: string | null = null;
  private params: URLSearchParams | undefined;

  constructor(input: string) {
    const text = String(input)
      // eslint-disable-next-line no-control-regex
      .replace(/^[\u0000- ]+|[\u0000- ]+$/g, '')
      .replace(/[\t\n\r]/g, '');
    const match = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(text);
    const scheme = match ? `${match[1]!.toLowerCase()}:` : '';
    if (!match || !DEFAULT_PORT[scheme]) invalid(text);
    this.scheme = scheme;

    let rest = text.slice(match[0].length).replace(/^[/\\]+/, '');
    const hash = rest.indexOf('#');
    if (hash >= 0) {
      this.fragment = percentEncode(rest.slice(hash + 1), FRAGMENT_SET);
      rest = rest.slice(0, hash);
    }
    const question = rest.indexOf('?');
    if (question >= 0) {
      this.query = percentEncode(rest.slice(question + 1), QUERY_SET);
      rest = rest.slice(0, question);
    }
    const slash = rest.search(/[/\\]/);
    const authority = slash < 0 ? rest : rest.slice(0, slash);
    this.path = parsePath(slash < 0 ? '' : rest.slice(slash));

    const at = authority.lastIndexOf('@');
    let hostPort = authority;
    if (at >= 0) {
      const info = authority.slice(0, at);
      const colon = info.indexOf(':');
      this.user = percentEncode(
        colon < 0 ? info : info.slice(0, colon),
        USERINFO_SET
      );
      this.pass =
        colon < 0 ? '' : percentEncode(info.slice(colon + 1), USERINFO_SET);
      hostPort = authority.slice(at + 1);
    }
    const close = hostPort.startsWith('[') ? hostPort.indexOf(']') : -1;
    const colon = hostPort.indexOf(':', close < 0 ? 0 : close);
    const portText = colon < 0 ? '' : hostPort.slice(colon + 1);
    if (!/^[0-9]*$/.test(portText) || Number(portText) > 65535) invalid(text);
    this.hostName = parseHost(colon < 0 ? hostPort : hostPort.slice(0, colon));
    const port = portText === '' ? '' : String(Number(portText));
    this.portText = port === DEFAULT_PORT[scheme] ? '' : port;
  }

  get protocol(): string {
    return this.scheme;
  }
  get username(): string {
    return this.user;
  }
  get password(): string {
    return this.pass;
  }
  get hostname(): string {
    return this.hostName;
  }
  get port(): string {
    return this.portText;
  }
  get host(): string {
    return this.portText ? `${this.hostName}:${this.portText}` : this.hostName;
  }
  get origin(): string {
    return `${this.scheme}//${this.host}`;
  }
  get pathname(): string {
    return this.path;
  }
  get search(): string {
    return this.query ? `?${this.query}` : '';
  }
  set search(value: string) {
    const text = String(value).replace(/^\?/, '');
    this.query = text === '' ? null : percentEncode(text, QUERY_SET);
    this.params && this.params.reset(this.query ?? '');
  }
  get hash(): string {
    return this.fragment ? `#${this.fragment}` : '';
  }
  set hash(value: string) {
    const text = String(value).replace(/^#/, '');
    this.fragment = text === '' ? null : percentEncode(text, FRAGMENT_SET);
  }
  get searchParams(): URLSearchParams {
    if (!this.params) {
      this.params = new URLSearchParams(this.query ?? '', () => {
        const text = this.params!.toString();
        this.query = text === '' ? null : text;
      });
    }
    return this.params;
  }
  get href(): string {
    const info =
      this.user || this.pass
        ? `${this.user}${this.pass ? `:${this.pass}` : ''}@`
        : '';
    return (
      `${this.scheme}//${info}${this.host}${this.path}` +
      (this.query === null ? '' : `?${this.query}`) +
      (this.fragment === null ? '' : `#${this.fragment}`)
    );
  }
  toString(): string {
    return this.href;
  }
  toJSON(): string {
    return this.href;
  }
}
