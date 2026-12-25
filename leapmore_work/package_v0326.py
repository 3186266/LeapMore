import hashlib
import os
import zipfile
from datetime import datetime

import requests

TOKEN = os.environ.get('GH_TOKEN', '')
REPO = '3186266/LeapMore'
WORK = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(WORK)
VERSION = '0.3.26'
TAG = f'v{VERSION}'
STAMP = datetime.now().strftime('%Y%m%d-%H%M')
SRC = os.path.join(WORK, 'artifact32_native', f'LeapMore-v{VERSION}-ios.ipa')
NAME = f'零跑控车_小组件真实车图_v{VERSION}_native_{STAMP}'
IPA = os.path.join(ROOT, NAME + '.ipa')
DOC = os.path.join(ROOT, NAME + '_使用说明.txt')
ZIP = os.path.join(ROOT, NAME + '_交付包.zip')
ASSET = f'LeapMore-v{VERSION}-widget-real-car.ipa'
SESSION = requests.Session()
SESSION.trust_env = False
SESSION.proxies = {}
HEADERS = {'Authorization': 'Bearer ' + TOKEN, 'Accept': 'application/vnd.github+json'}

TEXT = """零跑控车 · LeapMore 直连定制版 v{version} 使用说明
=================================================

一、这版改了什么（v0.3.26 · 桌面卡片显示真实 2D 车图）
-------------------------------------------------------------
现象：小组件能正常显示车况了，但车图还是内置的银色通用车，
不是本车真实颜色/外观的 2D 图。

做法：
  1. 主页「2D 车图」用的是零跑官方资源包
     /v3/api/carpicture/key/package 里按本车车漆渲染的 PNG。
     现在主 App 在拿到这张图后，会先缩到长边 ≤540，再通过
     LeapWidget.setCarImage 写进共享容器的 widget-car.png。
  2. 主 App（LeapWidgetPlugin.setCarImage）把 data:image/... base64
     解码后原子写入共享容器；写成功后立刻 reloadTimelines。
  3. 小组件扩展渲染车图时按顺序取：
     共享容器里的 widget-car.png（真实 2D 车图）→ 资源目录里的
     银色默认车图 → 同目录 PNG 文件。没拿到真实车图时仍显示银车，
     不会空白。
  4. App 内「桌面卡片预览」也直接显示同一张真实 2D 车图，
     与桌面卡片保持一致；预览里切换透明度时也会把车图一并送出。
  5. 诊断报告新增 widgetCar 字段（最后一次写车图的结果/字节数/错误），
     以及 widgetNative 里的扩展读取视角，便于排查。
  6. 版本 0.3.26 / build 41；CI 原生重编译，appex 与 Assets.car
     原样沿用 CI 产物；App 仅重建 CodeResources 并更新 -3 槽位，
     校验全部通过。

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
        'name': f'v{VERSION} 桌面卡片显示真实 2D 车图',
        'body': (
            '## 桌面卡片车图改为真实 2D 车图（v0.3.26）\n'
            '- 主 App 从官方资源包 `/carpicture/key/package` 取本车颜色 2D 车图，缩到长边 ≤540 后经 `LeapWidget.setCarImage` 写入共享容器 `widget-car.png`；\n'
            '- 扩展渲染车图优先读共享容器里的真实车图，读不到回退内置银车，不会空白；\n'
            '- App 内「桌面卡片预览」同步显示同一张真实 2D 车图；\n'
            '- 诊断报告新增 `widgetCar`（写车图结果/字节数/错误）；\n'
            '- 版本 0.3.26 / build 41，CI 原生重编译，appex 与 Assets.car 原生编译，校验通过。\n'),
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
