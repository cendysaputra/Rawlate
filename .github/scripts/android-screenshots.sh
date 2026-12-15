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

adb install -r "$APK"
adb shell settings put global window_animation_scale 0
adb shell settings put global transition_animation_scale 0

# 1. Home: the app's tabs are there
adb shell monkey -p "$PKG" -c android.intent.category.LAUNCHER 1 > /dev/null
shot 01-beranda-tab-app 25

# Fill in a server so the bar shows the normal buttons (address is only a placeholder)
tap_on 'Pengaturan' || true
tap_on 'https://alamat-server' && adb shell input text 'https://example.com'
tap_on 'kunci rahasia' && adb shell input text 'demo'
adb shell input keyevent 111
sleep 1
tap_on 'Simpan & tes koneksi' || true
sleep 4
tap_on 'Browser' || true

running() { adb shell pidof "$PKG" > /dev/null 2>&1; }
crashlog() {
  echo "----- crash log ($1) -----"
  adb logcat -d -v brief AndroidRuntime:E ReactNativeJS:V ReactNative:V '*:F' | tail -80
  echo "----- end -----"
}

# 2. A page open: one bar at the bottom, app tabs hidden
adb logcat -c
tap_on 'Webtoon' || true
shot 02a-webtoon-dibuka 15
running || { crashlog 'tap Webtoon'; adb shell monkey -p "$PKG" -c android.intent.category.LAUNCHER 1 > /dev/null; sleep 10; }
adb logcat -c
adb shell am start -a android.intent.action.VIEW -d "rawlate:///?url=$(python3 -I -c 'import urllib.parse,sys;print(urllib.parse.quote(sys.argv[1],safe=""))' "$PAGE_URL")" "$PKG" > /dev/null
shot 02-halaman-dibuka 20
running || crashlog 'deep link'

# 3. Scroll down: bars step aside
adb shell input swipe 540 1700 540 700 400
adb shell input swipe 540 1700 540 700 400
shot 03-scroll-turun-bar-hilang 3

# 4. Scroll up a little: bars come back
adb shell input swipe 540 900 540 1500 300
shot 04-scroll-naik-bar-muncul 3

# 5. Translate tapped: what was found shows over the page
tap_on 'Terjemahkan' || true
shot 05-terjemahkan-ditekan 8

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
echo done
