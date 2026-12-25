import hashlib
import os
import zipfile
from datetime import datetime

import requests

TOKEN = os.environ.get('GH_TOKEN', '')
REPO = '3186266/LeapMore'
WORK = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(WORK)
VERSION = '0.3.27'
TAG = f'v{VERSION}'
STAMP = datetime.now().strftime('%Y%m%d-%H%M')
SRC = os.path.join(WORK, 'artifact32_native', f'LeapMore-v{VERSION}-ios.ipa')
NAME = f'零跑控车_小组件车图放大_v{VERSION}_native_{STAMP}'
IPA = os.path.join(ROOT, NAME + '.ipa')
DOC = os.path.join(ROOT, NAME + '_使用说明.txt')
ZIP = os.path.join(ROOT, NAME + '_交付包.zip')
ASSET = f'LeapMore-v{VERSION}-widget-car-bigger.ipa'
SESSION = requests.Session()
SESSION.trust_env = False
SESSION.proxies = {}
HEADERS = {'Authorization': 'Bearer ' + TOKEN, 'Accept': 'application/vnd.github+json'}

TEXT = """零跑控车 · LeapMore 直连定制版 v{version} 使用说明
=================================================

一、这版改了什么（v0.3.27 · 放大小组件里的 2D 车图）
-------------------------------------------------------------
现象：v0.3.26 桌面卡片已经显示真实 2D 车图，但车图在卡片里偏小。

原因：
  - 官方资源包的车图四周带透明留白，且很可能是竖放的俯视图；
    卡片右侧车图框是 104x58 的横框，竖图按比例适配后只占中间
    一条，看起来就很小。

修复（主 App 前端侧处理，写完共享容器即生效）：
  1. 拿到官方 2D 车图后先判断方向：竖图（高 > 宽）先旋转 90°
     成横放，再缩到长边 ≤540；
  2. 按 alpha 通道裁掉四周透明留白（保留 2% 余量）；
  3. 处理后的图通过 LeapWidget.setCarImage 写入共享容器的
     widget-car.png，扩展读到的就是「横放、铺满车图框」的图，
     在 104x58 框里等比适配后车明显更大，也不再改车图框尺寸；
  4. App 内预览用同一张图，和桌面卡片一致。
  5. 版本 0.3.27 / build 42：原生沿用 v0.3.26 CI 产物（含
     setCarImage、双写、三路读取、容器扫描兜底），只换新前端
     bundle 并同步两个 Info.plist 版本号、重算 CodeResources 与
     -1/-3 槽位；校验全部通过。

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
        'name': f'v{VERSION} 放大小组件 2D 车图',
        'body': (
            '## 小组件 2D 车图放大（v0.3.27）\n'
            '- 主 App 写共享容器前对官方 2D 车图做预处理：竖图旋转 90° 横放、缩到长边 ≤540、按 alpha 裁掉四周透明留白（保留 2% 余量）；\n'
            '- 处理后车图在 104x58 的卡片车图框里等比铺满，明显比原来大；App 内预览同步；\n'
            '- 原生沿用 v0.3.26 CI 产物，仅替换前端 bundle 并同步 Info.plist 版本 0.3.27/42、重算 CodeResources 与 -1/-3 槽位；校验通过。\n'),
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
