#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Patch LeapWidget.appex/Assets.car: replace widget_car (black car) with silver car.

Assets.car = BOMStore: header(237) | blocks(8-aligned) | vars | block index.
Each widget_car CSI+payload lives in its own block. Payload = MLEC(48B header)+LZFSE stream.
LZFSE stream decompresses to raw BGRA pixels (image first, then trailing data).
We replace the image portion with the silver car, recompress, rebuild blocks/index/header.
"""
import zipfile, struct, lzfse, io, sys, os, shutil

sys.path.insert(0, r'C:\Users\Administrator\WorkBuddy\2026-11-29-23-54-08\ui_zip\pylibs')
from PIL import Image

WORK = r'C:\Users\Administrator\WorkBuddy\2026-11-29-23-54-08'
SRC_IPA = os.path.join(WORK, 'leapmore_work', 'artifact31', 'LeapMore-v0.3.18-ios.ipa')
OUT_IPA = os.path.join(WORK, 'leapmore_work', 'artifact31', 'LeapMore-v0.3.19-ios.ipa')
SILVER = os.path.join(WORK, 'apk_new', 'extracted', 'res', 'nu.webp')
ASSETS_PATH = 'Payload/App.app/PlugIns/LeapWidget.appex/Assets.car'

CSI_INFO_LEN = 104
CSI_HEADER = 184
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
    """Return new block data with widget_car image replaced."""
    # CSI at block start; payload at CSI_HEADER+CSI_INFO_LEN
    payload_off = CSI_HEADER + CSI_INFO_LEN
    payload = block_data[payload_off:]
    # MLEC header
    stream_len = struct.unpack_from('<I', payload, 44)[0]
    stream = payload[MLEC_HEADER:MLEC_HEADER + stream_len]
    raw = lzfse.decompress(stream)
    img_need = w * h * 4
    new_img = make_bgra(w, h, silver)
    new_raw = new_img + raw[img_need:]
    new_stream = lzfse.compress(new_raw)
    new_payload_len = MLEC_HEADER + len(new_stream)
    # Build new MLEC payload
    new_payload = bytearray(payload[:MLEC_HEADER])
    struct.pack_into('<I', new_payload, 12, 32 + len(new_stream))  # +12
    struct.pack_into('<I', new_payload, 24, 16 + len(new_stream))  # +24
    struct.pack_into('<I', new_payload, 44, len(new_stream))       # +44
    new_payload += new_stream
    # Update CSI payloadLen at block offset 180
    new_block = bytearray(block_data[:payload_off])
    struct.pack_into('<I', new_block, 180, new_payload_len)
    new_block += new_payload
    return bytes(new_block)

def main():
    silver = Image.open(SILVER).convert('RGBA')
    print('silver', silver.size)

    zin = zipfile.ZipFile(SRC_IPA, 'r')
    car = zin.read(ASSETS_PATH)
    N = len(car)
    print('Assets.car size', N)

    # Parse header
    headerSize = struct.unpack_from('>I', car, 12)[0]
    indexOffset = struct.unpack_from('>I', car, 16)[0]
    indexLength = struct.unpack_from('>I', car, 20)[0]
    varsOffset = struct.unpack_from('>I', car, 24)[0]
    varsLength = struct.unpack_from('>I', car, 28)[0]
    print('headerSize', headerSize, 'indexOffset', hex(indexOffset), 'indexLength', indexLength)
    print('varsOffset', hex(varsOffset), 'varsLength', varsLength)

    # Parse block index
    count = struct.unpack_from('>I', car, indexOffset)[0]
    blocks = []
    for i in range(count):
        o = indexOffset + 4 + 8 * i
        addr, ln = struct.unpack_from('>II', car, o)
        blocks.append([addr, ln])
    print('block count', count)

    # Extract block data
    block_datas = []
    for addr, ln in blocks:
        if ln == 0:
            block_datas.append(b'')
        else:
            block_datas.append(car[addr:addr + ln])

    # Find widget_car blocks and patch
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
    print('patched blocks', patched)
    assert patched == 3, 'expected 3 widget_car blocks'

    # Rebuild file
    out = bytearray()
    # header (pad to 0x200)
    out += car[:headerSize]
    out += b'\0' * (0x200 - headerSize)
    # blocks
    cur = len(out)
    for i, bd in enumerate(block_datas):
        blocks[i][0] = cur
        out += bd
        cur = align8(cur + len(bd))
        out += b'\0' * (cur - len(out))
    # vars
    vars_off = cur
    out += car[varsOffset:varsOffset + varsLength]
    cur = align8(cur + varsLength)
    out += b'\0' * (cur - len(out))
    # block index
    index_off = cur
    out += struct.pack('>I', count)
    for addr, ln in blocks:
        out += struct.pack('>II', addr, ln)
    # pad index to original length
    while len(out) - index_off < indexLength:
        out += b'\0'
    # Update header
    struct.pack_into('>I', out, 16, index_off)
    struct.pack_into('>I', out, 24, vars_off)
    print('new size', len(out), 'index_off', hex(index_off), 'vars_off', hex(vars_off))

    # Write new Assets.car to temp, then rebuild IPA
    new_car = bytes(out)

    # Verify: parse new Assets.car
    vout = zipfile.ZipFile(io.BytesIO(new_car)) if False else None
    # manual verify
    vcount = struct.unpack_from('>I', new_car, index_off)[0]
    print('verify block count', vcount)
    ok = 0
    for i in range(vcount):
        o = index_off + 4 + 8 * i
        a, l = struct.unpack_from('>II', new_car, o)
        if l == 0:
            continue
        bd = new_car[a:a + l]
        if bd[:4] == b'ISTC':
            nm = bd[40:168].split(b'\0')[0].decode('utf-8', 'replace')
            if 'widget_car' in nm:
                w, h = struct.unpack_from('<II', bd, 12)
                plen = struct.unpack_from('<I', bd, 180)[0]
                payload = bd[CSI_HEADER + CSI_INFO_LEN:CSI_HEADER + CSI_INFO_LEN + plen]
                sl = struct.unpack_from('<I', payload, 44)[0]
                raw = lzfse.decompress(payload[MLEC_HEADER:MLEC_HEADER + sl])
                im = Image.frombytes('RGBA', (w, h), raw[:w * h * 4], 'raw', 'BGRA')
                im.save(os.path.join(WORK, 'leapmore_work', f'_verify_{nm}.png'))
                print(f'verify {nm}: {w}x{h} payload {plen} stream {sl} raw {len(raw)} -> saved')
                ok += 1
    assert ok == 3, 'verify failed'
    print('verify OK')

    # Rebuild IPA
    NEW_VER = '0.3.19'
    NEW_BUILD = '34'
    zout = zipfile.ZipFile(OUT_IPA, 'w', zipfile.ZIP_DEFLATED)
    for item in zin.infolist():
        data = zin.read(item.filename)
        if item.filename == ASSETS_PATH:
            data = new_car
        elif item.filename.endswith('Info.plist'):
            txt = data.decode('utf-8', 'replace')
            txt = txt.replace('<key>CFBundleShortVersionString</key>\s*<string>0.3.18</string>',
                              '<key>CFBundleShortVersionString</key>\n        <string>' + NEW_VER + '</string>')
            txt = txt.replace('<key>CFBundleVersion</key>\s*<string>33</string>',
                              '<key>CFBundleVersion</key>\n        <string>' + NEW_BUILD + '</string>')
            # fallback regex
            import re
            txt = re.sub(r'(<key>CFBundleShortVersionString</key>\s*<string>)0\.3\.18(</string>)', r'\g<1>' + NEW_VER + r'\g<2>', txt)
            txt = re.sub(r'(<key>CFBundleVersion</key>\s*<string>)33(</string>)', r'\g<1>' + NEW_BUILD + r'\g<2>', txt)
            data = txt.encode('utf-8')
        zi = zipfile.ZipInfo(item.filename, date_time=item.date_time)
        zi.compress_type = zipfile.ZIP_DEFLATED
        zi.external_attr = item.external_attr
        zi.internal_attr = item.internal_attr
        zi.create_system = item.create_system
        zi.flag_bits = item.flag_bits
        zout.writestr(zi, data)
    zout.close()
    zin.close()
    print('written', OUT_IPA, os.path.getsize(OUT_IPA))

if __name__ == '__main__':
    main()
