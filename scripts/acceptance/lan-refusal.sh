#!/usr/bin/env bash
# Show that the proxy of example/ on one iOS simulator cannot be reached at the
# Mac's network address.
#
#   bash scripts/acceptance/lan-refusal.sh [--no-launch] [--lan <address>]
#
# Exit 0 only when the app listens on loopback addresses only, 127.0.0.1 answers,
# the network address refuses the connection, and Safari on a second simulator
# shows the same two results.
#
# Limits: a simulator check, iOS only. It is not a second device over Wi-Fi.
#
# --no-launch  check the app as it is; do not build, install or launch it
# --lan        the address to try (default: the address of the default route)
# Environment: RNCV_IOS_UDID (simulator A, default iPhone 18 Pro),
#              RNCV_IOS_UDID_B (simulator B, default iPhone 18 Pro Max)
set -uo pipefail

usage() {
  echo "usage: lan-refusal.sh [--no-launch] [--lan <address>]" >&2
  exit 2
}

LAUNCH=1
LAN_GIVEN=0
LAN=
while [ $# -gt 0 ]; do
  case "$1" in
    --no-launch) LAUNCH=0 ;;
    --lan)
      [ $# -ge 2 ] || usage
      LAN_GIVEN=1
      LAN="$2"
      shift
      ;;
    *) usage ;;
  esac
  shift
done

CELL=lan-refusal
REPO=$(cd "$(dirname "$0")/../.." && pwd)
EVIDENCE="$REPO/artifacts/acceptance/$(date -u +%Y%m%dT%H%M%SZ)-$CELL"
mkdir -p "$EVIDENCE"
# shellcheck source=lib.sh
. "$REPO/scripts/acceptance/lib.sh"
note "evidence in ${EVIDENCE#"$REPO"/}"

PRODUCT="$REPO/example/ios/build/acceptance/Build/Products/Release-iphonesimulator/CacheVideoExample.app"
BUNDLE=org.reactjs.native.example.CacheVideoExample
DEVICE_B="iPhone 18 Pro Max"

if [ "$LAN_GIVEN" = 0 ]; then
  LAN=$(ipconfig getifaddr "$(route -n get default 2>/dev/null | awk '/interface:/ {print $2}')" 2>/dev/null)
fi
# a refusal at an address that is not this Mac's would prove nothing
case "$LAN" in
  '' | 127.*) die address NO_NETWORK_ADDRESS "no network address of this Mac ('$LAN')" ;;
esac
ifconfig | grep -qF "inet $LAN " ||
  die address NO_NETWORK_ADDRESS "$LAN is not an address of this Mac"

# udid_of <environment value> <device name>
udid_of() {
  if [ -n "$1" ]; then
    printf '%s' "$1"
  else
    xcrun simctl list devices available | grep -m1 "$2 (" | grep -oE '[0-9A-F-]{36}'
  fi
}

udid=$(udid_of "${RNCV_IOS_UDID:-}" "$IOS_DEVICE")
[ -n "$udid" ] || die device NOT_RUN "no $IOS_DEVICE simulator"
export RNCV_IOS_UDID="$udid"

stale() {
  [ ! -f "$PRODUCT/main.jsbundle" ] ||
    [ -n "$(find "$REPO/src" "$REPO/ios" "$REPO/example/src" \
      -type f -not -path '*/__tests__/*' -newer "$PRODUCT/main.jsbundle" | head -1)" ]
}

if [ "$LAUNCH" = 1 ]; then
  xcrun simctl bootstatus "$udid" -b >/dev/null || die device NOT_RUN "could not boot $udid"
  if stale; then
    note "sources changed since the last Release build, running release-cells.sh cli-ios"
    bash "$REPO/scripts/acceptance/release-cells.sh" cli-ios ||
      die build BUILD_FAILED "release-cells.sh cli-ios failed"
  fi
  xcrun simctl terminate "$udid" "$BUNDLE" >/dev/null 2>&1
  xcrun simctl install "$udid" "$PRODUCT" || die launch APP_NOT_ALIVE "install failed"
  xcrun simctl launch "$udid" "$BUNDLE" >/dev/null ||
    die launch APP_NOT_ALIVE "launch failed"
fi

app_pid() {
  xcrun simctl spawn "$udid" launchctl list 2>/dev/null |
    awk -v app="UIKitApplication:$BUNDLE[" 'index($3, app) == 1 && $1 != "-" {print $1}'
}

# the listening addresses of the app's process, one per line
listeners() {
  local pid
  pid=$(app_pid)
  [ -n "$pid" ] || return 0
  lsof -nP -a -p "$pid" -iTCP -sTCP:LISTEN -Fn 2>/dev/null | sed -n 's/^n//p'
}

found=$(listeners)
if [ "$LAUNCH" = 1 ]; then
  for _ in $(seq 60); do
    [ -n "$found" ] && break
    sleep 1
    found=$(listeners)
  done
  # both loopback sockets open together; read once more so neither is missed
  sleep 2
  found=$(listeners)
