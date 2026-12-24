#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""v0.3.21 重组：修复小组件车图条纹。
从 v0.3.20（plist 完好）出发，仅重建 LeapWidget.appex/Assets.car 中 widget_car 1x/2x/3x：
  compression_type=11 是 Apple Deepmap2（dmp2）编码（YCoCg + 预测器 + Zigzag + LZFSE），
  不是纯 LZFSE raw 像素。v0.3.19/0.3.20 直接把 BGRA 像素写进 LZFSE 流，导致 iOS 解码出条纹。
  本次按 dmp2 规范重新编码，再改两个 XML Info.plist 版本号，其余条目字节级原样复制。
"""
import os, sys, zipfile, struct, plistlib

sys.path.insert(0, r'C:/Users/Administrator/WorkBuddy/2026-11-29-23-54-08/ui_zip/pylibs')
import lzfse
from PIL import Image
import dmp2_enc, dmp2_dec

WORK = r'C:/Users/Administrator/WorkBuddy/2026-11-29-23-54-08'
ART = os.path.join(WORK, 'leapmore_work', 'artifact31')
SRC_IPA = os.path.join(ART, 'LeapMore-v0.3.20-ios.ipa')
OUT_IPA = os.path.join(ART, 'LeapMore-v0.3.21-ios.ipa')
SILVER = os.path.join(WORK, 'apk_new', 'extracted', 'res', 'nu.webp')

ASSETS_PATH = 'Payload/App.app/PlugIns/LeapWidget.appex/Assets.car'
PLIST_APP = 'Payload/App.app/Info.plist'
PLIST_APPEX = 'Payload/App.app/PlugIns/LeapWidget.appex/Info.plist'
NEW_VER = '0.3.21'
NEW_BUILD = '36'
CSI_HEADER = 184
CSI_INFO_LEN = 104
BLOCK_HDR = CSI_HEADER + CSI_INFO_LEN  # 288


def align8(x):
    return (x + 7) & ~7


def make_canvas(w, h, silver):
    canvas = Image.new('RGBA', (w, h), (0, 0, 0, 0))
    scale = h / silver.height
    nw = max(1, round(silver.width * scale))
    resized = silver.resize((nw, h), Image.LANCZOS)
    x = (w - nw) // 2
    canvas.alpha_composite(resized, (x, 0))
    return canvas


def rebuild_car(car, silver):
    headerSize = struct.unpack_from('>I', car, 12)[0]
    indexOffset = struct.unpack_from('>I', car, 16)[0]
    indexLength = struct.unpack_from('>I', car, 20)[0]
    varsOffset = struct.unpack_from('>I', car, 24)[0]
    varsLength = struct.unpack_from('>I', car, 28)[0]

    count = struct.unpack_from('>I', car, indexOffset)[0]
    blocks = [list(struct.unpack_from('>II', car, indexOffset + 4 + 8 * i)) for i in range(count)]
    block_datas = [b'' if ln == 0 else car[addr:addr + ln] for addr, ln in blocks]

    patched = 0
    for i, (addr, ln) in enumerate(blocks):
        if ln == 0:
            continue
        bd = block_datas[i]
        if bd[:4] != b'ISTC':
            continue
        name = bd[40:168].split(b'\0')[0].decode('utf-8', 'replace')
        if 'widget_car' not in name:
            continue
        w, h = struct.unpack_from('<II', bd, 12)
        canvas = make_canvas(w, h, silver)
        pixels = canvas.tobytes()  # RGBA
        payload = dmp2_enc.build_mlec_payload(w, h, pixels, lzfse.compress)

        # self check: decode with independent decoder
        sl = struct.unpack_from('<I', payload, 44)[0]
        raw = lzfse.decompress(payload[48:48 + sl])
        dec, preds = dmp2_dec.decode_default(w, h, raw, version=payload[37], pixel_format=payload[39])
        exp = bytearray(w * h * 4)
        for k in range(w * h):
            exp[k*4] = pixels[k*4+2]; exp[k*4+1] = pixels[k*4+1]; exp[k*4+2] = pixels[k*4]; exp[k*4+3] = pixels[k*4+3]
        diff = max(abs(a - b) for a, b in zip(dec, exp))
        assert diff <= 1, (name, diff)
        nonblack = sum(1 for k in range(0, w * h, 7) if dec[k*4+3] > 40 and not (dec[k*4] < 30 and dec[k*4+1] < 30 and dec[k*4+2] < 30))
        assert nonblack > 100, (name, nonblack)
        print(f'patching {name} block {i} dims {w}x{h} orig_len {ln} -> payload {len(payload)} diff {diff} nonblack {nonblack}')

        new_block = bytearray(bd[:BLOCK_HDR])
        struct.pack_into('<I', new_block, 180, len(payload))
        new_block += payload
        block_datas[i] = bytes(new_block)
        blocks[i][1] = len(new_block)
        patched += 1
    assert patched == 3, patched

    out = bytearray()
    out += car[:headerSize]
    out += b'\0' * (0x200 - headerSize)
    cur = len(out)
    for i, bd in enumerate(block_datas):
        blocks[i][0] = cur
        out += bd
        cur = align8(cur + len(bd))
        out += b'\0' * (cur - len(out))
    vars_off = cur
    out += car[varsOffset:varsOffset + varsLength]
    cur = align8(cur + varsLength)
    out += b'\0' * (cur - len(out))
    index_off = cur
    out += struct.pack('>I', count)
    for addr, ln in blocks:
        out += struct.pack('>II', addr, ln)
    while len(out) - index_off < indexLength:
        out += b'\0'
    struct.pack_into('>I', out, 16, index_off)
    struct.pack_into('>I', out, 24, vars_off)
    print('new Assets.car', len(car), '->', len(out))
    return bytes(out)


def bump_xml_plist(data):
    info = plistlib.loads(data)
    old = (info.get('CFBundleShortVersionString'), info.get('CFBundleVersion'))
    info['CFBundleShortVersionString'] = NEW_VER
    info['CFBundleVersion'] = NEW_BUILD
    print('plist bump', old, '->', (NEW_VER, NEW_BUILD))
    return plistlib.dumps(info, fmt=plistlib.FMT_XML)


def main():
    silver = Image.open(SILVER).convert('RGBA')
    zin = zipfile.ZipFile(SRC_IPA, 'r')
    if os.path.exists(OUT_IPA):
        os.remove(OUT_IPA)
    zout = zipfile.ZipFile(OUT_IPA, 'w', zipfile.ZIP_DEFLATED, compresslevel=6)
    for item in zin.infolist():
        data = zin.read(item.filename)
        if item.filename == ASSETS_PATH:
            data = rebuild_car(data, silver)
        elif item.filename in (PLIST_APP, PLIST_APPEX):
            assert data[:9] == b'<?xml ver'
            data = bump_xml_plist(data)
        zi = zipfile.ZipInfo(item.filename, date_time=item.date_time)
        zi.compress_type = item.compress_type
        zi.external_attr = item.external_attr
        zi.internal_attr = item.internal_attr
        zi.create_system = item.create_system
        zi.flag_bits = item.flag_bits
        zout.writestr(zi, data)
    zout.close()

    zv = zipfile.ZipFile(OUT_IPA)
    bad = []
    for n in zv.namelist():
        if n.endswith('.plist'):
            try:
                plistlib.loads(zv.read(n))
            except Exception as e:
                bad.append((n, str(e)))
    assert not bad, bad
    assert zv.testzip() is None
    changed = sorted(n for n in zv.namelist() if zin.read(n) != zv.read(n))
    print('changed:', changed)
    assert changed == sorted([ASSETS_PATH, PLIST_APP, PLIST_APPEX]), changed
    zin.close(); zv.close()
    print('written', OUT_IPA, os.path.getsize(OUT_IPA))


if __name__ == '__main__':
    main()
