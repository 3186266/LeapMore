import hashlib
import os
import zipfile
from datetime import datetime

import requests

TOKEN = os.environ.get('GH_TOKEN', '')
REPO = '3186266/LeapMore'
WORK = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(WORK)
VERSION = '0.3.24'
TAG = f'v{VERSION}'
STAMP = datetime.now().strftime('%Y%m%d-%H%M')
SRC = os.path.join(WORK, 'artifact32_native', f'LeapMore-v{VERSION}-ios.ipa')
NAME = f'零跑控车_小组件同步双写修复_v{VERSION}_native_{STAMP}'
IPA = os.path.join(ROOT, NAME + '.ipa')
DOC = os.path.join(ROOT, NAME + '_使用说明.txt')
ZIP = os.path.join(ROOT, NAME + '_交付包.zip')
ASSET = f'LeapMore-v{VERSION}-dual-write-widget-sync.ipa'
SESSION = requests.Session()
SESSION.trust_env = False
SESSION.proxies = {}
HEADERS = {'Authorization': 'Bearer ' + TOKEN, 'Accept': 'application/vnd.github+json'}

TEXT = """零跑控车 · LeapMore 直连定制版 v{version} 使用说明
=================================================

一、这版改了什么（v0.3.24 · 小组件同步双写 + 三路读取兜底）
-------------------------------------------------------------
现象：App 内「桌面卡片预览」正常，但桌面小组件一直显示「待同步」。
说明主 App 能拿到车况，问题只在「主 App 写共享快照 → 扩展读快照」这一段。

v0.3.23 之前只写一条路：拿到 App Group 的 UserDefaults suite 就只写
suite，拿不到才写文件；扩展也是先读 suite，读不到才读文件。重装/巨魔
安装下两边拿到容器的结果并不一致，只要「主 App 的 suite 可用、扩展的
不可用」（或反过来），就会出现主 App 写成功、卡片永远读不到。

v0.3.24 的改动：
  1. 主 App 双写：每次更新快照，UserDefaults suite（若可用）与共享容器
     文件 vehicle-summary.json / vehicle-summary-at.txt 两路都写。
  2. 扩展三路读：suite → 直接按文件读共享容器里的 suite plist
     （Library/Preferences/group.com.leapmore.app.plist）→ 读 json/txt。
     任意一路通就能显示车况。
  3. 共享容器解析兜底：containerURL() 返回 nil 时，扫描真机
     /private/var/mobile/Containers/Shared/AppGroup/ 下各目录的
     .com.apple.mobile_container_manager.metadata.plist，按
     MCMMetadataIdentifier 找到 group.com.leapmore.app 对应的真实目录
     （真机目录名是 UUID，不是组名）。
  4. 只有 containerURL() 直接被系统认可时才用 UserDefaults(suiteName:)，
     避免 suite 悄悄写进各自沙盒造成「写成功但读不到」。
  5. 诊断报告新增 widgetNative 字段（原生自检 JSON）：App Group 名候选、
     containerURL 结果、扫描结果、走哪条路拿到容器、二进制里内嵌的
     application-groups/keychain entitlements、以及扩展最近一次读取的
     视角 extensionRead（updated 是否有值、走哪条路、文件是否存在）。
  6. 小组件车图重做为横置银色俯视车（180x103/360x207/540x310 三块），
     App 内预览车图同步替换为同一张银色车，不再一黑一银。
  7. 版本 0.3.24 / build 39，GitHub Actions macOS 15 Intel 原生重编译；
     代码签名 -1/-3 槽位、全部页哈希、两份 CodeResources、
     entitlements 校验全部通过。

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
        'name': f'v{VERSION} 小组件同步修复（双写 + 三路读取）',
        'body': (
            '## 桌面小组件一直「待同步」修复（v0.3.24）\n'
            '- **主 App 双写**：每次更新快照，App Group 的 UserDefaults 与共享容器文件 `vehicle-summary.json` / `vehicle-summary-at.txt` 两路都写；\n'
            '- **扩展三路读**：suite → 直读容器内 suite plist → json/txt 文件，任意一路通即可显示；\n'
            '- **容器兜底**：`containerURL()` 返回 nil 时扫描 AppGroup 目录元数据（MCMMetadataIdentifier）反查真实 UUID 容器目录；\n'
            '- **诊断升级**：报告新增 `widgetNative`（原生 App Group 自检 + 扩展最近一次读取视角 `extensionRead`）；\n'
            '- **车图**：桌面小组件改为横置银色俯视车（180x103/360x207/540x310），App 内预览同步为银色；\n'
            '- 版本 0.3.24 / build 39，CI 原生重编译，签名页哈希/特殊槽位/CodeResources/entitlements 全部校验通过。\n'),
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
