import hashlib
import os
import zipfile
from datetime import datetime

import requests

TOKEN = '<GITHUB_TOKEN>'
REPO = '3186266/LeapMore'
WORK = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(WORK)
VERSION = '0.3.19'
TAG = f'v{VERSION}'
STAMP = datetime.now().strftime('%Y%m%d-%H%M')
SRC = os.path.join(WORK, 'artifact31', f'LeapMore-v{VERSION}-ios.ipa')
NAME = f'零跑控车_小组件车图同步_v{VERSION}_{STAMP}'
IPA = os.path.join(ROOT, NAME + '.ipa')
DOC = os.path.join(ROOT, NAME + '_使用说明.txt')
ZIP = os.path.join(ROOT, NAME + '_交付包.zip')
ASSET = f'LeapMore-v{VERSION}-widget-car-sync.ipa'
SESSION = requests.Session()
SESSION.trust_env = False
SESSION.proxies = {}
HEADERS = {'Authorization': 'Bearer ' + TOKEN, 'Accept': 'application/vnd.github+json'}

TEXT = """零跑控车 · LeapMore 直连定制版 v{version} 使用说明
=================================================

一、这版改了什么（v0.3.19 · 小组件车图同步为银色车）
-------------------------------------------------------------
1. 小组件车图同步修复：
   - 问题：桌面小组件（LeapWidget）的车图一直显示黑色车子，没有跟随主页
     「车身与胎压」改成的银色俯视车图。
   - 原因：小组件车图是 iOS 原生扩展 LeapWidget.appex 内编译进 Assets.car
     的 widget_car 资源（MLEC/LZFSE 压缩的裸 BGRA 像素），与主页前端使用的
     银色车图是两套独立资源，此前只改了主页，没改原生资源。
   - 修复：直接解析并重建 Assets.car，把 widget_car 的 1x/2x/3x 三个档位
     全部替换为与主页一致的银色俯视车图（车头大灯、全景玻璃、后视镜、
     银色车身、红色尾灯），重新压缩并修正块索引与头部偏移，版本号升至
     0.3.19 / build 34。
2. 其余功能沿用 v0.3.18：车身胎压原图、2D 车图资源包取真车色、
   小零位置地址、充电位置修复、合并行程、车辆保养、主动刷新/刷新间隔/
   长按确认/小组件按钮直接执行等。

二、安装
-------------------------------------------------------------
1. 先卸载旧版本，避免 App 扩展残留导致小组件使用旧快照。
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
        'name': f'v{VERSION} 小组件车图同步为银色车',
        'body': (
            '## 小组件车图同步为银色车，不再显示黑色车子\n'
            '### 修复\n'
            '- 桌面小组件（LeapWidget.appex）的车图此前一直是黑色车子，未跟随主页改成的银色俯视车图。\n'
            '- 根因：小组件车图是原生扩展内编译进 `Assets.car` 的 `widget_car` 资源（MLEC/LZFSE 压缩的裸 BGRA 像素），'
            '与主页前端使用的银色车图是两套独立资源。\n'
            '- 修复：解析并重建 `Assets.car`，把 `widget_car` 的 1x/2x/3x 三个档位全部替换为与主页一致的银色俯视车图，'
            '重新压缩并修正块索引与头部偏移。版本号升至 0.3.19 / build 34。\n'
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
