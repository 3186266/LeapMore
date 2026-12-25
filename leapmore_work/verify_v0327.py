#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""v0.3.27 全面校验：版本、CodeResources、CodeDirectory 特殊槽位、页哈希、entitlements、Assets.car、前端标记。"""
import hashlib, os, plistlib, struct, sys, zipfile

WORK = os.path.dirname(os.path.abspath(__file__))
IPA = os.path.join(WORK, 'artifact32_native', 'LeapMore-v0.3.27-ios.ipa')
CI = os.path.join(WORK, 'ci_v0326', 'LeapMore-v0.3.26-ios.ipa')
APP_BIN = 'Payload/App.app/App'
APPEX_BIN = 'Payload/App.app/PlugIns/LeapWidget.appex/LeapWidget'
APP_CR = 'Payload/App.app/_CodeSignature/CodeResources'
APPEX_CR = 'Payload/App.app/PlugIns/LeapWidget.appex/_CodeSignature/CodeResources'
APP_PREFIX = 'Payload/App.app/'
APPEX_PREFIX = 'Payload/App.app/PlugIns/LeapWidget.appex/'
FAIL = []


def check(name, cond, detail=''):
    print(('PASS ' if cond else 'FAIL ') + name + ((' ' + str(detail)) if detail else ''))
    if not cond:
        FAIL.append(name)


def cs_info(binary):
    ncmds = struct.unpack_from('<I', binary, 16)[0]
    off = 32
    for _ in range(ncmds):
        cmd, size = struct.unpack_from('<II', binary, off)
        if cmd == 0x1d:
            dataoff, datasize = struct.unpack_from('<II', binary, off + 8)
            sb = dataoff
            magic, length, count = struct.unpack_from('>III', binary, sb)
            assert magic == 0xfade0cc0
            slots = {}
            for i in range(count):
                typ, so = struct.unpack_from('>II', binary, sb + 12 + 8 * i)
                slots[typ] = so
            cd = sb + slots[0]
            m, clen, cver, cflags, ho, io, nsp, ncode, clim, hs, ht, plat, ps = struct.unpack_from('>IIIIIIIIIBBBB', binary, cd)
            return dict(sb=sb, slots=slots, cd=cd, ho=ho, nsp=nsp, ncode=ncode, clim=clim, hs=hs, ht=ht, ps=ps, dataoff=dataoff, datasize=datasize)
        off += size
    raise RuntimeError('no cs')


def verify_cd(binary, info, info_plist, cr_bytes, label):
    cd = info['cd']; ho = info['ho']; hs = info['hs']
    s1 = binary[cd + ho - 32: cd + ho]
    s3 = binary[cd + ho - 96: cd + ho - 64]
    check(label + ' slot -1 = sha256(Info.plist)', s1 == hashlib.sha256(info_plist).digest())
    check(label + ' slot -3 = sha256(CodeResources)', s3 == hashlib.sha256(cr_bytes).digest())
    check(label + ' codeLimit == dataoff', info['clim'] == info['dataoff'], (info['clim'], info['dataoff']))
    ps = info['ps']
    if ps == 0:
        pages = [binary[:info['clim']]]
    else:
        size = 1 << ps
        pages = [binary[i:min(i + size, info['clim'])] for i in range(0, info['clim'], size)]
    ok = 0
    for i, pg in enumerate(pages):
        got = binary[cd + ho + i * hs: cd + ho + (i + 1) * hs]
        if got == hashlib.sha256(pg).digest():
            ok += 1
    check(label + ' page hashes', ok == info['ncode'] and len(pages) == info['ncode'], f'{ok}/{len(pages)} ncode={info["ncode"]}')
    # entitlements slots present
    return dict(s1=s1, s3=s3, s5=binary[cd + ho - 5 * 32: cd + ho - 4 * 32], s7=binary[cd + ho - 7 * 32: cd + ho - 6 * 32])


def verify_cr(zf, names, cr_path, prefix, bundle_files):
    cr = plistlib.loads(zf.read(cr_path))
    files, files2 = cr['files'], cr['files2']
    files_rel = {k[len(prefix):]: v for k, v in [(n, None) for n in names] if False}  # noqa
    actual = [n[len(prefix):] for n in names if n.startswith(prefix) and n != cr_path]
    # 去掉嵌套 bundle 的目录层级：app 的清单里包含 appex 的文件（路径前缀 PlugIns/...），appex 的清单只看本层
    if prefix == APPEX_PREFIX:
        actual = [r for r in actual if '/' not in r or r.startswith('Metadata.appintents/')]
        actual = [r for r in actual if not r.startswith('Frameworks/')]
    exclude = {os.path.basename(bundle_files['bin'])}
    actual = set(r for r in actual if r not in exclude)
    missing, mismatch = [], []
    for rel in sorted(actual):
        data = zf.read(prefix + rel)
        v = files.get(rel)
        if v is None:
            missing.append(rel)
        elif v != hashlib.sha1(data).digest():
            mismatch.append(rel)
        if rel not in ('Info.plist', 'PkgInfo'):
            v2 = files2.get(rel)
            if not v2 or v2.get('hash2') != hashlib.sha256(data).digest():
                mismatch.append('files2:' + rel)
    # 清单里有但文件不存在的键
    extra = [k for k in files if k not in actual]
    return missing, mismatch, extra, len(files), len(files2)


