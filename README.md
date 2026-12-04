# 路由管家

iPhone 上管理 TR3000 路由器自动化的 App：一键运行任务、定时规则、企业微信 + 多个 Webhook 推送。

App 通过 EMQX（MQTT）跟路由器上的 `task_trigger.py` 通信，在外面用 4G 也能控制，路由器不开任何端口。

## 路由器端安装

1. 用 WinSCP 在路由器上新建文件夹 `/root/routerkeeper/`，把本仓库 `router/` 里的 `app_api.py` 和 `install.sh` 传进去。
2. 在 WinSCP 里按 Ctrl+T 打开终端，运行：

   ```sh
   sh /root/routerkeeper/install.sh
   ```

   脚本会先备份 `task_trigger.py`，在它的 `main()` 里加几行加载代码，检查语法后重启 task-trigger 服务。
3. 输出里看到「已订阅 App 请求 topic」就说明装好了。

以后更新路由器端：覆盖 `app_api.py`，再运行一次 `install.sh`（不会重复添加）。

还原：把 `/root/task_trigger.py.bak.时间` 改回 `task_trigger.py`，再执行 `/etc/init.d/task-trigger restart`。

## App 设置

「设置」页填写的内容跟 `task_trigger.py` 里的一致：

| App | task_trigger.py |
|---|---|
| 服务器 | `MQTT_HOST` |
| 端口 | `MQTT_PORT`（8883） |
| 用户名 / 密码 | `MQTT_USERNAME` / `MQTT_PASSWORD` |
| 令牌 | `HTTP_TOKEN` |

## 数据存在哪

- `/root/routerkeeper/rules.json`：定时规则
- `/root/routerkeeper/channels.json`：Webhook 列表
- 企业微信应用直接读 `/root/camera/camera_config.py` 里的 `WECOM_ACCOUNTS`

原有的 crontab 定时任务可以在 App 里改时间、停用/启用（停用 = 在行首加 `#RK-OFF ` 注释掉），执行的命令不能改。每次修改前的 crontab 备份在 `/root/routerkeeper/crontab.bak`。

## 通信协议

手机发到 `home/app/req`：

```json
{"id":"随机串","token":"HTTP_TOKEN","action":"tasks.list","data":{},"reply":"home/app/resp/<客户端ID>"}
```

路由器回到 `reply`：`{"id":"…","ok":true,"data":{…}}` 或 `{"id":"…","ok":false,"msg":"原因"}`。

## 脚本参数

在「任务」页点进对应任务（Emby 保活、贴吧签到、CFST 测速），「参数」里可以改 `app_api.py` 里 `SCRIPT_SETTINGS` 列出的变量（目前是 Emby 地址/用户名/密码、贴吧 BDUSS、CFST 速度阈值）。

- 只改文件顶格写的 `变量 = 值` 那一行，新值写成合法的 Python 字面量，不能写入代码。
- 修改前自动备份到 `/root/routerkeeper/backups/`（每个文件保留 10 份），可以在 App 里一键恢复上一版。
- 密码类参数 App 不显示原值。

## 云端兜底

路由器没按时推送时由 Cloudflare Worker 补发、路由器离线时提醒。部署步骤见 [CLOUD.md](CLOUD.md)，Worker 代码在 `cloud/worker.js`。

## 自定义脚本

App「脚本」页可以粘贴 Python 程序让路由器运行。为了安全，**新建 / 修改 / 删除只能在家里 Wi-Fi 下**（App 直连路由器 8089 端口，路由器只接受内网 IP），运行已保存的脚本在哪都行。

- 脚本存在 `/root/routerkeeper/scripts/`，每次修改前旧版本备份到 `backups/`
- 每个脚本自动成为一个任务（任务名 `sc_xxxxxxxx`），能在「自动化」里定时、开云端兜底
- 脚本里可以用工具库：

```python
from rk import push, load_state, save_state

push("标题", "内容")                         # 推到脚本设置的默认渠道
push("标题", "内容", to=["企业微信·我的"])     # 指定渠道（App 里显示的名字）
st = load_state()                            # 读上次保存的数据
save_state({"ip": "1.2.3.4"})
```

## 在家检测（ESP32「阿波在家」）

「任务」页的「在家」卡片显示谁在家、每台手表/手机在不在；点进去可以：

