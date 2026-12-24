#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""v0.3.20 重组：修复 v0.3.19 打包时二进制 Info.plist 被按 UTF-8 文本解码破坏的问题。

从 v0.3.18（plist 全部完好）出发：
- 仅替换 LeapWidget.appex/Assets.car（widget_car 1x/2x/3x -> 银色俯视车）
- 仅用 plistlib 修改 2 个 XML 的 Info.plist（主 App / appex）的版本号
- 其余条目字节级原样复制
"""
import io
import os
import plistlib
import struct
import sys
import zipfile

sys.path.insert(0, r'C:\Users\Administrator\WorkBuddy\2026-11-29-23-54-08\ui_zip\pylibs')
import lzfse
from PIL import Image

WORK = r'C:\Users\Administrator\WorkBuddy\2026-11-29-23-54-08'
ART = os.path.join(WORK, 'leapmore_work', 'artifact31')
SRC_IPA = os.path.join(ART, 'LeapMore-v0.3.18-ios.ipa')
OUT_IPA = os.path.join(ART, 'LeapMore-v0.3.20-ios.ipa')
SILVER = os.path.join(WORK, 'apk_new', 'extracted', 'res', 'nu.webp')

ASSETS_PATH = 'Payload/App.app/PlugIns/LeapWidget.appex/Assets.car'
PLIST_APP = 'Payload/App.app/Info.plist'
PLIST_APPEX = 'Payload/App.app/PlugIns/LeapWidget.appex/Info.plist'

NEW_VER = '0.3.20'
NEW_BUILD = '35'

CSI_HEADER = 184
CSI_INFO_LEN = 104
MLEC_HEADER = 48


def align8(x):
    return (x + 7) & ~7


def make_bgra(w, h, silver):
    canvas = Image.new('RGBA', (w, h), (0, 0, 0, 0))
    scale = h / silver.height
    nw = max(1, round(silver.width * scale))
    resized = silver.resize((nw, h), Image.LANCZOS)
    x = (w - nw) // 2
    canvas.alpha_composite(resized, (x, 0))
    rgb = canvas.tobytes()
    bgra = bytearray(len(rgb))
    for i in range(0, len(rgb), 4):
        bgra[i] = rgb[i + 2]
        bgra[i + 1] = rgb[i + 1]
        bgra[i + 2] = rgb[i]
        bgra[i + 3] = rgb[i + 3]
    return bytes(bgra)


def patch_payload(block_data, w, h, silver):
    payload_off = CSI_HEADER + CSI_INFO_LEN
    payload = block_data[payload_off:]
    stream_len = struct.unpack_from('<I', payload, 44)[0]
    stream = payload[MLEC_HEADER:MLEC_HEADER + stream_len]
    raw = lzfse.decompress(stream)
    img_need = w * h * 4
    new_img = make_bgra(w, h, silver)
    new_raw = new_img + raw[img_need:]
    new_stream = lzfse.compress(new_raw)
    new_payload_len = MLEC_HEADER + len(new_stream)
    new_payload = bytearray(payload[:MLEC_HEADER])
    struct.pack_into('<I', new_payload, 12, 32 + len(new_stream))
    struct.pack_into('<I', new_payload, 24, 16 + len(new_stream))
    struct.pack_into('<I', new_payload, 44, len(new_stream))
    new_payload += new_stream
    new_block = bytearray(block_data[:payload_off])
    struct.pack_into('<I', new_block, 180, new_payload_len)
    new_block += new_payload
    return bytes(new_block)


def rebuild_car(car, silver):
    headerSize = struct.unpack_from('>I', car, 12)[0]
    indexOffset = struct.unpack_from('>I', car, 16)[0]
    indexLength = struct.unpack_from('>I', car, 20)[0]
    varsOffset = struct.unpack_from('>I', car, 24)[0]
    varsLength = struct.unpack_from('>I', car, 28)[0]

    count = struct.unpack_from('>I', car, indexOffset)[0]
    blocks = []
    for i in range(count):
        o = indexOffset + 4 + 8 * i
        blocks.append(list(struct.unpack_from('>II', car, o)))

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
        print(f'patching {name} block {i} dims {w}x{h} orig_len {ln}')
        new_bd = patch_payload(bd, w, h, silver)
        block_datas[i] = new_bd
        blocks[i][1] = len(new_bd)
        patched += 1
    assert patched == 3, f'expected 3 widget_car blocks, got {patched}'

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
    print('new Assets.car size', len(out), 'index_off', hex(index_off), 'vars_off', hex(vars_off))
    return bytes(out)


def bump_xml_plist(data):
    """用 plistlib 正确解析并修改 XML plist，绝不按文本替换。"""
    info = plistlib.loads(data)
    old = (info.get('CFBundleShortVersionString'), info.get('CFBundleVersion'))
    info['CFBundleShortVersionString'] = NEW_VER
    info['CFBundleVersion'] = NEW_BUILD
    out = plistlib.dumps(info, fmt=plistlib.FMT_XML)
    print('plist bump', old, '->', (NEW_VER, NEW_BUILD))
    return out


def main():
    silver = Image.open(SILVER).convert('RGBA')
    print('silver', silver.size)

    zin = zipfile.ZipFile(SRC_IPA, 'r')
    if os.path.exists(OUT_IPA):
        os.remove(OUT_IPA)
    zout = zipfile.ZipFile(OUT_IPA, 'w', zipfile.ZIP_DEFLATED, compresslevel=6)
    for item in zin.infolist():
        data = zin.read(item.filename)
        if item.filename == ASSETS_PATH:
            data = rebuild_car(data, silver)
        elif item.filename in (PLIST_APP, PLIST_APPEX):
            assert data[:9] == b'<?xml ver', 'expect XML plist for ' + item.filename
            data = bump_xml_plist(data)
        zi = zipfile.ZipInfo(item.filename, date_time=item.date_time)
        zi.compress_type = item.compress_type
        zi.external_attr = item.external_attr
        zi.internal_attr = item.internal_attr
        zi.create_system = item.create_system
        zi.flag_bits = item.flag_bits
        zout.writestr(zi, data)
    zout.close()

    # 立即自检：所有 plist 均可解析；非改动条目字节一致
    zv = zipfile.ZipFile(OUT_IPA)
    bad = []
    for n in zv.namelist():
        if n.endswith('.plist') or '/Info.plist' in n:
            try:
                plistlib.loads(zv.read(n))
            except Exception as e:
                bad.append((n, str(e), zv.read(n)[:16]))
    print('bad plists:', bad)
    assert not bad
    assert zv.testzip() is None
    n18 = {i.filename: i for i in zin.infolist()}
    changed = []
    for n in zv.namelist():
        if zin.read(n) != zv.read(n):
            changed.append(n)
    print('changed entries:', changed)
    assert sorted(changed) == sorted([ASSETS_PATH, PLIST_APP, PLIST_APPEX])
    zin.close(); zv.close()
    print('written', OUT_IPA, os.path.getsize(OUT_IPA))


if __name__ == '__main__':
    main()
