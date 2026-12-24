import hashlib
import os
import zipfile
from datetime import datetime

import requests

TOKEN = os.environ.get('GITHUB_TOKEN', '<GITHUB_TOKEN>')
REPO = '3186266/LeapMore'
WORK = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(WORK)
VERSION = '0.3.20'
TAG = f'v{VERSION}'
STAMP = datetime.now().strftime('%Y%m%d-%H%M')
SRC = os.path.join(WORK, 'artifact31', f'LeapMore-v{VERSION}-ios.ipa')
NAME = f'零跑控车_安装175修复_v{VERSION}_{STAMP}'
IPA = os.path.join(ROOT, NAME + '.ipa')
DOC = os.path.join(ROOT, NAME + '_使用说明.txt')
ZIP = os.path.join(ROOT, NAME + '_交付包.zip')
ASSET = f'LeapMore-v{VERSION}-widget-car-sync-fix.ipa'
SESSION = requests.Session()
SESSION.trust_env = False
SESSION.proxies = {}
HEADERS = {'Authorization': 'Bearer ' + TOKEN, 'Accept': 'application/vnd.github+json'}

TEXT = """零跑控车 · LeapMore 直连定制版 v{version} 使用说明
=================================================

一、这版改了什么（v0.3.20 · 修复旧版安装报 175）
-------------------------------------------------------------
1. 修复安装失败 (175)「应用签名失败。ldid 返回了非零状态码」：
   - 原因：v0.3.19 打包时把包内所有以 Info.plist 结尾的文件都按 UTF-8
     文本解码再写回，4 个二进制 plist（LaunchScreen.storyboardc/Info.plist、
     Main.storyboardc/Info.plist、Capacitor.framework/Info.plist、
     Cordova.framework/Info.plist）被写成带 U+FFFD 的损坏文件，签名工具
     ldid 解析 plist 失败并返回非零状态码。
   - 修复：全部 plist 改用 plistlib 结构化读写，只动主 App 与
     LeapWidget.appex 两个 XML 的 Info.plist 版本号；其余 4 个二进制
     plist 与 v0.3.18 字节级一致；4 个 Mach-O 二进制与 v0.3.18 字节级一致。
   - 保留 v0.3.19 的小组件银色车图修复：Assets.car 内 widget_car 的
     1x/2x/3x 三档已替换为与主页一致的银色俯视车图。
2. 版本号：0.3.20 / build 35（主 App 与小组件扩展同步）。

二、安装
-------------------------------------------------------------
1. 若手机上还装着导致 175 的 v0.3.19，请先卸载；从 v0.3.18 或更早版本可直接覆盖安装（建议先卸载再装，避免扩展残留）。
2. 用 TrollStore / 巨魔安装，安装界面必须勾选「保留 App 扩展」。
3. 桌面上已有的旧卡片请删掉重新添加一次，强制刷新快照。
4. 装好后打开 App 进一次首页；若显示「会话失效」重新登录一次。

三、登录与风控
-------------------------------------------------------------
- 建议用子账号手机号登录。
- 同一号码 60 秒内不要重复点「发送验证码」。
- 提示「操作频繁」或返回 1023 时，静默等 10 分钟再试。

四、文件校验
-------------------------------------------------------------
IPA：{ipa}
大小：{size} 字节
MD5：{md5}
SHA256：{sha}

内部分发页：
https://github.com/{repo}/releases/tag/{tag}

五、说明
-------------------------------------------------------------
- 未签名（ad-hoc）IPA，无 embedded.mobileprovision，仅适用于越狱 + 巨魔环境。
- 手机端直连零跑官方接口、只读云端与小零助手只读接口，无自建后端。
- 本项目为个人自用定制，与零跑官方、小零助手官方均无关。"""


def digest(path):
    md5 = hashlib.md5()
    sha = hashlib.sha256()
    with open(path, 'rb') as stream:
        for chunk in iter(lambda: stream.read(1 << 20), b''):
            md5.update(chunk)
            sha.update(chunk)
    return md5.hexdigest(), sha.hexdigest()


