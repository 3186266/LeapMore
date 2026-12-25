import hashlib
import os
import zipfile
from datetime import datetime

import requests

TOKEN = os.environ.get('GH_TOKEN', '')
REPO = '3186266/LeapMore'
WORK = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(WORK)
VERSION = '0.3.23'
TAG = f'v{VERSION}'
STAMP = datetime.now().strftime('%Y%m%d-%H%M')
SRC = os.path.join(WORK, 'artifact32_native', f'LeapMore-v{VERSION}-ios.ipa')
NAME = f'零跑控车_小组件待同步修复_v{VERSION}_native_{STAMP}'
IPA = os.path.join(ROOT, NAME + '.ipa')
DOC = os.path.join(ROOT, NAME + '_使用说明.txt')
ZIP = os.path.join(ROOT, NAME + '_交付包.zip')
ASSET = f'LeapMore-v{VERSION}-native-widget-sync-fix.ipa'
SESSION = requests.Session()
SESSION.trust_env = False
SESSION.proxies = {}
HEADERS = {'Authorization': 'Bearer ' + TOKEN, 'Accept': 'application/vnd.github+json'}

TEXT = """零跑控车 · LeapMore 直连定制版 v{version} 使用说明
=================================================

一、这版改了什么（v0.3.23 · 原生重编译，彻底修复「小组件一直待同步」）
-------------------------------------------------------------
上一版 v0.3.22 装完仍「待同步」，定位到两个硬伤：
  1. v0.3.22 的 IPA 是在旧包上重组文件 + 重算页面哈希拼出来的，
     代码签名的特殊槽位（-1 Info.plist、-3 CodeResources）里仍是更早
     版本的旧哈希，与新包内容对不上；系统/巨魔对整包的校验不通过，
     主 App 与小组件的 App Group 共享容器因而不可用。
  2. 共享容器的 Swift 兜底代码（目录探测 + 文件写入/读取）当时只改了
     源码、没有真正重编译进二进制里。

v0.3.23 的做法：
  - 改用 GitHub Actions 托管的 macOS 15 Intel 机器，用
    Xcode 真实重编译出最新原生壳（主 App + LeapWidget.appex 插件）。
  - 新二进制里真正包含共享容器兜底逻辑：
    · LeapWidgetStorage.candidates 同时尝试 group.com.leapmore.app
      与 group.<宿主 bundleId> 两种 App Group 名称；
    · container() 先调 containerURL()，失败再探测
      /private/var/mobile/Containers/Shared/AppGroup/<group> 目录；
    · 主 App 写 UserDefaults 失败时，回退为文件写入
      vehicle-summary.json / vehicle-summary-at.txt（原子写）；
    · 小组件扩展读取时，UserDefaults 读不到就改读这两个文件，
      并用其中的时间戳判断同步状态。
  - 签名槽位按新内容正确重算：-1 = sha256(Info.plist)、-3 =
    sha256(CodeResources)，-2/-5/-7 与 CI 原生二进制一致；
  - CodeResources 按包内实际文件（主 App 59 条、小组件 4 条）重建，
    清掉了历史遗留的 6 条过期条目；
  - 诊断报告新增小组件字段：widgetPlugin（是否检测到插件）、
    widgetSyncIssue（写入失败原因或 none）、widgetSync（调用次数、
    成功/失败次数、最后一次结果）。导出诊断报告即可区分：
    「主 App 写失败」看 widgetSync.lastResult=rejected 与 widgetSyncIssue；
    「写成功但卡片不变」则说明是扩展读取侧问题。
  - 小组件车图重做为银色（widget_car 三个块全部替换为银色俯视车，
    解码校验通过）；2D 车图仍按资源包取真车色。

二、安装
-------------------------------------------------------------
1. 先卸载旧版（避免旧外观与新扩展混杂），再用 TrollStore / 巨魔安装本版。
2. 安装界面必须勾选「保留 App 扩展」。
3. 装好后打开 App 进一次首页；若显示「会话失效」请重新登录。
4. 回到桌面长按小组件 → 编辑 → 删掉旧卡片重新添加一次即可。
5. 若仍显示「待同步」：到「我的 → 更多设置」看是否有
   「桌面卡片同步失败：<原因>」；再导出一次诊断报告（含 widget 字段）。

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
        'name': f'v{VERSION} 小组件同步修复（原生重编译版）',
        'body': (
            '## 原生重编译：修复「小组件一直待同步」\n'
            '### 为什么 v0.3.22 没解决\n'
            '- v0.3.22 是旧包重组 + 重算页面哈希拼出来的，代码签名特殊槽位 -1/-3 仍是旧内容哈希，整包校验不通过；\n'
            '- 共享容器的 Swift 兜底逻辑只改了源码，没真正编进二进制。\n'
            '### v0.3.23\n'
            '- GitHub Actions macOS 15 Intel 真实重编译（主 App + LeapWidget.appex）；\n'
            '- 新二进制包含共享容器兜底：目录探测 `/private/var/mobile/Containers/Shared/AppGroup/<group>` + 文件写入 `vehicle-summary.json` / `vehicle-summary-at.txt` + 扩展文件读取回退；\n'
            '- 特殊槽位 -1/-3 按新 Info.plist / CodeResources 正确重算；CodeResources 按实际文件重建（清掉过期键）；\n'
            '- 诊断报告新增 `widgetPlugin` / `widgetSyncIssue` / `widgetSync` 三个字段；\n'
            '- 小组件车图材质重做为银色（widget_car 三块替换，解码校验通过）。\n'
            '\n'
            '### 说明\n'
            '- 其余功能沿用 v0.3.22（回前台重推快照、Mine 页失败提示、2D 真车色等）。\n'),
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
