import hashlib
import os
import zipfile
from datetime import datetime

import requests

TOKEN = os.environ.get('GH_TOKEN', '')
REPO = '3186266/LeapMore'
WORK = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(WORK)
VERSION = '0.3.25'
TAG = f'v{VERSION}'
STAMP = datetime.now().strftime('%Y%m%d-%H%M')
SRC = os.path.join(WORK, 'artifact32_native', f'LeapMore-v{VERSION}-ios.ipa')
NAME = f'零跑控车_小组件空白修复_v{VERSION}_native_{STAMP}'
IPA = os.path.join(ROOT, NAME + '.ipa')
DOC = os.path.join(ROOT, NAME + '_使用说明.txt')
ZIP = os.path.join(ROOT, NAME + '_交付包.zip')
ASSET = f'LeapMore-v{VERSION}-widget-blank-fix.ipa'
SESSION = requests.Session()
SESSION.trust_env = False
SESSION.proxies = {}
HEADERS = {'Authorization': 'Bearer ' + TOKEN, 'Accept': 'application/vnd.github+json'}

TEXT = """零跑控车 · LeapMore 直连定制版 v{version} 使用说明
=================================================

一、这版改了什么（v0.3.25 · 修复小组件空白，车图改由 Xcode 正常编译）
-------------------------------------------------------------
现象：v0.3.24 装上后桌面小组件变成空白、什么都不显示；
App 内预览车图也变成了「车身与胎压」那一页的银车图。

定位：
  - 为了把小组件车图换成银色，前几版一直在用手写脚本改写
    LeapWidget.appex/Assets.car 里的 widget_car 图像块（自己按
    Deepmap2 规范重编码）。这套自制的 dmp2 数据在 iOS 的 ImageIO
    里解码并不可靠：v0.3.23 卡片上已经看不到车图（读出来是空），
    v0.3.24 换成横置大图后直接让扩展渲染失败 → 整块卡片空白。
  - App 内预览图也换了素材来源，看起来像「车身与胎压」页的车图。

v0.3.25 的修复：
  1. 不再手改 Assets.car。把三档横置银色俯视车图
     （180x103 / 360x207 / 540x310，与主页同源 car-top-silver）
     作为正常源图放进仓库，由 GitHub Actions 里的 Xcode actool
     原生编译进 Asset.car，图像编码完全交给苹果工具链。
  2. 反编译核对：CI 产物里三块 widget_car 解码像素数与原图
     完全一致（13050 / 52230 / 117633），均值 RGB≈(96,98,102)。
  3. App 内预览车图沿用同一张横置银车（icons/brand 与
     public/assets/leapmore-widget-car.png 一致），不再像胎压页。
  4. 保留 v0.3.24 的同步修复：主 App 双写 suite + 共享容器文件、
     扩展三路读取、AppGroup 目录元数据扫描兜底、诊断 widgetNative。
  5. 版本 0.3.25 / build 40，CI 原生重编译；appex 与 Assets.car
     完全沿用 CI 产物（未做任何二进制改写），App 仅重建
     CodeResources 并更新对应 -3 槽位，校验全部通过。

二、安装
-------------------------------------------------------------
1. 先卸载旧版（避免旧外观与新扩展混杂），再用 TrollStore / 巨魔安装本版。
2. 安装界面必须勾选「保留 App 扩展」。
3. 装好后打开 App 进一次首页；若显示「会话失效」请重新登录。
4. 回到桌面长按小组件 → 编辑 → 删掉旧卡片重新添加一次即可。
5. 装好后先打开 App 首页停留 2 秒（主 App 会在前台把快照双写一遍）。
6. 若仍显示「待同步」：到「我的 → 更多设置」看是否有
   「桌面卡片同步失败：<原因>」；再导出一次诊断报告，把
   widgetSync / widgetNative 两段发回来即可定位。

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
        'name': f'v{VERSION} 修复小组件空白（车图交给 Xcode 原生编译）',
        'body': (
            '## 桌面小组件空白修复（v0.3.25）\n'
            '- 根因：此前用自制脚本手改 `Assets.car` 的 `widget_car` dmp2 块，iOS ImageIO 解码不可靠，导致扩展整卡渲染失败变空白；\n'
            '- 改为把三档横置银车源图（180x103 / 360x207 / 540x310）放进 `public/assets/widget-car/car@Nx.png`，由 CI 里 Xcode actool 原生编译进 Assets.car；\n'
            '- CI 产物里的 widget_car 解码像素数与原图一致（13050 / 52230 / 117633），均值 RGB≈(96,98,102)；\n'
            '- appex 完全沿用 CI 原样，不再做任何二进制改写；App 仅重建 CodeResources 与 -3 槽位；\n'
            '- 保留双写 + 三路读取 + 容器扫描兜底 + `widgetNative` 诊断；版本 0.3.25 / build 40。\n'),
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
