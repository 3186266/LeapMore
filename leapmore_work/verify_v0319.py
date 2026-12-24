#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""v0.3.19 产物校验：版本号 / Assets.car 结构 / widget_car 银色车图替换 / 入口 JS。"""
import zipfile, struct, lzfse, io, sys, os, re, hashlib

sys.path.insert(0, r'C:\Users\Administrator\WorkBuddy\2026-11-29-23-54-08\ui_zip\pylibs')
from PIL import Image

WORK = r'C:\Users\Administrator\WorkBuddy\2026-11-29-23-54-08'
IPA = os.path.join(WORK, 'leapmore_work', 'artifact31', 'LeapMore-v0.3.19-ios.ipa')
ASSETS = 'Payload/App.app/PlugIns/LeapWidget.appex/Assets.car'
CSI_HEADER = 184
CSI_INFO_LEN = 104
MLEC_HEADER = 48

ok = True
def check(cond, msg):
    global ok
    print(('  OK  ' if cond else '  MISS') + ' ' + msg)
    if not cond: ok = False

z = zipfile.ZipFile(IPA)
names = z.namelist()
print('IPA:', IPA, os.path.getsize(IPA), 'bytes,', len(names), 'entries')

# version
app_ip = z.read('Payload/App.app/Info.plist').decode('utf-8', 'replace')
appex_ip = z.read('Payload/App.app/PlugIns/LeapWidget.appex/Info.plist').decode('utf-8', 'replace')
ver = re.search(r'CFBundleShortVersionString</key>\s*<string>([^<]+)', app_ip)
build = re.search(r'CFBundleVersion</key>\s*<string>([^<]+)', app_ip)
check(ver and ver.group(1) == '0.3.19', 'app version 0.3.19 (got %s)' % (ver.group(1) if ver else None))
check(build and build.group(1) == '34', 'app build 34 (got %s)' % (build.group(1) if build else None))
ver2 = re.search(r'CFBundleShortVersionString</key>\s*<string>([^<]+)', appex_ip)
build2 = re.search(r'CFBundleVersion</key>\s*<string>([^<]+)', appex_ip)
check(ver2 and ver2.group(1) == '0.3.19', 'appex version 0.3.19 (got %s)' % (ver2.group(1) if ver2 else None))
check(build2 and build2.group(1) == '34', 'appex build 34 (got %s)' % (build2.group(1) if build2 else None))

# Assets.car
car = z.read(ASSETS)
N = len(car)
headerSize = struct.unpack_from('>I', car, 12)[0]
indexOffset = struct.unpack_from('>I', car, 16)[0]
indexLength = struct.unpack_from('>I', car, 20)[0]
varsOffset = struct.unpack_from('>I', car, 24)[0]
varsLength = struct.unpack_from('>I', car, 28)[0]
check(car[:8] == b'BOMStore', 'Assets.car BOMStore magic')
check(headerSize == 237, 'headerSize 237')
count = struct.unpack_from('>I', car, indexOffset)[0]
check(count == 256, 'block count 256 (got %d)' % count)
# all blocks in range
inrange = True
for i in range(count):
    o = indexOffset + 4 + 8 * i
    a, l = struct.unpack_from('>II', car, o)
    if l and (a < 0 or a + l > N):
        inrange = False
check(inrange, 'all block offsets in range')

# widget_car blocks: verify silver car (non-black)
found = 0
silver_ok = 0
for i in range(count):
    o = indexOffset + 4 + 8 * i
    a, l = struct.unpack_from('>II', car, o)
    if l == 0: continue
    bd = car[a:a+l]
    if bd[:4] != b'ISTC': continue
    nm = bd[40:168].split(b'\0')[0].decode('utf-8', 'replace')
    if 'widget_car' not in nm: continue
    found += 1
    w, h = struct.unpack_from('<II', bd, 12)
    plen = struct.unpack_from('<I', bd, 180)[0]
    payload = bd[CSI_HEADER+CSI_INFO_LEN:CSI_HEADER+CSI_INFO_LEN+plen]
    sl = struct.unpack_from('<I', payload, 44)[0]
    raw = lzfse.decompress(payload[MLEC_HEADER:MLEC_HEADER+sl])
    im = Image.frombytes('RGBA', (w, h), raw[:w*h*4], 'raw', 'BGRA')
    # check not all black: count non-black opaque pixels
    px = im.load()
    nonblack = 0
    for y in range(0, h, 2):
        for x in range(0, w, 2):
            r, g, b, a = px[x, y]
            if a > 40 and not (r < 30 and g < 30 and b < 30):
                nonblack += 1
    if nonblack > 50:
        silver_ok += 1
        print('     %s %dx%d nonblack=%d' % (nm, w, h, nonblack))
    else:
        print('     %s %dx%d nonblack=%d (STILL BLACK!)' % (nm, w, h, nonblack))
check(found == 3, 'found 3 widget_car blocks (got %d)' % found)
check(silver_ok == 3, 'all 3 widget_car replaced with silver car (got %d)' % silver_ok)

# index js
idx = z.read('Payload/App.app/public/index.html').decode('utf-8', 'replace')
m = re.search(r'assets/(index-[^"]+\.js)', idx)
check(m is not None, 'index.html references bundle js')
if m:
    jsname = m.group(1)
    check(any(n.endswith(jsname) for n in names), 'bundle js present: ' + jsname)

print()
print('RESULT =', 'PASS' if ok else 'FAIL')
sys.exit(0 if ok else 1)
