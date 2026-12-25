#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""v0.3.28 组装：基线 v0.3.27（含 v0.3.26 原生 CI 产物 + 银车资源 + 车图预处理前端），
替换新前端 dist（自建轨迹服务、移除小零助手、车图裁边等），同步 Info.plist 版本 0.3.28/43，
给 App Info.plist 增加 NSAppTransportSecurity.NSAllowsArbitraryLoads（允许直连 http:// IP:端口 轨迹服务），
并重算 CodeResources 与 CodeDirectory 的 -1/-3 槽位。"""
import hashlib, os, plistlib, struct, sys, zipfile

WORK = os.path.dirname(os.path.abspath(__file__))
APP = os.path.join(WORK, 'app032', 'app')
BASE_IPA = os.path.join(WORK, 'artifact32_native', 'LeapMore-v0.3.27-ios.ipa')
DIST = os.path.join(APP, 'dist')
OUT_DIR = os.path.join(WORK, 'artifact32_native')
OUT_IPA = os.path.join(OUT_DIR, 'LeapMore-v0.3.28-ios.ipa')
VERSION = '0.3.28'
BUILD = '43'

APP_CR = 'Payload/App.app/_CodeSignature/CodeResources'
APPEX_CR = 'Payload/App.app/PlugIns/LeapWidget.appex/_CodeSignature/CodeResources'
APP_BIN = 'Payload/App.app/App'
APPEX_BIN = 'Payload/App.app/PlugIns/LeapWidget.appex/LeapWidget'
APP_INFO = 'Payload/App.app/Info.plist'
APPEX_INFO = 'Payload/App.app/PlugIns/LeapWidget.appex/Info.plist'
PREFIX = 'Payload/App.app/'
PUB = PREFIX + 'public/'
KEEP_PUBLIC = {PREFIX + 'public/cordova.js', PREFIX + 'public/cordova_plugins.js', PREFIX + 'public/native/quick.js'}


def sha1(b):
    return hashlib.sha1(b).digest()


def sha256(b):
    return hashlib.sha256(b).digest()


def find_cs(binary):
    magic = struct.unpack_from('<I', binary, 0)[0]
    assert magic == 0xfeedfacf, hex(magic)
    ncmds = struct.unpack_from('<I', binary, 16)[0]
    off = 32
    for _ in range(ncmds):
        cmd, cmdsize = struct.unpack_from('<II', binary, off)
        if cmd == 0x1d:
            dataoff, datasize = struct.unpack_from('<II', binary, off + 8)
            return dataoff, datasize
        off += cmdsize
    raise SystemExit('no LC_CODE_SIGNATURE')


def patch_special(binary, slot_hashes):
    """slot_hashes: {k: bytes32}，改写 CodeDirectory 的 -k 槽位；其余字节不变。"""
    b = bytearray(binary)
    dataoff, datasize = find_cs(b)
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
    return bytes(b), dict(nSpecial=nSpecial, nCode=nCode, codeLimit=codeLimit, hashOffset=hashOffset, dataoff=dataoff)


def bump_plist(data, version, build, allow_http=False):
    info = plistlib.loads(data)
    info['CFBundleShortVersionString'] = version
    info['CFBundleVersion'] = build
    if allow_http:
        ats = dict(info.get('NSAppTransportSecurity') or {})
        ats['NSAllowsArbitraryLoads'] = True
        ats['NSAllowsLocalNetworking'] = True
        info['NSAppTransportSecurity'] = ats
    return plistlib.dumps(info, fmt=plistlib.FMT_BINARY, sort_keys=False)


def main():
    if not os.path.exists(BASE_IPA):
        raise SystemExit('缺少基线 IPA: ' + BASE_IPA)
    with zipfile.ZipFile(BASE_IPA) as zf:
        order = [n for n in zf.namelist() if not n.endswith('/')]
        entries = {n: zf.read(n) for n in order}
    old_info, old_appex_info = entries[APP_INFO], entries[APPEX_INFO]
    new_info = bump_plist(old_info, VERSION, BUILD, allow_http=True)
    new_appex_info = bump_plist(old_appex_info, VERSION, BUILD)
    entries[APP_INFO], entries[APPEX_INFO] = new_info, new_appex_info

    # 1) 新前端 dist → public/
    dist_files = {}
    for base, _, files in os.walk(DIST):
        for f in files:
            full = os.path.join(base, f)
            dist_files[os.path.relpath(full, DIST).replace('\\', '/')] = open(full, 'rb').read()
    assert 'index.html' in dist_files
    for n in [n for n in entries if n.startswith(PUB) and n not in KEEP_PUBLIC]:
        del entries[n]; order.remove(n)
    for rel, data in sorted(dist_files.items()):
        key = PUB + rel
        if key not in entries:
            order.append(key)
        entries[key] = data
    public_keys = [k for k in order if k.startswith(PUB)]

    # 2) appex CR：Info.plist 只在 files 里；重算 -1/-3
    appex_cr = plistlib.loads(entries[APPEX_CR])
    appex_cr['files']['Info.plist'] = sha1(new_appex_info)
    new_appex_cr = plistlib.dumps(appex_cr, fmt=plistlib.FMT_XML, sort_keys=True)
    entries[APPEX_CR] = new_appex_cr
    appex_bin, appex_cd = patch_special(entries[APPEX_BIN], {1: sha256(new_appex_info), 3: sha256(new_appex_cr)})
    entries[APPEX_BIN] = appex_bin

    # 3) app CR：public 整组 + 两份 Info.plist + appex 的 CR 与可执行体
    app_cr = plistlib.loads(entries[APP_CR])
    files, files2 = app_cr['files'], app_cr['files2']
    for k in [k for k in files if k.startswith('public/')]:
        files.pop(k, None)
    for k in [k for k in files2 if k.startswith('public/')]:
        files2.pop(k, None)
    for key in public_keys:
        rel = key[len(PREFIX):]
        data = entries[key]
        files[rel] = sha1(data)
        files2[rel] = {'hash2': sha256(data)}
    files['Info.plist'] = sha1(new_info)
    files['PlugIns/LeapWidget.appex/Info.plist'] = sha1(new_appex_info)
    if 'PlugIns/LeapWidget.appex/Info.plist' in files2:
        files2['PlugIns/LeapWidget.appex/Info.plist'] = {'hash2': sha256(new_appex_info)}
    files['PlugIns/LeapWidget.appex/_CodeSignature/CodeResources'] = sha1(new_appex_cr)
    files2['PlugIns/LeapWidget.appex/_CodeSignature/CodeResources'] = {'hash2': sha256(new_appex_cr)}
    files['PlugIns/LeapWidget.appex/LeapWidget'] = sha1(appex_bin)
    files2['PlugIns/LeapWidget.appex/LeapWidget'] = {'hash2': sha256(appex_bin)}
    new_app_cr = plistlib.dumps(app_cr, fmt=plistlib.FMT_XML, sort_keys=True)
    entries[APP_CR] = new_app_cr
    app_bin, app_cd = patch_special(entries[APP_BIN], {1: sha256(new_info), 3: sha256(new_app_cr)})
    entries[APP_BIN] = app_bin
    print('appex CD', appex_cd)
    print('app CD', app_cd)

    os.makedirs(OUT_DIR, exist_ok=True)
    if os.path.exists(OUT_IPA):
        os.remove(OUT_IPA)
    with zipfile.ZipFile(OUT_IPA, 'w', zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
        for n in order:
            zi = zipfile.ZipInfo(n, date_time=(2026, 12, 25, 21, 10, 0))
            zi.compress_type = zipfile.ZIP_DEFLATED
            zi.external_attr = 0o644 << 16
            zf.writestr(zi, entries[n])
    print('wrote', OUT_IPA, os.path.getsize(OUT_IPA), 'entries', len(order))


if __name__ == '__main__':
    main()