fi
[ -n "$found" ] || die listener NO_LISTENER "the app has no listening port"
printf '%s\n' "$found" | tee "$EVIDENCE/listeners.txt"

wide=$(grep -vE '^(127\.0\.0\.1|\[::1\]):[0-9]+$' "$EVIDENCE/listeners.txt")
[ -z "$wide" ] || die listener WIDE_BIND "the app listens on $(echo $wide)"
port=$(sed -n 's/^127\.0\.0\.1://p' "$EVIDENCE/listeners.txt" | head -1)
[ -n "$port" ] || die listener NO_LISTENER "no listener on 127.0.0.1"
pass "listener: loopback only: $(echo $found)"

# control <label> — the refusal counts only while 127.0.0.1 is answering
control() {
  local status
  status=$(curl -s -m 10 -o /dev/null -w '%{http_code}' "http://127.0.0.1:$port/")
  [ "$status" != 000 ] ||
    die "$1" NO_LISTENER "127.0.0.1:$port did not answer, so a refusal would prove nothing"
  pass "$1: 127.0.0.1:$port answered $status"
}

control control
curl -v -s -m 10 -o /dev/null "http://$LAN:$port/" >"$EVIDENCE/curl-network.txt" 2>&1
code=$?
if [ "$code" = 0 ]; then
  die network NETWORK_ANSWERED "$LAN:$port answered"
elif [ "$code" = 7 ] && grep -q 'Connection refused' "$EVIDENCE/curl-network.txt"; then
  pass "network: $LAN:$port refused the connection (curl exit 7)"
else
  die network NOT_REFUSED "curl exit $code at $LAN:$port is not a refusal (see curl-network.txt)"
fi
control control-after

# --- Safari on simulator B ----------------------------------------------------

udid_b=$(udid_of "${RNCV_IOS_UDID_B:-}" "$DEVICE_B")
[ -n "$udid_b" ] && [ "$udid_b" != "$udid" ] ||
  die safari NOT_RUN "no second simulator ($DEVICE_B)"
booted_b=0
if ! xcrun simctl list devices booted | grep -q "$udid_b"; then
  booted_b=1
  note "booting simulator B ($udid_b)"
fi
# leave simulator B as it was found, so other scripts pick simulator A
trap '[ "$booted_b" = 0 ] || xcrun simctl shutdown "$udid_b" >/dev/null 2>&1' EXIT
xcrun simctl bootstatus "$udid_b" -b >/dev/null || die safari NOT_RUN "could not boot simulator B"

# The text Safari shows, read from a screenshot with the system's recogniser.
cat >"$EVIDENCE/ocr.swift" <<'SWIFT'
import Foundation
import Vision

let request = VNRecognizeTextRequest()
// the default accurate level takes minutes to load for a freshly built binary
request.recognitionLevel = .fast
let url = URL(fileURLWithPath: CommandLine.arguments[1])
try VNImageRequestHandler(url: url).perform([request])
for line in request.results ?? [] {
  print(line.topCandidates(1).first?.string ?? "")
}
SWIFT
swiftc "$EVIDENCE/ocr.swift" -o "$EVIDENCE/ocr" 2>"$EVIDENCE/swiftc.log" ||
  die safari NOT_RUN "could not compile the text reader (see swiftc.log)"

# safari <name> <url> <text expected on the page, as a pattern>
safari() {
  local shot="$EVIDENCE/safari-$1.png" text="$EVIDENCE/safari-$1.txt" opened=0
  local limit=$((SECONDS + 180))
  xcrun simctl terminate "$udid_b" com.apple.mobilesafari >/dev/null 2>&1
  while [ "$SECONDS" -lt "$limit" ]; do
    # just after its first boot a simulator can time out on openurl, so retry
    if [ "$opened" = 0 ]; then
      xcrun simctl openurl "$udid_b" "$2" >>"$EVIDENCE/openurl.log" 2>&1 && opened=1
    fi
    sleep 3
    xcrun simctl io "$udid_b" screenshot "$shot" >/dev/null 2>&1
    "$EVIDENCE/ocr" "$shot" >"$text" 2>/dev/null
    if grep -qiE "$3" "$text"; then
      pass "safari-$1: $2 shows '$(grep -m1 -iE "$3" "$text")' ($(basename "$shot"))"
      return
    fi
  done
  fail "safari-$1" NOT_SEEN "$2 did not show /$3/ (see $(basename "$shot"))"
}

safari loopback "http://127.0.0.1:$port/" 'Bad Request'
safari network "http://$LAN:$port/" 'could ?n.?t connect|can.?not (open|connect)|can.?t (open|connect)'
rm -f "$EVIDENCE/ocr" "$EVIDENCE/ocr.swift"

if [ "$FAILURES" -gt 0 ]; then
  echo "FAIL $CELL: $FAILURES check(s) failed, evidence in ${EVIDENCE#"$REPO"/}" |
    tee -a "$EVIDENCE/result.txt"
  exit 1
fi
echo "PASS $CELL: all checks hold, evidence in ${EVIDENCE#"$REPO"/}" |
  tee -a "$EVIDENCE/result.txt"
