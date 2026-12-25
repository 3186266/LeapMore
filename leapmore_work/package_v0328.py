import hashlib
import os
import zipfile
from datetime import datetime

import requests

TOKEN = os.environ.get('GH_TOKEN', '')
REPO = '3186266/LeapMore'
WORK = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(WORK)
VERSION = '0.3.28'
TAG = f'v{VERSION}'
STAMP = datetime.now().strftime('%Y%m%d-%H%M')
SRC = os.path.join(WORK, 'artifact32_native', f'LeapMore-v{VERSION}-ios.ipa')
NAME = f'零跑控车_轨迹服务对接_v{VERSION}_native_{STAMP}'
IPA = os.path.join(ROOT, NAME + '.ipa')
DOC = os.path.join(ROOT, NAME + '_使用说明.txt')
ZIP = os.path.join(ROOT, NAME + '_交付包.zip')
ASSET = f'LeapMore-v{VERSION}-tracker-integration.ipa'
SESSION = requests.Session()
SESSION.trust_env = False
SESSION.proxies = {}
HEADERS = {'Authorization': 'Bearer ' + TOKEN, 'Accept': 'application/vnd.github+json'}

TEXT = """零跑控车 · LeapMore 直连定制版 v{version} 使用说明
=================================================

一、这版改了什么（v0.3.28 · 对接自建轨迹服务，停用小零助手云端记录）
-------------------------------------------------------------
自建轨迹服务：http://43.226.44.69:7860（请求头 X-Tracker-Secret）

1. 行程与轨迹来自你的轨迹服务：
   - 列表：GET /api/sync/bootstrap（一次返回 250 条行程 + 实时车况）；
   - 轨迹点：GET /api/tracks?trip_id=…（详情页按需拉取，GCJ02 坐标）；
   - 行程 id 以 trk- 开头，和本机/HA 行程合并展示（同一时段不重复）。
2. 车辆位置改用轨迹服务实时车况 live_vehicle：
   - 首页/位置页优先显示 live_vehicle 的经纬度与 location_name 地址；
   - 在首页/位置页时每 60 秒只拉 1 条行程（服务端顺带返回 live_vehicle），
     不重下整份行程列表。
3. 自动同步零跑登录凭据到服务端：
   - 打开 App 时先看 GET /api/status：服务端未登录零跑账号、车辆不匹配或
     车端令牌 10 分钟内到期，就把本机登录会话 POST /api/session/import
     上传（含 old token/refreshToken 与 newAuth 的 accessToken/signKey）；
   - 同一份凭据 30 分钟内不重复上传；也可在设置里点「立即同步凭据」。
4. 小零助手彻底移除：
   - 删除 DoubleRainbow / dreamforgeTrips / dreamforgeCharges /
     useDreamforge / account/dreamforge 五个文件，代码与网络请求不再
     访问 leapmotor.dreamforge.top；
   - 充电记录不再合并小零助手数据，只用本机与官方云端记录。
5. 记录与数据源页新增「轨迹服务（自建）」：
   - 显示连接状态、服务端版本、是否已登录零跑账号；
   - 可修改服务地址与密钥，保存前会先做 /health 与 /api/status 测试。
6. iOS ATS：
   - App Info.plist 增加 NSAppTransportSecurity.NSAllowsArbitraryLoads =
     true（此前只有 NSAllowsLocalNetworking，iOS 会拦截 http://IP:端口），
     否则 iOS 无法直连 http://43.226.44.69:7860。
7. 诊断报告新增 trackerUrl / trackerStatus / trackerError / trackerSyncError /
   trackerTrips / trackerServer 字段，便于排查连接与凭据同步。
8. 版本 0.3.28 / build 43：原生沿用 v0.3.27 的 CI 产物（含 setCarImage、
   双写、三路读取等），只替换前端 bundle、同步两份 Info.plist 版本并加
   ATS，重算 CodeResources 与 CodeDirectory -1/-3 槽位；全量校验通过。

二、安装
-------------------------------------------------------------
1. 先卸载旧版，再用 TrollStore / 巨魔安装本版，安装时勾选「保留 App 扩展」。
2. 打开 App 并登录零跑账号，进入首页停留 2 秒。
3. 进入「我的 → 记录与数据源」，查看「轨迹服务（自建）」：
   - 默认已填 http://43.226.44.69:7860 与密钥，点「测试连接」应提示
     连接成功；若提示密钥错误（401）请核对服务端 .env 的 API_SECRET；
   - 若显示「服务端尚未登录零跑账号」，点「立即同步凭据」，稍后应变为
     「服务端零跑凭据已登录」。
4. 回到「记录」页，出现 trk- 前缀的行程即对接成功；服务端首次采集可能需要
   1~2 分钟，可在 http://43.226.44.69:7860/ 网页控制台查看采集状态。
5. 若手机无法连接：先用浏览器打开 http://43.226.44.69:7860/health 确认
   手机网络能访问该地址（需开启 7860/tcp 放行）。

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
- 手机端直连零跑官方接口，行程/轨迹/位置来自你的自建轨迹服务。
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
        'name': f'v{VERSION} 对接自建轨迹服务，停用小零助手云端记录',
        'body': (
            '## 自建轨迹服务对接（v0.3.28）\n'
            '- **行程与轨迹**：改用你的轨迹服务 `GET /api/sync/bootstrap` 拉行程与实时车况、`GET /api/tracks?trip_id=` 拉轨迹点；行程 id 以 `trk-` 开头并入记录页。\n'
            '- **实时位置**：首页/位置页优先显示 `live_vehicle` 的经纬度与 `location_name` 地址；位置页每 60 秒轻量刷新。\n'
            '- **凭据同步**：打开 App 检查 `/api/status`，服务端未登录或令牌快过期时自动 `POST /api/session/import` 上传本机零跑会话；设置页可手动「立即同步凭据」。\n'
            '- **小零助手彻底移除**：删除 DoubleRainbow/dreamforgeTrips/dreamforgeCharges/useDreamforge/account/dreamforge，不再请求 leapmotor.dreamforge.top，充电记录不再合并第三方数据。\n'
            '- **设置页**：「记录与数据源」新增「轨迹服务（自建）」，可查看状态/改地址与密钥并测试连接。\n'
            '- **iOS ATS**：Info.plist 增加 `NSAllowsArbitraryLoads`，允许直连 `http://43.226.44.69:7860`。\n'
            '- 诊断报告新增 `tracker*` 字段；版本 0.3.28 / build 43，全量校验通过。\n'),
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
