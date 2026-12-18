# 云端兜底：Cloudflare 部署步骤

路由器到点执行规则，推送成功后向 Worker「打卡」。Worker 每分钟检查一次：到了「规则时间 + 补发延迟」还没打卡的渠道，由 Worker 补发。路由器每小时报一次平安（Worker 1.5 起；更老的 Worker 是 5 分钟一次），超时没报就发离线告警。

Cloudflare 免费版 KV 每天只能写 1000 次。Worker 1.5 起：规则路由器都发了就不写、只有补发才记一笔；云端备份整机、设置各只留最新 1 份。

全部用 Cloudflare 免费版就够。

## 0. 先在 App 里生成密钥

App →「设置」→「云端兜底」→ 密钥旁边点「生成」→ 点「复制密钥」。先放在剪贴板里，第 4 步要用。

## 1. 新建 Worker

Cloudflare 后台 →「Workers 和 Pages」→「创建」→ 选 Worker（Hello World 模板）→ 名字填 `routerkeeper` →「部署」。

部署完点「编辑代码」，把 `cloud/worker.js` 的全部内容粘贴进去，替换掉原来的代码 →「部署」。

## 2. 新建 KV

后台左侧「存储和数据库」→「KV」→「创建命名空间」，名字填 `routerkeeper`。

## 3. 把 KV 绑定到 Worker

打开 Worker `routerkeeper` →「设置」→「绑定」→「添加」→「KV 命名空间」：

- 变量名称：`RK`（必须是这两个大写字母）
- KV 命名空间：选 `routerkeeper`

## 4. 设置密钥

还是在 Worker 的「设置」→「变量和机密」→「添加」：

- 类型：机密（Secret）
- 变量名称：`RK_KEY`
- 值：粘贴第 0 步复制的密钥

## 5. 绑定自己的域名

「设置」→「域和路由」→「添加」→「自定义域」，填一个你托管在 Cloudflare 上的子域名，比如 `rk.111449.xyz`。

`workers.dev` 的地址在国内经常连不上，路由器打卡会失败，一定要用自己的域名。

## 6. 加定时触发

「设置」→「触发事件」→「添加」→「Cron 触发器」，表达式填：

```
* * * * *
```

（每分钟一次。补发能精确到分钟。）

## 7. 回到 App 填写并测试

App →「设置」→「云端兜底」：

- Worker 地址：`https://rk.111449.xyz`（第 5 步的域名）
- 密钥：第 0 步生成的（如果还在输入框里就不用动）
- 「企业微信应用补发失败时」选一个替补 Webhook
- 需要的话打开「路由器离线时提醒我」并选推送渠道

点「保存」，再点「测试连接并同步」，显示「连接正常，规则已同步」就打通了。

最后在每条想要兜底的规则里打开「云端兜底」开关。

## 用 wrangler 部署（可选）

`cloud/wrangler.toml` 里改好 KV id 和域名，然后：

```sh
wrangler kv namespace create RK
wrangler secret put RK_KEY
wrangler deploy
```

## 存在 Cloudflare 上的数据

- 规则内容、Webhook 地址、企业微信应用的 corpid / secret（补发时要用），存在你自己账号的 KV 里
- 每天每条规则的打卡记录，3 天后自动删除
- 最近 30 条补发记录

免费版 KV 每天 1000 次写入：心跳 288 次 + 打卡和补发，几十条规则也用不完。
