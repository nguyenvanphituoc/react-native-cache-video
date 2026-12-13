import { absoluteURL } from '../../Utils/util';

// BUG-12 (UC-SlidingWindowSegmentDelivery). A master playlist is identified by
// EXT-X-STREAM-INF, the tag that introduces a variant stream (RFC 8216 §4.3.4.2).
// EXT-X-MEDIA alone does NOT make a master — it can appear alongside variants but
// carries no media-segment URIs of its own, so keying on it would misclassify.
export function isMasterPlaylist(text: string): boolean {
  return /^#EXT-X-STREAM-INF:/m.test(text);
}

// Pick the variant to warm from a master playlist: the LOWEST advertised
// BANDWIDTH. Rationale — a prefetch is a bet placed before the player has
// chosen a rendition, so the cheapest ladder rung wastes the least data when
// the bet is wrong, and it is where HLS players conventionally start before
// adapting upward. Returns null when no variant URI can be resolved, which
// leaves the caller on its pre-fix path rather than inventing a URL.
export function selectVariant(text: string, baseUrl: string): string | null {
  const lines = text.split('\n').map((l) => l.trim());
  let best: { bandwidth: number; uri: string } | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line || !line.startsWith('#EXT-X-STREAM-INF:')) {
      continue;
    }
    // The variant URI is the next non-blank, non-tag line after the tag.
    let uri: string | undefined;
    for (let j = i + 1; j < lines.length; j++) {
      const candidate = lines[j];
      if (candidate && !candidate.startsWith('#')) {
        uri = candidate;
        break;
      }
    }
    if (!uri) {
      continue;
    }
    const match = /BANDWIDTH=(\d+)/.exec(line);
    // A variant with no BANDWIDTH attribute is malformed per the RFC; rank it
    // last rather than dropping it, so a ladder of such entries still warms.
    const bandwidth = match?.[1] ? Number(match[1]) : Number.MAX_SAFE_INTEGER;
    if (!best || bandwidth < best.bandwidth) {
      best = { bandwidth, uri };
    }
  }

  return best ? absoluteURL(best.uri, baseUrl) : null;
}

/** One media segment line, and the `EXT-X-MAP` file that applies to it. */
export interface Segment {
  url: string;
  initUrl?: string;
}

// The file an `EXT-X-MAP` line names, or undefined for a line without a quoted
// `URI` or with one that is not a web address. `[^"]` keeps a following
// `BYTERANGE` attribute out of the address.
function mapUrlOf(line: string, baseUrl: string): string | undefined {
  const uri = /[:,]URI="([^"]+)"/.exec(line)?.[1];
  if (!uri || /^(?!https?:)[a-z][a-z\d+.-]*:/i.test(uri)) {
    return undefined;
  }
  return absoluteURL(uri, baseUrl);
}

export function segmentsOf(text: string, baseUrl: string): Segment[] {
  const segments: Segment[] = [];
  let initUrl: string | undefined;
  for (const line of text.split('\n').map((l) => l.trim())) {
    if (line.startsWith('#EXT-X-MAP:')) {
      initUrl = mapUrlOf(line, baseUrl);
    } else if (line && !line.startsWith('#')) {
      segments.push({ url: absoluteURL(line, baseUrl), initUrl });
    }
  }
  return segments;
}
