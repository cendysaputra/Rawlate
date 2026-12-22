#!/usr/bin/env bash
# Takes screenshots of the in-app browser on a running emulator.
# Usage: android-screenshots.sh <apk> <output dir>
set -uo pipefail

APK="$1"
OUT="$2"
PKG=com.rawlate.app
PAGE_URL='https://en.wikipedia.org/wiki/Manga'
mkdir -p "$OUT"

shot() {
  sleep "${2:-2}"
  adb exec-out screencap -p > "$OUT/$1.png"
  echo "saved $1.png"
}

# The emulator's own launcher sometimes shows "isn't responding"; press Wait so it stops covering the app
dismiss_anr() {
  grep -q "isn&apos;t responding\|isn't responding" /tmp/ui.xml 2>/dev/null || return 1
  ANR_N=$((${ANR_N:-0} + 1))
  [ "$ANR_N" -le 10 ] || return 1
  local xy
  xy=$(python3 -I -c '
import re, xml.etree.ElementTree as ET
for n in ET.parse("/tmp/ui.xml").iter("node"):
    if n.get("text") == "Wait":
        x1, y1, x2, y2 = map(int, re.findall(r"\d+", n.get("bounds")))
        print((x1 + x2) // 2, (y1 + y2) // 2)
        break
')
  [ -n "$xy" ] || return 1
  echo "dismissed a system not-responding dialog"
  adb shell input tap $xy
  sleep 2
  return 0
}

# Centre of the first node whose text, hint or description matches
tap_on() {
  local try
  rm -f /tmp/ui.xml
  for try in 1 2 3 4 5; do
    adb shell rm -f /sdcard/ui.xml
    adb shell uiautomator dump /sdcard/ui.xml 2>&1 | tail -1
    adb pull /sdcard/ui.xml /tmp/ui.xml > /dev/null 2>&1 && break
    sleep 2
  done
  [ -s /tmp/ui.xml ] || { echo "no ui dump for: $1"; return 1; }
  dismiss_anr && { tap_on "$1"; return $?; }
  local xy
  xy=$(python3 -I - "$1" <<'PY'
import re, sys, xml.etree.ElementTree as ET
want = sys.argv[1]
for n in ET.parse('/tmp/ui.xml').iter('node'):
    vals = [n.get('text', ''), n.get('hint', ''), n.get('content-desc', '')]
    if any(v == want for v in vals):
        x1, y1, x2, y2 = map(int, re.findall(r'\d+', n.get('bounds')))
        print((x1 + x2) // 2, (y1 + y2) // 2)
        break
PY
)
  if [ -z "$xy" ]; then
    echo "not found: $1"
    return 1
  fi
  adb shell input tap $xy
  sleep 1
}

running() { adb shell pidof "$PKG" > /dev/null 2>&1; }
crashlog() {
  echo "----- crash log ($1) -----"
  adb logcat -d -v brief AndroidRuntime:E ReactNativeJS:V ReactNative:V '*:F' > /tmp/crash.txt
  grep -A 12 'FATAL EXCEPTION' /tmp/crash.txt | cut -c1-400 | tail -60
  grep 'ReactNativeJS' /tmp/crash.txt | cut -c1-400 | tail -20
  echo "----- end -----"
}
# After a step: if the app is gone, print why and start it again
check() {
  running && return 0
  CRASHED="${CRASHED:-}$1; "
  crashlog "$1"
  adb logcat -c
  adb shell monkey -p "$PKG" -c android.intent.category.LAUNCHER 1 > /dev/null
  sleep 10
}

adb install -r "$APK"
adb shell settings put global window_animation_scale 0
adb shell settings put global transition_animation_scale 0
# Keep system "not responding" dialogs off the screen where the emulator allows it
adb shell settings put global hide_error_dialogs 1 || true

# 1. Home: the app's tabs are there
adb logcat -c
adb shell monkey -p "$PKG" -c android.intent.category.LAUNCHER 1 > /dev/null
shot 01-beranda-tab-app 25
check launch

# Point the app at the stand-in server the workflow started (host is 10.0.2.2 from the emulator)
python3 -I "$(dirname "$0")/mock-server.py" &
MOCK=$!
sleep 2

# Fill the n-th text field (0-based), replacing what is in it
fill_field() {
  local xy
  rm -f /tmp/ui.xml
  adb shell rm -f /sdcard/ui.xml
  adb shell uiautomator dump /sdcard/ui.xml > /dev/null 2>&1
  adb pull /sdcard/ui.xml /tmp/ui.xml > /dev/null 2>&1
  dismiss_anr && { fill_field "$1" "$2"; return $?; }
  xy=$(python3 -I - "$1" <<'PY'
import re, sys, xml.etree.ElementTree as ET
fields = [n for n in ET.parse('/tmp/ui.xml').iter('node') if n.get('class') == 'android.widget.EditText']
i = int(sys.argv[1])
if i >= len(fields):
    sys.exit()
n = fields[i]
x1, y1, x2, y2 = map(int, re.findall(r'\d+', n.get('bounds')))
print((x1 + x2) // 2, (y1 + y2) // 2)
PY
)
  [ -n "$xy" ] || { echo "no field $1"; return 1; }
  adb shell input tap $xy
  adb shell input keyevent KEYCODE_MOVE_END
  adb shell input keyevent $(printf '67 %.0s' $(seq 1 90))
  adb shell input text "$2"
}

# 6. Settings: server address and key hidden, eye to show
tap_on 'Pengaturan' || true
sleep 2
check 'open settings'
fill_field 0 'http://10.0.2.2:8099'
check 'type server'
fill_field 1 'demo'
check 'type key'
tap_on 'Simpan & tes koneksi' || { adb shell input keyevent 4; sleep 1; tap_on 'Simpan & tes koneksi' || true; }
check 'save'
shot 06-pengaturan-tersamar 5
tap_on 'Tampilkan Alamat server' || true
shot 07-pengaturan-ikon-mata 2
check 'eye'
tap_on 'Sembunyikan Alamat server' || true

# 8. Library: one folder per series, closed until tapped
tap_on 'Pustaka' || true
shot 08-pustaka-folder-tertutup 6
check 'library'
tap_on 'Buka folder Contoh Seri A, 3 chapter' || true
shot 09-pustaka-folder-dibuka 3
check 'open folder'

tap_on 'Browser' || true

# 2. A page open: one bar at the bottom, app tabs hidden
adb logcat -c
tap_on 'Webtoon' || true
shot 02a-webtoon-dibuka 15
check 'tap Webtoon'
adb shell am start -a android.intent.action.VIEW -d "rawlate:///?url=$(python3 -I -c 'import urllib.parse,sys;print(urllib.parse.quote(sys.argv[1],safe=""))' "$PAGE_URL")" "$PKG" > /dev/null
shot 02-halaman-dibuka 20
check 'deep link'

# 3. Scroll down: bars step aside
adb shell input swipe 540 1700 540 700 400
adb shell input swipe 540 1700 540 700 400
shot 03-scroll-turun-bar-hilang 3
check 'scroll'

# 4. Scroll up a little: bars come back
adb shell input swipe 540 900 540 1500 300
shot 04-scroll-naik-bar-muncul 3

# 5. Translate tapped: what was found shows over the page
tap_on 'Terjemahkan' || true
shot 05-terjemahkan-ditekan 8

# 10. Notification: wait for a chapter, close the app, finish it, run the background task
adb shell am start -a android.intent.action.VIEW -d "rawlate:///job/$(printf 'c0ffee00%.0s' 1 2 3 4)" "$PKG" > /dev/null
shot 10-chapter-gagal 8
tap_on 'Ulangi' || true
sleep 4
shot 11-izin-notifikasi 1
tap_on 'Allow' || true
sleep 4
adb shell input keyevent KEYCODE_HOME
sleep 2
adb shell am kill "$PKG"
sleep 2
running && echo 'app still running' || echo 'app process gone'
curl -s http://127.0.0.1:8099/test/finish > /dev/null
# Android 14 lists WorkManager's jobs under a namespace: "JOB <namespace>:u0a1/2: ... <package>/..."
adb shell dumpsys jobscheduler > /tmp/jobs.txt
grep -E "JOB .*$PKG/" /tmp/jobs.txt | head -5
JOB_LINE=$(grep -E "JOB .*$PKG/.*SystemJobService" /tmp/jobs.txt | head -1)
JOB=$(echo "$JOB_LINE" | grep -oE '/[0-9]+: ' | head -1 | tr -d '/: ')
NS=$(echo "$JOB_LINE" | grep -oE 'androidx\.work\.systemjobscheduler' | head -1)
echo "background job: ${JOB:-none} ${NS:-no namespace}"
if [ -n "$JOB" ]; then
  adb shell cmd jobscheduler run -f ${NS:+-n "$NS"} "$PKG" "$JOB"
else
  grep -n "$PKG" /tmp/jobs.txt | head -20
fi
sleep 25
echo '----- notifications -----'
adb shell dumpsys notification --noredact > /tmp/notif.txt
grep -A 40 "pkg=$PKG" /tmp/notif.txt | grep -E 'pkg=|android.title|android.text|channel' | head -12
grep -q 'android.title=.*Terjemahan selesai' /tmp/notif.txt && NOTIFIED=1
echo '----- jobs left -----'
adb shell dumpsys jobscheduler | grep -E "JOB .*$PKG/" | head -3
[ -n "${NOTIFIED:-}" ] || adb logcat -d -v brief | grep -iE "BackgroundTask|WM-|TaskManager|TaskService|ReactNativeJS|expo.modules.notif" | cut -c1-300 | tail -40
adb shell cmd statusbar expand-notifications
shot 12-notifikasi 3
tap_on 'Terjemahan selesai' || true
shot 13-notifikasi-dibuka 12
check 'notification'

# Print the pictures into the log as well (base64 JPEG), for readers that cannot download artifacts
for f in "$OUT"/*.png; do
  n=$(basename "$f" .png)
  if command -v convert > /dev/null; then
    convert "$f" -resize 720x -quality 82 "/tmp/$n.jpg"
  elif command -v ffmpeg > /dev/null; then
    ffmpeg -loglevel error -y -i "$f" -vf scale=720:-1 -q:v 4 "/tmp/$n.jpg"
  else
    cp "$f" "/tmp/$n.jpg"
  fi
  echo "IMG-BEGIN $n"
  base64 -w 0 "/tmp/$n.jpg"
  echo
  echo "IMG-END $n"
done

running || crashlog 'end'
kill $MOCK 2>/dev/null
if [ -n "${CRASHED:-}" ]; then
  echo "::error::The app was gone after: $CRASHED"
  exit 1
fi
if [ -z "${NOTIFIED:-}" ]; then
  echo '::error::No notification for the finished chapter'
  exit 1
fi
echo done
