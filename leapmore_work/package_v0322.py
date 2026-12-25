import hashlib
import os
import zipfile
from datetime import datetime

import requests

TOKEN = os.environ.get('GITHUB_TOKEN', '<GITHUB_TOKEN>')
REPO = '3186266/LeapMore'
WORK = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(WORK)
VERSION = '0.3.21'
TAG = f'v{VERSION}'
STAMP = datetime.now().strftime('%Y%m%d-%H%M')
SRC = os.path.join(WORK, 'artifact31', f'LeapMore-v{VERSION}-ios.ipa')
NAME = f'零跑控车_小组件车图dmp2修复_v{VERSION}_{STAMP}'
IPA = os.path.join(ROOT, NAME + '.ipa')
DOC = os.path.join(ROOT, NAME + '_使用说明.txt')
ZIP = os.path.join(ROOT, NAME + '_交付包.zip')
ASSET = f'LeapMore-v{VERSION}-widget-car-dmp2.ipa'
SESSION = requests.Session()
SESSION.trust_env = False
SESSION.proxies = {}
HEADERS = {'Authorization': 'Bearer ' + TOKEN, 'Accept': 'application/vnd.github+json'}

TEXT = """零跑控车 · LeapMore 直连定制版 v{version} 使用说明
=================================================

一、这版改了什么（v0.3.21 · 修复小组件车图条纹）
-------------------------------------------------------------
1. 修复小组件车图显示的条纹/乱码：
   - 原因：小组件车图资源 widget_car 的压缩类型 11 是苹果 Deepmap2
     （dmp2）专有编码，格式为 YCoCg 色彩变换 + 逐行预测器 + Zigzag
     + LZFSE 多流压缩，而不是「LZFSE 直接压缩的裸像素」。
     此前 v0.3.19/v0.3.20 把银色车的 BGRA 像素直接塞进 LZFSE 流，
     iOS 按 dmp2 规则解码后就显示成水平条纹。
   - 修复：按 dmp2 规范重新编码：YCoCg(scale=1) + Left 预测器 +
     Zigzag + 高低字节分流 + LZFSE，并正确填写 MLEC 头 / dmp2 头 /
     CSI payloadLen 与块索引。1x/2x/3x 三档全部重编码：
       widget_car.png     180x103   raw 129883 B  payload  9953 B
       widget_car@2x.png  360x207   raw 521847 B  payload 32938 B
       widget_car@3x.png  540x310   raw 1172110 B payload 64806 B
   - 用独立解码器回读三档，与银色车目标画布逐字节对比最大误差 1。
2. 保留 v0.3.20 的安装 175 修复（plistlib 结构化读写 plist，4 个二进制
   plist 与 4 个 Mach-O 与 v0.3.18 字节一致；主 App 与小组件扩展版本号
   同步为 0.3.21 / build 36）。
3. 其余功能沿用 v0.3.18：车身胎压原图、2D 车图资源包取真车色、
   小零位置地址、充电位置修复、合并行程、车辆保养、主动刷新/刷新间隔/
   长按确认/小组件按钮直接执行等。

二、安装
-------------------------------------------------------------
1. 若手机上还装着 v0.3.19 / v0.3.20，直接覆盖安装即可（建议先卸载旧版，
   避免小组件快照缓存旧车图）。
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
        'name': f'v{VERSION} 修复小组件车图条纹（Deepmap2 重编码）',
        'body': (
            '## 修复小组件车图条纹 / 乱码\n'
            '### 根因\n'
            '- `widget_car` 的压缩类型 11 是 Apple **Deepmap2**（`dmp2`）专有编码：'
            '`YCoCg + 逐行预测器 + Zigzag + LZFSE 多流`，并非纯 LZFSE 裸像素。\n'
            '- v0.3.19/v0.3.20 把银色车 BGRA 直接写进 LZFSE 流，iOS 按 dmp2 规则解码后显示为水平条纹。\n'
            '### 修复\n'
            '- 按 dmp2 规范重新编码 1x/2x/3x 三档（YCoCg(scale=1) + Left 预测器 + Zigzag + 高低字节分流 + LZFSE），'
            '并重写 MLEC 头、dmp2 头、CSI payloadLen 与块索引；独立解码器回读与银色车目标画布最大误差 1。\n'
            '- 保留 v0.3.20 的 175 修复（plist 全部合法、Mach-O 与 v0.3.18 字节一致），版本 0.3.21 / build 36。\n'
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
