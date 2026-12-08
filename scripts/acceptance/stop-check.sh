#!/usr/bin/env bash
# Run the example app's stop check on an iOS simulator and read its outcome.
#
#   bash scripts/acceptance/stop-check.sh [--default-origin]
#
# Exit 0 only when the waiting request was answered 503, the server became ready
# again and the restarted server answers from the Mac.
#
# The script starts a listener on the Mac that accepts and never replies, and
# passes it to the app as the origin. --default-origin leaves the app on the
# address its button uses.
#
# Environment: RNCV_IOS_UDID picks the simulator (default: iPhone 18 Pro).
# The app is rebuilt by release-cells.sh when its sources changed since the
# last Release build.
set -uo pipefail

DEFAULT_ORIGIN=0
case "${1:-}" in
  '') ;;
  --default-origin) DEFAULT_ORIGIN=1 ;;
  *)
    echo "usage: stop-check.sh [--default-origin]" >&2
    exit 2
    ;;
esac

CELL=stop-check
REPO=$(cd "$(dirname "$0")/../.." && pwd)
EVIDENCE="$REPO/artifacts/acceptance/$(date -u +%Y%m%dT%H%M%SZ)-$CELL"
mkdir -p "$EVIDENCE"
# shellcheck source=lib.sh
. "$REPO/scripts/acceptance/lib.sh"
note "evidence in ${EVIDENCE#"$REPO"/}"

PRODUCT="$REPO/example/ios/build/acceptance/Build/Products/Release-iphonesimulator/CacheVideoExample.app"
# longest wait for the app to store the outcome, in seconds
LIMIT=90

udid="${RNCV_IOS_UDID:-$(xcrun simctl list devices available |
  grep -m1 "$IOS_DEVICE (" | grep -oE '[0-9A-F-]{36}')}"
[ -n "$udid" ] || die device NOT_RUN "no $IOS_DEVICE simulator"
export RNCV_IOS_UDID="$udid"
xcrun simctl bootstatus "$udid" -b >/dev/null || die device NOT_RUN "could not boot $udid"

stale() {
  [ ! -f "$PRODUCT/main.jsbundle" ] ||
    [ -n "$(find "$REPO/src" "$REPO/ios" "$REPO/example/src" \
      -type f -not -path '*/__tests__/*' -newer "$PRODUCT/main.jsbundle" | head -1)" ]
}
if stale; then
  note "sources changed since the last Release build, running release-cells.sh cli-ios"
  bash "$REPO/scripts/acceptance/release-cells.sh" cli-ios ||
    die build BUILD_FAILED "release-cells.sh cli-ios failed"
fi

ORIGIN_PID=
trap '[ -z "$ORIGIN_PID" ] || kill "$ORIGIN_PID" 2>/dev/null' EXIT

launch_args=(-RNCV_RUN_STOP_CHECK 1)
if [ "$DEFAULT_ORIGIN" = 0 ]; then
  node -e '
    const server = require("net").createServer((socket) => {
      socket.once("data", (data) => console.log(String(data).split("\r\n")[0]));
      socket.on("error", () => {});
    });
    server.listen(0, "127.0.0.1", () => console.log(server.address().port));
  ' >"$EVIDENCE/origin.log" &
  ORIGIN_PID=$!
  for _ in $(seq 50); do
    [ -s "$EVIDENCE/origin.log" ] && break
    sleep 0.1
  done
  origin_port=$(head -1 "$EVIDENCE/origin.log")
  [ -n "$origin_port" ] || die origin NOT_RUN "the silent listener did not start"
  curl -s -m 2 "http://127.0.0.1:$origin_port/probe" >/dev/null
  [ $? = 28 ] || die origin NOT_RUN "the silent listener did not hold a request"
  launch_args+=(-RNCV_STOP_CHECK_ORIGIN "http://127.0.0.1:$origin_port")
fi

bundle=$(/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$PRODUCT/Info.plist")
# an empty container, so a stored outcome can only come from this run
xcrun simctl uninstall "$udid" "$bundle" >/dev/null 2>&1
xcrun simctl install "$udid" "$PRODUCT" || die launch APP_NOT_ALIVE "install failed"
pid=$(xcrun simctl launch "$udid" "$bundle" "${launch_args[@]}" | awk -F': ' '{print $2}')
[ -n "$pid" ] || die launch APP_NOT_ALIVE "launch returned no process id"
note "launched $bundle (pid $pid) with ${launch_args[*]}"

container=$(xcrun simctl get_app_container "$udid" "$bundle" data)
prefs="$container/Library/Preferences/$bundle.plist"
result=
waited=$SECONDS
while [ $((SECONDS - waited)) -lt $LIMIT ]; do
  result=$(plutil -extract RNCV_STOP_CHECK_RESULT raw -o - "$prefs" 2>/dev/null) && break
  result=
  sleep 2
done
sleep 2
xcrun simctl io "$udid" screenshot "$EVIDENCE/screen.png" >/dev/null 2>&1

[ -n "$result" ] || die outcome NOT_503 "the app stored no outcome within ${LIMIT}s"
printf '%s\n' "$result" >"$EVIDENCE/outcome.json"
note "stored outcome: $result"

if node -e '
  const o = JSON.parse(process.argv[1]);
  process.exit(o.ok === true && o.status === 503 && o.serverReadyAgain === true ? 0 : 1);
' "$result"; then
  pass "outcome: waiting request answered 503; server ready again"
else
  fail outcome "$(node -p 'JSON.parse(process.argv[1]).error' "$result")" \
    "$(node -p 'JSON.parse(process.argv[1]).seen' "$result")"
fi

if [ "$DEFAULT_ORIGIN" = 0 ]; then
  if grep -q '^GET /stop-check-.*\.m3u8' "$EVIDENCE/origin.log"; then
    pass "origin: the proxy's request reached the silent listener"
  else
    fail origin NOT_503 "the proxy never asked the silent listener (see origin.log)"
  fi
fi

if kill -0 "$pid" 2>/dev/null; then
  pass "alive: pid $pid still running"
else
  fail alive APP_NOT_ALIVE "process $pid is gone"
fi

port=$(lsof -nP -a -p "$pid" -iTCP -sTCP:LISTEN -Fn 2>/dev/null |
  sed -n 's/^n127\.0\.0\.1:\([0-9]*\)$/\1/p' | head -1)
status=$([ -n "$port" ] && curl -s -m 5 -o /dev/null -w '%{http_code}' "http://127.0.0.1:$port/")
if [ "$status" = 400 ]; then
  pass "restarted: 127.0.0.1:$port answers 400 to a request with no origin"
else
  fail restarted NOT_RESTARTED "no 400 from the restarted server (port '${port}', status '${status}')"
fi

xcrun simctl terminate "$udid" "$bundle" >/dev/null 2>&1

if [ "$FAILURES" -gt 0 ]; then
  echo "FAIL $CELL: $FAILURES check(s) failed, evidence in ${EVIDENCE#"$REPO"/}" |
    tee -a "$EVIDENCE/result.txt"
  exit 1
fi
echo "PASS $CELL: all checks hold, evidence in ${EVIDENCE#"$REPO"/}" |
  tee -a "$EVIDENCE/result.txt"
