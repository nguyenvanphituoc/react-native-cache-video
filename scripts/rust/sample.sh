#!/usr/bin/env bash
# Generates the sample from a test pattern. The server's root is rust/.sample,
# which holds sample/index.m3u8, its segments and sample/video.mp4. The folder
# name starts with a dot so the TypeScript compiler does not read the .ts media
# segments as source files.
set -euo pipefail
. "$(dirname "$0")/env.sh"
need ffmpeg
need ffprobe

SECONDS_LONG=30
out="$RUST_SAMPLE_ROOT/sample"
report="$RUST_EVIDENCE/sample.txt"
rm -rf "$out"
mkdir -p "$out" "$RUST_EVIDENCE"

# Noise on the pattern keeps the encoder near its bit rate, so the files are
# large enough for players to fetch them in parts.
# The MP4 is written WITHOUT +faststart on purpose: with the index (moov) after
# the media, a player must jump to the end of the file with a Range request,
# whatever it has buffered.
ffmpeg -hide_banner -loglevel error -nostdin \
  -f lavfi -i "testsrc2=size=640x360:rate=30:duration=$SECONDS_LONG" \
  -f lavfi -i "sine=frequency=440:duration=$SECONDS_LONG" \
  -vf "noise=alls=12:allf=t" \
  -c:v libx264 -profile:v main -pix_fmt yuv420p \
  -b:v 2500k -minrate 2500k -maxrate 2500k -bufsize 2500k \
  -g 60 -keyint_min 60 -sc_threshold 0 \
  -c:a aac -b:a 96k -shortest \
  "$out/video.mp4"

# Same streams, cut into 2 second segments with relative names.
ffmpeg -hide_banner -loglevel error -nostdin -i "$out/video.mp4" \
  -c copy -f hls -hls_time 2 -hls_playlist_type vod \
  -hls_segment_filename "$out/seg%03d.ts" \
  "$out/index.m3u8"

duration() {
  ffprobe -v error -show_entries format=duration -of csv=p=0 "$1"
}
for file in "$out/index.m3u8" "$out/video.mp4"; do
  length="$(duration "$file")"
  awk -v d="$length" 'BEGIN { exit !(d >= 20) }' || die "$file is only $length seconds"
  echo "$(basename "$file"): $length seconds" >>"$report.tmp"
done
if grep -v '^#' "$out/index.m3u8" | grep -q '/'; then
  die "the playlist holds an address that is not a plain relative name"
fi
while read -r segment; do
  [ -f "$out/$segment" ] || die "segment named in the playlist is missing: $segment"
done < <(grep -v '^#' "$out/index.m3u8")

# Byte offsets of the top-level boxes: moov must come after mdat.
boxes="$(python3 -I - "$out/video.mp4" <<'PY'
import os, struct, sys
path = sys.argv[1]
size, offset, found = os.path.getsize(path), 0, {}
with open(path, "rb") as f:
    while offset + 8 <= size:
        f.seek(offset)
        length, kind = struct.unpack(">I4s", f.read(8))
        if length == 1:
            length = struct.unpack(">Q", f.read(8))[0]
        found[kind.decode("latin-1")] = (offset, length or size - offset)
        offset += length or size - offset
mdat, moov = found["mdat"], found["moov"]
assert moov[0] > mdat[0], "moov is before mdat"
assert mdat[1] > 4 * 1024 * 1024, "media data is too small to be fetched in parts"
print(f"video.mp4: {size} bytes, mdat at {mdat[0]} ({mdat[1]} bytes), moov at {moov[0]}")
PY
)"
echo "$boxes" >>"$report.tmp"
echo "segments: $(grep -vc '^#' "$out/index.m3u8"), relative names" >>"$report.tmp"
mv "$report.tmp" "$report"
cat "$report"
