#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""v0.3.24：把小组件车图重做成「横置银色俯视车」，填满 104x58 的车图框。
面板（180x103 / 360x207 / 540x310）比例与车图框一致，车图按画布 94% 等比居中。
"""
import os, sys, struct, zipfile

sys.path.insert(0, r'C:/Users/Administrator/WorkBuddy/2026-11-29-23-54-08/ui_zip/pylibs')
import lzfse
from PIL import Image
import dmp2_enc, dmp2_dec

WORK = r'C:/Users/Administrator/WorkBuddy/2026-11-29-23-54-08'
SRC_IPA = os.path.join(WORK, 'leapmore_work', 'ci_new', 'LeapMore-v0.3.22-ios.ipa')
OUT_CAR = os.path.join(WORK, 'leapmore_work', '_v0324_assets.car')
SILVER = os.path.join(WORK, 'apk_new', 'extracted', 'res', 'nu.webp')
ASSETS_PATH = 'Payload/App.app/PlugIns/LeapWidget.appex/Assets.car'
BLOCK_HDR = 184 + 104


def align8(x):
    return (x + 7) & ~7


def make_canvas(w, h, silver):
    # 银车源图是竖放俯视；旋转 90° 成横放，再等比缩放到画布内。
    rot = silver.rotate(90, expand=True)
    bbox = rot.getbbox()
    if bbox:
        rot = rot.crop(bbox)
    scale = min(w * 0.96 / rot.width, h * 0.96 / rot.height)
    nw, nh = max(1, round(rot.width * scale)), max(1, round(rot.height * scale))
    resized = rot.resize((nw, nh), Image.LANCZOS)
    canvas = Image.new('RGBA', (w, h), (0, 0, 0, 0))
    canvas.alpha_composite(resized, ((w - nw) // 2, (h - nh) // 2))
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
        pixels = canvas.tobytes()
        payload = dmp2_enc.build_mlec_payload(w, h, pixels, lzfse.compress)

        sl = struct.unpack_from('<I', payload, 44)[0]
        raw = lzfse.decompress(payload[48:48 + sl])
        dec, preds = dmp2_dec.decode_default(w, h, raw, version=payload[37], pixel_format=payload[39])
        exp = bytearray(w * h * 4)
        for k in range(w * h):
            exp[k * 4] = pixels[k * 4 + 2]; exp[k * 4 + 1] = pixels[k * 4 + 1]
            exp[k * 4 + 2] = pixels[k * 4]; exp[k * 4 + 3] = pixels[k * 4 + 3]
        diff = max(abs(a - b) for a, b in zip(dec, exp))
        assert diff <= 1, (name, diff)
        opaque = [k for k in range(w * h) if dec[k * 4 + 3] > 120]
        mean = [round(sum(dec[k * 4 + c] for k in opaque) / max(len(opaque), 1)) for c in range(3)]
        print(f'patching {name} block {i} dims {w}x{h} orig_len {ln} -> {len(payload)} diff {diff} opaque {len(opaque)} mean {mean}')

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


if __name__ == '__main__':
    with zipfile.ZipFile(SRC_IPA) as zf:
        car = zf.read(ASSETS_PATH)
    silver = Image.open(SILVER).convert('RGBA')
    out = rebuild_car(car, silver)
    open(OUT_CAR, 'wb').write(out)
    print('wrote', OUT_CAR, len(out))
