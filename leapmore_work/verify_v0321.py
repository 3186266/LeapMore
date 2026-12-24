#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""v0.3.21 产物校验：版本号 / Assets.car 银色车 / 所有 plist 合法 / Mach-O 与 v0.3.18 一致。"""
import zipfile, struct, lzfse, io, sys, os, re, plistlib

sys.path.insert(0, r'C:\Users\Administrator\WorkBuddy\2026-11-29-23-54-08\ui_zip\pylibs')
from PIL import Image

WORK = r'C:\Users\Administrator\WorkBuddy\2026-11-29-23-54-08'
ART = os.path.join(WORK, 'leapmore_work', 'artifact31')
IPA = os.path.join(ART, 'LeapMore-v0.3.21-ios.ipa')
PREV = os.path.join(ART, 'LeapMore-v0.3.18-ios.ipa')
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
zp = zipfile.ZipFile(PREV)
names = z.namelist()
print('IPA:', IPA, os.path.getsize(IPA), 'bytes,', len(names), 'entries')
check(z.testzip() is None, 'zip CRC intact')

# version (via plistlib, both XML)
for path, tag in [('Payload/App.app/Info.plist', 'app'), ('Payload/App.app/PlugIns/LeapWidget.appex/Info.plist', 'appex')]:
    try:
        p = plistlib.loads(z.read(path))
        check(p.get('CFBundleShortVersionString') == '0.3.21', f'{tag} version 0.3.21 (got {p.get("CFBundleShortVersionString")})')
        check(p.get('CFBundleVersion') == '36', f'{tag} build 36 (got {p.get("CFBundleVersion")})')
    except Exception as e:
        check(False, f'{tag} Info.plist parse: {e}')

# every plist parses
plist_files = [n for n in names if n.endswith('.plist')]
bad = []
for n in plist_files:
    try:
        plistlib.loads(z.read(n))
    except Exception as e:
        bad.append((n, str(e)))
check(len(plist_files) == 6, f'plist count {len(plist_files)}')
check(not bad, 'all plists parse OK' + ('' if not bad else f' bad={bad}'))

# unchanged binary plists / storyboards / frameworks identical to v0.3.18
keep_same = [n for n in names if n.endswith('.plist') and n not in ('Payload/App.app/Info.plist', 'Payload/App.app/PlugIns/LeapWidget.appex/Info.plist')]
same_ok = all(z.read(n) == zp.read(n) for n in keep_same)
check(same_ok, f'{len(keep_same)} other plists byte-identical to v0.3.18')

# all Mach-O binaries identical to v0.3.18 (ldid signs these)
machos = []
for n in names:
    d = z.read(n)
    if d[:4] in (b'\xcf\xfa\xed\xfe', b'\xce\xfa\xed\xfe', b'\xca\xfe\xba\xbe'):
        machos.append(n)
        check(d == zp.read(n), 'Mach-O identical: ' + n)
check(len(machos) == 4, f'Mach-O count {len(machos)}')

# changed set
changed = sorted(n for n in names if z.read(n) != zp.read(n))
check(changed == sorted(['Payload/App.app/Info.plist', ASSETS, 'Payload/App.app/PlugIns/LeapWidget.appex/Info.plist']),
      'only 3 entries changed: ' + str(changed))

# external attrs / compress type preserved
attr_bad = [n for n in names if (lambda a, b: (a.external_attr, a.create_system, a.flag_bits) != (b.external_attr, b.create_system, b.flag_bits))(z.getinfo(n), zp.getinfo(n))]
check(not attr_bad, 'zip attrs preserved' + ('' if not attr_bad else f' bad={attr_bad[:3]}'))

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
inrange = True
for i in range(count):
    o = indexOffset + 4 + 8 * i
    a, l = struct.unpack_from('>II', car, o)
    if l and (a < 0 or a + l > N):
        inrange = False
check(inrange, 'all block offsets in range')

import dmp2_dec
from dmp2_dec import decode_default
SILVER = os.path.join(WORK, 'apk_new', 'extracted', 'res', 'nu.webp')
silver = Image.open(SILVER).convert('RGBA')

def make_canvas(w, h):
    canvas = Image.new('RGBA', (w, h), (0, 0, 0, 0))
    scale = h / silver.height
    nw = max(1, round(silver.width * scale))
    resized = silver.resize((nw, h), Image.LANCZOS)
    canvas.alpha_composite(resized, ((w - nw) // 2, 0))
    return canvas.tobytes()

found = silver_ok = 0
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
    dt, ver, aux, pf = payload[36], payload[37], payload[38], payload[39]
    dw, dh = struct.unpack_from('<HH', payload, 40)
    sl = struct.unpack_from('<I', payload, 44)[0]
    check(payload[:4] == b'MLEC' and payload[8:12] == struct.pack('<I', 11), nm + ' MLEC/compression=11')
    check(payload[32:36] == b'dmp2' and dt == 2 and pf == 4 and (dw, dh) == (w, h),
          nm + f' dmp2 header decode_type={dt} pixfmt={pf} {dw}x{dh}')
    check(48 + sl == plen, nm + ' stream length consistent')
    raw = lzfse.decompress(payload[48:48+sl])
    check(len(raw) == (w + 1 + 6 * w) * h, nm + f' raw layout size {len(raw)} == {((w + 1 + 6 * w) * h)}')
    dec, preds = decode_default(w, h, raw, version=ver, pixel_format=pf)
    exp = make_canvas(w, h)
    exp_bgra = bytearray(w * h * 4)
    for k in range(w * h):
        exp_bgra[k*4] = exp[k*4+2]; exp_bgra[k*4+1] = exp[k*4+1]; exp_bgra[k*4+2] = exp[k*4]; exp_bgra[k*4+3] = exp[k*4+3]
    diff = max(abs(x1 - x2) for x1, x2 in zip(dec, exp_bgra))
    nonblack = sum(1 for k in range(0, w * h, 7) if dec[k*4+3] > 40 and not (dec[k*4] < 30 and dec[k*4+1] < 30 and dec[k*4+2] < 30))
    print('     %s %dx%d diff_vs_silver=%d nonblack=%d preds=%s' % (nm, w, h, diff, nonblack, sorted(set(preds))))
    if diff <= 2 and nonblack > 100:
        silver_ok += 1
check(found == 3, 'found 3 widget_car blocks (got %d)' % found)
check(silver_ok == 3, 'all 3 widget_car decode to silver car, diff<=2 (got %d)' % silver_ok)

# index js
idx = z.read('Payload/App.app/public/index.html').decode('utf-8', 'replace')
m = re.search(r'assets/(index-[^"]+\.js)', idx)
check(m is not None, 'index.html references bundle js')
if m:
    check(any(n.endswith(m.group(1)) for n in names), 'bundle js present: ' + m.group(1))

print()
print('RESULT =', 'PASS' if ok else 'FAIL')
sys.exit(0 if ok else 1)
