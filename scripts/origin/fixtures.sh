#!/usr/bin/env bash
# Generates what the local test origin serves, into scripts/origin/.fixtures:
#
#   ts/index.m3u8         MPEG-TS segments
#   master.m3u8           a master playlist over ts/
#   fmp4/index.m3u8       fMP4 segments with an EXT-X-MAP file
#   byterange/index.m3u8  EXT-X-BYTERANGE over one file
#   hd/index.m3u8         10 seconds of 1080p MPEG-TS (the comparison's memory run)
#   video.mp4             a plain MP4
#   tls/cert.pem key.pem  a self-signed certificate for 127.0.0.1 and localhost
#
# The folder name starts with a dot so the TypeScript compiler and lint do not
# read the .ts media segments as source files. A complete folder is kept; pass
# --force to generate it again.
set -euo pipefail

OUT="$(cd "$(dirname "$0")" && pwd)/.fixtures"
export PATH="$PATH:/opt/homebrew/bin"

if [ -f "$OUT/.complete" ] && [ -f "$OUT/hd/index.m3u8" ] && [ "${1:-}" != --force ]; then
  exit 0
fi
for tool in ffmpeg openssl; do
  command -v "$tool" >/dev/null 2>&1 || { echo "error: missing tool: $tool" >&2; exit 1; }
done

rm -rf "$OUT"
mkdir -p "$OUT/ts" "$OUT/fmp4" "$OUT/byterange" "$OUT/tls" "$OUT/hd"

encode() { ffmpeg -hide_banner -loglevel error -nostdin "$@"; }

# 20 seconds of a test pattern with a key frame every 2 seconds.
encode \
  -f lavfi -i "testsrc2=size=640x360:rate=30:duration=20" \
  -f lavfi -i "sine=frequency=440:duration=20" \
  -c:v libx264 -profile:v main -pix_fmt yuv420p -b:v 800k \
  -g 60 -keyint_min 60 -sc_threshold 0 \
  -c:a aac -b:a 96k -shortest -movflags +faststart \
  "$OUT/video.mp4"

hls=(-i "$OUT/video.mp4" -c copy -f hls -hls_time 2 -hls_playlist_type vod)
encode "${hls[@]}" -hls_segment_filename "$OUT/ts/seg%03d.ts" "$OUT/ts/index.m3u8"
encode "${hls[@]}" -hls_segment_type fmp4 -hls_fmp4_init_filename init.mp4 \
  -hls_segment_filename "$OUT/fmp4/seg%03d.m4s" "$OUT/fmp4/index.m3u8"
encode "${hls[@]}" -hls_flags single_file \
  -hls_segment_filename "$OUT/byterange/media.ts" "$OUT/byterange/index.m3u8"

# 10 seconds at 1080p, for the memory of playing a large video.
encode \
  -f lavfi -i "testsrc2=size=1920x1080:rate=30:duration=10" \
  -c:v libx264 -profile:v high -pix_fmt yuv420p -b:v 5000k \
  -g 60 -keyint_min 60 -sc_threshold 0 -an \
  -f hls -hls_time 2 -hls_playlist_type vod \
  -hls_segment_filename "$OUT/hd/seg%03d.ts" "$OUT/hd/index.m3u8"

cat >"$OUT/master.m3u8" <<'M3U8'
#EXTM3U
#EXT-X-VERSION:3
#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=640x360
ts/index.m3u8
M3U8

# Self-signed on purpose, and with the right names, so that the only reason to
# refuse it is that nobody vouches for it.
cat >"$OUT/tls/openssl.cnf" <<'CNF'
[req]
distinguished_name = name
x509_extensions = extensions
prompt = no
[name]
CN = rncv test origin
[extensions]
basicConstraints = CA:FALSE
keyUsage = digitalSignature, keyEncipherment
extendedKeyUsage = serverAuth
subjectAltName = IP:127.0.0.1, DNS:localhost
CNF
openssl req -x509 -newkey rsa:2048 -nodes -days 365 -config "$OUT/tls/openssl.cnf" \
  -keyout "$OUT/tls/key.pem" -out "$OUT/tls/cert.pem" 2>/dev/null

grep -q '#EXT-X-MAP' "$OUT/fmp4/index.m3u8" || { echo "error: no EXT-X-MAP" >&2; exit 1; }
grep -q '#EXT-X-BYTERANGE' "$OUT/byterange/index.m3u8" || { echo "error: no EXT-X-BYTERANGE" >&2; exit 1; }
touch "$OUT/.complete"
echo "fixtures written to $OUT"
