#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把线上的定时提醒 tixing/worker.js 改成能在路由器上跑的 tixing/local/tixing.mjs。

线上那份一个字不动；这里只做几处很小的替换（每处都检查必须正好替换到）：
  1. 去掉 Cloudflare 专用的 import（MQTT 直连改由 host.mjs 提供）
  2. 内网 http 访问不跳 https
  3. 路由管家 App 转过来的请求（带路由器上的暗号）直接当管理员，不用再输管理密码
  4. 「家里空气」在路由器上直接问本机的路由管家，不走外网 MQTT
  5. 网页里复制出去的链接用路由器的内网地址，不用 App 里的内部地址
用法：python3 tixing/local/build.py
"""
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HERE, "..", "worker.js")
DST = os.path.join(HERE, "tixing.mjs")


def sub(text, old, new, count=1):
    n = text.count(old)
    if n != count:
        sys.exit(f"替换失败：{old[:60]!r} 找到 {n} 处，应该是 {count} 处")
    return text.replace(old, new)


def main():
    with open(SRC, encoding="utf-8") as f:
        w = f.read()
    ver = re.search(r'^const VERSION = "([\d.]+)";', w, re.M).group(1)

    w = sub(w, 'import { connect as CF_CONNECT } from "cloudflare:sockets";',
            "const CF_CONNECT = null;   // 路由器版：MQTT 直连由 host.mjs 提供（globalThis.__sockets）")
    w = sub(w, 'if (url.protocol === "http:" && !["localhost", "127.0.0.1"].includes(url.hostname)) {',
            'if (!env.LOCAL && url.protocol === "http:" && !["localhost", "127.0.0.1"].includes(url.hostname)) {')
    w = sub(w, "async function isAdmin(env, req) {\n",
            "async function isAdmin(env, req) {\n"
            "  if (env.TRUST && safeEq(req.headers.get(\"x-rk-admin\") || \"\", env.TRUST)) return true;   // 路由管家 App 转过来的\n")
    w = sub(w, "async function rkCall(rk, action, data) {\n",
            "async function rkCall(rk, action, data) {\n"
            "  if (rk && rk.local && globalThis.__rkLocal) return globalThis.__rkLocal(action, data);   // 路由器版：直接问本机\n")
    # 网页（APP_JS 是 JSON 字符串，里面不能出现双引号）
    w = sub(w, "location.origin", "(window.PUB_ORIGIN||location.origin)", w.count("location.origin"))
    w = sub(w, "location.host", "(window.PUB_HOST||location.host)", w.count("location.host"))
    w = sub(w, 'const VERSION = "' + ver + '";', 'const VERSION = "' + ver + '";\nconst LOCAL_BUILD = true;')

    head = (f"// 定时提醒 · 路由器版（由 tixing/local/build.py 从线上 worker.js {ver} 生成，不要手改）\n"
            f"// 路由器上用 node host.mjs 运行\n")
    with open(DST, "w", encoding="utf-8") as f:
        f.write(head + w)
    print(f"已生成 {DST}（定时提醒 {ver}，{len(w.encode()) // 1024} KB）")


if __name__ == "__main__":
    main()
