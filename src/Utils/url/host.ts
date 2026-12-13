import { percentDecode } from './encoding';

// Host parsing as the polyfill this replaces did it (whatwg-url-without-unicode
// 8.0.0-3): a domain is kept AS WRITTEN (no lower-casing, no punycode), IPv4 in
// any numeric spelling is written as four decimals, IPv6 is bracketed and
// compressed. The Rust core's cache names (rust/src/cache_name) rely on the
// same rules, so do not "fix" them toward the newer standard. Throws TypeError.

// eslint-disable-next-line no-control-regex
const FORBIDDEN = /[\u0000\t\n\r #%/:?@[\\\]]/;

function fail(): never {
  throw new TypeError('Invalid URL');
}

// ---- IPv4 ----
function ipv4Number(part: string): number {
  if (part === '') return NaN;
  let radix = 10;
  let text = part;
  if (/^0[xX]/.test(text)) {
    text = text.slice(2);
    radix = 16;
  } else if (text.length > 1 && text.startsWith('0')) {
    text = text.slice(1);
    radix = 8;
  }
  if (text === '') return 0;
  const valid =
    radix === 16 ? /^[0-9a-fA-F]+$/ : radix === 8 ? /^[0-7]+$/ : /^[0-9]+$/;
  return valid.test(text) ? parseInt(text, radix) : NaN;
}

// Anything that is not a plain run of numbers stays a domain, as written.
function parseIPv4(host: string): string {
  const parts = host.split('.');
  if (parts[parts.length - 1] === '' && parts.length > 1) parts.pop();
  if (parts.length > 4) return host;
  const numbers = parts.map(ipv4Number);
  if (numbers.some(Number.isNaN)) return host;
  const last = numbers.pop()!;
  if (numbers.some((n) => n > 255) || last >= 256 ** (5 - parts.length)) fail();
  let ipv4 = last;
  numbers.forEach((n, i) => (ipv4 += n * 256 ** (3 - i)));
  return [24, 16, 8, 0].map((v) => Math.floor(ipv4 / 2 ** v) % 256).join('.');
}

// ---- IPv6 ----
const isHex = (c: string | undefined) =>
  c !== undefined && /[0-9a-fA-F]/.test(c);
const isDigit = (c: string | undefined) => c !== undefined && /[0-9]/.test(c);

function parseIPv6(input: string): string {
  const a = [0, 0, 0, 0, 0, 0, 0, 0];
  let piece = 0;
  let compress: number | null = null;
  let p = 0;
  if (input[p] === ':') {
    if (input[p + 1] !== ':') fail();
    p += 2;
    compress = ++piece;
  }
  while (p < input.length) {
    if (piece === 8) fail();
    if (input[p] === ':') {
      if (compress !== null) fail();
      p++;
      compress = ++piece;
      continue;
    }
    let value = 0;
    let length = 0;
    while (length < 4 && isHex(input[p])) {
      value = value * 16 + parseInt(input[p]!, 16);
      p++;
      length++;
    }
    if (input[p] === '.') {
      if (length === 0 || piece > 6) fail();
      p -= length;
      let seen = 0;
      while (p < input.length) {
        let v4: number | null = null;
        if (seen > 0) {
          if (input[p] === '.' && seen < 4) p++;
          else fail();
        }
        if (!isDigit(input[p])) fail();
        while (isDigit(input[p])) {
          const n = parseInt(input[p]!, 10);
          if (v4 === null) v4 = n;
          else if (v4 === 0) fail();
          else v4 = v4 * 10 + n;
          if (v4 > 255) fail();
          p++;
        }
        a[piece] = a[piece]! * 256 + v4!;
        seen++;
        if (seen === 2 || seen === 4) piece++;
      }
      if (seen !== 4) fail();
      break;
    } else if (input[p] === ':') {
      p++;
      if (p >= input.length) fail();
    } else if (p < input.length) {
      fail();
    }
    a[piece++] = value;
  }
  if (compress !== null) {
    let swaps = piece - compress;
    piece = 7;
    while (piece !== 0 && swaps > 0) {
      const t = a[compress + swaps - 1]!;
      a[compress + swaps - 1] = a[piece]!;
      a[piece] = t;
      piece--;
      swaps--;
    }
  } else if (piece !== 8) {
    fail();
  }
  return serializeIPv6(a);
}

function serializeIPv6(a: number[]): string {
  let best = -1;
  let bestLen = 1;
  for (let i = 0; i < 8; ) {
    let j = i;
    while (j < 8 && a[j] === 0) j++;
    if (j - i > bestLen) {
      best = i;
      bestLen = j - i;
    }
    i = j === i ? i + 1 : j;
  }
  let out = '';
  for (let i = 0; i < 8; i++) {
    if (i === best) {
      out += i === 0 ? '::' : ':';
      i += bestLen - 1;
      continue;
    }
    out += a[i]!.toString(16) + (i < 7 ? ':' : '');
  }
  return out;
}

/** Serialized host (IPv6 in brackets) of an authority's host text. */
export function parseHost(input: string): string {
  if (input.startsWith('[')) {
    if (!input.endsWith(']')) fail();
    return `[${parseIPv6(input.slice(1, -1))}]`;
  }
  const domain = percentDecode(input);
  if (domain === '' || FORBIDDEN.test(domain)) fail();
  return parseIPv4(domain);
}