def main():
    zf = zipfile.ZipFile(IPA)
    names = [n for n in zf.namelist() if not n.endswith('/')]
    ci = zipfile.ZipFile(CI)
    check('zip test', zf.testzip() is None)

    app_info = zf.read('Payload/App.app/Info.plist')
    appex_info = zf.read('Payload/App.app/PlugIns/LeapWidget.appex/Info.plist')
    ai, axi = plistlib.loads(app_info), plistlib.loads(appex_info)
    check('app version', (ai['CFBundleShortVersionString'], ai['CFBundleVersion']) == ('0.3.27', '42'), (ai['CFBundleShortVersionString'], ai['CFBundleVersion']))
    check('appex version', (axi['CFBundleShortVersionString'], axi['CFBundleVersion']) == ('0.3.27', '42'), (axi['CFBundleShortVersionString'], axi['CFBundleVersion']))
    def strip_ver(p):
        d = plistlib.loads(p); d.pop('CFBundleShortVersionString', None); d.pop('CFBundleVersion', None); return d
    check('Info.plist 仅版本号变化（其余键与 CI 一致）', strip_ver(app_info) == strip_ver(ci.read('Payload/App.app/Info.plist')) and strip_ver(appex_info) == strip_ver(ci.read('Payload/App.app/PlugIns/LeapWidget.appex/Info.plist')))

    app_bin, appex_bin = zf.read(APP_BIN), zf.read(APPEX_BIN)
    app_cr, appex_cr = zf.read(APP_CR), zf.read(APPEX_CR)
    ci_app_bin, ci_appex_bin = ci.read(APP_BIN), ci.read(APPEX_BIN)
    info_a, info_x = cs_info(app_bin), cs_info(appex_bin)
    # Info.plist 是二进制 plist，二进制本身未变 → 直接比 CI 字节
    ra = verify_cd(app_bin, info_a, app_info, app_cr, 'app')
    rx = verify_cd(appex_bin, info_x, appex_info, appex_cr, 'appex')
    ci_a, ci_x = cs_info(ci_app_bin), cs_info(ci_appex_bin)
    same_special = [k for k in (2, 5, 7)]
    for k in same_special:
        pa, pb = info_a['cd'] + info_a['ho'] - k * 32, ci_a['cd'] + ci_a['ho'] - k * 32
        check(f'app special -{k} 与 CI 相同', app_bin[pa:pa + 32] == ci_app_bin[pb:pb + 32])
        px, py = info_x['cd'] + info_x['ho'] - k * 32, ci_x['cd'] + ci_x['ho'] - k * 32
        check(f'appex special -{k} 与 CI 相同', appex_bin[px:px + 32] == ci_appex_bin[py:py + 32])
    diff_a = [i for i, (x, y) in enumerate(zip(app_bin, ci_app_bin)) if x != y]
    diff_x = [i for i, (x, y) in enumerate(zip(appex_bin, ci_appex_bin)) if x != y]
    check('app 二进制仅 CD special 槽位(-1/-3)字节变化', len(diff_a) <= 64 and all(info_a['cd'] + info_a['ho'] - 96 <= i < info_a['cd'] + info_a['ho'] for i in diff_a), len(diff_a))
    check('appex 二进制仅 CD special 槽位(-1/-3)字节变化', len(diff_x) <= 64 and all(info_x['cd'] + info_x['ho'] - 96 <= i < info_x['cd'] + info_x['ho'] for i in diff_x), len(diff_x))

    # CodeResources 完整性
    for label, cr_path, prefix, binp in [('app', APP_CR, APP_PREFIX, APP_BIN), ('appex', APPEX_CR, APPEX_PREFIX, APPEX_BIN)]:
        missing, mismatch, extra, n1, n2 = verify_cr(zf, names, cr_path, prefix, {'bin': binp})
        check(label + ' CR 全部条目哈希匹配', not mismatch, mismatch[:5])
        check(label + ' CR 无遗漏文件', not missing, missing[:5])
        check(label + ' CR 无过期条目', not extra, extra[:5])
        print('   ', label, 'files', n1, 'files2', n2)

    # entitlements
    for label, binp, info in [('app', app_bin, info_a), ('appex', appex_bin, info_x)]:
        sb = info['sb']
        so = info['slots'].get(5)
        blob = app_bin[sb + so: sb + so + struct.unpack_from('>I', app_bin, sb + so + 4)[0]] if label == 'app' else appex_bin[sb + so: sb + so + struct.unpack_from('>I', appex_bin, sb + so + 4)[0]]
        check(label + ' entitlements XML 含 app group', b'group.com.leapmore.app' in blob and b'application-groups' in blob)
        check(label + ' entitlements XML 含 keychain group', b'keychain-access-groups' in blob)
    check('app 无 embedded.mobileprovision', 'Payload/App.app/embedded.mobileprovision' not in names)

    # 前端 public
    dist = os.path.join(WORK, 'app032', 'app', 'dist')
    dist_files = {}
    for base, _, files in os.walk(dist):
        for f in files:
            full = os.path.join(base, f)
            dist_files[os.path.relpath(full, dist).replace('\\', '/')] = open(full, 'rb').read()
    bad = [r for r, d in dist_files.items() if zf.read(APP_PREFIX + 'public/' + r) != d]
    check('public/ 与 dist 完全一致', not bad, bad[:5])
    idx = zf.read(APP_PREFIX + 'public/index.html').decode('utf-8', 'replace')
    import re
    refs = set(re.findall(r'assets/index-[A-Za-z0-9_-]+\.(?:js|css)', idx))
    check('index.html 引用的 bundle 都在包内', all((APP_PREFIX + 'public/' + r) in names for r in refs), sorted(refs))
    bundle = [n for n in names if n.startswith(APP_PREFIX + 'public/assets/index-') and n.endswith('.js')][0]
    js = zf.read(bundle)
    for mark in [b'widgetNative', b'widgetSyncIssue', b'widgetSync', b'desktop', b'diagnose', b'setCarImage', b'widgetCar']:
        check('前端 bundle 含 ' + mark.decode(), mark in js)

    check('app 二进制含 setCarImage 与车图写入文案', b'setCarImage' in app_bin and '车图数据无效'.encode('utf-8') in app_bin)
    prev = os.path.join(WORK, 'ci_v0325', 'LeapMore-v0.3.25-ios.ipa')
    if os.path.exists(prev):
        prev_bin = zipfile.ZipFile(prev).read(APPEX_BIN)
        check('appex 二进制已更新（-1/-3 槽位）', appex_bin != prev_bin, (len(prev_bin), len(appex_bin)))
    # Assets.car 银车
    car = zf.read('Payload/App.app/PlugIns/LeapWidget.appex/Assets.car')
    idx_off = struct.unpack_from('>I', car, 16)[0]
    cnt = struct.unpack_from('>I', car, idx_off)[0]
    sys.path.insert(0, r'C:/Users/Administrator/WorkBuddy/2026-11-29-23-54-08/ui_zip/pylibs')
    import lzfse, dmp2_dec
    cars = 0
    for i in range(cnt):
        a, l = struct.unpack_from('>II', car, idx_off + 4 + 8 * i)
        if l == 0:
            continue
        bd = car[a:a + l]
        if bd[:4] != b'ISTC':
            continue
        nm = bd[40:168].split(b'\0')[0].decode()
        if 'widget_car' not in nm:
            continue
        w, h = struct.unpack_from('<II', bd, 12)
        pl = bd[184 + 104:]
        sl = struct.unpack_from('<I', pl, 44)[0]
        raw = lzfse.decompress(pl[48:48 + sl])
        dec, _ = dmp2_dec.decode_default(w, h, raw, version=pl[37], pixel_format=pl[39])
        px = [k for k in range(w * h) if dec[k * 4 + 3] > 120]
        mean = [round(sum(dec[k * 4 + c] for k in px) / len(px)) for c in range(3)]
        check(f'{nm} {w}x{h} 银色且横置', 90 < mean[0] < 120 and abs(mean[0] - mean[2]) < 15 and len(px) > w * h * 0.4, (mean, len(px), w * h))
        cars += 1
    check('widget_car 3 块', cars == 3, cars)

    # 与 CI 的差异清单
    ci_names = [n for n in ci.namelist() if not n.endswith('/')]
    changed = [n for n in names if n in ci_names and zf.read(n) != ci.read(n)]
    only_new = [n for n in names if n not in ci_names]
    only_ci = [n for n in ci_names if n not in names]
    print('changed vs CI:', len(changed), [c[len(APP_PREFIX):] for c in changed][:40])
    print('only new:', len(only_new), 'only CI:', len(only_ci))
    print('RESULT:', 'PASS' if not FAIL else 'FAIL ' + str(FAIL))


if __name__ == '__main__':
    main()
