/**
 * The library's own `URL` (src/Utils/url) against the polyfill it replaced.
 *
 * `__fixtures__/url-golden.json` holds what `react-native-url-polyfill` 2.0
 * (whatwg-url-without-unicode 8.0.0-3) answered for each input, recorded once
 * before the dependency was removed. A cache key hashes `host` and `pathname`,
 * so the two must agree on every address the library can be given.
 */
import { URL, URLSearchParams } from '../Utils/url';

type Golden = {
  input: string;
  error?: true;
  href: string;
  protocol: string;
  host: string;
  hostname: string;
  port: string;
  pathname: string;
  search: string;
  hash: string;
  username: string;
  password: string;
  origin: string;
  params: Array<[string, string]>;
};

const golden: Golden[] = require('./__fixtures__/url-golden.json');
const isHttp = (g: Golden) => !g.error && /^https?:$/.test(g.protocol);

describe('URL parser against the recorded polyfill answers', () => {
  it.each(golden.filter(isHttp).map((g) => [g.input, g] as const))(
    'parses %j as the polyfill did',
    (_input, g) => {
      const u = new URL(g.input);
      expect({
        href: u.href,
        protocol: u.protocol,
        host: u.host,
        hostname: u.hostname,
        port: u.port,
        pathname: u.pathname,
        search: u.search,
        hash: u.hash,
        username: u.username,
        password: u.password,
        origin: u.origin,
        params: [...u.searchParams],
      }).toEqual({ ...g, input: undefined, error: undefined });
    }
  );

  it.each(golden.filter((g) => g.error).map((g) => [g.input] as const))(
    'rejects %j as the polyfill did',
    (input) => {
      expect(() => new URL(input)).toThrow(TypeError);
    }
  );

  it('rejects a scheme other than http and https, which the library never caches', () => {
    for (const input of golden
      .filter((g) => !g.error && !isHttp(g))
      .map((g) => g.input)) {
      expect(() => new URL(input)).toThrow(TypeError);
    }
  });
});

describe('URL setters and searchParams', () => {
  it('writes `search` back into href and into searchParams', () => {
    const u = new URL('http://127.0.0.1:8080/a/b.m3u8');
    u.search = new URLSearchParams({ x: 'a b', y: 'é&=' }).toString();
    expect(u.href).toBe('http://127.0.0.1:8080/a/b.m3u8?x=a+b&y=%C3%A9%26%3D');
    expect(u.searchParams.get('y')).toBe('é&=');
    u.search = '';
    expect(u.href).toBe('http://127.0.0.1:8080/a/b.m3u8');
    expect(u.searchParams.get('x')).toBeNull();
  });

  it('writes a searchParams change back into search', () => {
    const u = new URL('http://example.com/a?x=1');
    u.searchParams.set('y', '2 3');
    u.searchParams.delete('x');
    expect(u.search).toBe('?y=2+3');
  });

  it.each([
    'https://cdn.example.com/v/a.m3u8?sig=a%2Bb&t=1 2',
    'https://cdn.example.com/v/a.m3u8?title=100%25',
    'https://cdn.example.com/v/my%20clip.m3u8?q=a%26b',
  ])('round-trips the origin %s through reverseProxyURL', (origin) => {
    const { reverseProxyURL } = require('../Utils/util');
    const proxied = new URL(reverseProxyURL(origin, 9000, 'secret'));
    expect(proxied.searchParams.get('__hls_origin_url')).toBe(origin);
  });
});

describe('URLSearchParams', () => {
  it('keeps the order, repeats and encodings of the standard', () => {
    const p = new URLSearchParams('?a=1&a=2&b=x+y&c=%E9&&d');
    expect(p.getAll('a')).toEqual(['1', '2']);
    expect(p.get('b')).toBe('x y');
    expect(p.get('d')).toBe('');
    expect(p.has('zz')).toBe(false);
    p.set('a', '9');
    expect(p.toString()).toBe('a=9&b=x+y&c=%EF%BF%BD&d=');
  });
});
