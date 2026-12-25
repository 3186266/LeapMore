#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""v0.3.24 组装：CI 原生重编译产物 + 新前端 dist + 横置银车 Assets.car。
只做三件事：替换 public/、替换 appex Assets.car、按新内容重算两份 CodeResources 与 CodeDirectory 的 -3 槽位。
Info.plist / 二进制版本号由 CI 直接产出（package.json 已是 0.3.24/39），不再手改，-1 槽位无需动。
"""
import hashlib, os, plistlib, shutil, struct, sys, zipfile

WORK = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(WORK)
APP = os.path.join(WORK, 'app032', 'app')
BASE_IPA = os.path.join(WORK, 'ci_v0324', 'LeapMore-v0.3.24-ios.ipa')
DIST = os.path.join(APP, 'dist')
NEW_CAR = os.path.join(WORK, '_v0324_assets.car')
OUT_DIR = os.path.join(WORK, 'artifact32_native')
OUT_IPA = os.path.join(OUT_DIR, 'LeapMore-v0.3.24-ios.ipa')
VERSION = '0.3.24'
BUILD = '39'

APP_CR = 'Payload/App.app/_CodeSignature/CodeResources'
APPEX_CR = 'Payload/App.app/PlugIns/LeapWidget.appex/_CodeSignature/CodeResources'
APP_BIN = 'Payload/App.app/App'
APPEX_BIN = 'Payload/App.app/PlugIns/LeapWidget.appex/LeapWidget'
APP_INFO = 'Payload/App.app/Info.plist'
APPEX_INFO = 'Payload/App.app/PlugIns/LeapWidget.appex/Info.plist'
APPEX_CAR = 'Payload/App.app/PlugIns/LeapWidget.appex/Assets.car'
PREFIX = 'Payload/App.app/'
PUB = PREFIX + 'public/'
KEEP_PUBLIC = {PREFIX + 'public/cordova.js', PREFIX + 'public/cordova_plugins.js', PREFIX + 'public/native/quick.js'}


def sha1(b):
    return hashlib.sha1(b).digest()


def sha256(b):
    return hashlib.sha256(b).digest()


def find_cs(binary):
    """返回 (dataoff, datasize)。"""
    magic = struct.unpack_from('<I', binary, 0)[0]
    assert magic == 0xfeedfacf, hex(magic)
    ncmds = struct.unpack_from('<I', binary, 16)[0]
    off = 32
    for _ in range(ncmds):
        cmd, cmdsize = struct.unpack_from('<II', binary, off)
        if cmd == 0x1d:
            dataoff, datasize = struct.unpack_from('<II', binary, off + 8)
            return dataoff + 0, datasize, off + 8
        off += cmdsize
    raise SystemExit('no LC_CODE_SIGNATURE')


def patch_special(binary, slot_hashes):
    """slot_hashes: {k: bytes32}，改写 CD 的 -k 槽位；其余字节不变。返回新 bytes。"""
    b = bytearray(binary)
    dataoff, datasize, lc_off = find_cs(b)
    sb = dataoff
    magic, length, count = struct.unpack_from('>III', b, sb)
    assert magic == 0xfade0cc0, hex(magic)
    cd_off = None
    for i in range(count):
        typ, so = struct.unpack_from('>II', b, sb + 12 + 8 * i)
        if typ == 0:
            cd_off = sb + so
    assert cd_off is not None
    cmagic, clen, cver, cflags, hashOffset, identOffset, nSpecial, nCode, codeLimit, hashSize, hashType, pageSize = struct.unpack_from('>IIIIIIIIIBBB', b, cd_off)
    assert cmagic == 0xfade0c02 and hashSize == 32 and hashType == 2, (hex(cmagic), hashSize, hashType)
    for k, digest in slot_hashes.items():
        pos = cd_off + hashOffset - k * 32
        b[pos:pos + 32] = digest
    return bytes(b), dict(nSpecial=nSpecial, nCode=nCode, codeLimit=codeLimit, hashOffset=hashOffset, hashSize=hashSize, pageSize=pageSize, dataoff=dataoff, datasize=datasize)


def update_cr(cr_bytes, changes, drop_prefix=None, drop_keys=()):
    """在既有 CodeResources 上按 changes({rel: bytes}) 更新哈希，保留 rules/rules2。"""
    cr = plistlib.loads(cr_bytes)
    files, files2 = cr['files'], cr['files2']
    for k in drop_keys:
        files.pop(k, None); files2.pop(k, None)
    if drop_prefix:
        for k in [k for k in files if k.startswith(drop_prefix)]:
            files.pop(k, None)
        for k in [k for k in files2 if k.startswith(drop_prefix)]:
            files2.pop(k, None)
    for rel, data in changes.items():
        files[rel] = sha1(data)
        files2[rel] = {'hash2': sha256(data)}
    return plistlib.dumps(cr, fmt=plistlib.FMT_XML, sort_keys=True)


def main():
    if not os.path.exists(BASE_IPA):
        raise SystemExit('缺少 CI 产物: ' + BASE_IPA)
    with zipfile.ZipFile(BASE_IPA) as zf:
        names = [n for n in zf.namelist() if not n.endswith('/')]
        entries = {n: zf.read(n) for n in names}
        order = list(names)

    # 1) 新前端 dist → public/（cordova.js / cordova_plugins.js / native/quick.js 沿用 CI 原文件）
    dist_files = {}
    for base, _, files in os.walk(DIST):
        for f in files:
            full = os.path.join(base, f)
            rel = os.path.relpath(full, DIST).replace('\\', '/')
            dist_files[rel] = open(full, 'rb').read()
    assert 'index.html' in dist_files
    for n in [n for n in entries if n.startswith(PUB) and n not in KEEP_PUBLIC]:
        del entries[n]
        order.remove(n)
    for rel, data in sorted(dist_files.items()):
        key = PUB + rel
        if key not in entries:
            order.append(key)
        entries[key] = data
    public_changes = {key[len(PREFIX):]: entries[key] for key in order if key.startswith(PUB)}

    # 2) 新 Assets.car
    entries[APPEX_CAR] = open(NEW_CAR, 'rb').read()

    # 3) appex 的 CodeResources：只有 Assets.car 变了；随后重签 appex 二进制（-3 槽位）
    appex_changes = {'Assets.car': entries[APPEX_CAR]}
    new_appex_cr = update_cr(entries[APPEX_CR], appex_changes)
    entries[APPEX_CR] = new_appex_cr
    print('appex CR updated, Assets.car sha256', sha256(entries[APPEX_CAR]).hex()[:16])
    appex_bin, appex_cd = patch_special(entries[APPEX_BIN], {3: sha256(new_appex_cr)})
    entries[APPEX_BIN] = appex_bin

    # 4) app 的 CodeResources：public/ 整组重建 + appex 三个文件（Assets.car / CodeResources / 重签后的可执行体）更新
    app_changes = dict(public_changes)
    app_changes['PlugIns/LeapWidget.appex/Assets.car'] = entries[APPEX_CAR]
    app_changes['PlugIns/LeapWidget.appex/_CodeSignature/CodeResources'] = new_appex_cr
    app_changes['PlugIns/LeapWidget.appex/LeapWidget'] = appex_bin
    new_app_cr = update_cr(entries[APP_CR], app_changes, drop_prefix='public/')
    entries[APP_CR] = new_app_cr
    print('app CR updated, public files', len(public_changes))

    # 5) 重签 app 二进制：只改 CD 的 -3（CodeResources）槽位；-1 与 CI 一致（Info.plist 未改）
    app_bin, app_cd = patch_special(entries[APP_BIN], {3: sha256(new_app_cr)})
    entries[APP_BIN] = app_bin
    print('appex CD', appex_cd)
    print('app CD', app_cd)

    # 6) 写 IPA
    os.makedirs(OUT_DIR, exist_ok=True)
    if os.path.exists(OUT_IPA):
        os.remove(OUT_IPA)
    with zipfile.ZipFile(OUT_IPA, 'w', zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
        for n in order:
            zi = zipfile.ZipInfo(n, date_time=(2026, 12, 25, 11, 30, 0))
            zi.compress_type = zipfile.ZIP_DEFLATED
            zi.external_attr = 0o644 << 16
            zf.writestr(zi, entries[n])
    print('wrote', OUT_IPA, os.path.getsize(OUT_IPA), 'entries', len(order))


if __name__ == '__main__':
    main()