def release():
    url = f'https://api.github.com/repos/{REPO}/releases'
    existing = SESSION.get(url + f'/tags/{TAG}', headers=HEADERS, timeout=60)
    if existing.status_code == 200:
        print('release exists', TAG, existing.json()['html_url'])
        return existing.json()
    body = {
        'tag_name': TAG,
        'target_commitish': 'main',
        'name': f'v{VERSION} 修复安装报175 + 小组件银色车图',
        'body': (
            '## 修复 爱思/TrollStore 安装报 175（ldid 非零状态码）\n'
            '### 根因\n'
            '- v0.3.19 打包脚本把所有 `Info.plist` 按 UTF-8 文本解码再写回，4 个二进制 plist'
            '（`LaunchScreen.storyboardc/Info.plist`、`Main.storyboardc/Info.plist`、'
            '`Capacitor.framework/Info.plist`、`Cordova.framework/Info.plist`）被破坏为带 U+FFFD 的损坏文件，'
            'ldid 解析失败从而签名报错。\n'
            '### 修复\n'
            '- 打包改为 plistlib 结构化读写，仅修改主 App 与 `LeapWidget.appex` 两个 XML plist 的版本号'
            '（0.3.20 / build 35）；其余 4 个二进制 plist 与 4 个 Mach-O 与 v0.3.18 字节一致。\n'
            '- 保留 v0.3.19 的修复：`Assets.car` 中 `widget_car` 1x/2x/3x 三档已替换为银色俯视车图。\n'
            '\n'
            '### 说明\n'
            '- 其余沿用 v0.3.18：车身胎压原图、2D 车图资源包取真车色、小零位置地址、充电位置修复、合并行程、'
            '车辆保养、主动刷新/刷新间隔/长按确认/小组件按钮直接执行。'),
        'draft': False,
        'draft': False,
        'prerelease': False,
    }
    made = SESSION.post(url, headers=HEADERS, json=body, timeout=90)
    made.raise_for_status()
    print('release created', made.json()['html_url'])
    return made.json()


def upload(tag_release):
    for asset in tag_release.get('assets', []):
        if asset['name'] == ASSET:
            SESSION.delete(asset['url'], headers=HEADERS, timeout=60)
    with open(IPA, 'rb') as stream:
        data = stream.read()
    upload_url = tag_release['upload_url'].split('{')[0] + '?name=' + requests.utils.quote(ASSET)
    headers = dict(HEADERS, **{'Content-Type': 'application/octet-stream'})
    for attempt in range(3):
        try:
            response = SESSION.post(upload_url, headers=headers, data=data, timeout=900)
            if response.status_code >= 400:
                print('upload failed', response.status_code, response.text[:400])
                continue
            url = response.json()['browser_download_url']
            print('uploaded', url)
            return url
        except Exception as error:
            print('upload retry', attempt, type(error).__name__)
    return None


def main():
    if not os.path.exists(SRC):
        raise SystemExit('缺少 IPA: ' + SRC)
    with open(SRC, 'rb') as stream:
        payload = stream.read()
    with open(IPA, 'wb') as stream:
        stream.write(payload)
    size = os.path.getsize(IPA)
    md5, sha = digest(IPA)
    with open(DOC, 'w', encoding='utf-8') as stream:
        stream.write(TEXT.format(version=VERSION, ipa=os.path.basename(IPA), size=f'{size:,}',
                                 md5=md5, sha=sha, repo=REPO, tag=TAG))
    with zipfile.ZipFile(ZIP, 'w', zipfile.ZIP_DEFLATED) as zf:
        zf.write(IPA, os.path.basename(IPA))
        zf.write(DOC, os.path.basename(DOC))
    zmd5, _ = digest(ZIP)
    print('ipa', size, md5, sha)
    print('zip', os.path.getsize(ZIP), zmd5)
    url = upload(release())
    print('ASSET_URL', url)


if __name__ == '__main__':
    main()