- 添加 / 改名 / 删除成员，选「以手表为准」或「任一设备在家就算」
- 给成员录入设备（App 里有倒计时和配对步骤），或者手动填 IRK
- 改设备名字、归属、类型、固定 IP（给路由器做 Wi-Fi 检测）
- 调离家判定时间、信号门槛（附现在收到的信号做参考）、板子指示灯亮度，看 ESP32 运行状态、重启 ESP32
- 到家 / 出门 / 家里没人了推送到企业微信或 Webhook，可设免打扰时段，到家时可以让小爱念「xx 回来了」
- 离家判定可以自己填秒数（0~3600，0 = 一扫不到就算）
- 区域（分房间）：按信号强弱给每个区域设范围，每台设备实时判断在哪个区域，每个区域在家庭 App 里有「xx有人」传感器
- 自定义传感器：把「某设备在家 / 不在家」「某人在某区域」「某区域有人」等条件组合起来（全部满足 / 任一满足，可加延时），每个都是家庭 App 里的人体传感器
- 备份与搬家：ESP32 的整份配置（含 IRK）由路由器自动备份到 `/root/routerkeeper/presence_backups/`，换新板子一键恢复；路由管家的手机备份里也带着最新一份
- 「最近动态」记录每次到家、出门（路由器每 15 秒问一次 ESP32，存在 `/root/routerkeeper/presence_log.json`）

App 的请求经 EMQX 发给路由器，路由器再转给内网的 ESP32（`http://<ESP32>/api/...`），所以在外面也能用。
ESP32 地址自动从 `/tmp/dhcp.leases` 里找（主机名带 esp32 / abo / presence），找不到可以在页面里手动填，保存在 `/root/routerkeeper/presence.json`。
小爱播报总开关仍然是 `speaker_master.json`，ESP32 的「小爱播报」开关通过 `abo_presence_bridge.py` 跟它同步。

## 摄像头体检

「任务」页的「摄像头体检」卡片看 go2rtc 导出到家庭 App 的每台摄像头能不能看，坏了直接显示断在哪一段。

- 路由器每隔几分钟（默认 10）把家庭 App 用的那路流临时打开一下（go2rtc 的 probe），打不开就从最上游往下逐段查。链路自动认：读每台 go2rtc 的 `/api/config`，顺着 `rtsp://x:8554/流名`、`ffmpeg:…` 往上找，比如「米家 → 路由器 `xiaomi_ptz` → Surface 转码 → 路由器 `xiaomi_ptz_h264` → 家庭 App」。中间那台电脑关机时，照上次认出来的链路接着查。
- 能认出的原因：米家登录过期（401）、摄像头断电断网、电脑关机或 go2rtc 没运行、电脑上转码失败、防火墙 / VPN 挡了 8554、路由器上的 go2rtc 停了、HomeKit 没配对。
- 自动修复（每次故障只修一次）：米家登录过期就重启那台 go2rtc（go2rtc 把米家登录缓存在内存里，过期后不重启会一直 401）；电脑上转码失败就重启电脑上的 go2rtc；路由器上的 go2rtc 停了就重启服务。
- 修不好才推送（默认企业微信「我的」），第一次发现会 1 分钟后复查，确认真坏了才推；恢复了也会说一声。可以设免打扰，期间的消息攒着结束后再发。
- 米家密码改了这类必须重新登录的情况：卡片上点「重新登录米家」，填小米 ID 和密码（要短信验证码 / 图片验证码会接着问）。路由器转给 go2rtc 的 `/api/xiaomi`，密码不保存；成功后自动重启 go2rtc 再体检。
- 设置存在 `/root/routerkeeper/camhealth.json`（会进设置备份），状态和最近记录在 `camhealth_state.json`。

## 备份与恢复

「设置 → 备份与恢复」一个页面管全部：

- **一个备份密码**：存在本机钥匙串（不进 iCloud、路由器、备份文件）。所有备份都用它加密（PBKDF2-SHA256 20 万轮 + AES-256-GCM），没设密码时自动备份暂停。改密码时手机上已有的备份会全部换成新密码。
- **一个地方**：「文件 › 我的 iPhone › 路由管家 › 备份」。以前的明文自动备份会自动加密搬进来。
  - **设置备份**（`设置备份-*.rkbak`）：连接设置、自动化、推送、脚本、电饭锅、在家检测（含 ESP32 配置）。打开 App 时自动存，有变化才存，留 20 份。
  - **整机备份**（`整机备份-*.rkbak`）：扫描路由器上自己装的东西（`/root`、自己加的 init.d 服务、crontab、`/etc/config`、改过的系统配置、不属于软件包的程序和 `/etc` 目录、opkg 包和 pip 库清单、开机自启服务），每周自动一次，留 6 份。录像、日志、缓存、单个超过 60 MB 的文件自动跳过。
- **云端**（可选）：用云端兜底的 Worker 存密文，设置备份留 10 份、整机备份留 4 份。要用新版 `cloud/worker.js`（1.2，有 `/blob` 接口），旧 Worker 重新部署一次即可。
- **恢复**：从备份文件恢复（设置备份）、从相簿找回连接设置。整机还原还在做。

ESP32 的配置另外由路由器自动备份到 `/root/routerkeeper/presence_backups/`，在「在家 → 备份与搬家」里恢复到新板子。
