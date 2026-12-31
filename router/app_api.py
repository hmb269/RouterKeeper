#!/usr/bin/env python3
# -*- coding: utf-8 -*-

"""
路由管家 App 接口（挂在 task_trigger.py 里运行）
=============================================

放在 /root/routerkeeper/app_api.py,由 task_trigger.py 的 main() 加载:

    import app_api
    app_api.start(globals())

它借用 task_trigger 已经连好的那条 MQTT 连接,不另开连接、不开端口。

通信方式(请求 / 应答):
    手机 → home/app/req
        {"id":"随机串","token":"跟 HTTP_TOKEN 一样","action":"tasks.list",
         "data":{...},"reply":"home/app/resp/<手机的客户端ID>"}
    路由器 → reply 指定的 topic
        {"id":"同一个随机串","ok":true,"data":{...}}  或  {"id":...,"ok":false,"msg":"原因"}

    reply 必须以 home/app/resp/ 开头,防止被借去往别的 topic(比如任务指令)发消息。

支持的 action:
    ping                     路由器时间、时区、负载、内存
    tasks.list / tasks.run   TASKS 里的任务(只能跑已注册的,跟原来一样)
    channels.list/save/delete/test     推送渠道:企业微信(读 camera_config.py)+ 多个 Webhook
    rules.list/save/delete/toggle/run  定时规则(到点由路由器自己执行,手机关机也照常)
    cron.list / cron.save    原有的 crontab:只能改时间、停用/启用,命令本身不能改
    cloud.get/save/test/status  云端兜底(Cloudflare Worker)
    system.update            App 发来新版 app_api.py,替换后原地重启(只能走内网)
    scripts.*                自定义脚本(新建/修改/删除只能走内网 HTTP 8089)
    settings.list/save/undo  脚本参数(SCRIPT_SETTINGS 里列出的变量,比如 Emby 账号密码)
    log.tail                 task_trigger.log 最近几行
    camhealth.*              摄像头体检(go2rtc 链路逐段检查、自动修复、米家重新登录)

数据文件(都在本目录):
    channels.json   Webhook 列表
    rules.json      定时规则
"""

import ast
import base64
import hashlib
import hmac
import json
import os
import re
import shutil
import socket
import subprocess
import threading
import time
import urllib.error
import urllib.request
import uuid
from datetime import datetime, timedelta
from urllib.parse import quote, quote_plus, urlencode, urlsplit

VERSION = "13.10"

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
CHANNELS_FILE = os.path.join(BASE_DIR, "channels.json")
RULES_FILE = os.path.join(BASE_DIR, "rules.json")
CLOUD_FILE = os.path.join(BASE_DIR, "cloud.json")
CLOUD_QUEUE_FILE = os.path.join(BASE_DIR, "cloud_queue.json")

# 企业微信应用直接读摄像头脚本的配置(「我的」「周妞」),跟电饭锅监控一样
CAMERA_CONFIG = "/root/camera/camera_config.py"

TOPIC_REQ = "home/app/req"
RESP_PREFIX = "home/app/resp/"

WEEKDAYS = ["星期一", "星期二", "星期三", "星期四", "星期五", "星期六", "星期日"]
NO_PROXY = {"http": None, "https": None}

# Webhook 类型
KINDS = {
    "wecom_bot": "企业微信群机器人",
    "dingtalk": "钉钉机器人",
    "feishu": "飞书机器人",
    "bark": "Bark",
    "serverchan": "Server酱",
    "custom": "自定义",
}

_g = {}                      # task_trigger 的 globals()
_file_lock = threading.Lock()
_fired = {}                  # 规则 id → 已触发的 "日期 时:分",防止同一分钟重复跑


# ============================================================
# 小工具
# ============================================================

def log(msg):
    fn = _g.get("log")
    line = f"[路由管家] {msg}"
    if fn:
        fn(line)
    else:
        print(line, flush=True)


def stamp(now=None):
    now = now or datetime.now()
    return f"{now:%Y-%m-%d %H:%M:%S} {WEEKDAYS[now.weekday()]}"


def _read_json(path, default):
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except FileNotFoundError:
        return default
    except Exception as e:
        log(f"读取 {os.path.basename(path)} 失败: {e}")
        return default


def _write_json(path, data):
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    os.replace(tmp, path)


def _new_id(prefix):
    return f"{prefix}_{uuid.uuid4().hex[:8]}"


class ApiError(Exception):
    pass


# ============================================================
# 推送渠道
# ============================================================

def _wecom_apps():
    """camera_config.py 里的企业微信应用 → {名字: 配置}。每次现读,改了配置不用重启。"""
    import importlib.util
    try:
        spec = importlib.util.spec_from_file_location("camera_config_rk", CAMERA_CONFIG)
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        accounts = getattr(mod, "WECOM_ACCOUNTS", [])
    except Exception as e:
        log(f"读不到 {CAMERA_CONFIG}: {e}")
        return {}
    return {a["name"]: a for a in accounts
            if isinstance(a, dict) and a.get("name") and a.get("corpid") and a.get("secret")}


def _webhooks():
    return _read_json(CHANNELS_FILE, {}).get("webhooks", [])


def channels_list():
    items = []
    apps = _wecom_apps()
    if apps:
        for name in apps:
            items.append({"id": f"wecom:{name}", "type": "wecom", "name": f"企业微信·{name}"})
    elif _g.get("wecom_push"):
        items.append({"id": "wecom:默认", "type": "wecom", "name": "企业微信·默认"})
    for w in _webhooks():
        d = dict(w)
        d["type"] = "webhook"
        d["kind_name"] = KINDS.get(w.get("kind"), w.get("kind"))
        items.append(d)
    return {"channels": items, "kinds": KINDS}


def _clean_webhook(c):
    name = str(c.get("name") or "").strip()[:30]
    kind = str(c.get("kind") or "")
    url = str(c.get("url") or "").strip()
    if not name:
        raise ApiError("名字不能为空")
    if kind not in KINDS:
        raise ApiError(f"不支持的类型「{kind}」")
    if not re.match(r"^https?://", url, re.I):
        raise ApiError("URL 要以 http:// 或 https:// 开头")
    method = str(c.get("method") or "POST").upper()
    if method not in ("GET", "POST"):
        raise ApiError("请求方式只能是 GET 或 POST")
    ctype = str(c.get("content_type") or "json")
    if ctype not in ("json", "form", "text"):
        raise ApiError("内容格式只能是 json / form / text")
    headers = str(c.get("headers") or "").strip()
    if headers:
        try:
            h = json.loads(headers)
            if not isinstance(h, dict):
                raise ValueError
        except Exception:
            raise ApiError("请求头要写成 JSON 对象,比如 {\"Authorization\":\"Bearer xxx\"}")
    body = str(c.get("body") or "")[:4000]
    if kind == "custom" and method == "POST" and ctype == "json" and body:
        try:
            json.loads(_render_template(body, "json", {"title": "t", "content": "c",
                                                      "text": "x", "time": "t"}))
        except Exception:
            raise ApiError("消息模板不是合法的 JSON(变量用 {content} 这样写,外面要有引号)")
    return {
        "id": str(c.get("id") or "") or _new_id("wh"),
        "name": name,
        "kind": kind,
        "url": url[:1000],
        "method": method,
        "content_type": ctype,
        "headers": headers[:2000],
        "body": body,
        "secret": str(c.get("secret") or "").strip()[:200],
        "enabled": bool(c.get("enabled", True)),
    }


def channels_save(data):
    w = _clean_webhook(data.get("channel") or {})
    with _file_lock:
        doc = _read_json(CHANNELS_FILE, {})
        hooks = doc.get("webhooks", [])
        for i, old in enumerate(hooks):
            if old.get("id") == w["id"]:
                hooks[i] = w
                break
        else:
            hooks.append(w)
        doc["webhooks"] = hooks
        _write_json(CHANNELS_FILE, doc)
    cloud_dirty()
    log(f"保存 Webhook「{w['name']}」({KINDS[w['kind']]})")
    return {"channel": w}


def channels_delete(data):
    cid = str(data.get("id") or "")
    with _file_lock:
        doc = _read_json(CHANNELS_FILE, {})
        hooks = [w for w in doc.get("webhooks", []) if w.get("id") != cid]
        doc["webhooks"] = hooks
        _write_json(CHANNELS_FILE, doc)
        # 顺手把规则里引用的这个渠道去掉
        rules = _read_json(RULES_FILE, {"rules": []})
        for r in rules.get("rules", []):
            r["channels"] = [c for c in r.get("channels", []) if c != cid]
        _write_json(RULES_FILE, rules)
    cloud_dirty()
    return {}


def channels_test(data):
    if data.get("channel"):
        w = _clean_webhook(data["channel"])          # 还没保存的也能测
        ok, err = _send_one_webhook(w, "路由管家", "🔔 这是一条测试消息,能看到说明配置正确")
        return {"results": [{"name": w["name"], "ok": ok, "msg": err}]}
    cid = str(data.get("id") or "")
    res = send_to([cid], "路由管家", "🔔 这是一条测试消息,能看到说明配置正确")
    if not res:
        raise ApiError("找不到这个渠道")
    return {"results": res}


# ---------- 发送 ----------

def _full_text(title, content, now=None):
    parts = [stamp(now)]
    if title:
        parts.append(title)
    if content:
        parts.append(content)
    return "\n".join(parts)


def _send_wecom_app(app, text):
    import requests
    token = requests.get("https://qyapi.weixin.qq.com/cgi-bin/gettoken",
                         params={"corpid": app["corpid"], "corpsecret": app["secret"]},
                         timeout=15, proxies=NO_PROXY).json()
    if "access_token" not in token:
        raise RuntimeError(f"获取 token 失败: {token.get('errmsg')}")
    r = requests.post("https://qyapi.weixin.qq.com/cgi-bin/message/send",
                      params={"access_token": token["access_token"]},
                      json={"touser": app.get("touser", "@all"), "msgtype": "text",
                            "agentid": app["agentid"], "text": {"content": text}},
                      timeout=15, proxies=NO_PROXY).json()
    if r.get("errcode") != 0:
        raise RuntimeError(r.get("errmsg") or str(r))


def _render_template(tpl, mode, values):
    """把 {title} {content} {text} {time} 换成实际内容。
    mode=json 时按 JSON 字符串转义,form 时按表单编码,url 时按 URL 编码。"""
    def esc(v):
        v = str(v)
        if mode == "json":
            return json.dumps(v, ensure_ascii=False)[1:-1]
        if mode == "form":
            return quote_plus(v)
        if mode == "url":
            return quote(v, safe="")
        return v
    out = tpl
    for k, v in values.items():
        out = out.replace("{" + k + "}", esc(v))
    return out


def _send_one_webhook(w, title, content):
    """发一个 Webhook。返回 (是否成功, 错误说明)。"""
    import requests
    kind, url, secret = w["kind"], w["url"], w.get("secret", "")
    now = datetime.now()
    text = _full_text(title, content, now)
    try:
        if kind == "wecom_bot":
            r = requests.post(url, json={"msgtype": "text", "text": {"content": text}},
                              timeout=15, proxies=NO_PROXY).json()
            if r.get("errcode") != 0:
                return False, r.get("errmsg") or str(r)

        elif kind == "dingtalk":
            if secret:
                ts = str(round(time.time() * 1000))
                sign = base64.b64encode(hmac.new(secret.encode(), f"{ts}\n{secret}".encode(),
                                                 hashlib.sha256).digest()).decode()
                url += ("&" if "?" in url else "?") + f"timestamp={ts}&sign={quote_plus(sign)}"
            r = requests.post(url, json={"msgtype": "text", "text": {"content": text}},
                              timeout=15, proxies=NO_PROXY).json()
            if r.get("errcode") != 0:
                return False, r.get("errmsg") or str(r)

        elif kind == "feishu":
            body = {"msg_type": "text", "content": {"text": text}}
            if secret:
                ts = int(time.time())
                sign = base64.b64encode(hmac.new(f"{ts}\n{secret}".encode(), b"",
                                                 hashlib.sha256).digest()).decode()
                body.update(timestamp=str(ts), sign=sign)
            r = requests.post(url, json=body, timeout=15, proxies=NO_PROXY).json()
            code = r.get("code", r.get("StatusCode", 0))
            if code != 0:
                return False, r.get("msg") or str(r)

        elif kind == "bark":
            r = requests.post(url.rstrip("/"), json={
                "title": title or "路由管家",
                "body": "\n".join([stamp(now), content]) if content else stamp(now),
                "group": "路由管家",
            }, timeout=15)
            j = r.json()
            if j.get("code") != 200:
                return False, j.get("message") or str(j)

        elif kind == "serverchan":
            r = requests.post(url, data={"title": (title or content or "路由管家")[:32],
                                         "desp": text}, timeout=15).json()
            if r.get("code") not in (0, None) and r.get("errno") not in (0, None):
                return False, r.get("message") or r.get("errmsg") or str(r)

        else:  # custom
            values = {"title": title or "", "content": content or "", "text": text,
                      "time": f"{now:%Y-%m-%d %H:%M:%S}"}
            headers = json.loads(w["headers"]) if w.get("headers") else {}
            u = _render_template(url, "url", values)
            if w.get("method") == "GET":
                r = requests.get(u, headers=headers, timeout=15)
            else:
                ctype = w.get("content_type", "json")
                body = w.get("body") or {
                    "json": '{"title":"{title}","content":"{text}"}',
                    "form": "title={title}&content={text}",
                    "text": "{text}",
                }[ctype]
                body = _render_template(body, ctype, values)
                headers.setdefault("Content-Type", {
                    "json": "application/json; charset=utf-8",
                    "form": "application/x-www-form-urlencoded; charset=utf-8",
                    "text": "text/plain; charset=utf-8",
                }[ctype])
                r = requests.post(u, data=body.encode("utf-8"), headers=headers, timeout=15)
            if not (200 <= r.status_code < 300):
                return False, f"HTTP {r.status_code}: {r.text[:120]}"
        return True, ""
    except Exception as e:
        return False, str(e)[:200]


# ---------- 推送开关(推送管理页):每个推送来源可以单独关 ----------
PUSHCTL_FILE = os.path.join(BASE_DIR, "pushctl.json")
_pc_cache = {"t": 0.0, "d": None}
_pc_lock = threading.Lock()
_pc_migrating = [False]


def _pc_load():
    if _pc_cache["d"] is None or time.time() - _pc_cache["t"] > 5:
        d = _read_json(PUSHCTL_FILE, {})
        d.setdefault("off", [])
        d.setdefault("seen", {})
        d.setdefault("to", {})
        _pc_cache.update(d=d, t=time.time())
        if (d.get("migrated") != 2 or "air" in d["seen"] or "air" in d["off"]) and not _pc_migrating[0]:
            _pc_migrating[0] = True
            try:
                if _pc_migrate(d):
                    _write_json(PUSHCTL_FILE, d)
                    log("推给谁已经统一到推送管理(从各页面原来的设置搬过来)")
            except Exception as e:
                log(f"推送设置搬家出错: {e}")
            finally:
                _pc_migrating[0] = False
    return _pc_cache["d"]


def _push_allowed(source, title, content):
    """记下这个来源最近推了什么;关掉的返回 False"""
    if not source:
        return True
    with _pc_lock:
        d = _pc_load()
        seen = d["seen"].setdefault(source, {"n": 0})
        first = seen["n"] == 0
        seen.update(n=seen["n"] + 1, at=stamp(), title=str(title or "")[:40],
                    text=str(content or "").strip().splitlines()[0][:60] if str(content or "").strip() else "")
        # 新来源马上存;老的最多 10 分钟存一次(少写闪存)
        if first or time.time() - float(d.get("_saved", 0)) > 600:
            d["_saved"] = time.time()
            try:
                _write_json(PUSHCTL_FILE, d)
            except Exception:
                pass
        ok = source not in d["off"]
    if not ok:
        log(f"推送已关闭,没发:[{source}] {str(title)[:30]}")
    return ok


def _push_route(source):
    """推送管理页里给这个来源指定的推送对象;没指定返回 None(用它自己原来的)"""
    if not source:
        return None
    if source.startswith(("rule:", "script:")):
        return None
    to = _pc_load().get("to", {}).get(source)
    return list(to) if isinstance(to, list) else None


def send_to(channel_ids, title, content, source=None):
    """发到一组渠道。返回 [{"name","ok","msg"}]。source:推送来源(推送管理页里能单独关、改推给谁)"""
    route = _push_route(source)
    if route is not None:
        channel_ids = route
    if channel_ids and not _push_allowed(source, title, content):
        return [{"id": "off", "name": "推送管理", "ok": True, "msg": "这个推送已关闭"}]
    if channel_ids:
        _push_record(title, content)
        _push_local.busy = True          # 里面再走 wecom_push 时不重复记
    try:
        return _send_to(channel_ids, title, content)
    finally:
        _push_local.busy = False


def _send_to(channel_ids, title, content):
    results = []
    apps = None
    hooks = {w["id"]: w for w in _webhooks()}
    for cid in channel_ids or []:
        if cid.startswith("wecom:"):
            name = cid[len("wecom:"):]
            if apps is None:
                apps = _wecom_apps()
            text = _full_text(title, content)
            try:
                if name in apps:
                    _send_wecom_app(apps[name], text)
                elif name == "默认" and _g.get("wecom_push"):
                    _g["wecom_push"](text)
                else:
                    raise RuntimeError("camera_config.py 里没有这个应用")
                results.append({"id": cid, "name": f"企业微信·{name}", "ok": True, "msg": ""})
            except Exception as e:
                results.append({"id": cid, "name": f"企业微信·{name}", "ok": False, "msg": str(e)[:200]})
        elif cid in hooks:
            w = hooks[cid]
            if not w.get("enabled", True):
                continue
            ok, err = _send_one_webhook(w, title, content)
            results.append({"id": cid, "name": w["name"], "ok": ok, "msg": err})
    for r in results:
        if not r["ok"]:
            log(f"推送到「{r['name']}」失败: {r['msg']}")
    return results


# ============================================================
# 定时规则
# ============================================================

def _render_vars(s, now=None):
    now = now or datetime.now()
    return (s.replace("{日期}", f"{now:%Y-%m-%d}")
             .replace("{月日}", f"{now.month}月{now.day}日")
             .replace("{几号}", str(now.day))
             .replace("{时间}", f"{now:%H:%M}")
             .replace("{星期}", WEEKDAYS[now.weekday()]))


def _rules():
    return _read_json(RULES_FILE, {"rules": []}).get("rules", [])


EVENT_TYPES = {
    "arrive": "有人到家", "leave": "有人出门", "first_home": "家里从没人变有人", "nobody": "家里没人了",
    "sensor_on": "自定义传感器触发", "sensor_off": "自定义传感器恢复",
    "zone_on": "区域有人了", "zone_off": "区域没人了", "device_zone": "设备进入区域",
    "virtual_on": "虚拟设备打开", "virtual_off": "虚拟设备关闭", "button": "虚拟按钮被按",
}
STEP_ACTIONS = ("message", "task", "cooker", "speak", "virtual")
VIRTUAL_OPS = ("on", "off", "toggle", "single", "double", "long")


def _clean_step(r, tasks, main=False):
    """一个动作:发消息 / 跑任务 / 电饭锅 / 音箱 / 虚拟设备。"""
    action = str(r.get("action") or "message")
    if action not in STEP_ACTIONS:
        raise ApiError("动作只能是发消息、跑任务、电饭锅、音箱或虚拟设备")
    task = str(r.get("task") or "")
    if action == "task" and task not in tasks:
        raise ApiError(f"没有叫「{task}」的任务")
    content = str(r.get("content") or "")[:2000]
    if action in ("message", "speak") and not content.strip():
        raise ApiError("消息内容不能为空" if action == "message" else "要念的内容不能为空")
    channels = [str(c) for c in (r.get("channels") or [])][:20]
    if action == "message" and not channels:
        raise ApiError("至少选一个推送渠道")
    vid = int(r.get("vid") or 0)
    vop = str(r.get("vop") or "on")
    if action == "virtual":
        if not vid:
            raise ApiError("选一个虚拟设备")
        if vop not in VIRTUAL_OPS:
            raise ApiError("虚拟设备的操作不对")
    return {
        "action": action,
        "title": str(r.get("title") or "")[:60],
        "content": content,
        "task": task if action == "task" else "",
        "channels": channels,
        "notify_result": bool(r.get("notify_result", True)),
        "cooker_to": str(r.get("cooker_to") or "")[:40] if action == "cooker" else "",
        "speak_lang": str(r.get("speak_lang") or "")[:10] if action == "speak" else "",
        "speak_sensor": (str(r.get("speak_sensor") or "") if str(r.get("speak_sensor") or "") in ("on", "off") else "")
                        if action == "speak" else "",
        "vid": vid if action == "virtual" else 0,
        "vop": vop if action == "virtual" else "",
    }


def _clean_rule(r):
    tasks = _g.get("TASKS", {})
    name = str(r.get("name") or "").strip()[:30]
    if not name:
        raise ApiError("名字不能为空")
    trigger = "event" if r.get("trigger") == "event" else "time"
    days = sorted({int(d) for d in (r.get("days") or []) if str(d).isdigit() and 1 <= int(d) <= 7})
    # 指定日期(比如 12-25、12-26、12-27 三天):只在这几天执行,星期不管
    dates = sorted({str(d) for d in (r.get("dates") or []) if re.fullmatch(r"\d{4}-\d{2}-\d{2}", str(d))})[:60]
    if dates:
        days = [1, 2, 3, 4, 5, 6, 7]
    if not days:
        raise ApiError("至少选一天")
    times = []
    event = {}
    if trigger == "time":
        raw_times = r.get("times") or [r.get("time")]
        ts = set()
        for t in raw_times:
            m = re.match(r"^(\d{1,2}):(\d{2})$", str(t or ""))
            if not m or int(m.group(1)) > 23 or int(m.group(2)) > 59:
                raise ApiError("时间格式要像 06:30")
            ts.add(f"{int(m.group(1)):02d}:{m.group(2)}")
        times = sorted(ts)[:12]
        if not times:
            raise ApiError("至少设一个时间")
    else:
        e = r.get("event") or {}
        et = str(e.get("type") or "")
        if et not in EVENT_TYPES:
            raise ApiError("选一个触发事件")
        event = {"type": et, "target": int(e.get("target") or 0), "zone": int(e.get("zone") or 0),
                 "press": str(e.get("press") or "") if str(e.get("press") or "") in ("single", "double", "long", "") else ""}
        if et in ("sensor_on", "sensor_off", "virtual_on", "virtual_off", "button") and not event["target"]:
            raise ApiError("选一个触发的设备")
        if et in ("zone_on", "zone_off", "device_zone") and not event["zone"]:
            raise ApiError("选一个区域")
    conds = []
    for c in (r.get("conds") or [])[:8]:
        k = int(c.get("kind") or 0)
        if 1 <= k <= 8:
            conds.append({"kind": k, "target": int(c.get("target") or 0), "zone": int(c.get("zone") or 0),
                          "neg": bool(c.get("neg"))})
    win_from = str(r.get("win_from") or "")
    win_to = str(r.get("win_to") or "")
    for w in (win_from, win_to):
        if w and not re.match(r"^\d{2}:\d{2}$", w):
            raise ApiError("时间段格式要像 22:00")
    main = _clean_step(r, tasks, main=True)
    then = [_clean_step(x, tasks) for x in (r.get("then") or [])[:8]]
    out = {
        "id": str(r.get("id") or "") or _new_id("rule"),
        "name": name,
        "enabled": bool(r.get("enabled", True)),
        "trigger": trigger,
        "time": times[0] if times else "",          # 老版本 App 只认这一个
        "times": times,
        "days": days,
        "dates": dates if trigger == "time" else [],
        "event": event,
        "conds": conds,
        "win_from": win_from if win_from and win_to else "",
        "win_to": win_to if win_from and win_to else "",
        "delay": max(0, min(3600, int(r.get("delay") or 0))) if trigger == "event" else 0,
        "cooldown": max(0, min(86400, int(r.get("cooldown") if r.get("cooldown") is not None else 60))) if trigger == "event" else 0,
        "then": then,
        "cloud": bool(r.get("cloud", False)) and trigger == "time" and main["action"] in ("message", "task"),
        "cloud_delay": min(max(int(r.get("cloud_delay") or 5), 2), 60),
    }
    out.update(main)
    return out


def _update_rule(rid, **fields):
    with _file_lock:
        doc = _read_json(RULES_FILE, {"rules": []})
        for r in doc.get("rules", []):
            if r.get("id") == rid:
                r.update(fields)
                _write_json(RULES_FILE, doc)
                return r
    return None


def rules_list(data):
    return {"rules": _rules()}


def rules_save(data):
    new = _clean_rule(data.get("rule") or {})
    with _file_lock:
        doc = _read_json(RULES_FILE, {"rules": []})
        rules = doc.get("rules", [])
        for i, old in enumerate(rules):
            if old.get("id") == new["id"]:
                for k in ("last_run", "last_ok", "last_msg"):     # 保留执行记录
                    if k in old:
                        new[k] = old[k]
                rules[i] = new
                break
        else:
            rules.append(new)
        doc["rules"] = rules
        _write_json(RULES_FILE, doc)
    cloud_dirty()
    log(f"保存规则「{new['name']}」{'、'.join(new['times']) or EVENT_TYPES.get(new['event'].get('type'), '')}")
    return {"rule": new}


def rules_delete(data):
    rid = str(data.get("id") or "")
    with _file_lock:
        doc = _read_json(RULES_FILE, {"rules": []})
        doc["rules"] = [r for r in doc.get("rules", []) if r.get("id") != rid]
        _write_json(RULES_FILE, doc)
    cloud_dirty()
    return {}


def rules_toggle(data):
    r = _update_rule(str(data.get("id") or ""), enabled=bool(data.get("enabled")))
    if not r:
        raise ApiError("找不到这条规则")
    cloud_dirty()
    return {"rule": r}


def rules_run(data):
    rid = str(data.get("id") or "")
    for r in _rules():
        if r.get("id") == rid:
            threading.Thread(target=fire_rule, args=(r, "手动"), daemon=True).start()
            return {"msg": f"「{r['name']}」已开始执行"}
    raise ApiError("找不到这条规则")


def _do_step(step, rule, now, how):
    """执行一个动作,返回 (ok, msg)。"""
    act = step.get("action")
    if act == "message":
        res = send_to(step["channels"], _render_vars(step.get("title", ""), now), _render_vars(step["content"], now),
                      source=f"rule:{rule.get('id')}")
        bad = [r for r in res if not r["ok"]]
        if how == "定时" and step is rule:
            done = [r["id"] for r in res if r["ok"]]
            if done:
                cloud_ack(_slot_id(rule, now), f"{now:%Y-%m-%d}", done)
        if not res:
            return False, "没有可用的推送渠道"
        if bad:
            return False, "；".join(f"{r['name']}: {r['msg']}" for r in bad)[:300]
        return True, f"已推送到 {len(res)} 个渠道"
    if act == "cooker":
        return _cooker_check(step.get("cooker_to") or "")
    if act == "speak":
        res = _speak_call({"from": "", "text": _render_vars(step.get("content", ""), now), "app": "sms",
                           "lang": step.get("speak_lang") or "", "sensor": step.get("speak_sensor") or ""},
                          "路由管家·自动化")
        return bool(res.get("ok")), str(res.get("msg") or "")[:300]
    if act == "virtual":
        op = step.get("vop") or "on"
        body = {"id": int(step.get("vid") or 0)}
        if op in ("single", "double", "long"):
            body["press"] = {"single": 0, "double": 1, "long": 2}[op]
        elif op == "toggle":
            body["toggle"] = True
        else:
            body["on"] = op == "on"
        r = _esp_post("/api/virtual/set", body)
        return True, r.get("msg") or "好了"
    x = dict(rule)
    x.update(step)
    return _run_task_and_wait(x, how if step is rule else "手动", now)


def fire_rule(rule, how="定时"):
    """执行一条规则(主动作 + 后面接着做的动作)。how: 定时 / 手动 / 事件说明。"""
    now = datetime.now()
    log(f"执行规则「{rule['name']}」({how})")
    results = []
    for i, step in enumerate([rule] + list(rule.get("then") or [])):
        try:
            ok, msg = _do_step(step, rule, now, how)
        except Exception as e:
            ok, msg = False, str(e)[:300]
            log(f"规则「{rule['name']}」第 {i + 1} 个动作出错: {e}")
        results.append((ok, msg))
    ok = all(r[0] for r in results)
    if len(results) == 1:
        msg = results[0][1]
    else:
        msg = "；".join(f"{i + 1}.{'✓' if r[0] else '✗'} {r[1]}" for i, r in enumerate(results))[:400]
    if how not in ("定时", "手动"):
        msg = f"[{how}] {msg}"[:400]
    _update_rule(rule["id"], last_run=f"{now:%Y-%m-%d %H:%M:%S}", last_ok=ok, last_msg=msg)


def _slot_id(rule, now):
    """云端打卡用的 id:规则 id@时间点"""
    return f"{rule['id']}@{rule.get('_slot') or f'{now:%H:%M}'}"


def _run_task_and_wait(rule, how="定时", now=None):
    name = rule["task"]
    tasks, trigger = _g["TASKS"], _g["trigger"]
    desc = tasks[name]["desc"]
    res = trigger(name, source="路由管家")
    if how == "定时" and (res.get("ok") or "正在跑" in str(res.get("msg", ""))):
        now = now or datetime.now()
        cloud_ack(_slot_id(rule, now), f"{now:%Y-%m-%d}", ["__run__"])
    if not res.get("ok"):
        if rule.get("notify_result") and rule.get("channels"):
            send_to(rule["channels"], f"⚠️ {desc} 没有执行", res.get("msg", ""), source=f"rule:{rule.get('id')}")
        return False, res.get("msg", "")

    # trigger 是后台跑的,这里等它跑完再报结果(最多 2 小时)
    started = time.time()
    time.sleep(2)
    while time.time() - started < 2 * 3600:
        with _g["_state_lock"]:
            st = dict(_g["_state"].get(name) or {})
        if not st.get("running"):
            break
        time.sleep(5)
    rc = st.get("returncode")
    mins = (time.time() - started) / 60
    ok = rc == 0
    msg = f"耗时 {mins:.1f} 分钟" if ok else f"退出码 {rc},耗时 {mins:.1f} 分钟"
    if rule.get("notify_result") and rule.get("channels"):
        send_to(rule["channels"], f"{'✅' if ok else '❌'} {desc} {'完成' if ok else '失败'}", msg, source=f"rule:{rule.get('id')}")
    return ok, msg


def rule_times(r):
    return r.get("times") or ([r["time"]] if r.get("time") else [])


def _due_rules(now):
    """现在这一分钟该跑、还没跑过的规则。"""
    hm, key = f"{now:%H:%M}", f"{now:%Y-%m-%d %H:%M}"
    due = []
    for r in _rules():
        if r.get("trigger") == "event":
            continue
        if not r.get("enabled", True) or hm not in rule_times(r):
            continue
        if now.isoweekday() not in r.get("days", []):
            continue
        if r.get("dates") and f"{now:%Y-%m-%d}" not in r["dates"]:
            continue                      # 指定日期的规则:今天不是那几天
        if _fired.get(r.get("id")) == key or str(r.get("last_run", "")).startswith(key):
            continue                      # 这一分钟已经跑过(服务重启也不会重复)
        _fired[r["id"]] = key
        r["_slot"] = hm                   # 这次是哪个时间点触发的(云端按时间点打卡)
        due.append(r)
    return due


def _fire_time_rule(r):
    """到点的规则:有条件的先看条件(例如「有人在家才播报」)。"""
    if r.get("conds"):
        ok, why = _rule_conds_ok(r)
        if not ok:
            now = datetime.now()
            _update_rule(r["id"], last_run=f"{now:%Y-%m-%d %H:%M:%S}", last_ok=True,
                         last_msg=why or "条件不满足,这次没做")
            return
    fire_rule(r, "定时")


def _scheduler_loop():
    log("定时调度已启动")
    while True:
        try:
            for r in _due_rules(datetime.now()):
                threading.Thread(target=_fire_time_rule, args=(r,), daemon=True).start()
        except Exception as e:
            log(f"调度出错: {e}")
        time.sleep(10 - (time.time() % 10) + 0.2)   # 对齐到每 10 秒检查一次


# ============================================================
# 其它查询
# ============================================================

def _read(path):
    try:
        with open(path, encoding="utf-8", errors="replace") as f:
            return f.read()
    except Exception:
        return ""


def ping(data):
    zone = ""
    try:
        zone = subprocess.run(["uci", "get", "system.@system[0].zonename"],
                              capture_output=True, text=True, timeout=5).stdout.strip()
    except Exception:
        pass
    up = _read("/proc/uptime").split()
    load = _read("/proc/loadavg").split()
    mem = {}
    for line in _read("/proc/meminfo").splitlines():
        k, _, v = line.partition(":")
        if k in ("MemTotal", "MemAvailable"):
            mem[k] = int(v.split()[0]) // 1024
    now = datetime.now()
    return {
        "version": VERSION,
        "time": f"{now:%Y-%m-%d %H:%M:%S}",
        "weekday": WEEKDAYS[now.weekday()],
        "zone": zone or time.strftime("%Z"),
        "uptime_h": round(float(up[0]) / 3600, 1) if up else None,
        "load": " ".join(load[:3]),
        "mem_total_mb": mem.get("MemTotal"),
        "mem_free_mb": mem.get("MemAvailable"),
        "lan_ok": _lan_health.get("ok"),
    }


def tasks_list(data):
    tasks = _g.get("TASKS", {})
    with _g["_state_lock"]:
        state = {k: dict(v) for k, v in _g["_state"].items()}
    items = []
    for name, t in tasks.items():
        st = state.get(name, {})
        items.append({
            "name": name,
            "desc": t.get("desc", name),
            "script": t.get("script", ""),
            "running": bool(st.get("running")),
            "started_at": st.get("started_at"),
            "finished_at": st.get("finished_at"),
            "returncode": st.get("returncode"),
            "source": st.get("source"),
        })
    return {"tasks": items}


def tasks_run(data):
    name = str(data.get("name") or "")
    res = _g["trigger"](name, source="mqtt")
    if not res.get("ok"):
        raise ApiError(res.get("msg", "触发失败"))
    return {"msg": res["msg"]}


CRON_OFF = "#RK-OFF "          # App 停用的行加这个前缀(注释掉),启用时去掉
CRON_FIELD = re.compile(r"^[0-9*/,\-]{1,40}$")
CRON_BACKUP = os.path.join(BASE_DIR, "crontab.bak")


def _expand_dow(dow):
    """cron 的星期字段 → [1..7](1=周一 7=周日)。看不懂返回 None。"""
    if dow == "*":
        return [1, 2, 3, 4, 5, 6, 7]
    days = set()
    for part in dow.split(","):
        m = re.match(r"^(\d)(?:-(\d))?$", part)
        if not m:
            return None
        a = int(m.group(1))
        b = int(m.group(2)) if m.group(2) else a
        if a > 7 or b > 7 or a > b:
            return None
        for d in range(a, b + 1):
            days.add(7 if d == 0 else d)
    return sorted(days)


def _parse_cron(m, h, dom, mon, dow):
    """把时间字段解析成 App 能编辑的形式。"""
    base = {"expr": " ".join([m, h, dom, mon, dow])}
    if dom == "*" and mon == "*" and m.isdigit():
        days = _expand_dow(dow)
        if h.isdigit() and days:
            return dict(base, mode="daily", time=f"{int(h):02d}:{int(m):02d}", days=days)
        if dow == "*" and (h == "*" or re.match(r"^\*/\d+$", h)):
            every = 1 if h == "*" else int(h[2:])
            return dict(base, mode="interval", every=every, minute=int(m))
    return dict(base, mode="custom")


def _describe_cron(m, h, dom, mon, dow):
    p = _parse_cron(m, h, dom, mon, dow)
    if p["mode"] == "daily":
        days = p["days"]
        if len(days) == 7:
            prefix = "每天"
        elif days == [1, 2, 3, 4, 5]:
            prefix = "工作日"
        elif days == [6, 7]:
            prefix = "周末"
        else:
            prefix = "每周" + "、".join("一二三四五六日"[d - 1] for d in days)
        return f"{prefix} {p['time']}"
    if p["mode"] == "interval":
        if p["every"] == 1:
            return f"每小时第 {p['minute']} 分"
        return f"每 {p['every']} 小时(第 {p['minute']} 分)"
    if m.startswith("*/") and h == "*" and dom == mon == dow == "*":
        return f"每 {m[2:]} 分钟"
    return p["expr"]


def _crontab_lines():
    r = subprocess.run(["crontab", "-l"], capture_output=True, text=True, timeout=5)
    if r.returncode != 0 and "no crontab" not in (r.stderr or "").lower():
        raise ApiError(f"读不到 crontab: {(r.stderr or '').strip()[:100]}")
    return r.stdout.splitlines()


def _split_cron(line):
    """一行 crontab → (是否启用, [5 个时间字段], 命令)。不是任务行返回 None。"""
    s = line.strip()
    enabled = True
    if s.startswith(CRON_OFF):
        enabled = False
        s = s[len(CRON_OFF):].strip()
    elif not s or s.startswith("#"):
        return None
    parts = s.split(None, 5)
    if len(parts) < 6 or not all(CRON_FIELD.match(f) for f in parts[:5]):
        return None
    return enabled, parts[:5], parts[5]


def cron_list(data):
    try:
        lines = _crontab_lines()
    except ApiError:
        raise
    except Exception as e:
        raise ApiError(f"读不到 crontab: {e}")
    items = []
    for line in lines:
        sp = _split_cron(line)
        if not sp:
            continue
        enabled, fields, cmd = sp
        scripts = re.findall(r"([\w\-]+\.(?:py|sh))", cmd)
        items.append(dict(_parse_cron(*fields),
                          when=_describe_cron(*fields),
                          what=scripts[0] if scripts else cmd[:60],
                          command=cmd,
                          enabled=enabled,
                          raw=line.strip()))
    return {"cron": items}


def cron_save(data):
    """只改时间和启用状态,命令原样保留。用 raw(原来那一行)定位。"""
    raw = str(data.get("raw") or "").strip()
    expr = str(data.get("expr") or "").split()
    enabled = bool(data.get("enabled", True))
    if len(expr) != 5 or not all(CRON_FIELD.match(f) for f in expr):
        raise ApiError("时间格式不对,要 5 段,比如 30 6 * * *")
    m, h = expr[0], expr[1]
    if m.isdigit() and int(m) > 59 or h.isdigit() and int(h) > 23:
        raise ApiError("时间超出范围")
    with _file_lock:
        lines = _crontab_lines()
        for i, line in enumerate(lines):
            if line.strip() != raw:
                continue
            sp = _split_cron(line)
            if not sp:
                break
            new = " ".join(expr) + " " + sp[2]
            if not enabled:
                new = CRON_OFF + new
            lines[i] = new
            try:
                with open(CRON_BACKUP, "w", encoding="utf-8") as f:
                    f.write("\n".join(_crontab_lines()) + "\n")
            except Exception:
                pass
            r = subprocess.run(["crontab", "-"], input="\n".join(lines) + "\n",
                               capture_output=True, text=True, timeout=5)
            if r.returncode != 0:
                raise ApiError(f"写入 crontab 失败: {(r.stderr or '').strip()[:100]}")
            # OpenWrt 的 crond 改完重启一下最稳
            try:
                subprocess.run(["/etc/init.d/cron", "restart"], capture_output=True, timeout=10)
            except Exception as e:
                log(f"重启 cron 失败(改动已写入): {e}")
            log(f"修改定时任务: {sp[2][:50]} → {' '.join(expr)}{'' if enabled else '(停用)'}")
            return cron_list({})
    raise ApiError("没找到这一行,crontab 可能被改过了,下拉刷新再试")


def log_tail(data):
    n = max(1, min(int(data.get("n") or 80), 300))
    path = _g.get("LOG_FILE", "/root/task_trigger.log")
    lines = _read(path).splitlines()[:n]       # task_trigger 的日志新的在最上面
    return {"lines": lines}


# ============================================================
# 脚本参数(只改指定的变量,不能改代码)
# ============================================================
#
# 想在 App 里改别的变量,照着格式往这里加一条就行:
#   type: str 文本 / url 网址(没写 http 会自动补 https://) / secret 密码(App 里不显示原值) / int 整数 / float 小数
# 只认文件顶格写的 `变量名 = 值` 这一行,函数里面的同名变量不会动。

SCRIPT_SETTINGS = [
    {"group": "Emby 保活", "file": "/root/emby/emby_keepalive.py", "items": [
        {"var": "SERVER_URL", "label": "服务器地址", "type": "url",
         "note": "要带 https://,比如 https://emby.example.com:443(没写会自动补上)"},
        {"var": "USERNAME", "label": "用户名", "type": "str"},
        {"var": "PASSWORD", "label": "密码", "type": "secret"},
    ]},
    {"group": "贴吧签到", "file": "/root/tieba/tieba_sign.py", "items": [
        {"var": "BDUSS", "label": "BDUSS", "type": "secret",
         "note": "多个账号用 # 隔开。如果 /root/tieba/.env 里也写了 TIEBA_BDUSS,以 .env 为准"},
    ]},
    {"group": "CFST 测速", "file": "/root/cfst/cfst_auto_speedtest.py", "items": [
        {"var": "SPEED_THRESHOLD_MBPS", "label": "速度阈值(MB/s)", "type": "float",
         "note": "低于这个速度的 IP 不算合格"},
    ]},
]

BACKUP_DIR = os.path.join(BASE_DIR, "backups")
BACKUP_KEEP = 10


def _assign_re(var):
    return re.compile(r"^(" + re.escape(var) + r")[ \t]*=[ \t]*(.*)$", re.M)


def _parse_rhs(rhs):
    """取出 `= ` 右边的值和行尾注释。返回 (值, 注释) ,解析不了返回 (None, "")。"""
    rhs = rhs.rstrip()
    try:
        return ast.literal_eval(rhs), ""
    except Exception:
        pass
    # 可能带了行尾注释:从右往左找 #,前半段能解析就算
    idx = rhs.rfind("#")
    while idx > 0:
        try:
            return ast.literal_eval(rhs[:idx].rstrip()), rhs[idx:]
        except Exception:
            idx = rhs.rfind("#", 0, idx)
    return None, ""


def _mask(v):
    s = str(v or "")
    if not s:
        return ""
    return "•" * min(8, len(s)) + (s[-2:] if len(s) > 6 else "")


def _find_setting(path, var):
    for g in SCRIPT_SETTINGS:
        if g["file"] == path:
            for it in g["items"]:
                if it["var"] == var:
                    return g, it
    raise ApiError("这个参数不在可修改列表里")


def _group_state(g):
    path = g["file"]
    out = {"group": g["group"], "file": path, "exists": os.path.exists(path),
           "backups": len(_backups(path)), "items": []}
    src = _read(path) if out["exists"] else ""
    for it in g["items"]:
        m = _assign_re(it["var"]).search(src)
        val = _parse_rhs(m.group(2))[0] if m else None
        found = m is not None and val is not None
        item = {"var": it["var"], "label": it["label"], "type": it["type"],
                "note": it.get("note", ""), "found": found}
        if it["type"] == "secret":
            item["value"] = _mask(val) if found else ""
            item["is_set"] = bool(val)
        else:
            item["value"] = "" if val is None else str(val)
        out["items"].append(item)
    return out


def _backups(path):
    name = os.path.basename(path)
    try:
        files = [f for f in os.listdir(BACKUP_DIR) if f.startswith(name + ".")]
    except FileNotFoundError:
        return []
    return sorted(files, reverse=True)


def _write_script(path, src):
    """先检查语法,备份旧文件,再原子替换(保留权限)。"""
    try:
        compile(src, path, "exec")
    except SyntaxError as e:
        raise ApiError(f"改完语法检查没通过,没有保存: {e.msg}(第 {e.lineno} 行)")
    os.makedirs(BACKUP_DIR, exist_ok=True)
    name = os.path.basename(path)
    shutil.copy2(path, os.path.join(BACKUP_DIR, f"{name}.{datetime.now():%Y%m%d%H%M%S%f}"))
    for old in _backups(path)[BACKUP_KEEP:]:
        try:
            os.remove(os.path.join(BACKUP_DIR, old))
        except Exception:
            pass
    tmp = path + ".rktmp"
    with open(tmp, "w", encoding="utf-8") as f:
        f.write(src)
    shutil.copymode(path, tmp)
    os.replace(tmp, path)


def settings_list(data):
    return {"groups": [_group_state(g) for g in SCRIPT_SETTINGS]}


def settings_save(data):
    path, var = str(data.get("file") or ""), str(data.get("var") or "")
    g, it = _find_setting(path, var)
    raw = data.get("value")
    t = it["type"]
    try:
        if t == "int":
            literal = str(int(str(raw).strip()))
        elif t == "float":
            literal = repr(float(str(raw).strip()))
        else:
            v = str(raw if raw is not None else "")
            if "\n" in v or "\r" in v:
                raise ApiError("不能包含换行")
            if len(v) > 2000:
                raise ApiError("太长了")
            if t == "url":
                v = v.strip()
                if not re.match(r"^https?://", v, re.I):
                    v = "https://" + v
                if not re.match(r"^https?://[^\s/]+", v, re.I) or re.search(r"\s", v):
                    raise ApiError("网址格式不对,比如 https://emby.example.com:443")
            literal = repr(v)          # 写成合法的 Python 字符串,不会变成代码
    except (TypeError, ValueError):
        raise ApiError("要填数字")
    with _file_lock:
        if not os.path.exists(path):
            raise ApiError(f"路由器上没有 {path}")
        src = _read(path)
        matches = list(_assign_re(var).finditer(src))
        if len(matches) != 1:
            raise ApiError(f"在脚本里找到 {len(matches)} 处 {var} =,没法确定改哪一行")
        m = matches[0]
        old_val, comment = _parse_rhs(m.group(2))
        if old_val is None:
            raise ApiError(f"{var} 那一行不是简单的值,没法自动改")
        line = f"{var} = {literal}" + (f"  {comment}" if comment else "")
        new_src = src[:m.start()] + line + src[m.end():]
        _write_script(path, new_src)
    log(f"修改参数: {g['group']} {it['label']}")
    return _group_state(g)


def settings_undo(data):
    path = str(data.get("file") or "")
    g = next((x for x in SCRIPT_SETTINGS if x["file"] == path), None)
    if not g:
        raise ApiError("这个文件不在可修改列表里")
    with _file_lock:
        baks = _backups(path)
        if not baks:
            raise ApiError("没有可以恢复的备份")
        src = os.path.join(BACKUP_DIR, baks[0])
        tmp = path + ".rktmp"
        shutil.copy2(src, tmp)
        os.replace(tmp, path)
        os.remove(src)                 # 恢复用掉的这份备份删掉,再点一次就回到更早的版本
    log(f"恢复参数: {g['group']} → {baks[0]}")
    return _group_state(g)


# ============================================================
# 云端兜底(Cloudflare Worker)
# ============================================================
#
# 路由器做三件事:
#   同步 —— 规则 / 渠道有改动才把整份清单传给 Worker(另外每天保底一次)
#   打卡 —— 定时规则推送成功后告诉 Worker「这条今天已发」(失败的渠道不打卡,Worker 会补)
#   心跳 —— 报平安:Worker 1.5 起一小时一次,更老的 Worker 还是 5 分钟一次
# 打卡失败会放进队列,每 30 秒重试,30 分钟内都会继续试。
# Cloudflare 免费版 KV 每天只能写 1000 次,上面每一次都算一次写,所以能省就省。

OFFLINE_MIN = 70            # 心跳一小时一次,离线判定最短 70 分钟

_cloud_lock = threading.Lock()
_cloud_state = {"dirty": True, "last_sync": None, "last_sync_ok": None, "last_beat": None, "last_error": ""}


def _cloud_cfg():
    c = _read_json(CLOUD_FILE, {})
    c.setdefault("url", "")
    c.setdefault("key", "")
    c.setdefault("fallback", "")
    c.setdefault("offline_enabled", False)
    c.setdefault("offline_channels", [])
    c.setdefault("offline_after", OFFLINE_MIN)
    return c


def _cloud_on(c=None):
    c = c or _cloud_cfg()
    return bool(c.get("url") and c.get("key"))


def _cloud_req(path, body=None, c=None):
    import requests
    c = c or _cloud_cfg()
    url = c["url"].rstrip("/") + path
    headers = {"Authorization": f"Bearer {c['key']}"}
    if body is None:
        r = requests.get(url, headers=headers, timeout=12)
    else:
        r = requests.post(url, json=body, headers=headers, timeout=12)
    try:
        j = r.json()
    except Exception:
        raise RuntimeError(f"HTTP {r.status_code},返回的不是 JSON(地址对吗?)")
    if not j.get("ok"):
        raise RuntimeError(j.get("msg") or f"HTTP {r.status_code}")
    return j


def cloud_dirty():
    _cloud_state["dirty"] = True


def _cloud_payload(c):
    hooks = {w["id"]: w for w in _webhooks()}
    wecom = {}
    for name, a in _wecom_apps().items():
        wecom[name] = {"corpid": a.get("corpid"), "secret": a.get("secret"),
                       "agentid": a.get("agentid"), "touser": a.get("touser", "@all")}
    rules = []
    for r in _rules():
        if r.get("trigger") == "event":
            continue                      # 事件规则云端替不了
        x = {k: r.get(k) for k in ("id", "name", "enabled", "time", "days", "action", "title",
                                   "content", "task", "channels", "cloud", "cloud_delay")}
        x["times"] = rule_times(r)
        if r.get("dates"):
            x["dates"] = r["dates"]
            if not _ver_ge(_cloud_state.get("worker_ver") or "", "1.3"):
                x["cloud"] = False        # 老 Worker 不认日期,会每天都发:先不让它兜底
        rules.append(x)
    return {
        "rules": rules,
        "webhooks": hooks,
        "wecom": wecom,
        "fallback": c.get("fallback", ""),
        "offline": {"enabled": bool(c.get("offline_enabled")),
                    "channels": c.get("offline_channels", []),
                    "after_min": max(int(c.get("offline_after") or OFFLINE_MIN), OFFLINE_MIN)},
    }


def cloud_sync(c=None):
    c = c or _cloud_cfg()
    if not _cloud_on(c):
        return False
    try:
        j = _cloud_req("/sync", _cloud_payload(c), c)
        wv = str(j.get("version") or "")
        if wv and wv != _cloud_state.get("worker_ver"):
            first = not _cloud_state.get("worker_ver")
            _cloud_state["worker_ver"] = wv
            if first and _ver_ge(wv, "1.3") and any(r.get("dates") for r in _rules()):
                threading.Timer(3, cloud_sync).start()      # 知道 Worker 认日期了,带上日期规则再同步一次
        _cloud_state.update(dirty=False, last_sync=f"{datetime.now():%Y-%m-%d %H:%M:%S}",
                            last_sync_ok=True, last_error="")
        return True
    except Exception as e:
        _cloud_state.update(last_sync_ok=False, last_error=f"同步失败: {e}"[:200])
        log(f"云端同步失败: {e}")
        return False


def _queue_load():
    return _read_json(CLOUD_QUEUE_FILE, [])


def _queue_save(q):
    try:
        _write_json(CLOUD_QUEUE_FILE, q)
    except Exception:
        pass


def cloud_ack(rule_id, date, channels):
    if not _cloud_on():
        return
    with _cloud_lock:
        q = _queue_load()
        q.append({"rule": rule_id, "date": date, "channels": channels, "t": time.time()})
        _queue_save(q)
    threading.Thread(target=_flush_queue, daemon=True).start()


def _flush_queue():
    with _cloud_lock:
        q = _queue_load()
        if not q:
            return
        c = _cloud_cfg()
        left = []
        for item in q:
            if time.time() - item.get("t", 0) > 30 * 60:
                log(f"打卡 30 分钟都没成功,放弃: {item.get('rule')}")
                continue
            try:
                _cloud_req("/ack", {"date": item["date"], "rule": item["rule"],
                                    "channels": item["channels"]}, c)
                # 旧版 Worker(1.0)只认「规则 id」不认「id@时间」,两种都打一遍,
                # 不然旧 Worker 永远等不到打卡,每次都误发兜底;1.1 起都认,打一遍就够(省一次写)
                base = str(item["rule"]).split("@")[0]
                if base != item["rule"] and not _ver_ge(_cloud_state.get("worker_ver") or "", "1.1"):
                    _cloud_req("/ack", {"date": item["date"], "rule": base,
                                        "channels": item["channels"]}, c)
                _cloud_state["last_ack"] = f"{datetime.now():%Y-%m-%d %H:%M:%S} {item['rule']}"
            except Exception as e:
                _cloud_state["last_error"] = f"打卡失败: {e}"[:200]
                left.append(item)
        _queue_save(left)


def _beat_every():
    """Worker 1.5 起心跳一小时一次;老 Worker 离线判定按 5 分钟算,还得 5 分钟一次。"""
    return 3600 if _ver_ge(_cloud_state.get("worker_ver") or "", "1.5") else 300


def _cloud_beat(c):
    every = _beat_every()
    j = _cloud_req("/beat", {"every": every}, c)
    _cloud_state["last_beat"] = f"{datetime.now():%Y-%m-%d %H:%M:%S}"
    wv = str(j.get("version") or "")
    if wv:
        _cloud_state["worker_ver"] = wv       # Worker 重新部署后,下一次心跳就知道了
    return every


def _cloud_loop():
    last_beat = 0
    last_sync = 0
    every = 300
    while True:
        try:
            c = _cloud_cfg()
            if _cloud_on(c):
                now = time.time()
                if _cloud_state["dirty"] or now - last_sync > 86400:
                    if cloud_sync(c):
                        last_sync = now
                if now - last_beat >= every:
                    try:
                        every = _cloud_beat(c)
                        last_beat = now
                    except Exception as e:
                        _cloud_state["last_error"] = f"心跳失败: {e}"[:200]
                        last_beat = now - every + 60   # 1 分钟后再试
                _flush_queue()
        except Exception as e:
            log(f"云端线程出错: {e}")
        time.sleep(30)


def _mask_key(k):
    return (k[:4] + "…" + k[-4:]) if len(k) > 10 else ("已设置" if k else "")


def cloud_get(data):
    c = _cloud_cfg()
    return {
        "url": c["url"],
        "key_set": bool(c["key"]),
        "key_masked": _mask_key(c["key"]),
        "fallback": c["fallback"],
        "offline_enabled": bool(c["offline_enabled"]),
        "offline_channels": c["offline_channels"],
        "offline_after": max(int(c["offline_after"] or OFFLINE_MIN), OFFLINE_MIN),
        "last_sync": _cloud_state["last_sync"],
        "last_sync_ok": _cloud_state["last_sync_ok"],
        "last_beat": _cloud_state["last_beat"],
        "last_error": _cloud_state["last_error"],
        "pending_acks": len(_queue_load()),
        "last_ack": _cloud_state.get("last_ack", ""),
    }


def cloud_save(data):
    c = _cloud_cfg()
    url = str(data.get("url") or "").strip().rstrip("/")
    if url and not re.match(r"^https?://", url, re.I):
        url = "https://" + url
    if url and not re.match(r"^https?://[^\s/]+", url):
        raise ApiError("Worker 地址格式不对,比如 https://rk.example.com")
    c["url"] = url
    key = str(data.get("key") or "").strip()
    if key:                                   # 留空表示不改
        if len(key) < 16:
            raise ApiError("密钥太短,至少 16 位(可以在 App 里点「生成」)")
        c["key"] = key
    c["fallback"] = str(data.get("fallback") or "")
    c["offline_enabled"] = bool(data.get("offline_enabled"))
    c["offline_channels"] = [str(x) for x in (data.get("offline_channels") or [])][:10]
    c["offline_after"] = min(max(int(data.get("offline_after") or OFFLINE_MIN), OFFLINE_MIN), 360)
    with _file_lock:
        _write_json(CLOUD_FILE, c)
    try:
        os.chmod(CLOUD_FILE, 0o600)
    except Exception:
        pass
    cloud_dirty()
    log("云端兜底设置已保存")
    return cloud_get({})


def cloud_test(data):
    c = _cloud_cfg()
    if not _cloud_on(c):
        raise ApiError("先填好 Worker 地址和密钥并保存")
    try:
        p = _cloud_req("/ping", None, c)
    except Exception as e:
        raise ApiError(f"连不上 Worker: {e}")
    ok = cloud_sync(c)
    try:
        _cloud_beat(c)
    except Exception:
        pass
    return {"msg": f"连接正常(Worker v{p.get('version')}),{'规则已同步' if ok else '但同步失败:' + _cloud_state['last_error']}"}


WORKER_LATEST = "1.5"      # 仓库里 cloud/worker.js 的版本


def _ver_ge(a, b):
    try:
        return tuple(int(x) for x in str(a).split(".")) >= tuple(int(x) for x in str(b).split("."))
    except Exception:
        return False


def cloud_status(data):
    c = _cloud_cfg()
    if not _cloud_on(c):
        raise ApiError("还没设置云端兜底")
    try:
        j = _cloud_req("/status", None, c)
    except Exception as e:
        raise ApiError(f"连不上 Worker: {e}")
    return {"beat": j.get("beat"), "synced_at": j.get("synced_at"), "rules": j.get("rules", 0),
            "log": j.get("log", []), "version": str(j.get("version") or ""),
            "latest": WORKER_LATEST}


# ============================================================
# 在家检测(ESP32「阿波在家」)
# ============================================================
#
# ESP32 在内网开了 http://<IP>/api/... 管理接口,路由器替 App 转发,
# 所以在外面用 4G 也能看谁在家、录入设备、改名字。
# ESP32 的地址自动从 DHCP 租约里找(主机名带 esp32 / abo / presence),
# 找不到可以在 App 里手动填;ESP32 设了网页密码的也在 App 里填。

PRESENCE_FILE = os.path.join(BASE_DIR, "presence.json")
PRESENCE_BRIDGE_STATE = "/tmp/abo_presence/state.json"
_presence_cache = {"host": "", "at": 0}
# 上次连上 ESP32 用的地址存到文件里:路由器重启后 DHCP 分配表(/tmp)是空的,先试这个地址就能马上连上
PRESENCE_HOST_FILE = os.path.join(BASE_DIR, "presence_host.json")
try:
    _presence_cache["host"] = str(_read_json(PRESENCE_HOST_FILE, {}).get("host") or "")
except Exception:
    pass
_presence_lock = threading.Lock()
_no_proxy = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def _presence_cfg():
    c = _read_json(PRESENCE_FILE, {})
    return {"host": str(c.get("host") or "").strip(), "pass": str(c.get("pass") or "")}


def _esp_http(host, path, body=None, timeout=6):
    c = _presence_cfg()
    url = f"http://{host}{path}"
    data = None if body is None else json.dumps(body, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(url, data=data, method="GET" if body is None else "POST")
    if data is not None:
        req.add_header("Content-Type", "application/json")
    if c["pass"]:
        tok = base64.b64encode(f"admin:{c['pass']}".encode()).decode()
        req.add_header("Authorization", "Basic " + tok)
    try:
        with _no_proxy.open(req, timeout=timeout) as r:
            raw = r.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        if e.code == 401:
            raise ApiError("ESP32 设了网页密码,在「在家」页的设置里填上")
        raw = e.read().decode("utf-8", "replace")
    try:
        return json.loads(raw)
    except Exception:
        raise ApiError("ESP32 返回的数据看不懂")


def _presence_candidates():
    out = []
    c = _presence_cfg()
    if c["host"]:
        out.append(c["host"])                  # 填了固定地址先试它,连不上再照旧找
    if _presence_cache["host"] and _presence_cache["host"] not in out:
        out.append(_presence_cache["host"])
    try:
        with open("/tmp/dhcp.leases", encoding="utf-8", errors="ignore") as f:
            for line in f:
                parts = line.split()
                if len(parts) >= 4:
                    ip, name = parts[2], parts[3].lower()
                    if any(k in name for k in ("esp32", "abo", "presence")) and ip not in out:
                        out.append(ip)
    except Exception:
        pass
    for h in ("abo-presence.lan", "abo-presence.local"):
        if h not in out:
            out.append(h)
    return out


def _esp_host():
    """返回能连上的 ESP32 地址,顺便把 /api/state 的结果带回来,省一次请求。"""
    errs = []
    for h in _presence_candidates():
        try:
            st = _esp_http(h, "/api/state", timeout=4)
            if isinstance(st, dict) and "people" in st and "node" in st:
                if h != _presence_cache["host"] and re.match(r"^\d+\.\d+\.\d+\.\d+$", h):
                    try:
                        _write_json(PRESENCE_HOST_FILE, {"host": h})
                    except Exception:
                        pass
                _presence_cache["host"] = h
                _presence_cache["at"] = time.time()
                return h, st
        except ApiError:
            raise
        except Exception as e:
            errs.append(f"{h}: {e.__class__.__name__}")
    if _presence_cfg()["host"]:
        raise ApiError(f"连不上 ESP32(先试了 {_presence_cfg()['host']},也在网络里找过)。看看板子是不是断电、断网")
    raise ApiError("找不到 ESP32。确认它通电、连上了 Wi-Fi(灯是绿色或青色),或者在设置里手动填它的 IP")


def _esp_post(path, body):
    with _presence_lock:
        host = _presence_cache["host"] or _esp_host()[0]
        try:
            r = _esp_http(host, path, body)
        except ApiError:
            raise
        except Exception:
            # 地址可能变了:重新找一次再试
            _presence_cache["host"] = ""
            host = _esp_host()[0]
            r = _esp_http(host, path, body)
    if not isinstance(r, dict) or not r.get("ok"):
        raise ApiError((r or {}).get("msg") or "ESP32 没有执行成功")
    return {"msg": r.get("msg") or "好了", "reboot": bool(r.get("reboot"))}


def presence_state(data):
    with _presence_lock:
        host, st = _esp_host()
    st["host"] = host
    st["auto_host"] = not _presence_cfg()["host"]
    b = _read_json(PRESENCE_BRIDGE_STATE, {})
    age = int(time.time() - b["updated"]) if b.get("updated") else -1
    st["bridge"] = {"ok": 0 <= age < 600, "age": age}
    return st


def presence_person(data):
    name = str(data.get("name") or "").strip()[:20]
    rule = max(0, min(2, int(data.get("rule") or 0)))
    return _esp_post("/api/person", {"id": int(data.get("id") or 0), "name": name, "rule": rule,
                                     "main": int(data.get("main") or 0)})


def presence_order(data):
    body = {}
    for k in ("people", "devices"):
        if isinstance(data.get(k), list):
            body[k] = [int(x) for x in data[k]][:64]
    if not body:
        raise ApiError("没有要排的")
    return _esp_post("/api/order", body)


def presence_person_del(data):
    return _esp_post("/api/person/del", {"id": int(data.get("id") or 0)})


def presence_device(data):
    body = {
        "id": int(data.get("id") or 0),
        "person": int(data.get("person") or 0),
        "name": str(data.get("name") or "").strip()[:20],
        "type": str(data.get("type") or "watch"),
        "ip": str(data.get("ip") or "").strip()[:40],
    }
    if data.get("irk"):
        body["irk"] = str(data.get("irk")).strip()
    return _esp_post("/api/device", body)


def presence_device_del(data):
    return _esp_post("/api/device/del", {"id": int(data.get("id") or 0)})


def presence_enroll(data):
    return _esp_post("/api/enroll", {"person": int(data.get("person") or 0),
                                     "type": str(data.get("type") or "watch"),
                                     "name": str(data.get("name") or "").strip()[:20]})


def presence_enroll_cancel(data):
    return _esp_post("/api/enroll/cancel", {})


def presence_settings(data):
    body = {}
    if "away" in data:
        body["away"] = max(0, min(3600, int(data["away"])))
    if "hold" in data:
        body["hold"] = max(0, min(7200, int(data["hold"])))
    if "door" in data:
        body["door"] = max(0, min(255, int(data["door"])))
    if "dw" in data:
        body["dw"] = max(60, min(3600, int(data["dw"])))
    if "dm" in data:
        body["dm"] = max(0, min(43200, int(data["dm"])))
    if "zh" in data:
        body["zh"] = max(0, min(600, int(data["zh"])))
    if "zs" in data:
        body["zs"] = max(5, min(600, int(data["zs"])))
    if "scan" in data:
        body["scan"] = max(0, min(2, int(data["scan"])))
    # 高级设置(和 ESP32 网页上的一样)
    for k, n in (("mh", 64), ("mu", 64), ("mw", 64), ("pre", 32), ("wp", 64)):
        if k in data:
            body[k] = str(data[k])[:n]
    if "mp" in data:
        body["mp"] = max(1, min(65535, int(data["mp"])))
    if "lp" in data:
        body["lp"] = max(0, min(48, int(data["lp"])))
    if "wp" in body and body["wp"] == " ":
        body["wp"] = ""
    if "rssi" in data:
        body["rssi"] = max(-110, min(-30, int(data["rssi"])))
    if "lb" in data:
        body["lb"] = max(0, min(100, int(data["lb"])))
    if "lat" in data and "lon" in data:
        body["lat"] = max(-66.0, min(66.0, float(data["lat"])))
        body["lon"] = max(-180.0, min(180.0, float(data["lon"])))
    if not body:
        raise ApiError("没有要改的")
    r = _esp_post("/api/settings", body)
    if "wp" in body:            # 改了 ESP32 网页密码,路由器这边也跟着换,不然下次连不上
        c = _read_json(PRESENCE_FILE, {})
        c["pass"] = body["wp"]
        _write_json(PRESENCE_FILE, c)
    return r


def presence_virtual(data):
    t = str(data.get("type") or "switch")
    if t not in ("switch", "outlet", "light", "occupancy", "contact", "motion", "button"):
        raise ApiError("类型不对")
    return _esp_post("/api/virtual", {"id": int(data.get("id") or 0), "name": str(data.get("name") or "").strip()[:24],
                                      "type": t, "auto_off": max(0, min(65535, int(data.get("auto_off") or 0))),
                                      "persist": data.get("persist", True) is not False})


def presence_virtual_del(data):
    return _esp_post("/api/virtual/del", {"id": int(data.get("id") or 0)})


def presence_virtual_set(data):
    body = {"id": int(data.get("id") or 0)}
    if "press" in data:
        body["press"] = max(0, min(2, int(data["press"])))
    elif data.get("toggle"):
        body["toggle"] = True
    else:
        body["on"] = bool(data.get("on"))
    return _esp_post("/api/virtual/set", body)


# ---------- 米家蓝牙门窗传感器:从小米账号里找设备、拿解密钥(bindkey),交给 ESP32 自己收广播 ----------

def _mi_cloud(fn):
    sp = _g.get("_speak")
    if sp is None or not hasattr(sp, "_account"):
        raise ApiError("小米账号模块没加载(speak.py)")
    import asyncio
    _mi_patch_lib()

    async def run():
        from aiohttp import ClientSession
        from miservice import MiIOService
        async with ClientSession() as s:
            return await fn(MiIOService(sp._account(s)))

    last = None
    for i in range(2):
        try:
            return asyncio.run(run())
        except ApiError:
            raise
        except Exception as e:
            last = e
            log(f"[小米账号] 米家设备列表第 {i + 1} 次失败: {e}")
            if i == 0:
                # 米家设备(xiaomiio)的云端令牌可能早过期了(平时只用小爱那套):清掉旧令牌,用 passToken 重新换再试
                try:
                    bak = _read_json(_mi_token_path() + ".bak", {})
                    cur = _read_json(_mi_token_path(), {})
                    src = cur if cur.get("passToken") else bak
                    if src.get("passToken"):
                        _write_json(_mi_token_path(), {k: src[k] for k in ("deviceId", "userId", "passToken") if src.get(k)})
                except Exception:
                    pass
                time.sleep(1)
    msg = str(last)
    if "Login failed" in msg or "401" in msg:
        _mi_set_state(False, msg, "米家设备")
        raise ApiError("小米账号登录失效了:先去 设置 → 小米账号,用「让路由器自己登录」重新登录一次,再回来添加")
    raise ApiError(f"小米云端查不了:{msg[:120]}")


def _mi_ble_list(io_devs):
    out = []
    for d in io_devs or []:
        model = str(d.get("model") or "")
        name = str(d.get("name") or "")
        if "magnet" in model or "门窗" in name:
            mac = ""
            for k in ("mac", "bt_mac", "bssid"):
                v = str(d.get(k) or "").strip().upper().replace("-", ":")
                if re.fullmatch(r"[0-9A-F]{12}", v):
                    v = ":".join(v[i:i + 2] for i in range(0, 12, 2))
                if re.fullmatch(r"[0-9A-F]{2}(:[0-9A-F]{2}){5}", v) and v != "00:00:00:00:00:00":
                    mac = v
                    break
            out.append({"did": str(d.get("did") or ""), "name": name, "model": model, "mac": mac})
    return out


def presence_mi_cloud(data):
    """列出小米账号里的门窗传感器(米家门窗传感器 2 是蓝牙的,型号 isa.magnet.dw2hl)。"""
    async def fn(io):
        return await io.device_list()
    return {"devices": _mi_ble_list(_mi_cloud(fn))}


def presence_mi_add(data):
    did = str(data.get("did") or "")
    if not did:
        raise ApiError("没选设备")

    async def fn(io):
        devs = _mi_ble_list(await io.device_list())
        dev = next((x for x in devs if x["did"] == did), None)
        if not dev:
            raise ApiError("小米账号里找不到这个设备")
        if dev["model"].startswith("lumi."):
            raise ApiError("这是绿米 Zigbee 款,不发蓝牙广播,ESP32 收不到(它要走绿米网关)")
        r = await io.miio_request("/v2/device/blt_get_beaconkey", {"did": did, "pdid": 1})
        key = str((r or {}).get("beaconkey") or "") if isinstance(r, dict) else ""
        return dev, key

    dev, key = _mi_cloud(fn)
    if not re.fullmatch(r"[0-9a-fA-F]{32}", key or ""):
        raise ApiError("小米云端没给出这个设备的解密钥(bindkey),它可能不是蓝牙加密广播的型号")
    # 小米云端经常不给蓝牙款的地址:那就不给,ESP32 收到广播时用 bindkey 能解开的就是它,自己记下地址
    name = str(data.get("name") or dev["name"] or "门窗传感器").strip()[:24]
    log(f"[在家] 添加米家门窗传感器「{name}」{(dev['mac'][:8] + '…') if dev['mac'] else '(地址待认)'}")
    try:
        return _esp_post("/api/mi", {"id": 0, "name": name, "mac": dev["mac"], "key": key,
                                     "door": bool(data.get("door"))})
    except ApiError as e:
        if not dev["mac"] and "蓝牙地址" in str(e):
            raise ApiError("小米云端没给这个设备的蓝牙地址,要 ESP32 自己认:先把 ESP32 固件升级到 1.6.1(在家 → 进阶 → 固件升级)")
        raise


def presence_mi_edit(data):
    body = {"id": int(data.get("id") or 0), "name": str(data.get("name") or "").strip()[:24]}
    if "door" in data:
        body["door"] = bool(data.get("door"))
    return _esp_post("/api/mi", body)


def presence_mi_del(data):
    return _esp_post("/api/mi/del", {"id": int(data.get("id") or 0)})


def presence_unpair(data):
    return _esp_post("/api/unpair", {})


def presence_wifireset(data):
    return _esp_post("/api/wifireset", {})


def presence_restart(data):
    return _esp_post("/api/restart", {})


# ---------- 到家 / 出门通知 + 最近动态 ----------

PRESENCE_LOG_FILE = os.path.join(BASE_DIR, "presence_log.json")
PRESENCE_NOTIFY_DEFAULT = {"on": False, "channels": [], "arrive": True, "leave": True, "nobody": False,
                           "speak_arrive": False, "quiet": False, "quiet_from": "23:00", "quiet_to": "07:00"}


def _presence_notify_cfg():
    n = dict(PRESENCE_NOTIFY_DEFAULT)
    n.update(_read_json(PRESENCE_FILE, {}).get("notify") or {})
    return n


def _in_quiet(n, now=None):
    if not n.get("quiet"):
        return False
    now = now or datetime.now()
    try:
        f = [int(x) for x in str(n.get("quiet_from")).split(":")]
        t = [int(x) for x in str(n.get("quiet_to")).split(":")]
    except Exception:
        return False
    cur, a, b = now.hour * 60 + now.minute, f[0] * 60 + f[1], t[0] * 60 + t[1]
    return (a <= cur < b) if a <= b else (cur >= a or cur < b)


PRESENCE_LOG_DAYS = 30
PRESENCE_LOG_MAX = 5000


def _presence_log_add(ev):
    lg = _read_json(PRESENCE_LOG_FILE, {"events": []})
    now = datetime.now()
    ev["at"] = f"{now:%Y-%m-%d %H:%M:%S}"
    cut = f"{now - timedelta(days=PRESENCE_LOG_DAYS):%Y-%m-%d}"
    lg["events"] = [e for e in ([ev] + lg.get("events", [])) if str(e.get("at", "")) >= cut][:PRESENCE_LOG_MAX]
    _write_json(PRESENCE_LOG_FILE, lg)


_DEV_CN = {"watch": "手表", "phone": "手机", "pad": "平板", "mac": "电脑"}


def _presence_dev_detail(d):
    age, rssi = d.get("age", -1), d.get("rssi", -127)
    if d.get("here"):
        return f"信号 {rssi} dBm"
    if age is None or age < 0:
        return "开机后还没收到过"
    return f"{age} 秒没收到（最后信号 {rssi} dBm）"


def _presence_why(st, pid, home):
    """到家 / 出门时,每台设备当时的情况:哪台没信号、哪台还在。"""
    person = next((p for p in st.get("people", []) if p.get("id") == pid), {})
    rule = person.get("rule", 0)
    parts = []
    for d in st.get("devices", []):
        if d.get("person") != pid:
            continue
        nm = d.get("name") or _DEV_CN.get(d.get("type"), "设备")
        parts.append(f"{nm}{'在' if d.get('here') else '不在'}（{_presence_dev_detail(d)}）")
    if rule == 2:
        m = next((d for d in st.get("devices", []) if d.get("id") == person.get("main")), None)
        rule_t = f"以「{m.get('name')}」为准" if m else "以某台设备为准"
    else:
        rule_t = "以手表为准" if rule == 0 else "任一设备在家就算"
    return "；".join(parts) + f"。{rule_t}"


def _presence_announce(text, kind):
    n = _presence_notify_cfg()
    if not n.get("on"):
        return
    if kind in ("arrive", "leave", "nobody") and not n.get(kind):
        return
    if _in_quiet(n):
        log(f"[在家] 免打扰时段,不推送:{text}")
        return
    ch = _push_route("presence")
    ch = n.get("channels") if ch is None else ch
    if ch:
        threading.Thread(target=send_to, args=(ch, "在家检测", text), kwargs={"source": "presence"}, daemon=True).start()


def _presence_watch_loop():
    """每 5 秒问一次 ESP32,谁到家 / 出门了就记一笔,按设置推送、让小爱念。"""
    last = None           # {pid: (name, home)}
    last_any = None
    last_dev = None       # {did: here}
    fails = 0
    time.sleep(20)
    while True:
        try:
            with _presence_lock:
                _, st = _esp_host()
            fails = 0
            _presence_backup_tick(st)
            cur = {p["id"]: (p["name"], bool(p["home"])) for p in st.get("people", [])}
            anyone = any(h for _, h in cur.values())
            pname = {p["id"]: p["name"] for p in st.get("people", [])}
            devs = st.get("devices", [])
            cur_dev = {d["id"]: bool(d.get("here")) for d in devs}
            if last_dev is not None:
                # 每台设备自己的变化也记下来(App 里「按天查看」打开「设备明细」才显示),方便查是哪台设备导致的
                for d in devs:
                    if d["id"] in last_dev and last_dev[d["id"]] != cur_dev[d["id"]]:
                        h = cur_dev[d["id"]]
                        _presence_log_add({"kind": "dev", "name": pname.get(d.get("person"), ""), "dev": d.get("type", ""),
                                           "text": f"{d.get('name', '')}{'收到信号了' if h else '没信号了'}",
                                           "detail": _presence_dev_detail(d)})
            last_dev = cur_dev
            if last is not None:
                for pid, (name, home) in cur.items():
                    if pid in last and last[pid][1] != home:
                        kind = "arrive" if home else "leave"
                        text = f"{name}{'到家了' if home else '出门了'}"
                        _presence_log_add({"kind": kind, "name": name, "text": text,
                                           "detail": _presence_why(st, pid, home)})
                        log(f"[在家] {text}")
                        _presence_announce(text, kind)
                        n = _presence_notify_cfg()
                        if home and n.get("on") and n.get("speak_arrive") and not _in_quiet(n):
                            try:
                                _speak_call({"from": "", "text": f"{name}回来了", "app": "sms", "lang": "", "sensor": "off"})
                            except Exception as e:
                                log(f"[在家] 到家播报失败: {e}")
                if last_any and not anyone and cur:
                    _presence_log_add({"kind": "nobody", "name": "", "text": "家里没人了"})
                    _presence_announce("家里没人了", "nobody")
            last, last_any = cur, anyone
        except Exception:
            fails += 1
            if fails == 60:      # 连续 5 分钟连不上
                _presence_log_add({"kind": "offline", "name": "", "text": "连不上 ESP32"})
        time.sleep(5)


def presence_notify(data):
    c = _read_json(PRESENCE_FILE, {})
    if data.get("save"):
        n = _presence_notify_cfg()
        for k in ("on", "arrive", "leave", "nobody", "speak_arrive", "quiet"):
            if k in data:
                n[k] = bool(data[k])
        for k in ("quiet_from", "quiet_to"):
            v = str(data.get(k) or "")
            if re.fullmatch(r"\d{1,2}:\d{2}", v):
                n[k] = v
        if isinstance(data.get("channels"), list):
            n["channels"] = [str(x)[:80] for x in data["channels"]][:10]
        c["notify"] = n
        _write_json(PRESENCE_FILE, c)
    return {"notify": _presence_notify_cfg(), "channels": channels_list()["channels"]}


def presence_notify_test(data):
    n = _presence_notify_cfg()
    ch = _push_route("presence")
    ch = n.get("channels") if ch is None else ch
    if not ch:
        raise ApiError("先在推送管理里选推给谁")
    r = send_to(ch, "在家检测", "测试:阿波到家了")
    bad = [x for x in r if not x["ok"]]
    if bad:
        raise ApiError("、".join(f"{x['name']}:{x['msg']}" for x in bad))
    return {"msg": f"已发到 {len(r)} 个渠道"}


def presence_log(data):
    evs = _read_json(PRESENCE_LOG_FILE, {"events": []}).get("events", [])
    if data.get("days"):
        cut = f"{datetime.now() - timedelta(days=int(data['days'])):%Y-%m-%d}"
        evs = [e for e in evs if str(e.get("at", "")) >= cut]
    if not data.get("devices"):
        evs = [e for e in evs if e.get("kind") != "dev"]
    if data.get("name"):
        evs = [e for e in evs if e.get("name") == data["name"]]
    return {"events": evs[:int(data.get("limit") or 30)], "total": len(evs), "keep_days": PRESENCE_LOG_DAYS}


# ---------- 区域 / 自定义传感器 ----------

def presence_zone(data):
    body = {"id": int(data.get("id") or 0), "name": str(data.get("name") or "").strip()[:20],
            "hi": int(data.get("hi") if data.get("hi") is not None else -40),
            "lo": int(data.get("lo") if data.get("lo") is not None else -60)}
    if data.get("index") is not None:
        body["index"] = int(data["index"])
    r = _esp_post("/api/zone", body)
    _presence_mark_dirty()
    return r


def presence_zone_del(data):
    r = _esp_post("/api/zone/del", {"id": int(data.get("id") or 0)})
    _presence_mark_dirty()
    return r


def presence_sensor(data):
    conds = []
    for c in data.get("conds") or []:
        conds.append({"kind": int(c.get("kind") or 0), "target": int(c.get("target") or 0),
                      "zone": int(c.get("zone") or 0), "neg": bool(c.get("neg")),
                      "a": max(-240, min(240, int(c.get("a") or 0))), "b": max(-240, min(240, int(c.get("b") or 0)))})
    body = {"id": int(data.get("id") or 0), "name": str(data.get("name") or "").strip()[:24],
            "mode": 1 if data.get("mode") else 0,
            "on_delay": max(0, min(3600, int(data.get("on_delay") or 0))),
            "off_delay": max(0, min(3600, int(data.get("off_delay") or 0))),
            "trig": max(0, min(3, int(data.get("trig") or 0))),
            "pulse": max(1, min(600, int(data.get("pulse") or 10))),
            "conds": conds}
    r = _esp_post("/api/sensor", body)
    _presence_mark_dirty()
    return r


def presence_sensor_del(data):
    r = _esp_post("/api/sensor/del", {"id": int(data.get("id") or 0)})
    _presence_mark_dirty()
    return r


# ---------- ESP32 配置备份(含 IRK):板子坏了换新的,一键恢复 ----------

PRESENCE_BK_DIR = os.path.join(BASE_DIR, "presence_backups")
PRESENCE_BK_KEEP = 15
_presence_dirty = {"v": True}


def _presence_mark_dirty():
    _presence_dirty["v"] = True


def _presence_backup_files():
    try:
        fs = sorted((f for f in os.listdir(PRESENCE_BK_DIR) if f.startswith("esp-") and f.endswith(".json")), reverse=True)
    except Exception:
        fs = []
    return fs


def _presence_bk_summary(b):
    return {"people": len(b.get("p") or []), "devices": len(b.get("d") or []),
            "zones": len(b.get("z") or []), "sensors": len(b.get("vs") or []),
            "names": [p.get("n") for p in (b.get("p") or [])][:8]}


def _presence_do_backup(reason="手动"):
    with _presence_lock:
        host = _presence_cache["host"] or _esp_host()[0]
        b = _esp_http(host, "/api/backup", timeout=8)
    if not isinstance(b, dict) or b.get("kind") != "abo-presence-backup":
        raise ApiError("ESP32 固件太旧,不支持备份。先把 ESP32 升级到 v1.2.0")
    os.makedirs(PRESENCE_BK_DIR, exist_ok=True)
    fs = _presence_backup_files()
    if fs:
        try:
            last = _read_json(os.path.join(PRESENCE_BK_DIR, fs[0]), {})
            if json.dumps(last.get("data"), sort_keys=True) == json.dumps(b, sort_keys=True):
                _presence_dirty["v"] = False
                return {"msg": "配置没变化,不用重复备份", "file": fs[0]}
        except Exception:
            pass
    name = f"esp-{datetime.now():%Y%m%d-%H%M%S}.json"
    _write_json(os.path.join(PRESENCE_BK_DIR, name),
                {"at": f"{datetime.now():%Y-%m-%d %H:%M:%S}", "reason": reason, "data": b})
    for f in _presence_backup_files()[PRESENCE_BK_KEEP:]:
        try:
            os.remove(os.path.join(PRESENCE_BK_DIR, f))
        except Exception:
            pass
    _presence_dirty["v"] = False
    log(f"[在家] ESP32 配置已备份({reason}):{name}")
    return {"msg": "已备份", "file": name}


def presence_backup_now(data):
    return _presence_do_backup("手动")


def presence_backups(data):
    out = []
    for f in _presence_backup_files():
        b = _read_json(os.path.join(PRESENCE_BK_DIR, f), {})
        d = b.get("data") or {}
        item = {"file": f, "at": b.get("at", ""), "reason": b.get("reason", ""), "fw": d.get("fw", ""), "node": d.get("node", "")}
        item.update(_presence_bk_summary(d))
        out.append(item)
    return {"backups": out}


def presence_restore(data):
    f = os.path.basename(str(data.get("file") or ""))
    if data.get("backup"):
        b = data["backup"]
    else:
        if not f:
            raise ApiError("选一个备份")
        b = _read_json(os.path.join(PRESENCE_BK_DIR, f), {}).get("data")
    if not isinstance(b, dict) or not isinstance(b.get("p"), list):
        raise ApiError("备份内容不对")
    try:
        _presence_do_backup("恢复前自动")       # 先把板子上现在的存一份
    except Exception:
        pass
    r = _esp_post("/api/restore", {"backup": b, "keep_net": data.get("keep_net", True) is not False})
    log(f"[在家] 已把备份 {f or '(上传)'} 恢复到 ESP32")
    return r


def _presence_backup_tick(state):
    """watch 循环里调用:配置变了(名字、设备、区域、传感器)或者超过一天没备份,就自动备份。"""
    sig = json.dumps([[(p.get("id"), p.get("name"), p.get("rule")) for p in state.get("people", [])],
                      [(d.get("id"), d.get("name"), d.get("person"), d.get("type")) for d in state.get("devices", [])],
                      [(z.get("id"), z.get("name"), z.get("hi"), z.get("lo")) for z in state.get("zones", [])],
                      [(v.get("id"), v.get("name"), v.get("mode"), v.get("conds")) for v in state.get("sensors", [])],
                      (state.get("s") or {}).get("away")], ensure_ascii=False, sort_keys=True)
    if "sensors" not in state:
        return                                  # 旧固件没有备份接口
    fs = _presence_backup_files()
    old = _presence_backup_tick.__dict__.get("sig")
    age_ok = False
    if fs:
        try:
            age_ok = (time.time() - os.path.getmtime(os.path.join(PRESENCE_BK_DIR, fs[0]))) < 86400
        except Exception:
            pass
    if sig != old or not age_ok or _presence_dirty["v"]:
        try:
            _presence_do_backup("自动")
            _presence_backup_tick.sig = sig
        except Exception as e:
            log(f"[在家] 自动备份失败: {e}")


# ---------- 事件自动化:当……时 → 做什么 ----------
#
# 路由器连本地 mosquitto(在家检测那套),实时收 ESP32 发的状态:
#   abo/presence/person/<id>/home、abo/presence/anyone、abo/presence/sensor/<id>、
#   abo/presence/zone/<id>、abo/presence/device/<id>/zone、abo/virtual/<id>、abo/virtual/<id>/press
# 状态一变就找对应的事件规则,检查星期、时间段、冷却、条件,满足就执行。

PRESENCE_BRIDGE_CONF = "/root/abo_presence/config.json"
_ev_last = {}            # topic -> 上次的值(第一次收到的保留消息只当基准,不触发)
_ev_fired = {}           # rule id -> 上次触发时间
_ev_stat = {"connected": False, "last": "", "err": ""}


def _in_window(r, now):
    f, t = r.get("win_from"), r.get("win_to")
    if not f or not t:
        return True
    cur = now.strftime("%H:%M")
    return (f <= cur < t) if f <= t else (cur >= f or cur < t)


def _rule_cond_ok(c, st):
    k, tgt, zone = c.get("kind"), c.get("target"), c.get("zone")
    devs = {d["id"]: d for d in st.get("devices", [])}
    v = False
    if k == 1:
        v = bool(devs.get(tgt, {}).get("here"))
    elif k == 2:
        v = any(p["id"] == tgt and p.get("home") for p in st.get("people", []))
    elif k == 3:
        v = devs.get(tgt, {}).get("zone") == zone and zone != 0
    elif k == 4:
        v = any(d.get("person") == tgt and d.get("zone") == zone and zone != 0 for d in st.get("devices", []))
    elif k == 5:
        v = bool(st.get("anyone"))
    elif k == 6:
        v = any(z["id"] == zone and z.get("occ") for z in st.get("zones", []))
    elif k == 7:
        v = any(x["id"] == tgt and x.get("on") for x in st.get("virtual", []))
    elif k == 8:
        v = any(x["id"] == tgt and x.get("state") for x in st.get("sensors", []))
    return (not v) if c.get("neg") else v


def _rule_conds_ok(r):
    conds = r.get("conds") or []
    if not conds:
        return True, ""
    try:
        with _presence_lock:
            _, st = _esp_host()
    except Exception as e:
        return False, f"读不到 ESP32 状态,条件没法判断:{e}"
    for c in conds:
        if not _rule_cond_ok(c, st):
            return False, ""
    return True, ""


def _event_matches(r, ev):
    e = r.get("event") or {}
    if e.get("type") != ev["type"]:
        return False
    t = ev["type"]
    if t in ("arrive", "leave"):
        return not e.get("target") or e.get("target") == ev.get("target")
    if t in ("sensor_on", "sensor_off", "virtual_on", "virtual_off"):
        return e.get("target") == ev.get("target")
    if t == "button":
        return e.get("target") == ev.get("target") and (not e.get("press") or e.get("press") == ev.get("press"))
    if t in ("zone_on", "zone_off"):
        return e.get("zone") == ev.get("zone")
    if t == "device_zone":
        return e.get("zone") == ev.get("zone") and (not e.get("target") or e.get("target") == ev.get("target"))
    return True                      # first_home / nobody


def _run_event_rule(r, ev):
    if r.get("delay"):
        time.sleep(r["delay"])
    ok, why = _rule_conds_ok(r)
    if not ok:
        if why:
            log(f"[事件] 规则「{r['name']}」没执行:{why}")
        return
    fire_rule(r, ev.get("desc") or EVENT_TYPES.get(ev["type"], "事件"))


def _dispatch_event(ev):
    now = datetime.now()
    try:
        _board_virtual_event(ev)
    except Exception as e:
        log(f"[看板] 虚拟设备触发倒计时出错: {e}")
    try:
        _air_led_virtual_event(ev)
    except Exception as e:
        log(f"[大金灯] 处理虚拟开关出错: {e}")
    _ev_stat["last"] = f"{now:%m-%d %H:%M:%S} {ev.get('desc', ev['type'])}"
    for r in _rules():
        if r.get("trigger") != "event" or not r.get("enabled", True):
            continue
        if not _event_matches(r, ev):
            continue
        if now.isoweekday() not in r.get("days", []) or not _in_window(r, now):
            continue
        cd = int(r.get("cooldown") or 0)
        last = _ev_fired.get(r["id"], 0)
        if cd and time.time() - last < cd:
            continue
        _ev_fired[r["id"]] = time.time()
        threading.Thread(target=_run_event_rule, args=(r, ev), daemon=True).start()


def _ev_names():
    """事件说明里用到的名字(人、区域、传感器、虚拟设备),缓存 60 秒。"""
    c = _ev_names.__dict__
    if time.time() - c.get("at", 0) < 60 and c.get("st"):
        return c["st"]
    try:
        with _presence_lock:
            _, st = _esp_host()
        c["st"], c["at"] = st, time.time()
    except Exception:
        pass
    return c.get("st") or {}


def _name_of(kind, i):
    st = _ev_names()
    for x in st.get(kind, []):
        if x.get("id") == i:
            return x.get("name", str(i))
    return str(i)


def _on_presence_msg(topic, payload, pre):
    val = payload.decode("utf-8", "ignore").strip()
    old = _ev_last.get(topic)
    _ev_last[topic] = val
    if old is None or old == val:
        return                                  # 第一次收到(保留消息)只当基准
    rest = topic[len(pre):]
    on = val in ("1", "ON", "on", "true")
    m = re.match(r"^presence/person/(\d+)/home$", rest)
    if m:
        pid = int(m.group(1))
        nm = _name_of("people", pid)
        _dispatch_event({"type": "arrive" if on else "leave", "target": pid, "desc": f"{nm}{'到家' if on else '出门'}"})
        return
    if rest == "presence/anyone":
        _dispatch_event({"type": "first_home" if on else "nobody", "desc": "有人回家了" if on else "家里没人了"})
        return
    m = re.match(r"^presence/sensor/(\d+)$", rest)
    if m:
        i = int(m.group(1))
        _dispatch_event({"type": "sensor_on" if on else "sensor_off", "target": i,
                         "desc": f"「{_name_of('sensors', i)}」{'触发' if on else '恢复'}"})
        return
    m = re.match(r"^presence/zone/(\d+)$", rest)
    if m:
        z = int(m.group(1))
        _dispatch_event({"type": "zone_on" if on else "zone_off", "zone": z,
                         "desc": f"{_name_of('zones', z)}{'有人了' if on else '没人了'}"})
        return
    m = re.match(r"^presence/device/(\d+)/zone$", rest)
    if m and val:
        d = int(m.group(1))
        st = _ev_names()
        zid = next((z["id"] for z in st.get("zones", []) if z.get("name") == val), 0)
        if zid:
            _dispatch_event({"type": "device_zone", "target": d, "zone": zid,
                             "desc": f"{_name_of('devices', d)}进入{val}"})
        return
    m = re.match(r"^virtual/(\d+)$", rest)
    if m:
        i = int(m.group(1))
        _dispatch_event({"type": "virtual_on" if on else "virtual_off", "target": i,
                         "desc": f"「{_name_of('virtual', i)}」{'打开' if on else '关闭'}"})
        return
    m = re.match(r"^virtual/(\d+)/press$", rest)
    if m:
        i = int(m.group(1))
        _ev_last[topic] = ""                    # 按钮每次都算
        names = {"single": "单击", "double": "双击", "long": "长按"}
        _dispatch_event({"type": "button", "target": i, "press": val,
                         "desc": f"「{_name_of('virtual', i)}」{names.get(val, val)}"})


def _rule_event_loop():
    """连本地 mosquitto 收在家检测的状态变化。没装在家检测就安静地等着。"""
    try:
        import paho.mqtt.client as mqtt
    except Exception:
        _ev_stat["err"] = "路由器上没有 paho-mqtt"
        return
    time.sleep(15)
    while True:
        conf = _read_json(PRESENCE_BRIDGE_CONF, {})
        if not conf:
            _ev_stat["err"] = "没装在家检测的路由器端(/root/abo_presence/config.json)"
            time.sleep(120)
            continue
        pre = str(conf.get("prefix") or "abo").rstrip("/") + "/"
        try:
            cid = f"rk-events-{os.getpid()}"
            try:
                cli = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id=cid)
            except Exception:
                cli = mqtt.Client(client_id=cid)
            if conf.get("user"):
                cli.username_pw_set(conf["user"], conf.get("password") or None)

            def on_connect(c, u, f, rc, props=None):
                _ev_stat["connected"] = True
                _ev_stat["err"] = ""
                c.subscribe(pre + "presence/#")
                c.subscribe(pre + "virtual/#")

            def on_disconnect(c, u, *a):
                _ev_stat["connected"] = False

            def on_message(c, u, msg):
                try:
                    if msg.topic.endswith("/set") or "/node/" in msg.topic:
                        return
                    _on_presence_msg(msg.topic, msg.payload, pre)
                except Exception as e:
                    log(f"[事件] 处理 {msg.topic} 出错: {e}")

            cli.on_connect = on_connect
            cli.on_disconnect = on_disconnect
            cli.on_message = on_message
            cli.connect(conf.get("host") or "127.0.0.1", int(conf.get("port") or 1883), keepalive=60)
            log("[事件] 已连上本地 MQTT,事件自动化开始工作")
            cli.loop_forever(retry_first_connection=True)
        except Exception as e:
            _ev_stat["connected"] = False
            _ev_stat["err"] = str(e)[:120]
        time.sleep(30)


def rules_events_status(data):
    return {"connected": _ev_stat["connected"], "last": _ev_stat["last"], "err": _ev_stat["err"],
            "types": EVENT_TYPES}


# ---------- ESP32 固件升级(App 传固件 → 路由器 → ESP32) ----------

ESP_OTA = "/tmp/esp_ota.bin"


def presence_ota_chunk(data):
    off = int(data.get("offset") or 0)
    blk = base64.b64decode(str(data.get("data") or ""))
    if off == 0:
        open(ESP_OTA, "wb").close()
    if os.path.getsize(ESP_OTA) != off:
        raise ApiError("固件传输顺序乱了,重新来")
    with open(ESP_OTA, "ab") as f:
        f.write(blk)
    return {"size": os.path.getsize(ESP_OTA)}


def _multipart(field, filename, content):
    b = "----rk" + hashlib.md5(os.urandom(8)).hexdigest()
    head = (f"--{b}\r\nContent-Disposition: form-data; name=\"{field}\"; filename=\"{filename}\"\r\n"
            "Content-Type: application/octet-stream\r\n\r\n").encode()
    return head + content + f"\r\n--{b}--\r\n".encode(), f"multipart/form-data; boundary={b}"


def presence_ota_flash(data):
    if not os.path.exists(ESP_OTA):
        raise ApiError("还没收到固件")
    raw = open(ESP_OTA, "rb").read()
    want = str(data.get("sha256") or "")
    if want and hashlib.sha256(raw).hexdigest() != want:
        raise ApiError("固件传输出错(校验不对),重新来")
    if len(raw) < 100 * 1024 or raw[0] != 0xE9:
        raise ApiError("这不是 ESP32 固件(.bin)")
    if b"ABO-Presence" not in raw and "阿波在家".encode() not in raw:
        raise ApiError("这不是「阿波在家」的固件,没有上传")
    with _presence_lock:
        host = _presence_cache["host"] or _esp_host()[0]
    body, ctype = _multipart("firmware", "firmware.bin", raw)
    req = urllib.request.Request(f"http://{host}/api/update", data=body, method="POST")
    req.add_header("Content-Type", ctype)
    c = _presence_cfg()
    if c["pass"]:
        req.add_header("Authorization", "Basic " + base64.b64encode(f"admin:{c['pass']}".encode()).decode())
    try:
        with _no_proxy.open(req, timeout=120) as r:
            res = json.loads(r.read().decode("utf-8", "replace") or "{}")
    except urllib.error.HTTPError as e:
        raise ApiError("ESP32 网页密码不对" if e.code == 401 else f"ESP32 返回 HTTP {e.code}")
    except Exception as e:
        raise ApiError(f"上传到 ESP32 失败:{e}")
    finally:
        try:
            os.remove(ESP_OTA)
        except Exception:
            pass
    if not res.get("ok"):
        raise ApiError("ESP32 没能写入固件(可能文件不对),板子还是原来的版本")
    log(f"[在家] ESP32 固件已升级({len(raw) // 1024} KB),正在重启")
    return {"msg": "固件已写入,ESP32 正在重启(约 20 秒)"}


# ---------- 整机还原 ----------
#
# 手机把解密后的整机包传上来(分段)→ restore_plan 看包里有什么、跟现在的路由器比 →
# restore_apply 在后台:先备份要被覆盖的文件 → 装软件包 → 装 pip 库 → 放文件 → 定时任务 → 开机自启 → 重启服务。
# 路由管家自己的 app_api.py 不覆盖(App 会自动推最新版)。

RESTORE_DIR = "/tmp/rkrestore"
RESTORE_TAR = os.path.join(RESTORE_DIR, "backup.tar.gz")
_restore = {"running": False, "done": False, "ok": False, "step": "", "log": [], "reboot": False, "pct": 0}
CONFIG_RISKY = ("network", "wireless")          # 跟硬件绑定,默认不还原
RESTORE_SKIP = ("/root/routerkeeper/app_api.py",)


def migrate_restore_chunk(data):
    off = int(data.get("offset") or 0)
    blk = base64.b64decode(str(data.get("data") or ""))
    if off == 0:
        if _restore["running"]:
            raise ApiError("正在还原,等它做完")
        shutil.rmtree(RESTORE_DIR, ignore_errors=True)
        os.makedirs(RESTORE_DIR, exist_ok=True)
        open(RESTORE_TAR, "wb").close()
    if os.path.getsize(RESTORE_TAR) != off:
        raise ApiError("传输顺序乱了,重新来")
    with open(RESTORE_TAR, "ab") as f:
        f.write(blk)
    return {"size": os.path.getsize(RESTORE_TAR)}


def _restore_manifest():
    import tarfile
    if not os.path.exists(RESTORE_TAR):
        raise ApiError("还没收到整机包")
    try:
        tf = tarfile.open(RESTORE_TAR, "r:gz")
    except Exception:
        raise ApiError("整机包打不开(密码不对或文件坏了)")
    try:
        mf = json.loads(tf.extractfile("manifest.json").read().decode("utf-8"))
    except Exception:
        tf.close()
        raise ApiError("包里没有 manifest.json,不是路由管家的整机备份")
    return tf, mf


def migrate_restore_plan(data):
    want = str(data.get("sha256") or "")
    if want:
        h = hashlib.sha256()
        with open(RESTORE_TAR, "rb") as f:
            for blk in iter(lambda: f.read(1048576), b""):
                h.update(blk)
        if h.hexdigest() != want:
            raise ApiError("整机包传输出错(校验不对),重新来")
    tf, mf = _restore_manifest()
    names = tf.getnames()
    tf.close()
    now = _mig_sysinfo()
    old = mf.get("sysinfo") or {}
    status = _opkg_status("/usr/lib/opkg/status")
    installed = {n for n, v in status.items() if v["installed"]}
    pkgs_missing = [p for p in mf.get("packages", []) if p not in installed]
    pip_now = set()
    try:
        r = subprocess.run(["python3", "-m", "pip", "list", "--format=freeze", "--disable-pip-version-check"],
                           capture_output=True, text=True, timeout=60)
        pip_now = {x.split("==")[0].lower() for x in r.stdout.splitlines() if "==" in x}
    except Exception:
        pass
    pip_missing = [x for x in mf.get("pip", []) if x.split("==")[0].lower() not in pip_now]
    items = []
    for it in mf.get("items", []):
        items.append({"id": it["id"], "label": it["label"], "group": it["group"], "path": it["path"],
                      "size": it.get("size", 0), "exists": os.path.exists(it["path"]),
                      "default": not it["id"].startswith("etc:config")})
    configs = sorted({n.split("/")[-1] for n in names if n.startswith("files/etc/config/") and n.count("/") == 3})
    same_board = bool(old.get("board")) and old.get("board") == now.get("board")
    same_arch = old.get("arch") == now.get("arch")
    return {
        "created": mf.get("created", ""), "from": old, "now": now, "same_board": same_board, "same_arch": same_arch,
        "items": items, "configs": [{"name": c, "default": c not in CONFIG_RISKY} for c in configs],
        "packages_missing": pkgs_missing, "pip_missing": pip_missing,
        "services": mf.get("services", []), "changed": mf.get("changed", []),
        "running": _restore["running"],
    }


def _rlog(msg):
    _restore["step"] = msg
    _restore["log"].append(f"{datetime.now():%H:%M:%S} {msg}")
    _restore["log"] = _restore["log"][-300:]
    log(f"[整机还原] {msg}")


def _sh(cmd, timeout=900):
    try:
        r = subprocess.run(cmd, shell=isinstance(cmd, str), capture_output=True, text=True, timeout=timeout)
        out = (r.stdout + r.stderr).strip().splitlines()
        return r.returncode == 0, out[-6:]
    except subprocess.TimeoutExpired:
        return False, ["超时"]
    except Exception as e:
        return False, [str(e)]


def _restore_job(opts):
    import tarfile
    errors = []
    try:
        tf, mf = _restore_manifest()
        items = {it["id"]: it for it in mf.get("items", [])}
        chosen = [items[i] for i in opts.get("items", []) if i in items]
        prefixes = [c["path"].rstrip("/") for c in chosen if not c["id"].startswith("etc:config")]
        configs = set(opts.get("configs") or [])

        def wanted(path):
            if path in RESTORE_SKIP:
                return False
            if path.startswith("/etc/config/"):
                return "etc:config" in opts.get("items", []) and path.split("/")[-1] in configs
            if path in (mf.get("changed") or []):
                return True
            return any(path == p or path.startswith(p + "/") for p in prefixes)

        members = [m for m in tf.getmembers() if m.name.startswith("files/") and wanted("/" + m.name[6:])]

        # 进度:备份 0-10,软件包 10-55,pip 55-70,放文件 70-95,服务 95-100
        _restore["pct"] = 1
        # 1. 先备份要被覆盖的文件
        _rlog(f"备份现在的文件({len(members)} 个要放回去)")
        bak = f"/root/还原前备份-{datetime.now():%Y%m%d-%H%M%S}.tar.gz"
        try:
            with tarfile.open(bak, "w:gz") as bt:
                for m in members:
                    p = "/" + m.name[6:]
                    if m.isfile() and os.path.isfile(p):
                        bt.add(p, arcname=p.lstrip("/"))
            _rlog(f"已备份到 {bak}")
            _restore["pct"] = 10
        except Exception as e:
            errors.append(f"备份现有文件失败:{e}")

        # 2. 软件包
        if opts.get("packages"):
            status = _opkg_status("/usr/lib/opkg/status")
            installed = {n for n, v in status.items() if v["installed"]}
            missing = [p for p in mf.get("packages", []) if p not in installed]
            if missing:
                _rlog(f"更新软件源…")
                ok, out = _sh("opkg update", 300)
                if not ok:
                    errors.append("opkg update 失败:" + " ".join(out[-2:]))
                for i in range(0, len(missing), 10):
                    part = missing[i:i + 10]
                    _restore["pct"] = 12 + int(43 * i / len(missing))
                    _rlog(f"安装软件包 {i + 1}-{i + len(part)} / {len(missing)}:{' '.join(part)}")
                    ok, out = _sh(["opkg", "install"] + part, 900)
                    if not ok:
                        for p in part:            # 一起装失败就一个个装,看是哪个不行
                            ok1, out1 = _sh(["opkg", "install", p], 300)
                            if not ok1:
                                errors.append(f"软件包 {p} 没装上:{' '.join(out1[-1:])}")
            else:
                _rlog("软件包都已经有了")

        # 3. pip
        _restore["pct"] = 55
        if opts.get("pip") and mf.get("pip"):
            _rlog(f"安装 {len(mf['pip'])} 个 Python 库…")
            ok, out = _sh(["python3", "-m", "pip", "install", "--disable-pip-version-check"] + mf["pip"], 1200)
            if not ok:
                ok2, _ = _sh(["python3", "-m", "pip", "install", "--break-system-packages", "--disable-pip-version-check"] + mf["pip"], 1200)
                if not ok2:
                    errors.append("pip 库没装全:" + " ".join(out[-2:]))

        # 4. 放文件
        _restore["pct"] = 70
        _rlog("放回文件…")
        n = 0
        for k, m in enumerate(members):
            _restore["pct"] = 70 + int(25 * k / max(1, len(members)))
            dst = "/" + m.name[6:]
            try:
                if m.isdir():
                    os.makedirs(dst, exist_ok=True)
                    continue
                os.makedirs(os.path.dirname(dst), exist_ok=True)
                if m.issym():
                    if os.path.lexists(dst):
                        os.remove(dst)
                    os.symlink(m.linkname, dst)
                elif m.isfile():
                    src = tf.extractfile(m)
                    tmp = dst + ".rktmp"
                    with open(tmp, "wb") as f:
                        shutil.copyfileobj(src, f)
                    os.chmod(tmp, m.mode & 0o7777)
                    os.replace(tmp, dst)
                n += 1
            except Exception as e:
                errors.append(f"{dst}:{e}")
        tf.close()
        _rlog(f"放回了 {n} 个文件")
        if any(m.name.startswith("files/etc/config/") and m.name.split("/")[-1] in CONFIG_RISKY for m in members):
            _restore["reboot"] = True

        _restore["pct"] = 95
        # 5. 定时任务
        if any(m.name.startswith("files/etc/crontabs/") for m in members):
            _sh("/etc/init.d/cron restart", 30)
            _rlog("定时任务已生效")

        # 6. 开机自启 + 重启服务
        restart_self = False
        if opts.get("services"):
            for name in mf.get("services", []):
                if os.path.exists(f"/etc/init.d/{name}"):
                    _sh(["/etc/init.d/" + name, "enable"], 30)
            custom = [it["path"].split("/")[-1] for it in chosen if it["id"].startswith("init:")]
            for name in custom:
                if name == "task-trigger":
                    restart_self = True
                    continue
                _rlog(f"启动服务 {name}")
                ok, out = _sh(["/etc/init.d/" + name, "restart"], 60)
                if not ok:
                    errors.append(f"服务 {name} 没启动起来:{' '.join(out[-1:])}")
        if any(m.name == "files/root/task_trigger.py" for m in members):
            restart_self = True

        _restore["ok"] = not errors
        _restore["pct"] = 100
        _rlog("完成" + ("" if not errors else f",有 {len(errors)} 处要看一下"))
        for e in errors[:30]:
            _restore["log"].append("⚠️ " + e)
        if restart_self:
            _restore["log"].append("路由管家服务 5 秒后重启,加载还原回来的 task_trigger.py")
            subprocess.Popen("sleep 5; /etc/init.d/task-trigger restart", shell=True, start_new_session=True,
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    except Exception as e:
        _restore["ok"] = False
        _rlog(f"还原出错:{e}")
    finally:
        _restore["running"] = False
        _restore["done"] = True


def migrate_restore_apply(data):
    if _restore["running"]:
        raise ApiError("正在还原")
    _restore.update({"running": True, "done": False, "ok": False, "step": "开始", "log": [], "reboot": False, "pct": 0})
    threading.Thread(target=_restore_job, args=(data,), daemon=True).start()
    return {"msg": "开始还原"}


def migrate_restore_status(data):
    return {k: _restore[k] for k in ("running", "done", "ok", "step", "log", "reboot", "pct")}


def migrate_reboot(data):
    subprocess.Popen("sleep 3; reboot", shell=True, start_new_session=True,
                     stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    return {"msg": "路由器 3 秒后重启"}


MIG_BOOTSTRAP = r"""#!/bin/sh
# 新路由器第一步:把路由管家最基本的东西装起来,之后用 App 的「整机还原」装其余的。
# 用法:把解密后的整机包传到路由器 /tmp/,然后
#   mkdir -p /tmp/r && tar xzf /tmp/整机包.tar.gz -C /tmp/r && sh /tmp/r/bootstrap.sh
D=$(cd "$(dirname "$0")" && pwd)
echo "== 装 Python 和 MQTT 库(要能上网)"
opkg update
opkg install python3 python3-pip python3-paho-mqtt python3-requests 2>/dev/null || opkg install python3 python3-pip
python3 -c "import paho.mqtt" 2>/dev/null || python3 -m pip install paho-mqtt requests
echo "== 放回路由管家"
for f in root/task_trigger.py etc/init.d/task-trigger; do
  [ -e "$D/files/$f" ] && mkdir -p "/$(dirname $f)" && cp -a "$D/files/$f" "/$f"
done
[ -d "$D/files/root/routerkeeper" ] && mkdir -p /root/routerkeeper && cp -a "$D/files/root/routerkeeper/." /root/routerkeeper/
[ -d "$D/files/root/speaker" ] && cp -a "$D/files/root/speaker" /root/
chmod +x /etc/init.d/task-trigger 2>/dev/null
/etc/init.d/task-trigger enable
/etc/init.d/task-trigger restart
echo "== 好了。手机连这台路由器的 Wi-Fi,打开路由管家 → 设置里把内网地址改成这台路由器 → 备份与恢复 → 整机还原"
"""


def presence_config(data):
    c = _read_json(PRESENCE_FILE, {})
    if data.get("save"):
        c["host"] = str(data.get("host") or "").strip()[:64]
        if "pass" in data:
            c["pass"] = str(data.get("pass") or "")[:64]
        _write_json(PRESENCE_FILE, c)
        _presence_cache["host"] = ""
        log(f"在家检测:ESP32 地址设为 {c['host'] or '自动'}")
    return {"host": c.get("host") or "", "pass_set": bool(c.get("pass")), "found": _presence_cache["host"]}


# ============================================================
# 自定义脚本(新建 / 修改 / 删除只能在家里内网做)
# ============================================================
#
# 脚本存在 /root/routerkeeper/scripts/<id>.py,元信息在 scripts.json。
# 每个脚本自动注册成一个任务(任务名就是脚本 id),所以「任务」页能点运行,
# 「自动化」里能定时,也能开云端兜底。
# 运行时通过 scripts/run_script.py 包一层:限时、把输出实时写到 <id>.log。
# 脚本里可以 `from rk import push, load_state, save_state` 用 App 里配好的推送渠道。
#
# 安全:改代码的操作只接受内网 HTTP(LAN_PORT)发来的请求,来源 IP 必须是内网地址;
# 从 EMQX(外网)来的修改请求一律拒绝。运行已保存的脚本不受限制。

LAN_PORT = 8089
SCRIPTS_DIR = os.path.join(BASE_DIR, "scripts")
SCRIPTS_FILE = os.path.join(BASE_DIR, "scripts.json")
SCRIPT_MAX_BYTES = 200 * 1024
LAN_ONLY = {"scripts.save", "scripts.delete", "system.update", "proxy.set_sub", "backup.import",
            "migrate.export", "migrate.export_status", "migrate.chunk", "migrate.cloud_cred", "presence.wifireset",
            "migrate.restore_chunk", "migrate.restore_plan", "migrate.restore_apply", "migrate.reboot",
            "presence.ota_chunk", "presence.ota_flash",
            "fs.list", "fs.read", "fs.unlock", "fs.write", "fs.restart",
            "mi.pw_start", "mi.pw_finish", "mi.cred_save", "mi.cred_clear", "mi.sms_setup", "tixing.install", "push.export", "push.import"}

RUNNER_SRC = r'''#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# 路由管家脚本运行器(由 app_api.py 自动生成,不要手动改)
import json, os, re, socket, subprocess, sys, threading, time
from datetime import datetime

HERE = os.path.dirname(os.path.abspath(__file__))
META = os.path.join(os.path.dirname(HERE), "scripts.json")
MAX_LINES = 400
MIHOMO_CONF = "/etc/mihomo/config.yaml"


def proxy_url():
    """路由器上 mihomo 的本地代理地址;端口连不上返回 (None, 原因)"""
    try:
        with open(MIHOMO_CONF, encoding="utf-8") as f:
            txt = f.read()
    except Exception:
        return None, "没找到 " + MIHOMO_CONF
    m = re.search(r"^(?:mixed-port|port):\s*(\d+)", txt, re.M)
    port = int(m.group(1)) if m else 7890
    s = socket.socket()
    s.settimeout(1.5)
    try:
        s.connect(("127.0.0.1", port))
        return f"http://127.0.0.1:{port}", None
    except Exception:
        return None, f"代理端口 {port} 连不上(mihomo 没在运行?)"
    finally:
        s.close()


def main():
    sid = sys.argv[1] if len(sys.argv) > 1 else ""
    try:
        with open(META, encoding="utf-8") as f:
            meta = next(s for s in json.load(f).get("scripts", []) if s.get("id") == sid)
    except Exception:
        print(f"找不到脚本 {sid}")
        return 2
    path = os.path.join(HERE, sid + ".py")
    logp = os.path.join(HERE, sid + ".log")
    pidp = os.path.join(HERE, sid + ".pid")
    stopp = os.path.join(HERE, sid + ".stop")
    try:
        os.remove(stopp)
    except FileNotFoundError:
        pass
    timeout = int(meta.get("timeout") or 600)
    env = dict(os.environ, RK_SCRIPT_ID=sid, PYTHONUNBUFFERED="1",
               RK_CHANNELS=json.dumps(meta.get("channels") or [], ensure_ascii=False),
               PYTHONPATH=HERE + os.pathsep + os.environ.get("PYTHONPATH", ""))
    start = time.time()
    lines = []
    with open(logp, "w", encoding="utf-8") as lf:
        def out(line):
            lines.append(line)
            lf.write(line + "\n")
            lf.flush()
        out(f"▶ {datetime.now():%Y-%m-%d %H:%M:%S} 开始运行「{meta.get('name', sid)}」(限时 {timeout} 秒)")
        if meta.get("proxy"):
            purl, perr = proxy_url()
            if purl:
                bypass = "localhost,127.0.0.1,qyapi.weixin.qq.com"
                env.update(HTTP_PROXY=purl, HTTPS_PROXY=purl, http_proxy=purl, https_proxy=purl,
                           NO_PROXY=bypass, no_proxy=bypass)
                out(f"🌐 走代理 {purl}")
            else:
                out(f"⚠️ {perr},本次直连")
        p = subprocess.Popen([sys.executable, path], cwd=HERE, env=env, stdout=subprocess.PIPE,
                             stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace")
        with open(pidp, "w") as pf:
            pf.write(str(p.pid))
        killed = []
        timer = threading.Timer(timeout, lambda: (killed.append(1), p.kill()))
        timer.start()
        for line in p.stdout:
            out(line.rstrip("\n"))
        rc = p.wait()
        timer.cancel()
        secs = time.time() - start
        try:
            os.remove(pidp)
        except FileNotFoundError:
            pass
        if os.path.exists(stopp):
            rc = 130
            out("⏹ 已手动停止")
            try:
                os.remove(stopp)
            except FileNotFoundError:
                pass
        elif killed:
            rc = 124
            out(f"⏱ 超过 {timeout} 秒,已强制结束")
        out(f"■ 结束,退出码 {rc},用时 {secs:.1f} 秒")
    if len(lines) > MAX_LINES:
        with open(logp, "w", encoding="utf-8") as lf:
            lf.write("\n".join(lines[:5] + [f"…(中间省略 {len(lines) - MAX_LINES} 行)…"] + lines[-(MAX_LINES - 5):]) + "\n")
    with open(os.path.join(HERE, sid + ".last.json"), "w", encoding="utf-8") as f:
        json.dump({"at": f"{datetime.now():%Y-%m-%d %H:%M:%S}", "rc": rc, "secs": round(secs, 1)}, f)
    return rc


if __name__ == "__main__":
    sys.exit(main())
'''

RK_SRC = r'''# -*- coding: utf-8 -*-
"""路由管家脚本工具库(由 app_api.py 自动生成,不要手动改)

    from rk import push, load_state, save_state

    push("标题", "内容")                          # 推到这个脚本在 App 里设置的推送渠道
    push("标题", "内容", to=["企业微信·我的", "Bark"])   # 指定渠道,写 App 里显示的名字
    st = load_state()          # 读上次保存的数据(dict),第一次是 {}
    save_state({"ip": "1.2.3.4"})   # 保存,下次运行还能读到

推送时第一行会自动加上「日期 时间 星期」。push 全部成功返回 True。
"""
import json
import os
import sys

_HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(_HERE))
import app_api as _api   # noqa: E402

_SID = os.environ.get("RK_SCRIPT_ID", "manual")


def _resolve(to):
    if isinstance(to, str):
        to = [to]
    chans = _api.channels_list()["channels"]
    ids = []
    for t in to:
        hit = next((c["id"] for c in chans if t in (c["id"], c["name"])), None)
        if hit:
            ids.append(hit)
        else:
            print(f"[rk] 找不到推送渠道「{t}」,可用的有:{'、'.join(c['name'] for c in chans)}", flush=True)
    return ids


def push(title, content="", to=None):
    if to:
        ids = _resolve(to)
    else:
        ids = json.loads(os.environ.get("RK_CHANNELS") or "[]")
        try:   # 推送管理里改了推给谁,不用重启脚本就生效
            with open(_api.SCRIPTS_FILE, encoding="utf-8") as f:
                for _sc in json.load(f).get("scripts", []):
                    if str(_sc.get("id")) == _SID and isinstance(_sc.get("channels"), list):
                        ids = _sc["channels"]
        except Exception:
            pass
    if not ids:
        print("[rk] 没有推送渠道:在 App 里给脚本选默认渠道,或者 push(..., to=[...])", flush=True)
        return False
    # 推送走直连(企业微信等国内接口走代理反而可能被拒)
    keys = ("HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy", "ALL_PROXY", "all_proxy")
    saved = {k: os.environ.pop(k) for k in keys if k in os.environ}
    try:
        res = _api.send_to(ids, str(title), str(content), source=f"script:{_SID}")
    finally:
        os.environ.update(saved)
    for r in res:
        print(f"[rk] 推送到 {r['name']}:{'成功' if r['ok'] else '失败 ' + r['msg']}", flush=True)
    return bool(res) and all(r["ok"] for r in res)


def _state_path():
    return os.path.join(_HERE, f"{_SID}.state.json")


def load_state():
    try:
        with open(_state_path(), encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return {}


def save_state(d):
    tmp = _state_path() + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(d, f, ensure_ascii=False, indent=2)
    os.replace(tmp, _state_path())
'''

SCRIPT_TEMPLATE = '''from rk import push, load_state, save_state

# 在这里写你的程序
push("测试", "脚本运行成功")
'''


def _ensure_script_files():
    os.makedirs(SCRIPTS_DIR, exist_ok=True)
    for name, src in (("run_script.py", RUNNER_SRC), ("rk.py", RK_SRC)):
        path = os.path.join(SCRIPTS_DIR, name)
        if _read(path) != src:
            with open(path, "w", encoding="utf-8") as f:
                f.write(src)


def _scripts():
    return _read_json(SCRIPTS_FILE, {"scripts": []}).get("scripts", [])


def _script_task(s):
    return {"script": os.path.join(SCRIPTS_DIR, "run_script.py"), "cwd": SCRIPTS_DIR,
            "desc": "📜 " + s["name"], "args": [s["id"]], "notify_start": False}


def _register_scripts():
    tasks = _g.get("TASKS")
    if tasks is None:
        return
    ids = set()
    for s in _scripts():
        tasks[s["id"]] = _script_task(s)
        ids.add(s["id"])
    for k in [k for k in tasks if k.startswith("sc_") and k not in ids]:
        del tasks[k]


def _script_info(s):
    sid = s["id"]
    last = _read_json(os.path.join(SCRIPTS_DIR, sid + ".last.json"), {})
    running = False
    if _g.get("_state_lock"):
        with _g["_state_lock"]:
            running = bool((_g["_state"].get(sid) or {}).get("running"))
    path = os.path.join(SCRIPTS_DIR, sid + ".py")
    return dict(s, size=os.path.getsize(path) if os.path.exists(path) else 0,
                last_at=last.get("at"), last_rc=last.get("rc"), last_secs=last.get("secs"),
                running=running)


def _get_script(sid):
    s = next((x for x in _scripts() if x.get("id") == sid), None)
    if not s:
        raise ApiError("找不到这个脚本")
    return s


def scripts_list(data):
    return {"scripts": [_script_info(s) for s in _scripts()]}


def scripts_get(data):
    s = _get_script(str(data.get("id") or ""))
    code = _read(os.path.join(SCRIPTS_DIR, s["id"] + ".py"))
    return {"script": _script_info(s), "code": code, "params": [_param_out(p) for p in _script_params(code)]}


# ---------- 脚本参数:自动识别代码开头的大写常量,App 里直接用控件改 ----------
#
# 规则:模块顶层 `大写名字 = 字面量`(字符串/数字/True False/字符串列表)。
# 如果代码里有「# ===== 设置 =====」这样的分隔行,只认这一段里的。
# 名字说明取行尾注释,没有就取上一行的注释。

_PARAM_NAME = re.compile(r"^[A-Z][A-Z0-9_]*$")
_SECRET_HINT = re.compile(r"PASS|PWD|TOKEN|SECRET|KEY|BDUSS|COOKIE", re.I)


def _param_block(lines):
    start = end = None
    for i, ln in enumerate(lines, 1):
        t = ln.strip()
        if not (t.startswith("#") and "===" in t):
            continue
        if start is None and ("设置" in t or "配置" in t or "参数" in t):
            start = i
        elif start is not None and i > start:
            end = i
            break
    return start, end


def _script_params(src, use_block=True):
    try:
        tree = ast.parse(src)
    except SyntaxError:
        return []
    lines = src.splitlines()
    blines = [ln.encode("utf-8") for ln in lines]
    start, end = _param_block(lines) if use_block else (None, None)
    names = {}
    for node in tree.body:
        if isinstance(node, ast.Assign):
            for t in node.targets:
                if isinstance(t, ast.Name):
                    names[t.id] = names.get(t.id, 0) + 1
    # 「XXX_OPTIONS = [...]」给参数 XXX 提供可点选的选项(放在代码哪里都行)
    options = {}
    for node in tree.body:
        if (isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name)
                and node.targets[0].id.endswith("_OPTIONS")):
            try:
                v = ast.literal_eval(node.value)
            except Exception:
                continue
            if isinstance(v, (list, tuple)) and all(isinstance(x, str) for x in v):
                options[node.targets[0].id[:-8]] = [str(x) for x in v][:300]
    out = []
    for node in tree.body:
        if not (isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name)):
            continue
        name = node.targets[0].id
        if not _PARAM_NAME.match(name) or names.get(name, 0) != 1 or name.endswith("_OPTIONS"):
            continue
        if start is not None and not (node.lineno > start and (end is None or node.lineno < end)):
            continue
        try:
            val = ast.literal_eval(node.value)
        except Exception:
            continue
        if isinstance(val, bool):
            typ = "bool"
        elif isinstance(val, int):
            typ = "int"
        elif isinstance(val, float):
            typ = "float"
        elif isinstance(val, str):
            typ = "secret" if _SECRET_HINT.search(name) else "str"
        elif isinstance(val, (list, tuple)) and all(isinstance(x, str) for x in val):
            typ = "list"
        else:
            continue
        # 说明:行尾注释 > 上一行注释 > 变量名
        label = ""
        tail = blines[node.end_lineno - 1][node.value.end_col_offset:].decode("utf-8", "replace")
        if "#" in tail:
            label = tail.split("#", 1)[1].strip()
        elif node.lineno >= 2:
            prev = lines[node.lineno - 2].strip()
            if prev.startswith("#") and "===" not in prev:
                label = prev.lstrip("#").strip()
        out.append({"var": name, "type": typ, "value": val, "label": label[:60] or name, "node": node,
                    "options": options.get(name) if typ in ("list", "str") else None})
    return out


def _param_out(p):
    v, t = p["value"], p["type"]
    o = {"var": p["var"], "label": p["label"], "type": t}
    if p.get("options"):
        o["options"] = p["options"]
    if t == "bool":
        o["on"] = v
    elif t == "list":
        o["items"] = list(v)
    elif t == "secret":
        o["value"] = _mask(v)
        o["is_set"] = bool(v)
    else:
        o["value"] = str(v)
    return o


def _param_literal(t, raw):
    def clean(x):
        x = str(x if x is not None else "")
        if "\n" in x or "\r" in x:
            raise ApiError("不能包含换行")
        if len(x) > 2000:
            raise ApiError("太长了")
        return x
    try:
        if t == "bool":
            v = raw if isinstance(raw, bool) else str(raw).strip().lower() in ("1", "true", "yes", "on", "是")
            return "True" if v else "False", v
        if t == "int":
            v = int(str(raw).strip())
            return str(v), v
        if t == "float":
            v = float(str(raw).strip())
            return repr(v), v
    except (TypeError, ValueError):
        raise ApiError("要填数字")
    if t == "list":
        if isinstance(raw, str):
            raw = [x for x in re.split(r"[,，、\n]", raw)]
        if not isinstance(raw, list):
            raise ApiError("格式不对")
        items = [clean(x).strip() for x in raw]
        items = [x for x in items if x][:200]
        return "[" + ", ".join(json.dumps(x, ensure_ascii=False) for x in items) + "]", items
    v = clean(raw)
    return json.dumps(v, ensure_ascii=False), v


def _replace_value(src, node, literal):
    """把赋值语句右边那段(按 ast 的位置,列号是 UTF-8 字节)换成新的字面量。"""
    b = src.encode("utf-8")
    starts = [0]
    for ln in b.splitlines(True):
        starts.append(starts[-1] + len(ln))
    i0 = starts[node.lineno - 1] + node.col_offset
    i1 = starts[node.end_lineno - 1] + node.end_col_offset
    return (b[:i0] + literal.encode("utf-8") + b[i1:]).decode("utf-8")


def scripts_param_save(data):
    s = _get_script(str(data.get("id") or ""))
    var = str(data.get("var") or "")
    path = os.path.join(SCRIPTS_DIR, s["id"] + ".py")
    with _file_lock:
        src = _read(path)
        p = next((x for x in _script_params(src) if x["var"] == var), None)
        if not p:
            raise ApiError(f"脚本里找不到参数 {var}")
        t = p["type"]
        if t == "secret" and not str(data.get("value") or ""):
            raise ApiError("没填新值")
        literal, val = _param_literal(t, data.get("value"))
        if ast.literal_eval(literal) != val:          # 写进去的一定是纯字面量
            raise ApiError("这个值没法安全写入")
        new = _replace_value(src, p["node"].value, literal)
        _write_script(path, new)
        doc = _read_json(SCRIPTS_FILE, {"scripts": []})
        for x in doc.get("scripts", []):
            if x.get("id") == s["id"]:
                x["updated"] = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        _write_json(SCRIPTS_FILE, doc)
    log(f"改脚本参数「{s['name']}」{var}")
    return {"params": [_param_out(x) for x in _script_params(new)]}


def _check_code(code):
    if len(code.encode("utf-8")) > SCRIPT_MAX_BYTES:
        raise ApiError("代码太长了(最多 200KB)")
    try:
        compile(code, "<脚本>", "exec")
    except SyntaxError as e:
        line = (e.text or "").strip()
        raise ApiError(f"第 {e.lineno} 行语法错误:{e.msg}" + (f"\n{line}" if line else ""))


def scripts_check(data):
    _check_code(str(data.get("code") or ""))
    return {"msg": "语法检查通过"}


def scripts_save(data):
    d = data.get("script") or {}
    name = str(d.get("name") or "").strip()[:30]
    if not name:
        raise ApiError("名字不能为空")
    code = str(d.get("code") or "").replace("\r\n", "\n")
    if not code.strip():
        raise ApiError("代码是空的")
    _check_code(code)
    meta = {
        "id": str(d.get("id") or "") or _new_id("sc"),
        "name": name,
        "desc": str(d.get("desc") or "")[:200],
        "timeout": min(max(int(d.get("timeout") or 600), 10), 7200),
        "channels": [str(c) for c in (d.get("channels") or [])][:10],
        "proxy": bool(d.get("proxy")),
        "updated": f"{datetime.now():%Y-%m-%d %H:%M:%S}",
    }
    if not re.match(r"^sc_[0-9a-f]{8}$", meta["id"]):
        raise ApiError("脚本 id 不对")
    _ensure_script_files()
    path = os.path.join(SCRIPTS_DIR, meta["id"] + ".py")
    with _file_lock:
        doc = _read_json(SCRIPTS_FILE, {"scripts": []})
        items = doc.get("scripts", [])
        for i, old in enumerate(items):
            if old.get("id") == meta["id"]:
                items[i] = meta
                break
        else:
            items.append(meta)
        if os.path.exists(path):
            os.makedirs(BACKUP_DIR, exist_ok=True)
            shutil.copy2(path, os.path.join(BACKUP_DIR, f"{meta['id']}.py.{datetime.now():%Y%m%d%H%M%S%f}"))
            for old in _backups(path)[BACKUP_KEEP:]:
                try:
                    os.remove(os.path.join(BACKUP_DIR, old))
                except Exception:
                    pass
        tmp = path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            f.write(code)
        os.replace(tmp, path)
        doc["scripts"] = items
        _write_json(SCRIPTS_FILE, doc)
    _register_scripts()
    cloud_dirty()
    log(f"保存脚本「{name}」({len(code)} 字符)")
    return {"script": _script_info(meta)}


def scripts_delete(data):
    sid = str(data.get("id") or "")
    s = _get_script(sid)
    with _file_lock:
        doc = _read_json(SCRIPTS_FILE, {"scripts": []})
        doc["scripts"] = [x for x in doc.get("scripts", []) if x.get("id") != sid]
        _write_json(SCRIPTS_FILE, doc)
        path = os.path.join(SCRIPTS_DIR, sid + ".py")
        if os.path.exists(path):
            os.makedirs(BACKUP_DIR, exist_ok=True)
            shutil.move(path, os.path.join(BACKUP_DIR, f"{sid}.py.deleted.{datetime.now():%Y%m%d%H%M%S}"))
        for ext in (".log", ".last.json"):
            try:
                os.remove(os.path.join(SCRIPTS_DIR, sid + ext))
            except FileNotFoundError:
                pass
    _register_scripts()
    log(f"删除脚本「{s['name']}」(备份在 backups 里)")
    return {}


def scripts_run(data):
    sid = str(data.get("id") or "")
    _get_script(sid)
    _register_scripts()
    res = _g["trigger"](sid, source="mqtt")
    if not res.get("ok"):
        raise ApiError(res.get("msg", "启动失败"))
    return {"msg": "已开始运行"}


def scripts_stop(data):
    """停止正在运行的脚本:先 SIGTERM,3 秒还没退就 SIGKILL。"""
    import signal
    s = _get_script(str(data.get("id") or ""))
    pidp = os.path.join(SCRIPTS_DIR, s["id"] + ".pid")
    try:
        pid = int(_read(pidp).strip())
    except ValueError:
        raise ApiError("这个脚本没有在运行")
    if not os.path.exists(f"/proc/{pid}"):
        raise ApiError("这个脚本已经结束了")
    with open(os.path.join(SCRIPTS_DIR, s["id"] + ".stop"), "w") as f:
        f.write("stop")
    try:
        os.kill(pid, signal.SIGTERM)
        for _ in range(30):
            time.sleep(0.1)
            if not os.path.exists(f"/proc/{pid}"):
                break
        else:
            os.kill(pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    log(f"手动停止脚本「{s['name']}」")
    return {"msg": "已停止"}


def scripts_log(data):
    s = _get_script(str(data.get("id") or ""))
    lines = _read(os.path.join(SCRIPTS_DIR, s["id"] + ".log")).splitlines()
    return {"lines": lines[-400:], "running": _script_info(s)["running"]}


def system_update(data):
    """App 把内置的新版 app_api.py 发过来:检查 → 备份 → 替换 → 重启服务。只能走内网。"""
    code = str(data.get("code") or "").replace("\r\n", "\n")
    if len(code.encode("utf-8")) > 1024 * 1024:
        raise ApiError("文件太大")
    m = re.search(r'^VERSION = "([\d.]+)"', code, re.M)
    if not m or "def start(g)" not in code or "ACTIONS = {" not in code:
        raise ApiError("这不是路由管家的 app_api.py")
    new = m.group(1)
    try:
        compile(code, "app_api.py", "exec")
    except SyntaxError as e:
        raise ApiError(f"新版本语法检查没通过(第 {e.lineno} 行),没有更新")
    me = os.path.abspath(__file__)
    with _file_lock:
        os.makedirs(BACKUP_DIR, exist_ok=True)
        shutil.copy2(me, os.path.join(BACKUP_DIR, f"app_api.py.v{VERSION}.{datetime.now():%Y%m%d%H%M%S}"))
        for old in sorted((f for f in os.listdir(BACKUP_DIR) if f.startswith("app_api.py.v")), reverse=True)[BACKUP_KEEP:]:
            try:
                os.remove(os.path.join(BACKUP_DIR, old))
            except Exception:
                pass
        tmp = me + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            f.write(code)
        os.replace(tmp, me)
    log(f"路由器端从 v{VERSION} 更新到 v{new},准备重启")
    threading.Thread(target=_restart_self, daemon=True).start()
    return {"msg": f"已更新到 v{new},路由器正在重启服务", "version": new}


def _restart_self():
    """原地重启 task_trigger 进程(进程号不变,procd 照常管理)。"""
    import sys
    time.sleep(1.5)
    log("重启任务触发服务,加载新版本")
    try:
        sys.stdout.flush()
        sys.stderr.flush()
    except Exception:
        pass
    script = sys.argv[0] if sys.argv and sys.argv[0].endswith(".py") else _g.get("__file__", "/root/task_trigger.py")
    os.execv(sys.executable, [sys.executable, script] + sys.argv[1:])


def _is_lan(ip):
    import ipaddress
    try:
        a = ipaddress.ip_address(ip)
        if a.version == 6 and a.ipv4_mapped:
            a = a.ipv4_mapped
        return a.is_private or a.is_loopback
    except Exception:
        return False


def _is_tailnet(ip):
    """从 Tailscale 回家的设备(100.64.0.0/10)。只有路由器上真的开着 Tailscale 才认,而且只给看板用,
    改脚本这些内网专用的操作照旧只认家里的地址。"""
    import ipaddress
    try:
        return os.path.isdir("/sys/class/net/tailscale0") and ipaddress.ip_address(ip) in ipaddress.ip_network("100.64.0.0/10")
    except Exception:
        return False


def _start_lan_server():
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

    class Handler(BaseHTTPRequestHandler):
        def _send(self, code, obj):
            body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            if not _is_lan(self.client_address[0]):
                if _is_tailnet(self.client_address[0]) and _board_http(self, "GET"):
                    return
                return self._send(403, {"ok": False, "msg": "只接受内网访问"})
            if self.path.startswith("/rk-mem"):
                body = _mem_report(detail="full" in self.path).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "text/plain; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            if _board_http(self, "GET"):
                return
            self._send(200, {"ok": True, "msg": "路由管家内网通道", "version": VERSION})

        def do_POST(self):
            if not _is_lan(self.client_address[0]):
                if _is_tailnet(self.client_address[0]) and _board_http(self, "POST"):
                    return
                log(f"拒绝了外网地址 {self.client_address[0]} 的内网请求")
                return self._send(403, {"ok": False, "msg": "只接受内网访问"})
            if _board_http(self, "POST"):
                return
            try:
                n = int(self.headers.get("Content-Length") or 0)
                if n > 2 * 1024 * 1024:
                    return self._send(413, {"ok": False, "msg": "请求太大"})
                req = json.loads(self.rfile.read(n).decode("utf-8", errors="replace"))
                if not isinstance(req, dict):
                    raise ValueError
            except Exception:
                return self._send(400, {"ok": False, "msg": "请求不是 JSON"})
            resp = handle_request(req, via="lan")
            resp["id"] = req.get("id")
            self._send(200, resp)

        timeout = 60                     # 慢客户端最多占一分钟,不让它一直挂着

        def log_message(self, fmt, *args):
            pass

    def serve():
        while True:
            try:
                srv = ThreadingHTTPServer(("0.0.0.0", LAN_PORT), Handler)
                srv.daemon_threads = True
                log(f"内网通道监听端口 {LAN_PORT}(改脚本只走这里)")
                srv.serve_forever()
            except Exception as e:
                log(f"内网通道启动失败: {e},30 秒后重试")
                time.sleep(30)

    threading.Thread(target=serve, daemon=True).start()
    threading.Thread(target=_lan_watchdog, daemon=True).start()
    threading.Thread(target=_mem_guard, daemon=True).start()
    threading.Thread(target=_lottery_loop, daemon=True, name="lottery").start()


_lan_health = {"ok": None, "at": "", "fails": 0}

# ---------- 内存保险 ----------
# 2026-12 路由器一夜重启好几次:本进程内存涨到 190MB+,整机内存耗尽,硬件看门狗强制重启。
# 这里每分钟看一次自己的内存:超过 MEM_LIMIT 就先把「谁占的」写进文件、推送,再只重启本服务,
# 不让它拖垮整个路由器。手机 Safari 打开 http://路由器:8089/rk-mem 能看曲线和明细。
MEM_LIMIT_MB = 150
MEM_HIST = []                      # [(时间, MB)] 最近 12 小时,每 5 分钟一个
_mem_state = {"start": time.time(), "last_dump": ""}


TRACE_BOOT_FLAG = os.path.join(BASE_DIR, "trace_boot")


def _boot_trace():
    """App 点了「重启并从启动开始追踪」:这次启动一开始就追踪内存分配"""
    if os.path.exists(TRACE_BOOT_FLAG):
        try:
            os.remove(TRACE_BOOT_FLAG)
            import tracemalloc
            tracemalloc.start(1)
            _mem_state["trace_at"] = time.time()
            log("[内存] 从启动开始追踪内存分配")
        except Exception as e:
            log(f"[内存] 启动追踪失败: {e}")


def _share_ssl_ctx():
    """所有 urllib 的 HTTPS 请求共用一份证书上下文。默认每个请求都新建一份、把系统证书全部重新载入一遍,
    OpenSSL 3 每份要好几 MB,并发一多内存就一下子冲上去,而且还回去也不一定还给系统"""
    try:
        import ssl
        ctx = ssl.create_default_context()
        ssl._create_default_https_context = lambda *a, **k: ctx
    except Exception as e:
        log(f"[内存] 共用 HTTPS 证书没设成: {e}")


_ua_shared = {}


def _share_fake_ua():
    """fake_useragent(2.x)每 new 一个 UserAgent() 就把自带的 6936 条浏览器数据整份重新读一遍,
    每份约 9 MB。2026-12-16 抓到路由管家里同时有十几份这种数据,一启动就冲到 200+ MB,把路由器内存顶满。
    这里让所有 UserAgent 共用同一份(只读,不会被改),用多少次都只占一份。"""
    import sys
    try:
        import fake_useragent  # noqa: F401
        import fake_useragent.utils
    except Exception:
        return
    n = 0
    for name in ("fake_useragent.utils", "fake_useragent.fake"):
        mod = sys.modules.get(name)
        orig = getattr(mod, "load", None)
        if not callable(orig) or getattr(orig, "_rk_shared", False):
            continue

        def load(*a, _orig=orig, **k):
            key = repr((a, sorted(k.items())))
            d = _ua_shared.get(key)
            if d is None:
                d = _ua_shared[key] = _orig(*a, **k)
            return d
        load._rk_shared = True
        mod.load = load
        n += 1
    if n:
        log("[内存] fake_useragent 改成共用一份浏览器数据")


def _ua_copies():
    """现在内存里有几份 fake_useragent 的浏览器数据(各是谁拿着的)"""
    import gc
    out = {}
    for o in gc.get_objects():
        if isinstance(o, list) and len(o) > 3000:
            try:
                x = o[0]
                if not (isinstance(x, dict) and "useragent" in x and "percent" in x):
                    continue
            except Exception:
                continue
            k = _mem_owner(o)
            out[k] = out.get(k, 0) + 1
    return out


def _mem_owner(obj):
    """这个对象挂在谁身上:模块.变量 或 类名.属性"""
    import gc
    try:
        for r in gc.get_referrers(obj):
            if not isinstance(r, dict):
                d = getattr(r, "__dict__", None)          # 3.11+ 实例属性不一定有单独的 dict
                if isinstance(d, dict):
                    key = next((k for k, v in d.items() if v is obj), None)
                    if key:
                        t = type(r)
                        return f"{t.__module__}.{t.__qualname__}.{key}"
                continue
            key = next((k for k, v in r.items() if v is obj), "?")
            if r.get("__name__") and r.get("__builtins__") is not None:
                return f"{r['__name__']}.{key}"
            for r2 in gc.get_referrers(r):
                if getattr(r2, "__dict__", None) is r:
                    t = type(r2)
                    return f"{t.__module__}.{t.__qualname__}.{key}"
            return f"dict[{key}]"
        return "(没人拿着/在函数里)"
    except Exception as e:
        return f"?{e}"


MEM_BOX = os.path.join(BASE_DIR, "mem_box.json")     # 黑匣子:路由器整机重启后还能看到重启前的内存


def _avail_mb():
    try:
        with open("/proc/meminfo") as f:
            for line in f:
                if line.startswith("MemAvailable:"):
                    return int(line.split()[1]) // 1024
    except Exception:
        pass
    return -1


def _boot_time():
    try:
        with open("/proc/uptime") as f:
            return time.time() - float(f.read().split()[0])
    except Exception:
        return 0


def _box_load():
    """上次运行留下的黑匣子。如果它最后一条记录比这次开机还早,说明是整机重启(断电/卡死被看门狗重启)"""
    try:
        with open(MEM_BOX, encoding="utf-8") as f:
            box = json.load(f)
        pts = box.get("pts") or []
        if not pts:
            return
        last_t = pts[-1][0]
        boot = _boot_time()
        if boot and last_t < boot:
            _mem_state["prev_box"] = {"pts": pts[-40:], "end": last_t, "boot": int(boot),
                                     "gap": int(boot - last_t), "ver": box.get("ver", "")}
            low = min((p[2] for p in pts[-10:] if len(p) > 2 and p[2] >= 0), default=-1)
            log(f"[内存] 发现路由器整机重启过:上次最后记录 {datetime.fromtimestamp(last_t):%m-%d %H:%M:%S},"
                f"开机 {datetime.fromtimestamp(boot):%H:%M:%S};重启前最后路由管家 {pts[-1][1]} MB,整机最少剩 {low} MB")
    except Exception:
        pass


_box_pts = []
_box_last_write = [0.0]


def _box_add(mb, avail, force=False):
    now = time.time()
    _box_pts.append([int(now), mb, avail])
    del _box_pts[:-60]
    if force or now - _box_last_write[0] >= 60:      # 最多一分钟写一次闪存
        _box_last_write[0] = now
        try:
            tmp = MEM_BOX + ".tmp"
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump({"ver": VERSION, "pts": _box_pts}, f)
            os.replace(tmp, MEM_BOX)
        except Exception:
            pass


def _self_rss_mb():
    try:
        with open("/proc/self/status") as f:
            for line in f:
                if line.startswith("VmRSS:"):
                    return int(line.split()[1]) // 1024
    except Exception:
        pass
    return 0


def _mem_top_types(n=15):
    import gc
    cnt = {}
    for o in gc.get_objects():
        t = type(o).__name__
        cnt[t] = cnt.get(t, 0) + 1
    return sorted(cnt.items(), key=lambda x: -x[1])[:n]


def _mem_big_containers(n=8):
    """找最大的几个 list / dict / bytes(按元素数或长度)"""
    import gc
    big = []
    for o in gc.get_objects():
        try:
            if isinstance(o, (list, dict, set)):
                size = len(o)
            elif isinstance(o, (bytes, bytearray, str)):
                size = len(o) // 1024
            else:
                continue
        except Exception:
            continue
        if size >= 2000:
            desc = type(o).__name__
            try:
                if isinstance(o, dict):
                    desc += " keys=" + ",".join(str(k)[:20] for k in list(o)[:4])
                elif isinstance(o, list) and o:
                    desc += " 首项=" + repr(o[0])[:60]
                    if size >= 3000:
                        desc += "  ← " + _mem_owner(o)
                elif isinstance(o, (bytes, bytearray, str)):
                    desc += "(KB) " + repr(o[:60])
            except Exception:
                pass
            big.append((size, desc))
    big.sort(key=lambda x: -x[0])
    return big[:n]


def _mem_report(detail=False):
    now = time.time()
    lines = [f"路由管家 {VERSION}  现在 {_self_rss_mb()} MB  已运行 {int((now - _mem_state['start']) // 60)} 分钟  "
             f"线程 {threading.active_count()}  上限 {MEM_LIMIT_MB} MB", ""]
    lines.append("最近内存(每 5 分钟):")
    for t, mb in MEM_HIST[-36:]:
        lines.append(f"  {datetime.fromtimestamp(t):%H:%M}  {mb:4d} MB  " + "▇" * max(1, mb // 5))
    lines += ["", "线程:"] + ["  " + t.name for t in threading.enumerate()]
    if detail:
        lines += ["", "对象数量最多的类型:"] + [f"  {c:8d}  {t}" for t, c in _mem_top_types(20)]
        lines += ["", "最大的容器:"] + [f"  {sz:8d}  {d}" for sz, d in _mem_big_containers(12)]
    else:
        lines += ["", "要看是什么占的内存,在地址后面加 ?full(要算几秒)"]
    if _mem_state["last_dump"]:
        lines += ["", "上一次超限自动重启前的记录:", _mem_state["last_dump"]]
    return "\n".join(lines) + "\n"


def _proc_mem():
    """路由器整机内存 + 占内存最多的几个进程(真实占用 RSS)"""
    info = {}
    try:
        with open("/proc/meminfo") as f:
            for line in f:
                k, v = line.split(":", 1)
                info[k] = int(v.split()[0]) // 1024
    except Exception:
        pass
    procs = []
    for pid in os.listdir("/proc"):
        if not pid.isdigit():
            continue
        try:
            with open(f"/proc/{pid}/status") as f:
                st = f.read()
            name = re.search(r"^Name:\s*(.+)$", st, re.M).group(1)
            m = re.search(r"^VmRSS:\s*(\d+)", st, re.M)
            if not m:
                continue
            mb = int(m.group(1)) // 1024
            if mb >= 2:
                if name.startswith("python"):
                    try:
                        with open(f"/proc/{pid}/cmdline", "rb") as f:
                            cmd = f.read().split(b"\0")
                        name = os.path.basename((cmd[-2] if cmd[-1] == b"" else cmd[-1]).decode() or name)
                    except Exception:
                        pass
                procs.append([name, mb])
        except Exception:
            continue
    procs.sort(key=lambda x: -x[1])
    up = 0
    try:
        with open("/proc/uptime") as f:
            up = int(float(f.read().split()[0]))
    except Exception:
        pass
    return {"total": info.get("MemTotal", 0), "avail": info.get("MemAvailable", 0), "procs": procs[:10], "uptime": up}


def _trace_top(n=15):
    """tracemalloc:按「哪一行代码分配的」排,连 bytes / str 这种 gc 看不到的也算上"""
    import tracemalloc
    if not tracemalloc.is_tracing():
        return []
    snap = tracemalloc.take_snapshot()      # 不再 filter_traces:那会把几十万条记录再复制一份,路由器上又慢又占内存
    out = []
    for st in snap.statistics("lineno")[:n]:
        fr = st.traceback[0]
        fn = fr.filename
        short = os.path.basename(fn) if "site-packages" not in fn else fn.split("site-packages/")[-1]
        out.append([f"{short}:{fr.lineno}", st.size // 1024, st.count])
    return out


def _trace_bg():
    """追踪结果在后台算:从启动就追踪的话记录有几十万条,路由器上要算几十秒,不能卡着 App 的请求"""
    if _mem_state.get("trace_busy"):
        return
    _mem_state["trace_busy"] = True
    _mem_state.pop("trace_err", None)

    def run():
        t0 = time.time()
        try:
            res = _trace_top(15)
            _mem_state["trace_res"] = res
            _mem_state["trace_res_at"] = time.time()
            _mem_state["trace_secs"] = int(time.time() - t0)
            log(f"[内存] 追踪结果算好了,用了 {int(time.time() - t0)} 秒:" + ";".join(f"{w} {kb}KB" for w, kb, _ in res[:5]))
        except Exception as e:
            _mem_state["trace_err"] = str(e)
            log(f"[内存] 算追踪结果出错: {e}")
        finally:
            _mem_state["trace_busy"] = False
    threading.Thread(target=run, daemon=True, name="trace-calc").start()


def system_mem(data):
    """App「内存与运行状态」页"""
    import tracemalloc
    now = time.time()
    t = data.get("trace")
    if t == "start" and not tracemalloc.is_tracing():
        tracemalloc.start(1)
        _mem_state["trace_at"] = now
        log("[内存] 开始追踪内存分配")
        _mem_state.pop("trace_res", None)
    elif t == "boot":
        with open(TRACE_BOOT_FLAG, "w") as f:
            f.write("1")
        log("[内存] App 要求重启并从启动开始追踪")
        threading.Thread(target=_restart_self, daemon=True).start()
        return {"rss": _self_rss_mb(), "limit": MEM_LIMIT_MB, "run": 0, "threads": 0, "hist": [], "restarting": True}
    elif t == "stop" and tracemalloc.is_tracing():
        tracemalloc.stop()
        _mem_state["trace_at"] = 0
        log("[内存] 停止追踪内存分配")
    out = {"rss": _self_rss_mb(), "limit": MEM_LIMIT_MB, "run": int(now - _mem_state["start"]),
           "threads": threading.active_count(), "thread_names": sorted(t.name for t in threading.enumerate()),
           "hist": [[int(t), m] for t, m in MEM_HIST], "last_dump": _mem_state["last_dump"],
           "prev_box": _mem_state.get("prev_box"),
           "router": _proc_mem(), "tracing": tracemalloc.is_tracing(),
           "trace_since": int(now - _mem_state["trace_at"]) if tracemalloc.is_tracing() and _mem_state.get("trace_at") else 0}
    if tracemalloc.is_tracing():
        out["trace_total"] = tracemalloc.get_traced_memory()[0] // 1024
        if t == "show" or data.get("detail"):
            _trace_bg()
    if _mem_state.get("trace_res") is not None:
        out["trace"] = _mem_state["trace_res"]
        out["trace_age"] = int(now - _mem_state.get("trace_res_at", now))
        out["trace_secs"] = _mem_state.get("trace_secs", 0)
    out["trace_busy"] = bool(_mem_state.get("trace_busy"))
    if _mem_state.get("trace_err"):
        out["trace_err"] = _mem_state["trace_err"]
    if data.get("detail"):
        out["top"] = [[t, c] for t, c in _mem_top_types(20)]
        out["big"] = [[sz, d] for sz, d in _mem_big_containers(12)]
        ua = _ua_copies()
        if ua:
            out["big"].insert(0, [sum(ua.values()), "份 fake_useragent 浏览器数据(每份约 9MB,改好后应该只有 1 份):"
                                  + ";".join(f"{k}×{v}" for k, v in ua.items())])
    return out


def _mem_guard():
    time.sleep(5)
    _share_fake_ua()     # 那些模块可能比 start() 晚才 import,再补一次
    dump_file = os.path.join(BASE_DIR, "mem_dump.txt")
    try:
        with open(dump_file, encoding="utf-8") as f:
            _mem_state["last_dump"] = f.read()[-3000:]
    except Exception:
        pass
    _box_load()
    last = 0
    last_box = 0
    while True:
        try:
            mb = _self_rss_mb()
            avail = _avail_mb()
            now = time.time()
            if now - last >= (30 if now - _mem_state["start"] < 1200 else 300):    # 启动后 20 分钟内 30 秒记一次
                last = now
                MEM_HIST.append((now, mb))
                del MEM_HIST[:-200]
                log(f"[内存] 路由管家 {mb} MB,线程 {threading.active_count()},整机还剩 {avail} MB")
            low = 0 <= avail < 80
            if now - last_box >= (10 if low else 60):        # 整机快满时 10 秒记一笔进黑匣子
                last_box = now
                _box_add(mb, avail, force=low)
            if mb >= MEM_LIMIT_MB and (now - _mem_state["start"] > 1200 or 0 <= avail < 35):
                # 刚启动 20 分钟内一般不动,免得反复重启;但整个路由器只剩不到 35MB 时马上动,不然整机会卡死被看门狗重启
                top = _mem_top_types(12)
                big = _mem_big_containers(8)
                txt = (f"{datetime.now():%Y-%m-%d %H:%M:%S} 内存 {mb} MB,运行了 {int((now - _mem_state['start']) // 60)} 分钟,"
                       f"线程 {threading.active_count()}\n"
                       + "\n".join(f"  {c}  {t}" for t, c in top) + "\n最大的容器:\n"
                       + "\n".join(f"  {sz}  {d}" for sz, d in big)
                       + ("\n追踪到的分配(KB):\n" + "\n".join(f"  {kb}  {w}" for w, kb, _ in _trace_top(10)) if _trace_top(1) else "")
                       + "\n曲线:"
                       + " ".join(f"{datetime.fromtimestamp(t):%H:%M}={m}" for t, m in MEM_HIST[-12:]))
                try:
                    with open(dump_file, "w", encoding="utf-8") as f:
                        f.write(txt)
                except Exception:
                    pass
                log("[内存] 超过上限,自动重启路由管家服务:\n" + txt)
                try:
                    send_to(_air_channels(), "⚠️ 路由管家内存太高,已自动重启", source="system", content=
                            f"\n内存涨到 {mb} MB(上限 {MEM_LIMIT_MB} MB),为了不拖垮整个路由器,已经自动重启服务\n"
                            f"👉 占用最多:" + "、".join(f"{t} {c}" for t, c in top[:5]))
                except Exception:
                    pass
                time.sleep(3)
                _restart_self()
        except Exception as e:
            log(f"[内存] 检查出错: {e}")
        time.sleep(10)


def _lan_watchdog():
    """每分钟自己连一下 8089:连续 3 次没回应(服务卡死),就重启路由管家服务。最多 15 分钟重启一次。"""
    import urllib.request, urllib.error
    time.sleep(90)
    last_restart = 0.0
    while True:
        ok = False
        try:
            urllib.request.urlopen(f"http://127.0.0.1:{LAN_PORT}/rk-health", timeout=8).read()
            ok = True
        except urllib.error.HTTPError:
            ok = True                      # 回了 404 之类也算活着
        except Exception:
            ok = False
        _lan_health.update(ok=ok, at=f"{datetime.now():%m-%d %H:%M}", fails=0 if ok else _lan_health["fails"] + 1)
        if not ok and _lan_health["fails"] >= 3 and time.time() - last_restart > 900:
            last_restart = time.time()
            log("内网通道(8089)连续 3 次没回应,重启路由管家服务")
            threading.Thread(target=_restart_self, daemon=True).start()
        time.sleep(60)


def system_restart(data):
    """App 里点「重启路由管家服务」:走 MQTT 也能用(内网通道卡住时靠它救)。"""
    log("App 要求重启路由管家服务")
    threading.Thread(target=_restart_self, daemon=True).start()
    return {"msg": "路由管家服务正在重启，大约 10 秒后恢复"}


# >>> BOARD(由 embed_board.py 生成,改 board_part.py / board.html / board_phone.html)
# ============================================================
# 家庭看板(给旧 iPad 用的网页,内网 http://路由器:8089/board?k=口令)
# ============================================================
#
# 页面和数据都由内网通道直接提供,不走令牌,用一个短口令防止家里其他设备乱点。
# 设置存在 board.json,App 里「家庭看板」页面改。

BOARD_FILE = os.path.join(BASE_DIR, "board.json")
_board_cache = {"weather": None, "weather_at": 0, "weather_err": "", "virt": None, "virt_at": 0,
                "lunar_try": 0, "cooker": None, "cooker_at": 0,
                "air": None, "air_at": 0, "air_busy": 0}
_board_lock = threading.RLock()
_board_sem = threading.BoundedSemaphore(3)
PUSH_RECENT_FILE = os.path.join(BASE_DIR, "push_recent.json")
_push_local = threading.local()

BOARD_THEMES = {
    "midnight": {"name": "午夜蓝", "bg1": "#060a18", "bg2": "#152448", "accent": "#8fb4ff"},
    "obsidian": {"name": "曜石金", "bg1": "#050505", "bg2": "#1c1a17", "accent": "#d9b65d"},
    "aurora":   {"name": "极光",   "bg1": "#03100f", "bg2": "#0d2a33", "accent": "#5ee6c1"},
    "dusk":     {"name": "暮色",   "bg1": "#140a16", "bg2": "#3a1d36", "accent": "#ffb38a"},
    "forest":   {"name": "深林",   "bg1": "#04110b", "bg2": "#113022", "accent": "#a6e3b8"},
    "ember":    {"name": "炭火",   "bg1": "#120806", "bg2": "#33140c", "accent": "#ff8a5c"},
    "mist":     {"name": "晨雾",   "bg1": "#eef1f6", "bg2": "#d9e0ea", "accent": "#2f5bea"},
}

BOARD_DEFAULT = {
    "theme": "midnight",
    "custom": {"bg1": "#0b0f1a", "bg2": "#1f2940", "accent": "#9ab8ff"},
    "glow": True,                       # 背景缓慢流动的光晕
    "city": "玉林", "lat": 22.63, "lon": 110.15,
    "message": "",
    "countdowns": [],                   # [{"name": "春节", "date": "2027-02-06"}]
    "says": ["吃饭了", "饭煮好了，快来吃", "该睡觉了"],
    "timers": [60, 120, 121],
    "nba_teams": ["LAL", "PHI"],        # 看板上 NBA 那块关注的球队
    "timer_speak": True,                # 计时到了让小爱也说一声
    "timer_names": [],                  # 倒计时按钮的标题,和 timers 一一对应,可以空
    "timer_vids": [],                   # 倒计时按钮对应的虚拟设备 id(0=不用),打开它就等于点了这个按钮
    "timer_stop_vid": 0,                # 打开这个虚拟设备 = 取消倒计时
    "caiyun_token": "",                 # 彩云天气令牌;填了天气就用彩云,出错自动退回 Open-Meteo
    "qweather_key": "",                 # 和风天气 API Key,只用来取分钟级降雨
    "qweather_host": "",                # 和风天气 API Host(每个账号不一样,如 abc123.re.qweatherapi.com)
    "ipad_tts": False,                  # iPad 自动朗读推送(要先在 iPad 上点一下屏幕);跟小爱开没开无关
    "ipad_show": True,                  # iPad 上显示推送;跟小爱开没开无关
    "ipad_show_vid": 0,                 # 绑了虚拟开关:显示推送跟着它开 / 关走(苹果家庭里也能控制)
    "ipad_tts_vid": 0,                  # 绑了虚拟开关:朗读跟着它开 / 关走
    "alarm_min": 10,                    # 时间到了全屏闪多少分钟,之后回到正常页面,留个「未确认」
    "switches": [],                     # 虚拟设备 id
    "night": {"on": True, "from": "23:00", "to": "06:30", "level": 0.35},
    "mode": "full",                     # iPad 平时显示:full 完整看板 / clock 大时钟 / clockw 大时钟+天气
    "mode_sched": [],                   # 按时间段切显示模式:[{"from":"22:00","to":"07:00","mode":"clock"}],最多 4 段
    "seconds": True,
    "air_host": "192.168.31.217",       # 大金空气传感器(ESPHome 固件)的 IP;空 = 看板不显示空气
}


def _board_cfg():
    c = _read_json(BOARD_FILE, {})
    out = json.loads(json.dumps(BOARD_DEFAULT))
    out.update({k: v for k, v in c.items() if k in BOARD_DEFAULT or k in ("key", "message_at", "rev", "timer")})
    if out.get("timers") == [5, 10, 20]:         # 早期默认值,换成 1 小时 / 2 小时
        out["timers"] = [60, 120]
    if not out.get("key"):
        import random
        out["key"] = "".join(random.choice("abcdefghjkmnpqrstuvwxyz23456789") for _ in range(6))
        c["key"] = out["key"]
        _write_json(BOARD_FILE, c)
    return out


def _hex(v, d):
    v = str(v or "").strip()
    return v if re.fullmatch(r"#[0-9a-fA-F]{6}", v) else d


def board_get(data):
    c = _board_cfg()
    virt = []
    try:
        virt = [{"id": v.get("id"), "name": v.get("name"), "type": v.get("type"), "on": bool(v.get("on"))}
                for v in (_board_virtual(force=True) or [])]
    except Exception:
        pass
    c["ipad_show"] = _ipad_flag(c, "ipad_show")
    c["ipad_tts"] = _ipad_flag(c, "ipad_tts")
    tk = c.get("caiyun_token") or ""
    c["caiyun_token"] = (tk[:4] + "…" + tk[-4:]) if len(tk) > 10 else ("已填" if tk else "")
    c["caiyun_set"] = bool(tk)
    c["weather_src"] = dict(_board_cache.get("weather_src") or {})
    qk = c.get("qweather_key") or ""
    c["qweather_key"] = (qk[:4] + "…" + qk[-4:]) if len(qk) > 10 else ("已填" if qk else "")
    c["qweather_set"] = bool(qk and c.get("qweather_host"))
    c["rain_src"] = {"ok": _qw.get("ok"), "err": _qw.get("err") or "", "at": _qw.get("at_s"), "summary": _qw.get("summary") or ""}
    return {"cfg": c, "themes": BOARD_THEMES, "path": f"/board?k={c['key']}", "port": LAN_PORT, "virtual": virt}


def board_save(data):
    with _board_lock:
        return _board_save(data)


def _board_save(data):
    c = _read_json(BOARD_FILE, {})
    cur = _board_cfg()
    if "theme" in data:
        t = str(data["theme"])
        c["theme"] = t if t in BOARD_THEMES or t == "custom" else "midnight"
    if isinstance(data.get("custom"), dict):
        d = BOARD_DEFAULT["custom"]
        c["custom"] = {k: _hex(data["custom"].get(k), cur["custom"].get(k, d[k])) for k in ("bg1", "bg2", "accent")}
    if "glow" in data:
        c["glow"] = bool(data["glow"])
    if "air_host" in data:
        h = re.sub(r"\s", "", str(data["air_host"] or ""))
        h = re.sub(r"^https?://", "", h).split("/")[0]
        if h and not re.fullmatch(r"[A-Za-z0-9.\-]{1,64}(:\d{1,5})?", h):
            raise ApiError("空气传感器地址格式不对：填 IP，比如 192.168.31.217")
        c["air_host"] = h
        _board_cache["air"], _board_cache["air_at"] = None, 0
    if "seconds" in data:
        c["seconds"] = bool(data["seconds"])
    if "city" in data:
        c["city"] = str(data["city"] or "")[:20]
    if "lat" in data and "lon" in data:
        c["lat"] = max(-66.0, min(66.0, float(data["lat"])))
        c["lon"] = max(-180.0, min(180.0, float(data["lon"])))
        _board_cache["weather_at"] = 0
    if "caiyun_token" in data:
        tk = re.sub(r"\s", "", str(data["caiyun_token"] or ""))
        if tk and not re.fullmatch(r"[A-Za-z0-9_\-]{8,80}", tk):
            raise ApiError("彩云令牌格式不对：应该是一串字母和数字，整串复制")
        c["caiyun_token"] = tk
        _board_cache["weather_at"] = 0               # 马上用新令牌取一次
        _board_cache["weather_err"] = ""
        _board_cache["caiyun_mode"] = ""
    if "qweather_key" in data or "qweather_host" in data:
        qk = re.sub(r"\s", "", str(data.get("qweather_key", cur.get("qweather_key")) or ""))
        qh = re.sub(r"\s", "", str(data.get("qweather_host", cur.get("qweather_host")) or ""))
        qh = re.sub(r"^https?://", "", qh).split("/")[0].lower()
        if qk and not re.fullmatch(r"[A-Za-z0-9]{16,64}", qk):
            raise ApiError("和风 API Key 格式不对：应该是一串 32 位左右的字母数字，整串复制")
        if qh and not re.fullmatch(r"[a-z0-9.\-]{4,80}", qh):
            raise ApiError("和风 API Host 格式不对：应该像 abc123xyz.re.qweatherapi.com")
        if qk and not qh:
            raise ApiError("还要填 API Host（和风控制台「设置」里能看到）")
        c["qweather_key"], c["qweather_host"] = qk, (qh if qk else "")
        _qw.update({"at": 0, "ok": None, "err": "", "data": None, "summary": "", "fail": 0})
        if qk:
            _qw_kick(dict(cur, qweather_key=qk, qweather_host=qh))
    if "message" in data:
        c["message"] = str(data["message"] or "")[:120]
        c["message_at"] = int(time.time())
    if isinstance(data.get("countdowns"), list):
        out = []
        for x in data["countdowns"][:12]:
            try:
                datetime.strptime(str(x.get("date")), "%Y-%m-%d")
                out.append({"name": str(x.get("name") or "")[:16], "date": str(x["date"]),
                            "yearly": bool(x.get("yearly"))})
            except Exception:
                continue
        c["countdowns"] = out
    if isinstance(data.get("says"), list):
        c["says"] = [str(s).strip()[:40] for s in data["says"] if str(s).strip()][:8]
    if isinstance(data.get("nba_teams"), list):
        c["nba_teams"] = [str(x).upper() for x in data["nba_teams"] if str(x).upper() in NBA_TEAMS][:6]
    if isinstance(data.get("timers"), list):
        c["timers"] = [max(1, min(1440, int(t))) for t in data["timers"] if int(t) > 0][:3]   # 按 App 里的顺序,可以重复
    if isinstance(data.get("timer_names"), list):
        c["timer_names"] = [str(x or "").strip()[:8] for x in data["timer_names"]][:3]
    if isinstance(data.get("timer_vids"), list):
        c["timer_vids"] = [max(0, int(x or 0)) for x in data["timer_vids"]][:3]
    if "timer_stop_vid" in data:
        c["timer_stop_vid"] = max(0, int(data["timer_stop_vid"] or 0))
    if "timer_speak" in data:
        c["timer_speak"] = bool(data["timer_speak"])
    if "ipad_tts" in data:
        c["ipad_tts"] = bool(data["ipad_tts"])
    if "ipad_show" in data:
        c["ipad_show"] = bool(data["ipad_show"])
    for k in ("ipad_show_vid", "ipad_tts_vid"):
        if k in data:
            c[k] = max(0, int(data[k] or 0))
    for k in ("ipad_show", "ipad_tts"):
        # App 里拨了这个开关:绑了虚拟开关就去拨虚拟开关(苹果家庭里跟着变),没绑就存起来
        if k + "_set" in data:
            on, vid = bool(data[k + "_set"]), int(c.get(k + "_vid") or 0)
            if vid:
                cur_v = next((v for v in (_board_virtual(force=True) or []) if v.get("id") == vid), None)
                if cur_v is not None and bool(cur_v.get("on")) != on:
                    presence_virtual_set({"id": vid, "on": on})
                    _board_cache["virt_at"] = 0
            else:
                c[k] = on
    if "alarm_min" in data:
        c["alarm_min"] = max(1, min(120, int(data["alarm_min"] or 10)))
    if isinstance(data.get("switches"), list):
        c["switches"] = [int(x) for x in data["switches"]][:6]
    if isinstance(data.get("night"), dict):
        n = data["night"]
        okt = lambda s, d: s if re.fullmatch(r"\d{1,2}:\d{2}", str(s or "")) else d
        c["night"] = {"on": bool(n.get("on")), "from": okt(n.get("from"), "23:00"), "to": okt(n.get("to"), "06:30"),
                      "level": max(0.05, min(0.9, float(n.get("level") or 0.35)))}
    MODES = ("full", "clock", "clockw")
    if data.get("mode") in MODES:
        c["mode"] = data["mode"]
    if isinstance(data.get("mode_sched"), list):
        ms = []
        for it in data["mode_sched"][:4]:
            if not isinstance(it, dict) or it.get("mode") not in MODES:
                continue
            f, t = str(it.get("from") or ""), str(it.get("to") or "")
            if re.fullmatch(r"\d{1,2}:\d{2}", f) and re.fullmatch(r"\d{1,2}:\d{2}", t) and f != t:
                ms.append({"from": f, "to": t, "mode": it["mode"]})
        c["mode_sched"] = ms
    if data.get("new_key"):
        c.pop("key", None)
    c["rev"] = int(c.get("rev") or 0) + 1
    _write_json(BOARD_FILE, c)
    c = _board_cfg()
    return {"msg": "看板设置已保存，iPad 上几秒内自动更新", "cfg": c, "path": f"/board?k={c['key']}"}


# ---------- 数据 ----------

_WMO = {0: ("晴", "sun"), 1: ("晴间多云", "sun-cloud"), 2: ("多云", "sun-cloud"), 3: ("阴", "cloud"),
        45: ("雾", "fog"), 48: ("雾", "fog"), 51: ("毛毛雨", "drizzle"), 53: ("毛毛雨", "drizzle"),
        55: ("毛毛雨", "drizzle"), 56: ("冻雨", "rain"), 57: ("冻雨", "rain"), 61: ("小雨", "rain"),
        63: ("中雨", "rain"), 65: ("大雨", "rain"), 66: ("冻雨", "rain"), 67: ("冻雨", "rain"),
        71: ("小雪", "snow"), 73: ("中雪", "snow"), 75: ("大雪", "snow"), 77: ("雪粒", "snow"),
        80: ("阵雨", "rain"), 81: ("阵雨", "rain"), 82: ("强阵雨", "rain"), 85: ("阵雪", "snow"),
        86: ("阵雪", "snow"), 95: ("雷阵雨", "storm"), 96: ("雷阵雨伴冰雹", "storm"), 99: ("雷阵雨伴冰雹", "storm")}


BOARD_WEATHER_FILE = os.path.join(BASE_DIR, "board_weather.json")


# 彩云天气现象 → (中文, 看板图标)
_SKYCON = {"CLEAR_DAY": ("晴", "sun"), "CLEAR_NIGHT": ("晴", "sun"),
           "PARTLY_CLOUDY_DAY": ("多云", "sun-cloud"), "PARTLY_CLOUDY_NIGHT": ("多云", "sun-cloud"),
           "CLOUDY": ("阴", "cloud"), "LIGHT_HAZE": ("轻度雾霾", "fog"), "MODERATE_HAZE": ("中度雾霾", "fog"),
           "HEAVY_HAZE": ("重度雾霾", "fog"), "LIGHT_RAIN": ("小雨", "drizzle"), "MODERATE_RAIN": ("中雨", "rain"),
           "HEAVY_RAIN": ("大雨", "rain"), "STORM_RAIN": ("暴雨", "storm"), "FOG": ("雾", "fog"),
           "LIGHT_SNOW": ("小雪", "snow"), "MODERATE_SNOW": ("中雪", "snow"), "HEAVY_SNOW": ("大雪", "snow"),
           "STORM_SNOW": ("暴雪", "snow"), "DUST": ("浮尘", "fog"), "SAND": ("沙尘", "fog"), "WIND": ("大风", "cloud")}


def _caiyun_get(token, c, kind):
    url = "https://api.caiyunapp.com/v2.6/%s/%.4f,%.4f/%s?lang=zh_CN&dailysteps=3&hourlysteps=24" % (
        token, c["lon"], c["lat"], kind)
    req = urllib.request.Request(url, headers={"User-Agent": "RouterKeeper"})
    try:
        with urllib.request.urlopen(req, timeout=12) as r:
            j = json.loads(r.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        try:
            j = json.loads(e.read().decode("utf-8"))
        except Exception:
            raise RuntimeError(f"彩云返回 HTTP {e.code}")
    if j.get("status") != "ok":
        raise RuntimeError(str(j.get("error") or j.get("status") or "彩云返回出错")[:120])
    return j.get("result") or {}


def _weather_caiyun(c, token):
    """一次 /weather 拿全部(含分钟级);免费令牌不给 /weather 就改成 实况+逐天 两次"""
    mode = _board_cache.get("caiyun_mode") or "weather"
    if mode == "weather":
        try:
            res = _caiyun_get(token, c, "weather")
        except RuntimeError as e:
            if "token" in str(e).lower() and "invalid" in str(e).lower():
                raise
            mode = _board_cache["caiyun_mode"] = "split"
            log(f"[看板天气] 彩云 /weather 用不了({e}),改成分开取")
    if mode == "split":
        res = {"realtime": _caiyun_get(token, c, "realtime").get("realtime") or {},
               "daily": _caiyun_get(token, c, "daily").get("daily") or {}}
    rt, dl = res.get("realtime") or {}, res.get("daily") or {}
    if "temperature" not in rt:
        raise RuntimeError("彩云没返回实况")
    sky = str(rt.get("skycon") or "")
    t = _SKYCON.get(sky, ("", "cloud"))
    w = {"temp": round(rt.get("temperature") or 0), "feel": round(rt.get("apparent_temperature") or rt.get("temperature") or 0),
         "hum": round((rt.get("humidity") or 0) * 100), "text": t[0], "icon": t[1],
         "day": not sky.endswith("_NIGHT"), "days": [], "src": "彩云"}
    aq = (rt.get("air_quality") or {})
    desc = ((aq.get("description") or {}).get("chn") or "")
    if desc:
        w["air"] = desc
    mn = res.get("minutely") or {}
    if mn.get("description"):
        w["rain_hint"] = str(mn["description"])[:40]
        w["rain_soon"] = any(k in w["rain_hint"] for k in ("雨", "雪")) and "不会" not in w["rain_hint"]
    names = ["今天", "明天", "后天"]
    temps = dl.get("temperature") or []
    skys = dl.get("skycon") or dl.get("skycon_08h_20h") or []
    pre = dl.get("precipitation") or []
    for i, tt in enumerate(temps[:3]):
        d = str(tt.get("date") or "")[:10]
        sv = str((skys[i] or {}).get("value") if i < len(skys) else "")
        st = _SKYCON.get(sv, ("", "cloud"))
        prob = (pre[i] or {}).get("probability") if i < len(pre) else None
        w["days"].append({"name": names[i], "date": d[5:].replace("-", "/"), "hi": round(tt.get("max") or 0),
                          "lo": round(tt.get("min") or 0), "rain": prob, "text": st[0], "icon": st[1]})
    _board_cache["weather_src"] = {"src": "彩云", "ok": True, "minutely": bool(mn.get("description")),
                                   "mode": mode, "at": datetime.now().strftime("%m-%d %H:%M"), "err": ""}
    return w


# ---- 和风天气:分钟级降雨(后台线程取,10 分钟一次,不拖慢看板) ----
_qw = {"at": 0, "busy": False, "ok": None, "err": "", "data": None, "summary": "", "fail": 0}


def _qw_fetch(c):
    url = "https://%s/v7/minutely/5m?location=%.2f,%.2f&lang=zh" % (c["qweather_host"], c["lon"], c["lat"])
    req = urllib.request.Request(url, headers={"User-Agent": "RouterKeeper", "X-QW-Api-Key": c["qweather_key"],
                                               "Accept-Encoding": "gzip"})
    def body(r):
        b = r.read()
        if b[:2] == b"\x1f\x8b":
            import gzip
            b = gzip.decompress(b)
        return json.loads(b.decode("utf-8") or "{}")
    try:
        with urllib.request.urlopen(req, timeout=12) as r:
            j = body(r)
    except urllib.error.HTTPError as e:
        try:
            j = body(e)
        except Exception:
            j = {}
        er = j.get("error") or {}
        msg = {401: "Key 不对，或者这个 Key 和 Host 不是同一个账号的", 403: "这个账号没有分钟级降雨的权限（或 Key 限制了来源）",
               402: "免费额度用完了 / 账号欠费", 429: "请求太频繁", 404: "Host 填错了"}.get(e.code)
        raise RuntimeError(msg or f"和风返回 HTTP {e.code} {er.get('title') or er.get('detail') or ''}".strip())
    except urllib.error.URLError as e:
        raise RuntimeError(f"连不上 {c['qweather_host']}（Host 填错了？）：{e.reason}")
    code = str(j.get("code") or "")
    if code != "200":
        msg = {"204": "你这个位置暂时没有分钟级数据", "401": "Key 不对", "402": "免费额度用完了",
               "403": "这个账号没有分钟级降雨的权限"}.get(code)
        raise RuntimeError(msg or f"和风返回代码 {code}")
    mins = j.get("minutely") or []
    pre = []
    for m in mins:
        try:
            pre.append(float(m.get("precip") or 0))
        except Exception:
            pre.append(0.0)
    summ = str(j.get("summary") or "")[:40]
    first = next((i for i, v in enumerate(pre) if v > 0), None)
    return {"summary": summ, "precip": pre[:24], "soon": first is not None,
            "now": bool(pre and pre[0] > 0), "first_min": None if first is None else first * 5}


def _qw_run(c):
    try:
        d = _qw_fetch(c)
        _qw.update({"data": d, "ok": True, "err": "", "summary": d["summary"], "fail": 0,
                    "at": time.time(), "at_s": datetime.now().strftime("%m-%d %H:%M")})
    except Exception as e:
        _qw["fail"] = _qw.get("fail", 0) + 1
        _qw.update({"ok": False, "err": str(e)[:120], "at": time.time()})
        if _qw["fail"] <= 3 or _qw["fail"] % 20 == 0:
            log(f"[看板天气] 和风分钟级降雨取不到: {e}")
    finally:
        _qw["busy"] = False


def _qw_kick(c):
    if _qw.get("busy"):
        return
    _qw["busy"] = True
    threading.Thread(target=_qw_run, args=(c,), daemon=True).start()


def _board_rain(c, w):
    """有和风就用和风的分钟级降雨覆盖天气里的那行提示;返回新的 dict,不改缓存"""
    if not (c.get("qweather_key") and c.get("qweather_host")) or not w:
        return w
    every = 600 if _qw.get("ok") is not False else min(3600, 300 * max(1, _qw.get("fail", 1)))
    if time.time() - _qw.get("at", 0) > every:
        _qw_kick(c)
    d = _qw.get("data")
    if not d or time.time() - _qw.get("at", 0) > 3600 and _qw.get("ok") is False:
        return w
    w = dict(w)
    w["rain_hint"] = d["summary"] or ("正在下雨" if d["now"] else "两小时内不会下雨")
    w["rain_soon"] = bool(d["soon"])
    w["rain_src"] = "和风"
    if d["soon"]:
        w["rain_bar"] = d["precip"]
    return w


def _board_weather(c):
    now = time.time()
    token = str(c.get("caiyun_token") or "")
    if _board_cache["weather"] is None:
        _board_cache["weather"] = _read_json(BOARD_WEATHER_FILE, None)
    every = 1800 if token else 1200                  # 彩云免费额度有限:半小时取一次
    if _board_cache["weather"] and _board_cache["weather_at"] and now - _board_cache["weather_at"] < every:
        return _board_cache["weather"]
    if now - _board_cache["weather_at"] < 120 and _board_cache["weather_err"]:
        return _board_cache["weather"]
    if token:
        _board_cache["weather_at"] = now
        try:
            w = _weather_caiyun(c, token)
            w["at"] = datetime.now().strftime("%H:%M")
            _board_cache["weather"], _board_cache["weather_err"] = w, ""
            try:
                _write_json(BOARD_WEATHER_FILE, w)
            except Exception:
                pass
            return w
        except Exception as e:
            log(f"[看板天气] 彩云取不到,这次用 Open-Meteo: {e}")
            _board_cache["weather_src"] = {"src": "Open-Meteo", "ok": False, "err": f"彩云取不到：{str(e)[:100]}",
                                           "at": datetime.now().strftime("%m-%d %H:%M")}
            _board_cache["weather_at"] = 0
    w = _weather_openmeteo(c)
    if w and not token:
        _board_cache["weather_src"] = {"src": "Open-Meteo", "ok": True, "at": datetime.now().strftime("%m-%d %H:%M"), "err": ""}
    return w


def _weather_openmeteo(c):
    now = time.time()
    _board_cache["weather_at"] = now
    url = ("https://api.open-meteo.com/v1/forecast?latitude=%.3f&longitude=%.3f"
           "&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,is_day"
           "&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max"
           "&timezone=Asia%%2FShanghai&forecast_days=3") % (c["lat"], c["lon"])
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "RouterKeeper"})
        with urllib.request.urlopen(req, timeout=12) as r:
            j = json.loads(r.read().decode("utf-8"))
        cur, dl = j.get("current") or {}, j.get("daily") or {}
        code = int(cur.get("weather_code") or 0)
        w = {"temp": round(cur.get("temperature_2m", 0)), "feel": round(cur.get("apparent_temperature", 0)),
             "hum": round(cur.get("relative_humidity_2m", 0)), "text": _WMO.get(code, ("", "cloud"))[0],
             "icon": _WMO.get(code, ("", "cloud"))[1], "day": bool(cur.get("is_day", 1)), "days": [], "src": "Open-Meteo"}
        names = ["今天", "明天", "后天"]
        for i, d in enumerate((dl.get("time") or [])[:3]):
            dc = int((dl.get("weather_code") or [0])[i] or 0)
            w["days"].append({"name": names[i], "date": d[5:].replace("-", "/"),
                              "hi": round((dl.get("temperature_2m_max") or [0])[i]),
                              "lo": round((dl.get("temperature_2m_min") or [0])[i]),
                              "rain": (dl.get("precipitation_probability_max") or [None] * 3)[i],
                              "text": _WMO.get(dc, ("", "cloud"))[0], "icon": _WMO.get(dc, ("", "cloud"))[1]})
        w["at"] = datetime.now().strftime("%H:%M")
        _board_cache["weather"], _board_cache["weather_err"] = w, ""
        try:
            _write_json(BOARD_WEATHER_FILE, w)
        except Exception:
            pass
    except Exception as e:
        _board_cache["weather_err"] = str(e)[:80]
        log(f"看板天气获取失败: {e}")
    return _board_cache["weather"]


def _sun_minutes(lat, lon, d, rise):
    """当地(北京时间)离午夜多少分钟。跟 ESP32 固件用的同一个算法。"""
    import math
    n = d.timetuple().tm_yday
    lng_h = lon / 15.0
    t = n + ((6.0 if rise else 18.0) - lng_h) / 24.0
    m = 0.9856 * t - 3.289
    rad = math.radians
    L = (m + 1.916 * math.sin(rad(m)) + 0.020 * math.sin(rad(2 * m)) + 282.634) % 360
    ra = math.degrees(math.atan(0.91764 * math.tan(rad(L)))) % 360
    ra = (ra + (math.floor(L / 90) * 90 - math.floor(ra / 90) * 90)) / 15.0
    sin_dec = 0.39782 * math.sin(rad(L))
    cos_dec = math.cos(math.asin(sin_dec))
    cos_h = (math.cos(rad(90.833)) - sin_dec * math.sin(rad(lat))) / (cos_dec * math.cos(rad(lat)))
    if cos_h > 1 or cos_h < -1:
        return None
    h = (360 - math.degrees(math.acos(cos_h)) if rise else math.degrees(math.acos(cos_h))) / 15.0
    T = h + ra - 0.06571 * t - 6.622
    return int(round(((T - lng_h + 8) % 24) * 60)) % 1440


def _board_lunar(now):
    try:
        from lunar_python import Solar
        from lunar_python.util import HolidayUtil
    except ImportError:
        # 第一次用:后台装一下(纯 Python,一百多 KB),装好之前先不显示农历
        if time.time() - _board_cache["lunar_try"] > 3600:
            _board_cache["lunar_try"] = time.time()
            threading.Thread(target=lambda: subprocess.run(
                ["python3", "-m", "pip", "install", "-q", "lunar_python"], capture_output=True, timeout=600),
                daemon=True).start()
        return None
    try:
        s = Solar.fromYmd(now.year, now.month, now.day)
        l = s.getLunar()
        out = {"text": f"{l.getMonthInChinese()}月{l.getDayInChinese()}", "year": f"{l.getYearInGanZhi()}{l.getYearShengXiao()}年",
               "jieqi": l.getJieQi() or "", "festival": ""}
        fs = list(l.getFestivals()) + list(s.getFestivals())
        if fs:
            out["festival"] = fs[0]
        nj = l.getNextJieQi()
        nd = nj.getSolar()
        days = (datetime(nd.getYear(), nd.getMonth(), nd.getDay()) - datetime(now.year, now.month, now.day)).days
        if not out["jieqi"]:
            out["next_jieqi"] = f"{days} 天后{nj.getName()}" if 0 < days <= 7 else ""
        h = HolidayUtil.getHoliday(now.year, now.month, now.day)
        if h:
            out["holiday"] = h.getName() + ("调休上班" if h.isWork() else "")
        t = now + timedelta(days=1)
        h2 = HolidayUtil.getHoliday(t.year, t.month, t.day)
        if h2 and h2.isWork():
            out["tomorrow"] = "明天调休要上班"
        elif h2 and not h:
            out["tomorrow"] = f"明天{h2.getName()}放假"
        return out
    except Exception as e:
        log(f"看板农历出错: {e}")
        return None


def _board_virtual(force=False):
    now = time.time()
    if not force and _board_cache["virt"] is not None and now - _board_cache["virt_at"] < 5:
        return _board_cache["virt"]
    _board_cache["virt_at"] = now
    try:
        with _presence_lock:
            _, st = _esp_host()
        _board_cache["virt"] = st.get("virtual") or []
    except Exception:
        _board_cache["virt"] = _board_cache["virt"] or []
    return _board_cache["virt"]


def _board_countdowns(c, now):
    today = datetime(now.year, now.month, now.day)
    out = []
    for x in c.get("countdowns") or []:
        try:
            d = datetime.strptime(x["date"], "%Y-%m-%d")
            if x.get("yearly"):
                d = d.replace(year=today.year)
                if d < today:
                    d = d.replace(year=today.year + 1)
            days = (d - today).days
            if days < 0:
                continue
            out.append({"name": x["name"], "days": days, "date": f"{d.month}月{d.day}日"})
        except Exception:
            continue
    out.sort(key=lambda x: x["days"])
    return out


# ---------- 空气(大金空气传感器,ESPHome 固件自带的网页接口)----------
# 新版 ESPHome 按「实体名字」取值:GET http://IP/sensor/<名字>  → {"id":..,"value":1153,"state":"1153 ppm"}
AIR_SENSORS = (("co2", "DAIKIN CO2 Sensor"), ("pm25", "DAIKIN PM2.5 Sensor"), ("temp", "DAIKIN Temperature Sensor"),
               ("hum", "DAIKIN Humidity Sensor"), ("tvoc", "DAIKIN TVOC Sensor"))
AIR_EVERY = 5           # 多少秒整理一次读数(大金的 PM2.5 每秒更新,CO2 每 10 秒,TVOC/温湿度每 15 秒)
AIR_POLL = 30           # 订阅连不上时,退回按网址轮询的间隔(别问太勤,ESP32 的网页服务扛不住)

# 主路:订阅大金的 /events(SSE)。只占一条长连接,大金有新读数会自己推过来,比反复轮询轻得多也更及时
_air_live = {"vals": {}, "seen": 0, "host": "", "up": None, "err": "", "since": 0, "reboots": 0}


# ---------- 大金指示灯:报警灯开关 / 夜间自动关灯(需要阿波改过的大金固件 r3-abo1)----------
# 大金上的开关:DAIKIN Alarm LED(超标报警灯)、DAIKIN Night LED Off(夜间关灯)、Night Start/End Hour(几点到几点)
# 可以各绑一个 ESP32 虚拟开关进苹果家庭:家庭里拨 → 路由器改大金;App / 大金网页改了 → 路由器把虚拟开关拨过去
AIR_LED_ENT = {"alarm": ("switch", "DAIKIN Alarm LED"), "night": ("switch", "DAIKIN Night LED Off"),
               "start": ("number", "DAIKIN Night Start Hour"), "end": ("number", "DAIKIN Night End Hour")}
AIR_LED_VNAME = {"alarm": "大金报警灯", "night": "大金夜间关灯"}
_air_led = {}            # 大金上现在的值(实时订阅推过来的 + 自己改的)


class _NoFw(Exception):
    pass


def _daikin_ent(host, kind, name, action=None, value=None):
    """读 / 改大金的一个开关或数值。新版 ESPHome 用名字当地址,老版用 object_id,两种都试"""
    oid = re.sub(r"[^a-z0-9]+", "_", name.lower()).strip("_")
    for ident in (quote(name), oid):
        path = f"/{kind}/{ident}" + (f"/{action}" if action else "") + (f"?value={value}" if value is not None else "")
        req = urllib.request.Request(f"http://{host}{path}", data=b"" if action else None,
                                     method="POST" if action else "GET")
        try:
            with _no_proxy.open(req, timeout=6) as r:
                body = r.read()
            if action:
                return {}
            return json.loads(body.decode("utf-8", "replace") or "{}")
        except urllib.error.HTTPError as e:
            if e.code == 404:
                continue
            raise
    raise _NoFw(name)


def _air_led_sse(j):
    """实时订阅里收到大金开关 / 数值的变化"""
    sid = str(j.get("id") or "")
    for k, (kind, name) in AIR_LED_ENT.items():
        if sid in (f"{kind}/{name}", f"{kind}-" + re.sub(r"[^a-z0-9]+", "_", name.lower()).strip("_")) \
                or str(j.get("name") or "") == name:
            v = j.get("value")
            if kind == "switch":
                on = v if isinstance(v, bool) else str(j.get("state") or "").upper() == "ON"
                old = _air_led.get(k)
                _air_led[k] = on
                if old != on:
                    threading.Thread(target=_air_led_vsync, args=(k, on), daemon=True).start()
            elif isinstance(v, (int, float)):
                _air_led[k] = int(v)
            return


def _air_led_vsync(k, on):
    """大金这边变了 → 绑定的虚拟开关也拨过去(家庭 App 里显示一致)"""
    vid = int((_air_cfg().get("led") or {}).get(k + "_vid") or 0)
    if not vid:
        return
    try:
        cur = next((v for v in (_board_virtual(force=True) or []) if int(v.get("id") or 0) == vid), None)
        if cur is not None and bool(cur.get("on")) != on:
            presence_virtual_set({"id": vid, "on": on})
            _board_cache["virt_at"] = 0
    except Exception as e:
        log(f"[大金灯] 同步虚拟开关失败: {e}")


def _air_led_virtual_event(ev):
    """苹果家庭里拨了绑定的虚拟开关 → 改大金"""
    if ev.get("type") not in ("virtual_on", "virtual_off"):
        return
    vid = int(ev.get("target") or 0)
    led = _air_cfg().get("led") or {}
    for k in ("alarm", "night"):
        if vid and vid == int(led.get(k + "_vid") or 0):
            on = ev["type"] == "virtual_on"
            if _air_led.get(k) == on:
                return
            host = (_board_cfg().get("air_host") or "").strip()

            def go():
                try:
                    _daikin_ent(host, "switch", AIR_LED_ENT[k][1], "turn_on" if on else "turn_off")
                    _air_led[k] = on
                    log(f"[大金灯] 苹果家庭:{AIR_LED_VNAME[k]} → {'开' if on else '关'}")
                except Exception as e:
                    log(f"[大金灯] 家庭里拨了{AIR_LED_VNAME[k]},改大金失败: {e}")
            threading.Thread(target=go, daemon=True).start()
            return


def air_led(data):
    """读 / 改大金指示灯。data 里给 alarm / night(true/false)、start / end(0~23 点)就改;
    homekit: {"key": "alarm"|"night", "on": true/false} 接入 / 退出苹果家庭"""
    host = (_board_cfg().get("air_host") or "").strip()
    if not host:
        raise ApiError("还没设置大金的地址")
    try:
        for k in ("alarm", "night"):
            if data.get(k) is not None:
                on = bool(data[k])
                _daikin_ent(host, "switch", AIR_LED_ENT[k][1], "turn_on" if on else "turn_off")
                _air_led[k] = on
                _air_led_vsync(k, on)
        for k in ("start", "end"):
            if data.get(k) is not None:
                v = max(0, min(23, int(data[k])))
                _daikin_ent(host, "number", AIR_LED_ENT[k][1], "set", v)
                _air_led[k] = v
        cur = {}
        for k, (kind, name) in AIR_LED_ENT.items():
            j = _daikin_ent(host, kind, name)
            v = j.get("value")
            if kind == "switch":
                cur[k] = v if isinstance(v, bool) else str(j.get("state") or "").upper() == "ON"
            else:
                try:
                    cur[k] = int(float(v))
                except Exception:
                    cur[k] = None
        _air_led.update({k: v for k, v in cur.items() if v is not None})
        try:
            cur["clock"] = str(_daikin_ent(host, "text_sensor", "DAIKIN Night Status").get("state") or "")
        except Exception:
            cur["clock"] = ""                     # 老一点的改版固件没有这一项
    except _NoFw:
        return {"fw": False, "online": True}
    except (urllib.error.URLError, OSError, socket.timeout) as e:
        return {"fw": True, "online": False, "err": str(e)[:60]}

    hk = data.get("homekit")
    if isinstance(hk, dict) and hk.get("key") in ("alarm", "night"):
        k = hk["key"]
        with _air_lock:
            c = _air_cfg()
            led = dict(c.get("led") or {})
        vid = int(led.get(k + "_vid") or 0)
        if hk.get("on") and not vid:
            name = AIR_LED_VNAME[k]
            before = {int(v.get("id") or 0) for v in (_board_virtual(force=True) or [])}
            presence_virtual({"id": 0, "name": name, "type": "switch", "auto_off": 0, "persist": True})
            time.sleep(0.5)
            after = _board_virtual(force=True) or []
            new = [v for v in after if int(v.get("id") or 0) not in before]
            hit = next((v for v in new if (v.get("name") or "") == name), new[0] if new else None)
            if not hit:
                raise ApiError("虚拟开关建好了但没找到它的编号,刷新一下")
            led[k + "_vid"] = int(hit["id"])
            presence_virtual_set({"id": led[k + "_vid"], "on": bool(cur.get(k))})
        elif not hk.get("on") and vid:
            try:
                presence_virtual_del({"id": vid})
            except Exception as e:
                log(f"[大金灯] 删虚拟开关失败: {e}")
            led.pop(k + "_vid", None)
        with _air_lock:
            c = _air_cfg()
            c["led"] = led
            _write_json(AIR_FILE, c)
        _board_cache["virt_at"] = 0

    led = _air_cfg().get("led") or {}
    virt = {int(v.get("id") or 0): v for v in (_board_virtual() or [])}
    out = {"fw": True, "online": True}
    out.update(cur)
    for k in ("alarm", "night"):
        vid = int(led.get(k + "_vid") or 0)
        v = virt.get(vid)
        out[k + "_vid"] = vid
        out[k + "_vname"] = (v.get("name") or "") if v else ""
    return out


def _air_sse_once(host):
    by_id = {}
    for k, name in AIR_SENSORS:
        by_id["sensor/" + name] = k
        by_id[name] = k
    with _no_proxy.open(f"http://{host}/events", timeout=35) as resp:   # 大金每 10 秒发一次 ping,35 秒没动静就算断了
        _air_live.update(vals={}, host=host, err="", since=int(time.time()))
        log(f"[空气] 已订阅 {host} 的实时数据")
        ev, data = "", []
        for raw in resp:
            line = raw.decode("utf-8", "replace").rstrip("\r\n")
            if line:
                if line.startswith("event:"):
                    ev = line[6:].strip()
                elif line.startswith("data:"):
                    data.append(line[5:].lstrip())
                continue
            if data and ev in ("state", "ping"):
                try:
                    j = json.loads("\n".join(data))
                except Exception:
                    j = None
                if isinstance(j, dict):
                    _air_live["seen"] = time.time()
                    if ev == "state":
                        k = by_id.get(str(j.get("id") or "")) or by_id.get(str(j.get("name") or ""))
                        v = j.get("value")
                        if k and isinstance(v, (int, float)) and v == v:
                            _air_live["vals"][k] = round(float(v), 1)
                        elif not k:
                            _air_led_sse(j)
                    elif isinstance(j.get("uptime"), (int, float)):
                        up, old = int(j["uptime"]), _air_live["up"]
                        if old is not None and up + 30 < old:
                            _air_live["reboots"] += 1
                            log(f"[空气] 大金重启过(之前运行了 {old // 60} 分钟)")
                        _air_live["up"] = up
            ev, data = "", []
            if (_board_cfg().get("air_host") or "").strip() != host:
                return                                  # 地址改了,重连新的


def _air_sse_loop():
    time.sleep(8)
    wait = 5
    while True:
        host = (_board_cfg().get("air_host") or "").strip()
        if not host:
            time.sleep(10)
            continue
        t0 = time.time()
        try:
            _air_sse_once(host)
        except Exception as e:
            msg = str(e)[:80]
            if msg != _air_live["err"]:
                log(f"[空气] 实时数据断开: {msg}")
            _air_live["err"] = msg
        wait = 5 if time.time() - t0 > 120 else min(60, wait * 2)
        time.sleep(wait)


def _air_from_live(host):
    """订阅正常(最近 40 秒有消息、读数齐)就直接用推过来的读数"""
    L = _air_live
    if L["host"] != host or time.time() - L["seen"] > 40 or not L["vals"]:
        return None
    out = {"at": int(time.time()), "online": True}
    for k, _ in AIR_SENSORS:
        out[k] = L["vals"].get(k)
    return out


def _air_fetch(host):
    out, ok = {"at": int(time.time())}, 0
    for k, name in AIR_SENSORS:
        out[k] = None
        try:
            with _no_proxy.open(f"http://{host}/sensor/{quote(name)}", timeout=4) as r:
                j = json.loads(r.read().decode("utf-8", "replace"))
            v = j.get("value")
            if isinstance(v, (int, float)) and v == v:
                out[k] = round(float(v), 1)
                ok += 1
        except Exception as e:
            out["error"] = str(e)[:80]
            if not ok and k == "co2":           # 第一个就连不上,后面的不用试了
                break
    out["online"] = ok > 0
    return out


def _board_air(c):
    """看板用:后台 _air_loop 整理好的读数,这里只读缓存"""
    if not (c.get("air_host") or "").strip():
        return None
    return _board_cache.get("air") or {"loading": True}


# ---------- 空气:后台轮询 + 24 小时历史 + 虚拟传感器(给苹果家庭做自动化)----------
# 规则存在 air.json:某一项读数满足条件(高于 / 低于 / 在区间内 / 在区间外)持续够久 → 打开 ESP32 上对应的虚拟设备,
# 不满足持续够久 → 关掉。虚拟设备在家庭 App 里就是一个传感器,可以拿来做自动化;路由管家自己的规则也能用它触发。

AIR_FILE = os.path.join(BASE_DIR, "air.json")
AIR_HIST_FILE = os.path.join(BASE_DIR, "air_hist.json")
AIR_KEYS = ("co2", "pm25", "temp", "hum", "tvoc")
AIR_CN = {"co2": "CO2", "pm25": "PM2.5", "temp": "温度", "hum": "湿度", "tvoc": "TVOC"}
AIR_MODES = ("above", "below", "between", "outside")
AIR_DEV_TYPES = ("occupancy", "motion", "contact", "switch")
AIR_HIST_STEP = 60                  # 每分钟记一个平均值
AIR_HIST_DAYS = 3                   # 留 3 天(能查今天、昨天、前天)
AIR_HIST_KEEP = AIR_HIST_DAYS * 1440 + 60
AIR_HIST_SAVE = 600                 # 每 10 分钟写一次盘(少写 U 盘);重启最多丢 10 分钟
_air = {"hist": None, "acc": {}, "acc_t0": 0, "state": {}, "saved": 0,
        "last_ok": time.time(), "last_ok_m": time.monotonic(), "offline_sent": False, "events": [], "pushed": {}}
# 计时一律用 time.monotonic():路由器没有电池时钟,开机那几秒系统时间是旧的,
# 等联网对上时间会一下子跳十几个小时,用墙上时间算「断了多久」就会误报
_air_lock = threading.RLock()


def _air_cfg():
    c = _read_json(AIR_FILE, {})
    if not isinstance(c.get("rules"), list):
        c["rules"] = []
    return c


def _air_hist():
    if _air["hist"] is None:
        h = _read_json(AIR_HIST_FILE, [])
        _air["hist"] = [x for x in h if isinstance(x, list) and len(x) == 1 + len(AIR_KEYS)] if isinstance(h, list) else []
    return _air["hist"]


def _air_hist_add(d):
    now = int(time.time())
    with _air_lock:
        acc = _air["acc"]
        if not _air["acc_t0"]:
            _air["acc_t0"] = now
        for k in AIR_KEYS:
            if d.get(k) is not None:
                acc.setdefault(k, []).append(float(d[k]))
        if now - _air["acc_t0"] < AIR_HIST_STEP:
            return
        row = [now] + [round(sum(acc[k]) / len(acc[k]), 1) if acc.get(k) else None for k in AIR_KEYS]
        h = _air_hist()
        if h and now < h[-1][0] - 60:                  # 系统时间比上一条还早(开机还没对时),这一分钟不记
            _air["acc"], _air["acc_t0"] = {}, now
            return
        h.append(row)
        cut = now - AIR_HIST_DAYS * 86400 - 3600
        if h[0][0] < cut or len(h) > AIR_HIST_KEEP:
            h[:] = [x for x in h if x[0] >= cut][-AIR_HIST_KEEP:]
        _air["acc"], _air["acc_t0"] = {}, now
        if now - _air["saved"] >= AIR_HIST_SAVE:
            _air_hist_save()


def _air_hist_save():
    with _air_lock:
        h = _air["hist"]
        if h is None:
            return
        _air["saved"] = int(time.time())
        try:
            tmp = AIR_HIST_FILE + ".tmp"
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump(h, f, separators=(",", ":"))
            os.replace(tmp, AIR_HIST_FILE)
        except Exception as e:
            log(f"[空气] 存历史失败: {e}")


def _air_bucket(rows, n):
    """行数太多时按时间分桶求平均,保留最高值所在的形状"""
    if n <= 0 or len(rows) <= n:
        return rows
    t0, t1 = rows[0][0], rows[-1][0]
    span = max(1.0, (t1 - t0) / n)
    out, cur, idx = [], [], None
    for r in rows:
        i = min(n - 1, int((r[0] - t0) / span))
        if idx is not None and i != idx:
            out.append(_air_avg(cur))
            cur = []
        idx = i
        cur.append(r)
    if cur:
        out.append(_air_avg(cur))
    return out


def _air_avg(rows):
    res = [int(sum(r[0] for r in rows) / len(rows))]
    for j in range(1, 1 + len(AIR_KEYS)):
        vs = [r[j] for r in rows if r[j] is not None]
        res.append(round(sum(vs) / len(vs), 1) if vs else None)
    return res


def _air_cond(r, v):
    lo, hi, m = float(r.get("lo") or 0), r.get("hi"), r.get("mode")
    hi = float(hi) if hi is not None else lo
    if m == "above":
        return v >= lo
    if m == "below":
        return v <= lo
    if m == "between":
        return lo <= v <= hi
    if m == "outside":
        return v < lo or v > hi
    return False


def _air_vstate(vid):
    for v in (_board_virtual(force=True) or []):
        if int(v.get("id") or 0) == int(vid):
            return bool(v.get("on"))
    return None


def _air_rules_eval(d):
    now = time.time()
    st = _air["state"]
    for r in _air_cfg()["rules"]:
        rid, vid = r.get("id"), int(r.get("vid") or 0)
        if not rid or not vid or r.get("on") is False:
            continue
        v = d.get(r.get("metric"))
        if v is None:
            continue
        s = st.setdefault(rid, {"active": None, "since": None, "cond": None})
        if s["active"] is None:
            s["active"] = bool(_air_vstate(vid))
        c = _air_cond(r, float(v))
        s["cond"] = c
        pk = _air["pushed"].get(rid)
        if pk and pk.get("on") and not pk.get("off"):
            pk["max"] = max(float(v), pk.get("max", float(v)))
            pk["min"] = min(float(v), pk.get("min", float(v)))
        if c == s["active"]:
            s["since"] = None
            continue
        if s["since"] is None:
            s["since"] = now
        need = int(r.get("hold") or 0) if c else int(r.get("clear") or 0)
        if now - s["since"] < need:
            continue
        try:
            presence_virtual_set({"id": vid, "on": c})
            s["active"], s["since"], s["changed"] = c, None, int(now)
            _board_cache["virt_at"] = 0
            log(f"[空气] {r.get('name')}:{AIR_CN.get(r.get('metric'), '')} {v:g} → {'触发' if c else '恢复'}")
            if c:
                _air["events"] = ([e for e in _air["events"] if now - e[0] < 2 * 86400] + [(int(now), r.get("name") or "")])[-200:]
            _air_alert(r, c, float(v))
        except Exception as e:
            log(f"[空气] {r.get('name')} 改虚拟设备失败: {e}")


def _air_loop():
    time.sleep(12)
    while True:
        try:
            _air_tick()
        except Exception as e:
            log(f"[空气] 推送检查出错: {e}")
        try:
            host = (_board_cfg().get("air_host") or "").strip()
            if host:
                d = _air_from_live(host)
                if d is None:
                    if time.time() - _air.get("polled", 0) < AIR_POLL:
                        time.sleep(AIR_EVERY)
                        continue
                    _air["polled"] = time.time()
                    d = _air_fetch(host)
                old = _board_cache.get("air") or {}
                if not d["online"] and old.get("online") and time.time() - (old.get("at") or 0) < 90:
                    d = dict(old, stale=True)    # 偶尔一次没取到,先显示上一次的
                _board_cache["air"], _board_cache["air_at"] = d, time.time()
                if d.get("online") and not d.get("stale"):
                    _air["last_ok"], _air["last_ok_m"] = time.time(), time.monotonic()
                    _air_hist_add(d)
                    _air_hk_push(d)
                    _air_rules_eval(d)
        except Exception as e:
            log(f"[空气] 出错: {e}")
        time.sleep(AIR_EVERY)


# ---------- 大金读数接入苹果家庭(ESP32「阿波在家」固件 1.8.0 起)----------
# 路由器把读数发给 ESP32,家庭 App 里多一个「大金空气」:温度 / 湿度 / 二氧化碳 / 空气质量
AIR_HK_EVERY = 60                # 读数没变化也至少一分钟发一次(ESP32 超过 10 分钟没收到就标成不在工作)
AIR_HK_STEP = {"co2": 10, "pm25": 1, "temp": 0.1, "hum": 1}
_air_hk = {"at": 0, "try": 0, "sent": {}, "busy": False, "err": ""}


def _air_hk_send(d):
    body = {k: float(d[k]) for k in AIR_HK_STEP if d.get(k) is not None}
    body["on"] = True
    _esp_post("/api/air", body)
    _air_hk.update({"at": time.monotonic(), "sent": body, "err": ""})


def _air_hk_push(d):
    """有明显变化(最快 15 秒一次)或者满一分钟就发一次;在后台线程里发,ESP32 不在线也不拖住别的事"""
    if not _air_cfg().get("homekit") or _air_hk["busy"]:
        return
    now = time.monotonic()
    if now - _air_hk["try"] < (120 if _air_hk["err"] else 15):
        return
    old = _air_hk["sent"]
    moved = any(d.get(k) is not None and abs(float(d[k]) - old.get(k, -1e9)) >= s for k, s in AIR_HK_STEP.items())
    if not moved and now - _air_hk["at"] < AIR_HK_EVERY:
        return
    _air_hk.update({"busy": True, "try": now})

    def go():
        try:
            _air_hk_send(d)
        except Exception as e:
            if str(e) != _air_hk["err"]:
                log(f"[空气] 发给苹果家庭失败: {e}")
            _air_hk["err"] = str(e)[:80] or "发送失败"
        finally:
            _air_hk["busy"] = False
    threading.Thread(target=go, daemon=True).start()


def air_homekit(data):
    """看 / 改「大金读数接入苹果家庭」。on: true/false"""
    try:
        with _presence_lock:
            _, st = _esp_host()
    except ApiError as e:
        if data.get("on") is not None:
            raise
        return {"on": bool(_air_cfg().get("homekit")), "online": False, "fw": True, "ver": "", "age": -1, "err": str(e)}
    fw = isinstance(st.get("air"), dict)
    if data.get("on") is not None:
        on = bool(data["on"])
        if on and not fw:
            raise ApiError("ESP32 固件要先升级到 1.8.0(在家 → 进阶 → 固件升级)")
        d = _board_cache.get("air") or {}
        if on and not d.get("online"):
            raise ApiError("现在读不到大金,等它有读数了再接入")
        if on:
            _air_hk_send(d)
        elif fw:
            _esp_post("/api/air", {"on": False})
        with _air_lock:
            c = _air_cfg()
            c["homekit"] = on
            _write_json(AIR_FILE, c)
        st["air"] = {"on": on, "age": 0 if on else -1}
    a = st.get("air") or {}
    return {"on": bool(_air_cfg().get("homekit")), "online": True, "fw": fw, "ver": str(st.get("v") or ""),
            "age": int(a.get("age", -1)), "err": _air_hk["err"] if _air_cfg().get("homekit") else ""}


def _air_rule_out(r, virt):
    s = _air["state"].get(r.get("id")) or {}
    v = virt.get(int(r.get("vid") or 0))
    return {"id": str(r.get("id") or ""), "name": str(r.get("name") or ""), "on": r.get("on") is not False,
            "metric": r.get("metric") or "co2", "mode": r.get("mode") or "above",
            "lo": float(r.get("lo") or 0), "hi": (float(r["hi"]) if r.get("hi") is not None else None),
            "hold": int(r.get("hold") or 0), "clear": int(r.get("clear") or 0), "vid": int(r.get("vid") or 0),
            "active": bool(v.get("on")) if v else bool(s.get("active")),
            "cond": s.get("cond"), "pending": int(time.time() - s["since"]) if s.get("since") else 0,
            "dev_name": (v.get("name") or "") if v else "", "dev_type": (v.get("type") or "") if v else "",
            "dev_ok": v is not None,
            "to": r.get("to") if isinstance(r.get("to"), list) else None,
            "msg_on": str(r.get("msg_on") or ""), "msg_off": str(r.get("msg_off") or "")}


def air_status(data):
    c = _board_cfg()
    virt_list = []
    try:
        virt_list = _board_virtual() or []
    except Exception:
        pass
    virt = {int(v.get("id") or 0): v for v in virt_list}
    L = _air_live
    live = L["host"] == (c.get("air_host") or "").strip() and time.time() - L["seen"] < 40
    out = {"host": c.get("air_host") or "", "now": _board_cache.get("air"),
           "link": {"mode": "live" if live else "poll", "uptime": L["up"], "reboots": L["reboots"], "err": L["err"]},
           "rules": [_air_rule_out(r, virt) for r in _air_cfg()["rules"]]}
    if data.get("virtual"):
        out["push"] = _air_push_out()
    n = int(data.get("hist") or 0)
    if n > 0:
        cut = time.time() - 86400
        with _air_lock:
            rows = [x for x in _air_hist() if x[0] >= cut]
        out["hist"] = _air_bucket(rows, n)
    if data.get("virtual"):
        out["virtual"] = [{"id": int(v.get("id") or 0), "name": v.get("name") or "", "type": v.get("type") or "",
                           "on": bool(v.get("on"))} for v in virt_list if v.get("type") != "button"]
    return out


def air_hist(data):
    """查一段时间的历史:from / to 是时间戳(秒),max = 最多返回多少个点(多了就分桶平均)"""
    now = time.time()
    t1 = float(data.get("to") or now)
    t0 = float(data.get("from") or (t1 - 3600))
    if t1 <= t0:
        raise ValueError("结束时间要比开始时间晚")
    n = max(10, min(2000, int(data.get("max") or 600)))
    with _air_lock:
        h = _air_hist()
        rows = [x for x in h if t0 <= x[0] <= t1]
        first = h[0][0] if h else None
    return {"from": int(t0), "to": int(t1), "step": AIR_HIST_STEP, "first": first,
            "raw": len(rows), "rows": _air_bucket(rows, n)}


def air_save(data):
    if "host" in data:
        board_save({"air_host": data.get("host") or ""})
    r = data.get("rule")
    if isinstance(r, dict):
        name = str(r.get("name") or "").strip()[:16]
        if not name:
            raise ApiError("起个名字")
        metric, mode = str(r.get("metric") or ""), str(r.get("mode") or "")
        if metric not in AIR_KEYS:
            raise ApiError("读数选得不对")
        if mode not in AIR_MODES:
            raise ApiError("条件选得不对")
        try:
            lo = float(r.get("lo"))
            hi = float(r["hi"]) if mode in ("between", "outside") else None
        except Exception:
            raise ApiError("数值要填数字")
        if hi is not None and hi <= lo:
            raise ApiError("区间的上限要比下限大")
        rule = {"id": str(r.get("id") or "") or uuid.uuid4().hex[:8], "name": name, "on": r.get("on") is not False,
                "metric": metric, "mode": mode, "lo": lo, "hi": hi,
                "hold": max(0, min(7200, int(r.get("hold") or 0))), "clear": max(0, min(7200, int(r.get("clear") or 0))),
                "vid": int(r.get("vid") or 0)}
        rule.update(_air_rule_push_fields(r))
        nt = str(r.get("new_type") or "")
        if not rule["vid"]:
            if nt not in AIR_DEV_TYPES:
                raise ApiError("选一个虚拟设备,或者新建一个")
            dev_name = str(r.get("dev_name") or name).strip()[:16]
            before = {int(v.get("id") or 0) for v in (_board_virtual(force=True) or [])}
            presence_virtual({"id": 0, "name": dev_name, "type": nt, "auto_off": 0, "persist": True})
            time.sleep(0.5)
            after = _board_virtual(force=True) or []
            new = [v for v in after if int(v.get("id") or 0) not in before]
            hit = next((v for v in new if (v.get("name") or "") == dev_name), new[0] if new else None)
            if not hit:
                raise ApiError("虚拟设备建好了但没找到它的编号,刷新一下再选")
            rule["vid"] = int(hit["id"])
        with _air_lock:
            c = _air_cfg()
            rules = [x for x in c["rules"] if x.get("id") != rule["id"]]
            idx = next((i for i, x in enumerate(c["rules"]) if x.get("id") == rule["id"]), len(rules))
            rules.insert(min(idx, len(rules)), rule)
            c["rules"] = rules[:16]
            _write_json(AIR_FILE, c)
            _air["state"].pop(rule["id"], None)
        cur = _board_cache.get("air") or {}
        if cur.get("online"):
            _air_rules_eval(cur)
    if isinstance(data.get("push"), dict):
        _air_push_save(data["push"])
    if isinstance(data.get("toggle"), dict):
        t = data["toggle"]
        with _air_lock:
            c = _air_cfg()
            for x in c["rules"]:
                if x.get("id") == t.get("id"):
                    x["on"] = bool(t.get("on"))
            _write_json(AIR_FILE, c)
            _air["state"].pop(t.get("id"), None)
    return air_status({"virtual": True})


def air_rule_del(data):
    rid = str(data.get("id") or "")
    with _air_lock:
        c = _air_cfg()
        r = next((x for x in c["rules"] if x.get("id") == rid), None)
        if not r:
            raise ApiError("这条已经没了")
        c["rules"] = [x for x in c["rules"] if x.get("id") != rid]
        _write_json(AIR_FILE, c)
        _air["state"].pop(rid, None)
    if data.get("del_dev") and r.get("vid"):
        vid = int(r["vid"])
        if not any(int(x.get("vid") or 0) == vid for x in c["rules"]):
            try:
                presence_virtual_del({"id": vid})
            except Exception as e:
                log(f"[空气] 删虚拟设备失败: {e}")
    return air_status({"virtual": True})


# ---------- 空气:企业微信推送(查询 / 超标提醒 / 断线提醒 / 每日报告)----------
# 全部在路由器上跑,不靠 App:App 签名过期了照样能收到。

AIR_PUSH_DEFAULT = {"channels": None, "alert": True, "recover": True, "offline": True,
                    "daily": True, "daily_at": "07:30", "night_from": "22:00"}
AIR_OFFLINE_AFTER = 600          # 连不上多少秒算断线
AIR_ALERT_GAP = 900              # 同一条规则两次「触发」推送至少隔多久(秒),防止来回跳刷屏
AIR_UNIT = {"co2": " ppm", "pm25": "", "temp": "°", "hum": "%", "tvoc": ""}


def _air_push_cfg():
    p = dict(AIR_PUSH_DEFAULT)
    got = _air_cfg().get("push")
    if isinstance(got, dict):
        p.update({k: got[k] for k in AIR_PUSH_DEFAULT if k in got})
    return p


def _air_channels(p=None):
    """没设置过 → 默认发到企业微信「我的」(没有就第一个企业微信);设成空列表 = 不推送"""
    p = p or _air_push_cfg()
    if isinstance(p.get("channels"), list):
        return [str(x) for x in p["channels"]]
    try:
        chans = [c["id"] for c in channels_list()["channels"] if str(c.get("id", "")).startswith("wecom:")]
    except Exception:
        chans = []
    mine = [c for c in chans if "我的" in c]
    return (mine or chans)[:1]


def _air_push_out():
    p = _air_push_cfg()
    try:
        chans = [{"id": c["id"], "name": c.get("name") or c["id"]} for c in channels_list()["channels"]]
    except Exception:
        chans = []
    c = _board_cfg()
    return dict(p, channels=_air_channels(p), all_channels=chans, key=str(c.get("key") or ""),
                port=LAN_PORT, path=f"/board/air?k={c.get('key') or ''}", topic=TOPIC_AIR)


def _hhmm_ok(s):
    m = re.match(r"^(\d{1,2}):(\d{2})$", str(s or "").strip())
    if not m or int(m.group(1)) > 23 or int(m.group(2)) > 59:
        return None
    return f"{int(m.group(1)):02d}:{m.group(2)}"


def _air_push_save(d):
    with _air_lock:
        c = _air_cfg()
        p = dict(AIR_PUSH_DEFAULT)
        if isinstance(c.get("push"), dict):
            p.update(c["push"])
        if "channels" in d:
            p["channels"] = [str(x) for x in (d.get("channels") or [])][:8]
        for k in ("alert", "recover", "offline", "daily"):
            if k in d:
                p[k] = bool(d[k])
        for k in ("daily_at", "night_from"):
            if k in d:
                t = _hhmm_ok(d[k])
                if not t:
                    raise ApiError("时间要写成 07:30 这样")
                p[k] = t
        c["push"] = p
        _write_json(AIR_FILE, c)


def _air_send(title, text, force=False, ids=None, source="air:daily"):
    route = _push_route(source)
    ids = route if route is not None else (_air_channels() if ids is None else [str(x) for x in ids])
    if not ids:
        if force:
            raise ApiError("还没选推送渠道")
        return []

    def go():
        try:
            res = send_to(ids, title, text, source=source)
            bad = [r for r in res if not r.get("ok")]
            if bad:
                log(f"[空气] 推送失败: {bad[0].get('msg')}")
        except Exception as e:
            log(f"[空气] 推送出错: {e}")
    if force:
        return send_to(ids, title, text)   # 手动测试不受开关影响
    threading.Thread(target=go, daemon=True).start()
    return []


def _air_lv(k, v):
    if v is None:
        return "--"
    if k == "co2":
        return "清新" if v <= 800 else "正常" if v <= 1000 else "该通风了" if v <= 1500 else "很闷"
    if k == "pm25":
        return "优" if v <= 35 else "良" if v <= 75 else "轻度污染" if v <= 115 else "污染"
    if k == "tvoc":
        return "优" if v <= 300 else "良" if v <= 600 else "偏高" if v <= 1000 else "超标"
    if k == "hum":
        return "偏干" if v < 35 else "舒适" if v <= 70 else "潮湿"
    if k == "temp":
        return "偏冷" if v < 16 else "舒适" if v <= 28 else "偏热"
    return ""


def _air_v(k, v):
    if v is None:
        return "--"
    return (f"{v:.1f}" if k == "temp" else f"{v:.0f}") + AIR_UNIT.get(k, "")


AIR_NAME = {"co2": "CO₂", "pm25": "PM2.5", "temp": "温度", "hum": "湿度", "tvoc": "TVOC"}


def _air_rows(t0, t1):
    with _air_lock:
        return [x for x in _air_hist() if t0 <= x[0] <= t1]


def _air_peak(rows, k):
    j = 1 + AIR_KEYS.index(k)
    pts = [(r[j], r[0]) for r in rows if r[j] is not None]
    if not pts:
        return None, None, None
    mx = max(pts)
    avg = sum(p[0] for p in pts) / len(pts)
    return mx[0], datetime.fromtimestamp(mx[1]).strftime("%H:%M"), avg


AIR_DOT = {"good": "🟢", "normal": "🟡", "warn": "🟠", "bad": "🔴", "cold": "🔵"}


def _air_tone(k, v):
    """和 App 里的颜色一致:绿好、黄还行、橙要注意、红差、蓝偏冷"""
    if v is None:
        return "normal"
    if k == "co2":
        return "good" if v <= 800 else "normal" if v <= 1000 else "warn" if v <= 1500 else "bad"
    if k == "pm25":
        return "good" if v <= 35 else "normal" if v <= 75 else "warn" if v <= 115 else "bad"
    if k == "tvoc":
        return "good" if v <= 300 else "normal" if v <= 600 else "warn" if v <= 1000 else "bad"
    if k == "hum":
        return "warn" if v < 35 or v > 70 else "good"
    if k == "temp":
        return "cold" if v < 16 else "good" if v <= 28 else "warn"
    return "normal"


def _air_issue(k, v):
    """标题里要提的问题(温度偏冷偏热不算,冬天天天提很烦)"""
    if v is None or _air_tone(k, v) not in ("warn", "bad"):
        return ""
    if k == "hum":
        return "太干燥" if v < 35 else "湿度偏高"
    return {"co2": "CO₂ 偏高", "pm25": "PM2.5 偏高", "tvoc": "TVOC 偏高"}.get(k, "")


def _air_line(k, v):
    return f"{AIR_DOT[_air_tone(k, v)]} {AIR_NAME[k]} {_air_v(k, v)} · {_air_lv(k, v)}"


def air_report_text():
    """返回 (标题, 正文)。微信里也能正常显示的纯文字 + emoji"""
    d = _board_cache.get("air") or {}
    online = bool(d.get("online")) and time.time() - float(d.get("at") or 0) < 120
    body = [""]
    if not online:
        title = "⚠️ 空气 · 大金连不上"
        body = ["", f"最后一次读到是 {datetime.fromtimestamp(_air['last_ok']):%H:%M}，下面是那时的读数", ""]
    else:
        issues = [x for x in (_air_issue(k, d.get(k)) for k in ("co2", "pm25", "tvoc", "hum")) if x]
        title = "🌬 空气 · " + ("、".join(issues) if issues else "一切正常")
    for k in AIR_KEYS:
        body.append(_air_line(k, d.get(k)))
    rows = _air_rows(time.time() - 3600, time.time())
    peaks = []
    for k in ("co2", "pm25", "tvoc"):
        mx, at, _ = _air_peak(rows, k)
        if mx is not None:
            peaks.append(f"{AIR_NAME[k]} {_air_v(k, mx)}（{at}）")
    if peaks:
        body += ["", "📈 近 1 小时最高"] + peaks
    on = [r.get("name") for r in _air_cfg()["rules"]
          if r.get("on") is not False and (_air["state"].get(r.get("id")) or {}).get("active")]
    if on:
        body += ["", "⚡ 正在触发：" + "、".join(on)]
    return title, "\n".join(body)


def air_report(data):
    """App / 快捷指令:返回现在的空气情况,push=True 时同时推送"""
    title, body = air_report_text()
    res = []
    if data.get("push"):
        res = _air_send(title, body, force=True)
    return {"text": title + "\n" + body, "title": title, "body": body, "results": res}


AIR_VARS = ("{名称}", "{项目}", "{数值}", "{等级}", "{条件}", "{持续}", "{最高}", "{最低}")


def _air_rule_push_fields(r):
    """规则里和推送有关的三项:to = 通知谁(None 跟推送设置走),msg_on / msg_off = 自定义内容(空 = 用默认)"""
    out = {}
    to = r.get("to")
    out["to"] = [str(x) for x in to][:8] if isinstance(to, list) else None
    for k in ("msg_on", "msg_off"):
        out[k] = str(r.get(k) or "").strip()[:300]
    return out


def _air_rule_ids(r):
    """这条规则发给谁:规则里选了就按规则,没选就跟推送设置"""
    return [str(x) for x in r["to"]] if isinstance(r.get("to"), list) else None


def _air_cond_text(r):
    k = r.get("metric") or "co2"
    lo, hi = float(r.get("lo") or 0), float(r.get("hi") or 0)
    u = AIR_UNIT.get(k, "")
    return {"above": f"高于 {lo:g}{u}", "below": f"低于 {lo:g}{u}",
            "between": f"在 {lo:g}~{hi:g}{u} 之间", "outside": f"超出 {lo:g}~{hi:g}{u}"}.get(r.get("mode") or "above", "")


def _air_fill(tpl, r, v, mins=None, mx=None, mn=None):
    k = r.get("metric") or "co2"
    vals = {"{名称}": r.get("name") or "", "{项目}": AIR_NAME.get(k, k), "{数值}": _air_v(k, v),
            "{等级}": _air_lv(k, v), "{条件}": _air_cond_text(r),
            "{持续}": _dur_cn(max(1, mins)) if mins is not None else "",
            "{最高}": _air_v(k, mx if mx is not None else v), "{最低}": _air_v(k, mn if mn is not None else v)}
    for a, b in vals.items():
        tpl = tpl.replace(a, b)
    return tpl


def _air_split(text):
    """自定义内容:第一行当标题,后面的当正文(企业微信里第一行上面还有日期时间星期)"""
    lines = [x.rstrip() for x in str(text).strip().split("\n")]
    return lines[0], "\n".join(lines[1:]).strip()


def _air_alert_msg(r, on, v, mins=None, mx=None, mn=None):
    """返回 (标题, 正文)"""
    k = r.get("metric") or "co2"
    tpl = (r.get("msg_on") if on else r.get("msg_off")) or ""
    if tpl.strip():
        return _air_split(_air_fill(tpl, r, v, mins, mx, mn))
    if on:
        held = int(r.get("hold") or 0)
        tip = {"co2": "开窗通通风吧", "pm25": "关窗，开净化器", "tvoc": "开窗散散味",
               "hum": "开除湿机，或者空调开除湿" if (r.get("mode") or "above") == "above" else "开加湿器"}.get(k, "")
        lines = ["", _air_line(k, v), _air_cond_text(r) + (f"，已持续 {held // 60} 分钟" if held >= 60 else "")]
        if tip:
            lines.append(f"👉 {tip}")
        return f"⚠️ {r.get('name')}", "\n".join(lines)
    return f"✅ {r.get('name')} · 恢复了", "\n".join(["", _air_line(k, v), f"超标持续了约 {_dur_cn(max(1, mins or 1))}"])


def _air_alert(r, on, v):
    p = _air_push_cfg()
    if not p["alert"] or r.get("push") is False:
        return
    rid = r.get("id")
    now = time.monotonic()
    last = _air["pushed"].get(rid) or {}
    ids = _air_rule_ids(r)
    if on:
        if now - (last.get("on") or 0) < AIR_ALERT_GAP:
            last["skipped"] = True                     # 刚推过,这次不推;恢复时也就不推
            _air["pushed"][rid] = last
            return
        _air["pushed"][rid] = {"on": now, "max": v, "min": v}
        _air_send(*_air_alert_msg(r, True, v), ids=ids, source=f"air:rule:{rid}")
    else:
        if not p["recover"] or not last.get("on") or last.get("skipped") or last.get("off"):
            return
        last["off"] = now
        mins = int((now - last["on"]) / 60)
        _air_send(*_air_alert_msg(r, False, v, mins, last.get("max"), last.get("min")), ids=ids, source=f"air:rule:{rid}")


def air_rule_test(data):
    """规则编辑页「推一条试试」:按这条规则(还没保存也行)的通知人和内容,用现在的读数各推一条"""
    r = data.get("rule") if isinstance(data.get("rule"), dict) else {}
    k = str(r.get("metric") or "co2")
    if k not in AIR_KEYS:
        raise ApiError("读数选得不对")
    rule = {"name": str(r.get("name") or "").strip()[:16] or "测试", "metric": k,
            "mode": str(r.get("mode") or "above"), "lo": float(r.get("lo") or 0),
            "hi": float(r["hi"]) if r.get("hi") is not None else None, "hold": int(r.get("hold") or 0)}
    rule.update(_air_rule_push_fields(r))
    d = _board_cache.get("air") or {}
    v = d.get(k)
    v = float(v) if v is not None else float(rule["lo"])
    ids = _air_rule_ids(rule)
    if ids is None:
        ids = _air_channels()
    if not ids:
        raise ApiError("没选通知谁")
    which = str(data.get("which") or "on")
    msgs = []
    if which in ("on", "both"):
        msgs.append(_air_alert_msg(rule, True, v))
    if which in ("off", "both"):
        msgs.append(_air_alert_msg(rule, False, v, 25, v, v))
    res = []
    for t, b in msgs:
        res += send_to(ids, "[测试] " + t, b)
    return {"results": res, "text": "\n\n".join(t + ("\n" + b if b else "") for t, b in msgs)}


def _air_daily_text(now=None):
    """返回 (标题, 正文);这段时间没数据返回 None"""
    now = now or datetime.now()
    p = _air_push_cfg()
    h, m = map(int, p["night_from"].split(":"))
    start = now.replace(hour=h, minute=m, second=0, microsecond=0)
    if start >= now:
        start -= timedelta(days=1)
    rows = _air_rows(start.timestamp(), now.timestamp())
    if not rows:
        return None
    step = AIR_HIST_STEP / 60
    body = [f"{start:%H:%M} – {now:%H:%M}", ""]
    tips, issues = [], []
    for k, lim, issue, tip in (("co2", 1000, "CO₂ 偏高", "CO₂ 夜里偏高，睡觉可以留条窗缝，或者别把门关死"),
                               ("pm25", 75, "PM2.5 偏高", "PM2.5 有段时间偏高，看看是不是楼下油烟或者外面雾霾"),
                               ("tvoc", 600, "TVOC 偏高", "TVOC 有段时间偏高，看看附近有没有散味的东西")):
        mx, at, avg = _air_peak(rows, k)
        if mx is None:
            continue
        j = 1 + AIR_KEYS.index(k)
        over = sum(1 for r in rows if r[j] is not None and r[j] > lim) * step
        body.append(f"{AIR_DOT[_air_tone(k, mx)]} {AIR_NAME[k]} 最高 {_air_v(k, mx)}（{at}）")
        extra = f"平均 {avg:.0f}"
        if over >= 1:
            extra += f"，超 {lim} 共 {_dur_cn(over)}"
            if over >= 30:
                tips.append(tip)
                issues.append(issue)
        body.append("　 " + extra)
    ti, hi_ = 1 + AIR_KEYS.index("temp"), 1 + AIR_KEYS.index("hum")
    ts = [r[ti] for r in rows if r[ti] is not None]
    hs = [r[hi_] for r in rows if r[hi_] is not None]
    if ts:
        body.append(f"🌡 温度 {min(ts):.1f}~{max(ts):.1f}°" + (f"，湿度平均 {sum(hs) / len(hs):.0f}%" if hs else ""))
    ev = {}
    for t, name in _air["events"]:
        if start.timestamp() <= t <= now.timestamp():
            ev[name] = ev.get(name, 0) + 1
    body.append("")
    if ev:
        body.append("⚡ 夜里触发：" + "、".join(f"{n} {c} 次" for n, c in ev.items()))
    body += [f"💡 {t}" for t in tips] or ["👍 一晚上空气都还不错"]
    title = "🌙 昨晚的空气 · " + ("、".join(issues) if issues else "一切正常")
    return title, "\n".join(body)


def _air_tick():
    p = _air_push_cfg()
    host = (_board_cfg().get("air_host") or "").strip()
    mono = time.monotonic()
    if not host:
        _air["last_ok_m"] = mono
    # 断线提醒:连续 10 分钟取不到数
    gone = mono - _air["last_ok_m"]
    if host and p["offline"]:
        if gone >= AIR_OFFLINE_AFTER and not _air["offline_sent"]:
            _air["offline_sent"] = _air["last_ok_m"]
            _air_send(source="air:offline", title="⚠️ 大金空气传感器断线了", text=
                      f"\n已经 {_dur_cn(int(gone // 60))}取不到数据\n👉 灯常亮：卡在启动了，拔电再插上\n👉 灯全黑：等 1 分钟再看看")
        elif gone < 60 and _air["offline_sent"]:
            mins = int((mono - _air["offline_sent"]) / 60)
            _air["offline_sent"] = False
            _air_send("✅ 大金空气传感器连上了", f"\n断了大约 {_dur_cn(max(1, mins))}，数据已经恢复", source="air:offline")
    elif gone < 60:
        _air["offline_sent"] = False
    # 每日报告
    if p["daily"]:
        dt = datetime.now()
        h, m = map(int, p["daily_at"].split(":"))
        due = dt.replace(hour=h, minute=m, second=0, microsecond=0)
        if due <= dt < due + timedelta(hours=2):          # 到点了就发;路由器那一分钟正忙也不会漏
            c = _air_cfg()
            today = f"{dt:%Y-%m-%d}"
            if c.get("daily_last") != today:
                with _air_lock:
                    c = _air_cfg()
                    c["daily_last"] = today
                    _write_json(AIR_FILE, c)
                r = _air_daily_text(dt)
                if r:
                    _air_send(*r, source="air:daily")


def _board_data():
    c = _board_cfg()
    now = datetime.now()
    out = {"ok": True, "ts": int(time.time()), "version": VERSION}
    theme = dict(BOARD_THEMES.get(c["theme"]) or c["custom"])
    if c["theme"] == "custom":
        theme = dict(c["custom"], name="自定义")
    theme["glow"] = c.get("glow", True)
    out["theme"] = theme
    out["seconds"] = c.get("seconds", True)
    out["night"] = c["night"]
    out["mode"] = c.get("mode") or "full"
    out["mode_sched"] = c.get("mode_sched") or []
    out["city"] = c.get("city") or ""
    out["message"] = c.get("message") or ""
    out["message_at"] = c.get("message_at") or 0
    out["timers"] = c.get("timers") or []
    out["alarm_min"] = int(c.get("alarm_min") or 10)
    out["ipad_tts"] = _ipad_flag(c, "ipad_tts")
    out["ipad_show"] = _ipad_flag(c, "ipad_show")
    out["timer_names"] = c.get("timer_names") or []
    out["rev"] = c.get("rev") or 0
    t = c.get("timer")
    if isinstance(t, dict) and t.get("end"):
        out["timer"] = {"start": t.get("start"), "end": t["end"], "min": t.get("min"), "label": _dur_cn(t.get("min") or 0),
                        "name": t.get("name") or ""}
    lst = _read_json(PUSH_RECENT_FILE, [])
    out["push"] = lst[-1] if lst else None
    said = _read_json(SAID_RECENT_FILE, [])
    out["said"] = list(reversed(said[-8:]))
    try:
        out["nba"] = _board_nba(c.get("nba_teams") or ["LAL", "PHI"])
    except Exception as e:
        out["nba"] = {"error": str(e)[:80], "games": [], "next": []}
    rise, sset = _sun_minutes(c["lat"], c["lon"], now, True), _sun_minutes(c["lat"], c["lon"], now, False)
    fmt = lambda m: "--:--" if m is None else f"{m // 60:02d}:{m % 60:02d}"
    out["sun"] = {"rise": fmt(rise), "set": fmt(sset)}
    out["countdowns"] = _board_countdowns(c, now)
    out["lunar"] = _board_lunar(now)
    out["weather"] = _board_rain(c, _board_weather(c))
    try:
        out["air"] = _board_air(c)
    except Exception as e:
        out["air"] = {"online": False, "error": str(e)[:80]}
    try:
        if not _board_cache["cooker"] or time.time() - _board_cache["cooker_at"] > 4:
            _board_cache["cooker"] = cooker_status({})
            _board_cache["cooker_at"] = time.time()
        out["cooker"] = _board_cache["cooker"]
    except Exception as e:
        out["cooker"] = {"error": str(e)[:80], "online": False}
    sw = []
    if c.get("switches"):
        vs = {v.get("id"): v for v in _board_virtual()}
        for i in c["switches"]:
            v = vs.get(i)
            if v:
                sw.append({"id": i, "name": v.get("name"), "type": v.get("type"), "on": bool(v.get("on"))})
    out["switches"] = sw
    return out


def _board_lite():
    """手机版看板只要天气、空气、NBA:不查电饭锅、不查虚拟开关,给路由器省点事"""
    c = _board_cfg()
    theme = dict(BOARD_THEMES.get(c["theme"]) or c["custom"])
    theme["glow"] = c.get("glow", True)
    out = {"ok": True, "ts": int(time.time()), "version": VERSION, "theme": theme, "lunar": _board_lunar(datetime.now())}
    try:
        out["nba"] = _board_nba(c.get("nba_teams") or ["LAL", "PHI"])
    except Exception as e:
        out["nba"] = {"error": str(e)[:80], "games": [], "next": []}
    try:
        out["weather"] = _board_rain(c, _board_weather(c))
    except Exception as e:
        log(f"[手机看板] 天气出错: {e}")
        out["weather"] = None
    try:
        out["air"] = _board_air(c)
    except Exception as e:
        out["air"] = {"online": False, "error": str(e)[:80]}
    return out


def _board_is_phone(ua, view):
    """看板给手机版还是 iPad 版:地址里 v=phone / v=pad 说了算,没写就看是不是手机"""
    if view in ("phone", "pad"):
        return view == "phone"
    return "iPhone" in ua or "iPod" in ua or ("Android" in ua and "Mobile" in ua)


def _board_phone_page():
    c = _board_cfg()
    t = BOARD_THEMES.get(c["theme"]) or c["custom"]
    ok = lambda v, d: v if re.match(r"^#[0-9a-fA-F]{6}$", str(v)) else d
    bg1, bg2 = ok(t.get("bg1"), "#060a18"), ok(t.get("bg2"), "#152448")
    lum = lambda h: (0.299 * int(h[1:3], 16) + 0.587 * int(h[3:5], 16) + 0.114 * int(h[5:7], 16)) / 255
    bar = "default" if (lum(bg1) + lum(bg2)) / 2 > 0.6 else "black-translucent"   # 浅色背景要黑字的状态栏
    return BOARD_PHONE_HTML.replace("__BAR__", bar).replace("__BG1__", bg1).replace("__BG2__", bg2)


_vt_last = {}


def _ipad_flag(c, k):
    """iPad 显示 / 朗读开关的实际状态:绑了虚拟开关就看虚拟开关,没绑(或虚拟开关删了)就看 App 里存的"""
    vid = int(c.get(k + "_vid") or 0)
    if vid:
        for v in (_board_virtual() or []):
            if v.get("id") == vid:
                return bool(v.get("on"))
    return bool(c.get(k, k == "ipad_show"))


def _board_virtual_event(ev):
    """虚拟设备被打开(家庭 App、控制中心、Siri、快捷指令「控制家庭」都行)→ 相当于在 iPad 上点对应的倒计时按钮。
    触发后把它关回去,下次还能再点。"""
    if ev.get("type") not in ("virtual_on", "virtual_off"):
        return
    vid = int(ev.get("target") or 0)
    if not vid:
        return
    c = _board_cfg()
    if vid in (int(c.get("ipad_show_vid") or 0), int(c.get("ipad_tts_vid") or 0)):
        _board_cache["virt_at"] = 0         # 苹果家庭里拨了 iPad 的开关:让看板马上来取新状态
        _board_bump_rev()
    if ev.get("type") != "virtual_on":
        return
    vids = c.get("timer_vids") or []
    ts, ns = c.get("timers") or [], c.get("timer_names") or []
    hit = None
    for i, v in enumerate(vids):
        if v == vid and i < len(ts):
            hit = i
            break
    stop = hit is None and vid == int(c.get("timer_stop_vid") or 0)
    if hit is None and not stop:
        return
    if time.time() - _vt_last.get(vid, 0) < 3:
        return
    _vt_last[vid] = time.time()
    try:
        if stop:
            r = _board_act({"act": "timer_stop"})
        else:
            r = _board_act({"act": "timer_start", "min": ts[hit], "name": ns[hit] if hit < len(ns) else ""})
        log(f"[看板] {ev.get('desc') or vid} → {r.get('msg')}")
    except Exception as e:
        log(f"[看板] 虚拟设备 {vid} 触发倒计时失败: {e}")

    def _off():
        time.sleep(2)
        try:
            presence_virtual_set({"id": vid, "on": False})
            _board_cache["virt_at"] = 0
        except Exception as e:
            log(f"[看板] 把虚拟设备 {vid} 关回去失败: {e}")
    threading.Thread(target=_off, daemon=True).start()


def board_timer(data):
    """快捷指令/远程用:相当于在 iPad 上点倒计时按钮。
    {"button": 1~3} 按 App 里设好的按钮;{"min": 分钟, "name": 标题} 自定义;{"stop": true} 取消"""
    if data.get("stop"):
        return _board_act({"act": "timer_stop"})
    if data.get("until"):
        return _board_act({"act": "timer_start", "until": str(data["until"]), "name": data.get("name") or ""})
    if data.get("button") not in (None, "", 0):
        try:
            i = int(data["button"]) - 1
        except Exception:
            raise ApiError("按钮号不对，填 1、2 或 3")
        c = _board_cfg()
        ts, ns = c.get("timers") or [], c.get("timer_names") or []
        if i < 0 or i >= len(ts):
            raise ApiError(f"看板上没有按钮 {i + 1}（现在只有 {len(ts)} 个）")
        return _board_act({"act": "timer_start", "min": ts[i], "name": ns[i] if i < len(ns) else ""})
    m = int(data.get("min") or 0)
    if m <= 0:
        raise ApiError("要给按钮号或者分钟数")
    return _board_act({"act": "timer_start", "min": m, "name": data.get("name") or ""})


def _board_act(body):
    act = str(body.get("act") or "")
    if act == "say":
        text = str(body.get("text") or "").strip()[:60]
        if not text:
            raise ApiError("没有内容")
        r = _speak_call({"from": "家庭看板", "text": text, "app": "sms"}, source="家庭看板", bypass=True)
        if not r.get("ok", True):
            raise ApiError(str(r.get("msg") or "音箱没响应"))
        return {"msg": "已让小爱说了"}
    if act == "switch":
        vid = int(body.get("id") or 0)
        c = _board_cfg()
        if vid not in (c.get("switches") or []):
            raise ApiError("这个开关没放到看板上")
        r = presence_virtual_set({"id": vid, "toggle": True})
        _board_cache["virt_at"] = 0
        return r if isinstance(r, dict) else {"msg": "好了"}
    if act == "timer_start":
        name = str(body.get("name") or "").strip()[:8]
        now = int(time.time())
        if body.get("until"):
            end = _board_until(str(body["until"]))
            m = max(1, -(-(end - now) // 60))
        else:
            m = max(1, min(1440, int(body.get("min") or 0)))
            end = now + m * 60
        with _board_lock:
            c = _read_json(BOARD_FILE, {})
            c["timer"] = {"start": now, "end": end, "min": m, "name": name}
            c["rev"] = int(c.get("rev") or 0) + 1
            _write_json(BOARD_FILE, c)
        return {"msg": f"开始倒计时 {name + ' ' if name else ''}{_dur_cn(m)}"}
    if act in ("timer_stop", "timer_ack"):
        with _board_lock:
            c = _read_json(BOARD_FILE, {})
            c.pop("timer", None)
            c["rev"] = int(c.get("rev") or 0) + 1
            _write_json(BOARD_FILE, c)
        return {"msg": "计时已取消" if act == "timer_stop" else "好的"}
    if act == "theme":
        t = str(body.get("theme") or "")
        if t not in BOARD_THEMES and t != "custom":
            raise ApiError("没有这个主题")
        board_save({"theme": t})
        return {"msg": "已换主题"}
    raise ApiError("不认识的操作")


def _board_until(s):
    """「几点结束」转成时间戳。认 15:40、15:40:30、2026-12-05 15:40 这几种;只给时分的,过了就算明天。"""
    s = s.strip().replace("T", " ").replace("：", ":")
    s = re.sub(r"[+-]\d{2}:?\d{2}$|Z$", "", s).strip()
    now = datetime.now()
    for f in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M", "%Y/%m/%d %H:%M:%S", "%Y/%m/%d %H:%M"):
        try:
            t = datetime.strptime(s, f)
            break
        except ValueError:
            t = None
    if t is None:
        mm = re.search(r"(\d{1,2}):(\d{2})(?::(\d{2}))?", s)
        if not mm:
            raise ApiError(f"看不懂这个时间：{s[:30]}（要像 15:40 这样）")
        h, mi, se = int(mm.group(1)), int(mm.group(2)), int(mm.group(3) or 0)
        if "下午" in s or "晚上" in s or "PM" in s.upper():
            h = h + 12 if h < 12 else h
        if h > 23 or mi > 59:
            raise ApiError(f"时间不对：{s[:30]}")
        t = now.replace(hour=h, minute=mi, second=se, microsecond=0)
        if t <= now:
            t += timedelta(days=1)
    end = int(t.timestamp())
    if end <= time.time():
        raise ApiError("这个时间已经过了")
    if end - time.time() > 86400 * 2:
        raise ApiError("最多只能倒计时到明天")
    return end


# 家庭看板图标（180x180，Safari 书签 / 添加到主屏幕用）
BOARD_ICON180 = "iVBORw0KGgoAAAANSUhEUgAAALQAAAC0CAIAAACyr5FlAAAABmJLR0QA/wD/AP+gvaeTAAAMuElEQVR4nO2deVAUVx7Hu2kYhkOGS2S4ZEBBuQoPNBpEDTgKRiCQrGCiwWh218pW1rh/7FZZZYhJtip/JFpZs9kkqxBYNXFNwlFRULBUiFHwSKnILEYghBtFjuGQYej9g6qpycAbm2Z6+vWb3+fPntc9P2Y+dL/3ne73aOWxXAoApsNO7AIAfAE5ACQgB4AE5ACQgBwAEpADQAJyAEhADgAJyAEgATkAJCAHgATkAJCAHAASkANAAnIASEAOAAnIASABOQAkIAeABOQAkIAcABKQA0ACcgBIQA4ACcgBIAE5ACQgB4AE5ACQgBwAEpADQAJyAEhADgAJyAEgsRe7ACxgaHq1UhXpOY+iqLrerisdTXqWFbso8QE5qGU+AYfj00MVXoYtD/of7a0uutHdKmpd4sPMSVsndg1ikhkacyxxq7eTi/FGT7nz7xbEdo1o7zzqEK808bFpOXZHrPxg9fP2dtN0vOxoekNQGE3TP3Y2i1EaFtioHAxNv/dMyr7YtTRNo9rQFL3aN9jPRXGh7f6ETXZBbLHPIWOYj9e8kKqK5NI4O2yJp9x5z8XTo/px4UvDC5sbyipk8q837uBoxiQbg8JPJ+d4yZ2FrAtHbEuOAFdFyeZdK+cFzXTHpXP9SzfvCnbzFKYuTLEhORZ5+BSnvLbQ3Zvf7sFunkUpO6O9lJauC19sRY54paoo5TWli9tsDuLj5Pptcs5zAQssVxfW2IQcmaExx9Uvu8kcZ38oFwdZXmJWZmiMJerCHfKHsmbCDH4wtF3y/EW2EIGQLAeXMIMfNhKBEJtzyBn7I2szUuYv5r5LbfevFEXF+QRybJ8dtkThKP/TpW9JjUDIPHMoZPL/qF9e7z+DnmNZi2ZnxVenfv4pxM0r3MOH414L3eeu8Qstb9GMjOv4FosvBMoR4Ko4vSknxnsGY868+pp91cW6iQk9y37ffM/ZQcb9/KF0cUuZv7iy7ee+JyN8S8YU0uRY5OHz302vznfz4NiepdiPfrr83vUK447D5fbG/rHRtf6hHDsr7o5OW1SRP3Q0d49o+ZWNJ0TJEa9UnVBvN/n93Qy6Cf3equKj965NfelmT1tDX486KJzjMMfFQZYREl3X29k00DvDqvGFHDkyQ2M+X/+Ss70Dx/ZDurFdF06d+aUe1aChr+dGd+vGoEWODKduu4xhUlVRJN0FQogcMw0zuke0WeWF17pazDdr0fZVtDaoA8PncAvQCLsLRPJy8Agz7vc9fLEs/+f+h1waPxwdKmmqS/ALmevkyqU9SRGItOWQMcyRhIyshbHcd7nR05p1rrBreAY9R61urLjp7nKfwABXd467RHspIzx9y1s04+wE9zfCDQnLoZDJj6tfSQxYyH2XshZNTsXJQd2Tmb7XE/34d013ZhSBLFB4Sz0Ckaocswkz+L2jDUYgkpTDImEGP2wqApGeHBYMM/hhOxGIxOSweJjBDxuJQKQkh0BhBj9sIQKRhhxChxn8ID4CkYAc1gkz+EF2BIK7HNYMM/hBcASCtRzWDzP4QWoEgq8cIoYZ/CAvAsFUDtHDDH4QFoHgKAcmYQY/SIpAsJMDqzCDH8REIBjJgWeYwQ8yIhBc5MA5zOAHAREIFnLgH2bwQ+oRiPhySCXM4IekIxCR5ZBcmMEPiUYgYsoh0TCDH1KMQESTQ9JhBj8kF4GIIwcBYQY/pBWBWFsOksIMfkgoArGqHOSFGfyQSgRiPTlIDTP4IYkIxEpykB1m8AP/CIRWHssV+j0Wefgc3/Ay92keJ8OMD29dNN642MNnW9jSeL+QQFd37mMcfBge1/2q7atqbzzRcFPzuNv4pd0RK3NXbLTj3AnrHtFuP3/CCkMYweWIV6qOJm6d48B1mkfdhH5fdck3D24btsgY5p0Vm7aHL+P+8eGMnmULNNdza8p1E3rDxszQmI/iUx3sGI4HGdQ92VX5dXVHk2BlUoJfVlbMCzqp3s79H31Q9ySn8quyFo1hi4xhjm94ZYsqwuIzAoqFHU0vmesfNy+wqPGuYfRR/7jrRk/rpvlcIxBHxj5NFXWls7ltqF/AUoU7tL2d3aH4NBnD9b+ha1ibcSa/qr3ReOPBFZueVQYLU6CYxCtVuSvUxluq2hszzuRzH5fJGOZQfJoF51edioCHXu0brOI8k/z9vodbvv93XW+n8cbFHj6vhC8Tpjrx2bEoLtx9rvGWut7O5NLP63u7OB5B5ea5ylfA/xwB5Yjy8uXY8kZP6wtn81q1pmfIbWFLyehnTAtD09lhS002dg4PZpzNv9r5C8eDRHly/ZB5IKAcHNO8shbNS2e/7B0dnvrSGr8Qy5eFEwnT/YH9Y6NZ5wpLmuq4HIGlBMxMBZTD5BoxLXn1Na9fOIWaAdjfRSFAXRiBSkjH9Po9F09/evfKU49Qx/kaxAMB5bjS2Wzm52aWYt+/XrH/6lkzK7i6OMgEqw4LXNF/IEtR79aef/96hZlzQ9NAr6A/yAkox/jExFvVxWN6/dSXdBP6Ny8XfXLnB+HenQw+ufPDm5eLjBMRA2N6/VvVxeNCJsjCrrdS09Wytbyg+bfnj+aB3q3lhcYxF2CGbx7c3lpeON1nWFAj8D0Mgq+acK2rZc23R2Ax8NlwtfMXUT5DayypoWfZqvZGk3TLgrQPDbxdU3ap7YFWNybQW3DH1UEWrwzZvzzJeP3z2SP0Zzgtkl9vpX1oIKn4X6LfqG1Aqxsra9H82Nlcmb7Hb3ZLyomO5Nd4e7umDB8zDPSPjb5TUy52FbNF8meOS20PRHx3d0enNFUkRVHFTXUmjl4UtTCLIHk5ROxnRHsp8xOzJu9TeSM6Xl3ymbEfBNzAJvnLiliog8K/S9lpuIMpwFWRrooSuygLI/kzhyi8HvnMgTg1Q+6PgpOAHDODoemDK5N3Lo4z2d421F/UdFekooQC5JgBLg6yf67N3BAYZrK9/nH3jvMnMBw0zRIblcPD0SlVFUlRVElT3WNuX6rSxa0waVuE5zyT7ZWt9/dcPI1D/mZxbFGOWG+/vMSsec5zKIr627LED25cKPzfdfNpdLSXsiApe3IXY/Lqaw9cM/fDsqSxudHKluCIb5JzDF+zQib/+6qUstTfL0c/PLLef8Hp5FdNzNCzk7ccnCHVDNuSg6aoN6Kf/XTdi05T7oaP9PQt3rzz44QXvOWm80HsjlhZsGGbyaMVw+O63Re+Jv6WA1u5rDjZOxxek74lOALVgKboF0NjNgSGGa4yqIFJ1/DgjoqTGM4MaXFsQg5f5zn5SdkxXk9/GHPyKpMdtuTd2vN/iFo19cnee71d2ytOdAwNCFYsRpAvh3H305jS5nsFmtoDceroKdJEeylPbdox9VAED0ymhXA5UlWRh9eky3/7GBlLsYd+uvzhrYssRaWUfrE9fPlflz2nkMnNH4rsgcm0ECsHTVF/WbLurdgEmvpNyD2qH99bVWS48V/Psvma2tLmuv3Lk7YujDVpbGhzsPbcF3VXrVU7LpA5WnFk7P+RkLEvdq3Jl901rM08mz/1kZBHo8P7qkuSS7642dNm8tLkwMQGzSDzzIHqft5+1JFTcbJzeBC14+1HHWnfHzW+ynQMDeRUfmULA5NpIU0Od0en0ud3TX0aqrT53t6qoqfOiTN5lSlprpsc9E69hcemIE2OdFWUiRnG3U+O9I4Of6m5LkR50oI0OUww6X4CM4K0DmlR013D0/qdw4MZZ/LADN6QduboezKiLvkMddMvMCNIk2PSD+gxWATJX1bMPKguLm7cJrDGGcnLEa/EdIKXdf4LxC5htkhejv3Lk576s4j18XB0ejtOzaEh1khejlCFV2X6ni3BEdynOhWUOQ6OqarIirQ/cp+UF1tI6JD6ubh9tv4lsasgEMmfOQDhADkAJCAHgATkAJCAHAASkANAAnIASEAOAAnIASABOQAkIAeABOQAkIAcABKs5SD+kWXM5yrFWo52IdfFxIG2KcvaYQXWcly27iIB1udSO9ZTYGMtx4mGmwRPeaBn2ZMNt8SuwhxYy6F53F1A7kMG+fU1DX09YldhDqzloCgqt6Zc6BXbRaGqvfFg7Tmxq3gKwq5lP3smWLao8a67ozzG24+MBYj1LJtXX/PnqiKdkGv3WQRaeSxX7Bo4Ee4+NztsaYJfSKCruxSXFB3Sjf2q7bvU/uBkwy3MryYGJCMHYH1w73MAIgJyAEhADgAJyAEgATkAJCAHgATkAJCAHAASkANAAnIASEAOAAnIASABOQAkIAeABOQAkIAcABKQA0ACcgBIQA4ACcgBIAE5ACQgB4AE5ACQgBwAEpADQAJyAEhADgAJyAEgATkAJCAHgATkAJCAHAASkANA8n+0CCjvDmEBsAAAAABJRU5ErkJggg=="


def _board_http(handler, method):
    """内网通道里处理 /board 开头的请求。返回 True 表示处理了。"""
    from urllib.parse import urlparse, parse_qs
    u = urlparse(handler.path)
    if not (u.path == "/board" or u.path.startswith("/board/")):
        return False
    q = parse_qs(u.query, keep_blank_values=True)
    key = (q.get("k") or [""])[0]
    c = _board_cfg()

    def send(code, body, ctype):
        handler.send_response(code)
        handler.send_header("Content-Type", ctype)
        handler.send_header("Cache-Control", "no-store")
        handler.send_header("Content-Length", str(len(body)))
        handler.end_headers()
        handler.wfile.write(body)

    def js(code, obj):
        send(code, json.dumps(obj, ensure_ascii=False).encode("utf-8"), "application/json; charset=utf-8")

    if u.path == "/board/icon.png" and method == "GET":       # 书签 / 主屏幕图标，不用口令
        body = base64.b64decode(BOARD_ICON180)
        handler.send_response(200)
        handler.send_header("Content-Type", "image/png")
        handler.send_header("Cache-Control", "max-age=86400")
        handler.send_header("Content-Length", str(len(body)))
        handler.end_headers()
        handler.wfile.write(body)
        return True

    if not hmac.compare_digest(key.encode(), str(c.get("key")).encode()):
        if u.path == "/board" and method == "GET":
            page = ("<!doctype html><meta charset=utf-8><meta name=viewport content='width=device-width'>"
                    "<body style='background:#0b0f1a;color:#cfd8ea;font:20px -apple-system,sans-serif;"
                    "display:flex;align-items:center;justify-content:center;height:90vh;text-align:center'>"
                    "<div>口令不对<br><small style='opacity:.6'>在路由管家「设置 → 家庭看板」里复制完整地址</small></div>")
            send(403, page.encode("utf-8"), "text/html; charset=utf-8")
        else:
            js(403, {"ok": False, "msg": "口令不对"})
        return True
    try:
        if u.path == "/board" and method == "GET":
            phone = _board_is_phone(handler.headers.get("User-Agent") or "", (q.get("v") or [""])[0])
            send(200, (_board_phone_page() if phone else BOARD_HTML).encode("utf-8"), "text/html; charset=utf-8")
        elif u.path == "/board/rev" and method == "GET":
            js(200, {"ok": True, "rev": c.get("rev") or 0})
        elif u.path == "/board/lite" and method == "GET":
            if not _board_sem.acquire(blocking=False):
                js(503, {"ok": False, "msg": "忙,稍后再取"})
            else:
                try:
                    js(200, _board_lite())
                finally:
                    _board_sem.release()
        elif u.path == "/board/data" and method == "GET":
            # 同时最多 3 个在算,多的直接回「忙」,防止请求越堆越多把路由器内存吃光(6.5 以前就这么卡死过)
            if not _board_sem.acquire(blocking=False):
                js(503, {"ok": False, "msg": "忙,稍后再取"})
            else:
                try:
                    js(200, _board_data())
                finally:
                    _board_sem.release()
        elif u.path == "/board/timer" and method in ("GET", "POST"):
            # 给快捷指令用:/board/timer?k=口令&until=15:40&name=闹钟  或  &min=30  或  &stop=1
            g = lambda n: (q.get(n) or [""])[0].strip()
            try:
                if g("stop") or g("cancel"):
                    r = _board_act({"act": "timer_stop"})
                elif g("until"):
                    r = _board_act({"act": "timer_start", "until": g("until"), "name": g("name")})
                elif g("min"):
                    r = _board_act({"act": "timer_start", "min": int(float(g("min"))), "name": g("name")})
                else:
                    raise ApiError("要给 until=几点 或 min=分钟 或 stop=1")
                js(200, dict({"ok": True}, **r))
            except (ApiError, ValueError) as e:
                js(200, {"ok": False, "msg": str(e)})
        elif u.path == "/board/air" and method in ("GET", "POST"):
            # 给快捷指令用:/board/air?k=口令 → 返回现在的空气(纯文字);加 &push=1 同时推送企业微信
            g = lambda n: (q.get(n) or [""])[0].strip()
            try:
                r = air_report({"push": g("push") in ("1", "true", "yes")})
                if g("fmt") == "json":
                    js(200, dict({"ok": True}, **r))
                else:
                    send(200, r["text"].encode("utf-8"), "text/plain; charset=utf-8")
            except ApiError as e:
                js(200, {"ok": False, "msg": str(e)})
        elif u.path == "/board/act" and method == "POST":
            n = int(handler.headers.get("Content-Length") or 0)
            body = json.loads(handler.rfile.read(min(n, 4096)).decode("utf-8", errors="replace") or "{}")
            try:
                js(200, dict({"ok": True}, **_board_act(body)))
            except ApiError as e:
                js(200, {"ok": False, "msg": str(e)})
        else:
            js(404, {"ok": False, "msg": "没有这个地址"})
    except Exception as e:
        log(f"看板出错: {e}")
        try:
            js(500, {"ok": False, "msg": str(e)[:100]})
        except Exception:
            pass
    return True


def _dur_cn(m):
    m = int(m or 0)
    if m < 60:
        return f"{m} 分钟"
    return f"{m // 60} 小时" + (f" {m % 60} 分钟" if m % 60 else "")


# ---------- 最近推送:记下发出去的每一条,看板上显示最新一条 ----------

def _push_record(title, text):
    try:
        title, text = str(title or "").strip(), str(text or "").strip()
        if not (title or text):
            return
        with _board_lock:
            lst = _read_json(PUSH_RECENT_FILE, [])
            lst.append({"t": int(time.time()), "title": title[:40], "text": text[:300]})
            _write_json(PUSH_RECENT_FILE, lst[-20:])
    except Exception:
        pass


def _push_patch():
    """task_trigger 里的 wecom_push(摄像头、电饭锅提醒等走这里)包一层,顺便记下来。"""
    f = _g.get("wecom_push")
    if not f or getattr(f, "_rk_wrapped", False):
        return

    def wrapped(text, *a, **k):
        if not getattr(_push_local, "busy", False):
            # 定时任务脚本直接调的(摄像头视频、电饭锅、cfst……):按调用它的函数名当来源
            import sys as _sys
            fr, src = _sys._getframe(1), None
            while fr is not None and src is None:
                n = fr.f_code.co_name
                if n not in ("wrapped", "<lambda>") and not n.startswith("_push"):
                    src = "trig:" + n
                fr = fr.f_back
            src = src or "trig:其它"
            if not _push_allowed(src, "", text):
                return True
            route = _push_route(src)
            if route is not None:
                if not route:
                    return True
                # 推送管理里改了推给谁:不走原来的企业微信,发到指定的渠道
                lines = str(text).split("\n", 1)
                res = send_to(route, lines[0][:40], lines[1] if len(lines) > 1 else "")
                return bool(res) and all(r.get("ok") for r in res)
            _push_record("", text)
        return f(text, *a, **k)
    wrapped._rk_wrapped = True
    _g["wecom_push"] = wrapped


def _board_loop():
    time.sleep(8)
    try:
        _push_patch()
    except Exception as e:
        log(f"推送记录挂钩失败: {e}")
    while True:
        try:
            _said_patch(_g.get("_speak"))
        except Exception:
            pass
        try:
            with _board_lock:
                c = _read_json(BOARD_FILE, {})
                t = c.get("timer")
                due = isinstance(t, dict) and not t.get("spoken") and time.time() >= (t.get("end") or 0)
                if due:
                    t["spoken"] = True
                    c["timer"] = t
                    _write_json(BOARD_FILE, c)
            if due and c.get("timer_speak", True):
                _speak_call({"from": "家庭看板", "text": (f"{t['name']}时间到了" if t.get("name") else f"倒计时{_dur_cn(t.get('min'))}到了").replace(" ", ""), "app": "sms"},
                            source="家庭看板", bypass=True)
        except Exception as e:
            log(f"看板计时出错: {e}")
        time.sleep(3)


# ---------- 小爱刚说了什么:包一层 speak.py 的 enqueue / play_voice ----------

SAID_RECENT_FILE = os.path.join(BASE_DIR, "said_recent.json")
try:                                                  # 5.5 记错成发件人名字的那几条,不要了
    _old = _read_json(SAID_RECENT_FILE, [])
    if _old and any("from" not in x for x in _old):
        _write_json(SAID_RECENT_FILE, [x for x in _old if "from" in x])
except Exception:
    pass


_SAID_TEXT_KEYS = ("text", "msg", "message", "content", "tts", "words", "body", "say")
_SAID_FROM_KEYS = ("from", "sender", "source", "frm", "who", "name", "title")


def _said_text(fn, a, kw):
    """从 enqueue 的参数里找出「念的那句话」。
    speak.py 的 enqueue 一般是 (来源/发件人, 内容, …),只拿第一个字符串会拿到「周周」「家庭看板」这种来源名。"""
    args = {}
    while getattr(fn, "_rk_orig", None) is not None:   # 总开关那层包装没有参数名,往里找原函数
        fn = fn._rk_orig
    try:
        import inspect
        ba = inspect.signature(fn).bind_partial(*a, **kw)
        ba.apply_defaults()                            # app 没传时用默认值(speak.py 默认 sms,跟小爱念法一致)
        args = dict(ba.arguments)
        for k, v in list(args.items()):              # **kwargs 展开
            if isinstance(v, dict) and k not in _SAID_TEXT_KEYS:
                for k2, v2 in v.items():
                    args.setdefault(k2, v2)
    except Exception:
        args = dict(kw)
        for i2, v in enumerate(a):
            args["_%d" % i2] = v
    text = frm = ""
    for k in _SAID_TEXT_KEYS:
        v = args.get(k)
        if isinstance(v, dict):
            v = next((v[x] for x in _SAID_TEXT_KEYS if isinstance(v.get(x), str)), "")
        if isinstance(v, str) and v.strip():
            text = v.strip()
            break
    for k in _SAID_FROM_KEYS:
        v = args.get(k)
        if isinstance(v, str) and v.strip() and v.strip() != text:
            frm = v.strip()
            break
    if not text:                                     # 参数名认不出:取最长的那个字符串
        strs = [v.strip() for v in list(a) + list(kw.values()) if isinstance(v, str) and v.strip()]
        for v in list(a) + list(kw.values()):
            if isinstance(v, dict):
                strs += [x.strip() for k, x in v.items() if isinstance(x, str) and x.strip() and k in _SAID_TEXT_KEYS]
        if strs:
            text = max(strs, key=len)
            if not frm:
                frm = next((x for x in strs if x != text and len(x) <= 12 and x.lower() not in ("sms", "wechat")), "")
    app = args.get("app")
    app = app.strip().lower() if isinstance(app, str) else ""
    return text, frm, app[:12]


def _said_record(text, frm="", spk=True, app=""):
    """记一条推送给看板用。spk=False 表示小爱没念(总开关关着),iPad 照样显示 / 朗读。"""
    text = str(text or "").strip()
    if not text:
        return
    try:
        with _board_lock:
            lst = _read_json(SAID_RECENT_FILE, [])
            if lst and lst[-1].get("text") == text and time.time() - lst[-1].get("t", 0) < 10:
                return                                    # 同一句话同时走了两层,只记一次
            it = {"t": int(time.time()), "text": text[:300], "from": str(frm or "")[:20]}
            if not spk:
                it["spk"] = False
            if app:
                it["app"] = app
            lst.append(it)
            _write_json(SAID_RECENT_FILE, lst[-20:])
    except Exception:
        pass


def _said_patch(sp):
    if sp is None or getattr(sp, "_rk_said_patched", False):
        return

    def wrap(fn, voice):
        def inner(*a, **kw):
            r = fn(*a, **kw)
            spk = not (isinstance(r, dict) and r.get("muted"))
            if voice:
                _said_record("（一段语音喊话）", "", spk)
            else:
                t, f, ap = _said_text(fn, a, kw)
                _said_record(t, f, spk, ap)
            return r
        inner._rk_orig = fn
        return inner

    if callable(getattr(sp, "enqueue", None)):
        sp.enqueue = wrap(sp.enqueue, False)
    if callable(getattr(sp, "play_voice", None)):
        sp.play_voice = wrap(sp.play_voice, True)
    sp._rk_said_patched = True


# ---------- NBA:关注球队今天的比赛 / 下一场(ESPN 公开比分接口) ----------

NBA_TEAMS = {
    "ATL": "老鹰", "BOS": "凯尔特人", "BKN": "篮网", "CHA": "黄蜂", "CHI": "公牛", "CLE": "骑士", "DAL": "独行侠",
    "DEN": "掘金", "DET": "活塞", "GSW": "勇士", "HOU": "火箭", "IND": "步行者", "LAC": "快船", "LAL": "湖人",
    "MEM": "灰熊", "MIA": "热火", "MIL": "雄鹿", "MIN": "森林狼", "NOP": "鹈鹕", "NYK": "尼克斯", "OKC": "雷霆",
    "ORL": "魔术", "PHI": "76人", "PHX": "太阳", "POR": "开拓者", "SAC": "国王", "SAS": "马刺", "TOR": "猛龙",
    "UTA": "爵士", "WAS": "奇才",
}
_NBA_ALIAS = {"GS": "GSW", "NO": "NOP", "NY": "NYK", "SA": "SAS", "UTAH": "UTA", "WSH": "WAS"}
_nba_cache = {}          # key -> (at, games, live)


def _nba_detail(state, d):
    d = str(d or "")
    if state == "post":
        return "已结束" + ("（加时）" if "OT" in d else "")
    if state == "pre":
        return ""
    if "Halftime" in d:
        return "中场休息"
    m = re.match(r"End of (\d)", d)
    if m:
        return f"第{m.group(1)}节结束"
    m = re.match(r"(\d)(?:st|nd|rd|th) Quarter", d)
    if m:
        return f"第{m.group(1)}节"
    m = re.search(r"Q(\d)\s*([\d:.]+)?", d)
    if m:
        return f"第{m.group(1)}节 {m.group(2) or ''}".strip()
    m = re.search(r"(\d?)OT\s*([\d:.]+)?", d)
    if m:
        return f"加时 {m.group(2) or ''}".strip()
    return d


def _nba_day(key, today_key):
    now = time.time()
    hit = _nba_cache.get(key)
    if hit:
        at, games, live = hit
        ttl = 30 if live else (180 if key >= today_key else 3 * 3600)
        if now - at < ttl:
            return games
    url = f"https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard?dates={key}"
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 RouterKeeper"})
        with urllib.request.urlopen(req, timeout=10) as r:
            j = json.loads(r.read().decode("utf-8"))
    except Exception as e:
        if hit:
            return hit[1]
        raise ApiError(f"NBA 比分获取失败:{e}")
    games, live = [], False
    for e in j.get("events") or []:
        try:
            comp = (e.get("competitions") or [{}])[0]
            cs = comp.get("competitors") or []
            h = next(c for c in cs if c.get("homeAway") == "home")
            a = next(c for c in cs if c.get("homeAway") == "away")
            st = ((e.get("status") or {}).get("type") or {})
            ds = str(e.get("date") or "")
            t = None
            for fmt in ("%Y-%m-%dT%H:%MZ", "%Y-%m-%dT%H:%M:%SZ", "%Y-%m-%dT%H:%M:%S.%fZ"):
                try:
                    import calendar
                    t = calendar.timegm(datetime.strptime(ds, fmt).timetuple())
                    break
                except ValueError:
                    continue
            if t is None:
                continue
            code = lambda c: _NBA_ALIAS.get(c["team"].get("abbreviation", ""), c["team"].get("abbreviation", ""))
            state = st.get("state") or "pre"
            live = live or state == "in"
            games.append({"id": e.get("id"), "t": t, "state": state, "detail": _nba_detail(state, st.get("shortDetail")),
                          "home": code(h), "away": code(a),
                          "hs": int(h.get("score") or 0) if str(h.get("score") or "").isdigit() else 0,
                          "as": int(a.get("score") or 0) if str(a.get("score") or "").isdigit() else 0})
        except Exception:
            continue
    _nba_cache[key] = (now, games, live)
    return games


def _board_nba_fetch(teams):
    teams = [t for t in teams if t in NBA_TEAMS] or ["LAL", "PHI"]
    now = datetime.now()                                   # 路由器是北京时间
    today = now.date()
    tkey = today.strftime("%Y%m%d")
    wk = "一二三四五六日"
    seen, mine = set(), []
    # ESPN 按美国日期分,北京某天的比赛在美国日期的前一天和当天;往后最多看 7 天找下一场
    for off in range(-1, 8):
        key = (today + timedelta(days=off)).strftime("%Y%m%d")
        for g in _nba_day(key, tkey):
            if g["id"] in seen or (g["home"] not in teams and g["away"] not in teams):
                continue
            seen.add(g["id"])
            mine.append(g)
        if off >= 1:
            later = [g for g in mine if g["t"] > time.time()]
            if all(any(t in (g["home"], g["away"]) for g in later) for t in teams):
                break
    out_today, out_next = [], []
    for t in teams:
        gs = sorted([g for g in mine if t in (g["home"], g["away"])], key=lambda g: g["t"])
        for g in gs:
            d = datetime.fromtimestamp(g["t"]).date()
            if d == today and g["id"] not in [x["id"] for x in out_today]:
                out_today.append(g)
        nxt = next((g for g in gs if g["t"] > time.time() and datetime.fromtimestamp(g["t"]).date() > today), None)
        if nxt and not any(g for g in out_today if t in (g["home"], g["away"]) and g["state"] != "post"):
            out_next.append(dict(nxt, team=t))

    def fmt(g, team=None):
        team = team or (g["home"] if g["home"] in teams else g["away"])
        my_home = g["home"] == team
        dt = datetime.fromtimestamp(g["t"])
        dd = (dt.date() - today).days
        day = "今天" if dd == 0 else ("明天" if dd == 1 else ("后天" if dd == 2 else f"{dt.month}月{dt.day}日"))
        return {"id": g["id"], "team": NBA_TEAMS.get(team, team), "opp": NBA_TEAMS.get(g["away"] if my_home else g["home"], ""),
                "home": my_home, "state": g["state"], "detail": g["detail"],
                "my": g["hs"] if my_home else g["as"], "op": g["as"] if my_home else g["hs"],
                "time": f"{dt:%H:%M}", "day": day, "week": "周" + wk[dt.weekday()]}
    return {"teams": [NBA_TEAMS[t] for t in teams],
            "games": [fmt(g) for g in sorted(out_today, key=lambda g: g["t"])][:2],
            "next": [fmt(g, g["team"]) for g in sorted(out_next, key=lambda g: g["t"])
                     if g["id"] not in [x["id"] for x in out_today]][:2]}


# ---------------- 相册已去掉:清理 6.3~6.8 留下的照片和设置 ----------------

def _board_photo_cleanup():
    import shutil
    d = os.path.join(BASE_DIR, "board_photos")
    if os.path.isdir(d):
        shutil.rmtree(d, ignore_errors=True)
        log("看板相册已去掉,删除了路由器上存的照片")
    with _board_lock:
        c = _read_json(BOARD_FILE, {})
        ks = ("photos", "mid", "photo_sec", "photo_focus", "tile_size")
        if any(k in c for k in ks):
            for k in ks:
                c.pop(k, None)
            c["rev"] = int(c.get("rev") or 0) + 1
            _write_json(BOARD_FILE, c)


try:
    _board_photo_cleanup()
except Exception:
    pass


# 比分在后台线程里取,看板要数据时直接给上次的结果,不等网络(ESPN 慢的时候不能把整个看板卡住)
_nba_bg = {"key": None, "data": None, "at": 0.0, "busy": False}


def _board_nba(teams):
    key = ",".join(t for t in teams if t in NBA_TEAMS) or "LAL,PHI"
    st = _nba_bg
    live = any(g.get("state") == "in" for g in ((st["data"] or {}).get("games") or []))
    stale = st["key"] != key or time.time() - st["at"] > (30 if live else 120)
    if stale and not st["busy"]:
        st["busy"] = True

        def job():
            try:
                d = _board_nba_fetch(key.split(","))
            except Exception as e:
                d = dict(st["data"] or {"games": [], "next": []}) if st["key"] == key else {"games": [], "next": []}
                d["error"] = str(e)[:80]
            st.update(key=key, data=d, at=time.time(), busy=False)
            _board_bump_rev()

        threading.Thread(target=job, daemon=True).start()
    if st["key"] == key and st["data"] is not None:
        return st["data"]
    return {"teams": [NBA_TEAMS[t] for t in key.split(",") if t in NBA_TEAMS], "games": [], "next": [], "loading": True}


def _board_bump_rev():
    """后台拿到新数据:让看板马上来取"""
    try:
        with _board_lock:
            c = _read_json(BOARD_FILE, {})
            c["rev"] = int(c.get("rev") or 0) + 1
            _write_json(BOARD_FILE, c)
    except Exception:
        pass


BOARD_HTML = r'''<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no,viewport-fit=cover">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<meta name="apple-mobile-web-app-title" content="家庭看板">
<title>家庭看板</title>
<link rel="apple-touch-icon" href="/board/icon.png">
<link rel="icon" href="/board/icon.png">
<style>
:root{--bg1:#060a18;--bg2:#152448;--acc:#8fb4ff;--fg:#f3f5fa;--fg2:rgba(243,245,250,.62);--fg3:rgba(243,245,250,.36);--card:rgba(255,255,255,.045);--line:rgba(255,255,255,.09);--acc12:rgba(143,180,255,.12);--acc22:rgba(143,180,255,.22);--warn:#ffb45e;--ok:#7be0a6}
*{box-sizing:border-box;margin:0;padding:0;-webkit-tap-highlight-color:transparent;-webkit-user-select:none;user-select:none;cursor:pointer}
html,body{height:100%;overflow:hidden;background:var(--bg2)}
body{position:relative}
body{font-family:-apple-system,"SF Pro Display","PingFang SC","Helvetica Neue",sans-serif;color:var(--fg);-webkit-font-smoothing:antialiased;font-variant-numeric:tabular-nums;-webkit-text-size-adjust:100%}
#bg{position:absolute;left:0;top:-80px;right:0;bottom:-80px;background:linear-gradient(155deg,var(--bg1) 0%,var(--bg2) 100%);transition:background 1s}
#glow{position:absolute;left:-20%;top:-20%;width:140%;height:140%;overflow:hidden;pointer-events:none;opacity:.9;transition:opacity 1s}
#glow i{position:absolute;border-radius:50%;display:block}
#glow .g1{width:62vw;height:62vw;left:2%;top:4%;background:radial-gradient(circle,var(--acc22) 0%,rgba(0,0,0,0) 68%);-webkit-animation:drift1 48s ease-in-out infinite alternate;animation:drift1 48s ease-in-out infinite alternate}
#glow .g2{width:54vw;height:54vw;right:4%;bottom:6%;background:radial-gradient(circle,var(--acc12) 0%,rgba(0,0,0,0) 70%);-webkit-animation:drift2 60s ease-in-out infinite alternate;animation:drift2 60s ease-in-out infinite alternate}
@-webkit-keyframes drift1{from{-webkit-transform:translate3d(0,0,0) scale(1)}to{-webkit-transform:translate3d(14vw,10vh,0) scale(1.18)}}
@keyframes drift1{from{transform:translate3d(0,0,0) scale(1)}to{transform:translate3d(14vw,10vh,0) scale(1.18)}}
@-webkit-keyframes drift2{from{-webkit-transform:translate3d(0,0,0) scale(1.1)}to{-webkit-transform:translate3d(-12vw,-8vh,0) scale(.92)}}
@keyframes drift2{from{transform:translate3d(0,0,0) scale(1.1)}to{transform:translate3d(-12vw,-8vh,0) scale(.92)}}
#app{position:absolute;left:0;top:0;padding:30px 38px 30px 44px;display:-webkit-flex;display:flex;-webkit-flex-direction:column;flex-direction:column;transition:transform 2s ease}
.hero{-webkit-flex:1;flex:1;display:-webkit-flex;display:flex;min-height:0}
.ca{-webkit-flex:1;flex:1;display:-webkit-flex;display:flex;-webkit-flex-direction:column;flex-direction:column;min-width:0;padding-right:34px}
.date{font-size:20px;letter-spacing:.06em;color:var(--fg);white-space:nowrap;overflow:hidden}
.date b{color:var(--fg);font-weight:600;margin-right:14px}
#lunar{margin-left:14px;color:var(--fg)}
.chip{display:inline-block;margin-left:10px;padding:3px 11px;border-radius:99px;font-size:13px;color:var(--acc);background:var(--acc12);border:1px solid var(--acc22);letter-spacing:.04em;vertical-align:2px}
.clock{-webkit-flex:1;flex:1;display:-webkit-flex;display:flex;-webkit-align-items:center;align-items:center;min-height:0}
.cw{display:-webkit-flex;display:flex;-webkit-align-items:flex-start;align-items:flex-start}
.hm{font-size:240px;line-height:1;font-weight:200;letter-spacing:-.045em;margin-left:-.06em;white-space:nowrap}
.hm .colon{display:inline-block;margin:0 .01em;-webkit-transform:translateY(-.07em);transform:translateY(-.07em);transition:opacity .4s}
.sec{font-size:34px;font-weight:300;color:var(--acc);margin-left:14px;letter-spacing:0}
.note{font-size:16px;color:var(--fg2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-height:22px}
.note .t{color:var(--acc);margin-right:10px;font-size:13px;letter-spacing:.12em}
.note b{color:var(--fg);font-weight:500}
.side{width:310px;-webkit-flex:none;flex:none;border-left:1px solid var(--line);padding-left:30px;display:-webkit-flex;display:flex;-webkit-flex-direction:column;flex-direction:column;position:relative}
.stat{position:absolute;right:-8px;top:-10px;font-size:11px;color:var(--fg3);display:-webkit-flex;display:flex;-webkit-align-items:center;align-items:center}
#gear{width:32px;height:32px;margin-left:2px;opacity:.55;padding:8px}
.wnow{margin-top:30px;display:-webkit-flex;display:flex;-webkit-align-items:center;align-items:center}
.wicon{width:84px;height:84px;margin-right:16px}
.wtemp{font-size:108px;font-weight:200;line-height:1;letter-spacing:-.03em}
.wtemp sup{font-size:40px;vertical-align:top;position:relative;top:10px;margin-left:2px;color:var(--fg2)}
.wtext{margin-top:14px;font-size:27px;color:var(--fg)}
.wtext span{display:block;font-size:17px;color:var(--fg2);margin-top:8px}
.wtext em{display:block;font-style:normal;font-size:16px;line-height:1.4;color:var(--fg2);margin-top:8px}
.wtext em.soon{color:var(--acc)}
.rbar{display:-webkit-box;display:-webkit-flex;display:flex;-webkit-box-align:end;-webkit-align-items:flex-end;align-items:flex-end;height:18px;margin-top:6px;border-bottom:1px solid rgba(255,255,255,.18)}
.rbar i{-webkit-box-flex:1;-webkit-flex:1;flex:1;margin-right:2px;background:var(--acc);opacity:.85;border-radius:2px 2px 0 0;min-height:1px}
.rbar i.z{background:rgba(255,255,255,.14);opacity:1}
.rlab{display:-webkit-box;display:-webkit-flex;display:flex;-webkit-box-pack:justify;-webkit-justify-content:space-between;justify-content:space-between;font-size:11px;line-height:1.2;color:var(--fg3);margin-top:2px}
.days{margin-top:auto}
.days.tight .day{padding:8px 0}
.day{display:-webkit-flex;display:flex;-webkit-align-items:center;align-items:center;padding:15px 0;border-top:1px solid var(--line)}
.day svg{width:32px;height:32px;margin:0 14px 0 2px;-webkit-flex:none;flex:none}
.day .dn{width:54px;font-size:18px;color:var(--fg2)}
.day .dx{-webkit-flex:1;flex:1;font-size:15px;color:var(--fg3)}
.day .dx.r{color:var(--acc)}
.day .dt{font-size:22px;font-weight:300}
.day .dt span{color:var(--fg3)}
.tiles{height:236px;-webkit-flex:none;flex:none;display:-webkit-flex;display:flex;margin-top:24px}
.tile{-webkit-flex:1;flex:1;min-width:0;background:var(--card);border:1px solid var(--line);border-radius:26px;padding:20px 22px;display:-webkit-flex;display:flex;-webkit-flex-direction:column;flex-direction:column;position:relative;overflow:hidden}
.tile+.tile{margin-left:18px}
.tile:before{content:"";position:absolute;left:0;top:0;right:0;height:50%;background:-webkit-linear-gradient(top,rgba(255,255,255,.06),rgba(255,255,255,0));background:linear-gradient(180deg,rgba(255,255,255,.06),rgba(255,255,255,0));pointer-events:none}
.th .lk{color:var(--acc);letter-spacing:.04em;padding:6px 0 6px 12px}
.th{display:-webkit-flex;display:flex;-webkit-justify-content:space-between;justify-content:space-between;-webkit-align-items:center;align-items:center;font-size:13px;color:var(--fg2);letter-spacing:.14em;white-space:nowrap}
.dot{display:inline-block;width:7px;height:7px;border-radius:50%;background:var(--ok);margin-right:6px;vertical-align:1px}
.dot.off{background:#ff6b6b}
.ckm{display:-webkit-flex;display:flex;-webkit-align-items:center;align-items:center;margin-top:12px}
.pot{width:56px;height:56px;margin-right:14px;-webkit-flex:none;flex:none}
.cks{font-size:30px;font-weight:300;line-height:1.15;white-space:nowrap}
.ckd{font-size:14px;color:var(--fg2);margin-top:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.meals{display:-webkit-flex;display:flex;margin-top:auto}
.meal{-webkit-flex:1;flex:1;text-align:center;padding:7px 0 6px;border-radius:12px;border:1px solid var(--line);font-size:14px;color:var(--fg3)}
.meal+.meal{margin-left:8px}
.meal small{display:block;font-size:11px;margin-top:2px}
.meal.done{background:var(--acc12);border-color:var(--acc22);color:var(--acc)}
.meal.res{color:var(--fg2);border-color:var(--acc22)}
.meal.miss{color:var(--warn);border-color:rgba(255,180,94,.45);background:rgba(255,180,94,.10);-webkit-animation:pulse 2.4s ease-in-out infinite;animation:pulse 2.4s ease-in-out infinite}
@-webkit-keyframes pulse{50%{opacity:.55}}@keyframes pulse{50%{opacity:.55}}
.ckf{margin-top:10px;font-size:12px;color:var(--fg3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ng{margin-top:14px}
.nt{font-size:20px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.nt b{font-weight:500;color:var(--acc)}
.nt i{font-style:normal;color:var(--fg3);margin:0 8px;font-size:15px}
.nt small{font-size:12px;color:var(--fg3);margin-left:8px;padding:1px 6px;border:1px solid var(--line);border-radius:6px}
.ns{font-size:46px;font-weight:200;line-height:1.1;margin-top:6px;letter-spacing:-.01em}
.ns em{font-style:normal;color:var(--fg3);margin:0 10px;font-size:30px;vertical-align:6px}
.ns .w{color:var(--acc)}
.nd{font-size:14px;color:var(--fg2);margin-top:2px}
.nd.live{color:#ff6b6b}
.nr{display:-webkit-flex;display:flex;-webkit-align-items:center;align-items:center;margin-top:12px;font-size:17px;white-space:nowrap}
.nr .nt{-webkit-flex:1;flex:1;font-size:17px}
.nr .sc{font-size:22px;font-weight:300;margin-left:8px}
.nn{-webkit-flex:1;flex:1;display:-webkit-flex;display:flex;-webkit-align-items:center;align-items:center;-webkit-justify-content:center;justify-content:center;font-size:26px;font-weight:300;color:var(--fg);letter-spacing:.06em}
.nx{margin-top:auto;font-size:13px;color:var(--fg2);line-height:1.6;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.nx b{color:var(--fg3);font-weight:400;margin-right:8px;letter-spacing:.08em}
.sd{font-size:21px;color:var(--fg);margin-top:16px;line-height:1.5;display:-webkit-box;-webkit-line-clamp:4;-webkit-box-orient:vertical;overflow:hidden;word-break:break-all}
.pt{font-size:19px;color:var(--fg);margin-top:14px;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.px{font-size:15px;color:var(--fg2);margin-top:8px;line-height:1.55;display:-webkit-box;-webkit-line-clamp:4;-webkit-box-orient:vertical;overflow:hidden;word-break:break-all}
.sw{display:-webkit-flex;display:flex;-webkit-flex-wrap:wrap;flex-wrap:wrap;margin:10px 0 -8px -4px}
.btn{margin:0 4px 8px;padding:9px 14px;border-radius:14px;background:var(--card);border:1px solid var(--line);font-size:15px;color:var(--fg);transition:background .2s,transform .15s;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;text-align:center}
.btn:active{-webkit-transform:scale(.96);transform:scale(.96);background:var(--acc22)}
.btn.on{background:var(--acc22);border-color:var(--acc);color:var(--acc)}
.btn svg{width:16px;height:16px;vertical-align:-3px;margin-right:6px}
.tb{display:block;margin:10px 0 0;padding:12px 10px;font-size:17px;border-radius:16px}
.tb:first-of-type{margin-top:14px}
.tmC{-webkit-flex:1;flex:1;display:-webkit-flex;display:flex;-webkit-flex-direction:column;flex-direction:column;-webkit-align-items:center;align-items:center;-webkit-justify-content:center;justify-content:center;text-align:center}
.tmN{font-size:16px;color:var(--fg2);letter-spacing:.08em}
.tmN b{font-size:22px;font-weight:400;color:var(--fg);letter-spacing:.06em;margin-right:10px;vertical-align:-2px}
.tb small{font-size:13px;color:var(--fg3);margin-left:10px}
.tmL{font-size:56px;font-weight:200;color:var(--acc);line-height:1;margin-top:4px;letter-spacing:-.02em}
.tmD{font-size:34px;font-weight:300;color:var(--acc);line-height:1.1}
.tmS{font-size:14px;color:var(--fg2);margin-top:8px;margin-bottom:10px}
.unack{color:#ff8a7a;border:1px solid rgba(255,138,122,.55);background:rgba(255,138,122,.12);border-radius:99px;padding:2px 10px;letter-spacing:.04em;-webkit-animation:pulse 2.4s ease-in-out infinite;animation:pulse 2.4s ease-in-out infinite}
.tile.done{border-color:rgba(255,138,122,.55)}
.sl{-webkit-flex:1;flex:1;overflow:hidden;margin-top:6px}
.sv{-webkit-flex:1;flex:1;overflow:hidden;position:relative;margin-top:8px;-webkit-mask-image:-webkit-linear-gradient(top,#000 82%,transparent);-webkit-transition:opacity .35s;transition:opacity .35s}
#sx .sh{font-size:12px;color:var(--fg3);letter-spacing:.04em}
#sx .sh b{font-weight:400;color:var(--acc);margin-left:8px}
#sx .st .sf{color:var(--acc)}
#sx .sh i{font-style:normal;color:var(--fg3);margin-left:8px}
#sx .sh em{font-style:normal;color:var(--fg3);margin-left:8px;padding:0 6px;border:1px solid var(--line);border-radius:6px;font-size:11px}
.sb{display:inline-block;padding:6px 12px;margin:-6px 0 -6px 6px;border:1px solid var(--line);border-radius:99px;color:var(--fg);font-size:13px;letter-spacing:.04em;cursor:pointer}
.sb.off{opacity:.3}
.mute{display:block;margin:2px 0 6px;padding:5px 10px;border-radius:10px;background:rgba(255,255,255,.08);color:var(--warn);font-size:13px;text-align:center}
#sx .st{font-size:19px;line-height:1.5;color:var(--fg);margin-top:4px;padding-bottom:6px;white-space:pre-line;word-wrap:break-word}
.si{padding:6px 0;border-top:1px solid var(--line);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.si .sh+.st{margin-left:10px}
.si.first{border-top:0;padding-top:2px}
.si .sh{font-size:12px;color:var(--fg3);letter-spacing:.04em}
.si .sh b{font-weight:400;color:var(--acc);margin-left:8px}
.si .st{font-size:15px;color:var(--fg2);line-height:1.4}
.si.first .st{margin-left:0;margin-top:1px;font-size:17px;line-height:1.35;color:var(--fg);white-space:normal;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;word-break:break-all}
.tile.run{background:var(--acc12);border-color:var(--acc22)}
.tile .stop{margin-top:auto;display:block;margin-left:0;margin-right:0}
.air{display:-webkit-flex;display:flex;margin:6px 0 14px;padding-top:16px;border-top:1px solid var(--line)}
.aq{-webkit-flex:1;flex:1;min-width:0}
.aq+.aq{margin-left:16px;padding-left:16px;border-left:1px solid var(--line)}
.aq .al{font-size:13px;color:var(--fg2);letter-spacing:.1em;white-space:nowrap;overflow:hidden}
.aq .al i{font-style:normal;color:var(--fg3);letter-spacing:0;margin-left:6px;font-size:12px}
.aq .av{font-size:40px;font-weight:200;line-height:1.1;margin-top:4px;white-space:nowrap;letter-spacing:-.01em}
.aq .av small{font-size:14px;font-weight:400;color:var(--fg3);margin-left:4px;letter-spacing:0}
.aq .as{font-size:13px;color:var(--fg3);margin-top:2px;white-space:nowrap}
.aq.good .as{color:var(--ok)}
.aq.ok .as{color:#f2d16b}
.aq.cold .as{color:#94c4ff}
.aq.warn .av,.aq.warn .as{color:var(--warn)}
.aq.bad .av,.aq.bad .as{color:#ff8a7a}
.aq.bad .as{-webkit-animation:pulse 2.4s ease-in-out infinite;animation:pulse 2.4s ease-in-out infinite}
.airx{font-size:15px;color:var(--fg3);letter-spacing:.04em}
.airx .dot{vertical-align:1px}
/* 大时钟模式:整屏只显示时间(可带日期 / 天气) */
#big{position:fixed;left:0;top:0;right:0;bottom:0;display:none;-webkit-flex-direction:column;flex-direction:column;-webkit-align-items:center;align-items:center;-webkit-justify-content:center;justify-content:center;transition:transform 2s ease}
#big.show{display:-webkit-flex;display:flex}
#bigHm{font-size:300px;line-height:.92;font-weight:200;letter-spacing:-.04em;white-space:nowrap;color:var(--fg)}
#bigHm .colon{display:inline-block;margin:0 .01em;-webkit-transform:translateY(-.07em);transform:translateY(-.07em);transition:opacity .4s}
#bigHm .bs{font-size:.16em;color:var(--acc);letter-spacing:0;margin-left:.25em;vertical-align:top;position:relative;top:.55em}
#bigSub{margin-top:18px;font-size:28px;letter-spacing:.08em;color:var(--fg2);white-space:nowrap}
#bigW{margin-top:22px;display:-webkit-flex;display:flex;-webkit-align-items:center;align-items:center;font-size:34px;color:var(--fg);white-space:nowrap}
#bigW svg{width:48px;height:48px;margin-right:14px}
#bigW span{color:var(--fg2);font-size:26px;margin-left:22px}
#bigW em{font-style:normal;color:var(--fg2);font-size:24px;margin-left:22px}
#bigW em.soon{color:var(--acc)}
#bigT{margin-top:18px;font-size:30px;color:var(--acc);white-space:nowrap}
#night{position:absolute;left:0;top:-80px;right:0;bottom:-80px;background:#000;opacity:0;pointer-events:none;transition:opacity 3s}
#ov{position:fixed;left:0;top:-80px;right:0;bottom:-80px;background:rgba(0,0,0,.55);display:none;-webkit-align-items:center;align-items:center;-webkit-justify-content:center;justify-content:center}
#ov.show{display:-webkit-flex;display:flex}
.panel{width:640px;background:var(--bg2);border:1px solid var(--line);border-radius:28px;padding:28px}
.panel h3{font-size:20px;font-weight:500;margin-bottom:6px}
.panel p{font-size:14px;color:var(--fg2);margin-bottom:18px;line-height:1.6}
.swg{display:-webkit-flex;display:flex;-webkit-flex-wrap:wrap;flex-wrap:wrap;margin:0 -6px}
.swc{width:136px;margin:0 6px 12px;border-radius:18px;overflow:hidden;border:2px solid transparent}
.swc.cur{border-color:var(--fg)}
.swc i{display:block;height:64px}
.swc span{display:block;padding:8px 10px;font-size:14px;background:rgba(0,0,0,.25);color:#fff}
.big{display:-webkit-flex;display:flex;-webkit-align-items:center;align-items:center;-webkit-justify-content:center;justify-content:center;margin:8px 0 22px}
.big .unit{text-align:center;margin:0 18px}
.big .v{font-size:84px;font-weight:200;line-height:1.1;min-width:120px}
.big .u{font-size:15px;color:var(--fg2)}
.big .pm{display:-webkit-flex;display:flex;-webkit-justify-content:center;justify-content:center;margin-top:10px}
.big .pm .btn{margin:0 4px;padding:10px 16px;font-size:20px;min-width:58px}
.hint{text-align:center;font-size:13px;color:var(--fg3);margin:-8px 0 16px}
.go{display:block;text-align:center;font-size:20px;padding:16px;border-radius:18px;background:var(--acc);color:var(--bg1);margin-top:6px}
#alarm{position:fixed;left:0;top:-80px;right:0;bottom:-80px;display:none;-webkit-flex-direction:column;flex-direction:column;-webkit-align-items:center;align-items:center;-webkit-justify-content:center;justify-content:center;background:var(--bg2)}
#alarm.show{display:-webkit-flex;display:flex;-webkit-animation:flash 1.2s ease-in-out infinite;animation:flash 1.2s ease-in-out infinite}
#alarm b{font-size:120px;font-weight:200;color:var(--acc)}
#alarm span{font-size:22px;color:var(--fg2);margin-top:12px}
#alarm em{font-style:normal;font-size:16px;color:var(--fg3);margin-top:28px}
@-webkit-keyframes flash{50%{background:var(--bg1)}}@keyframes flash{50%{background:var(--bg1)}}
#toast{position:fixed;left:50%;bottom:90px;-webkit-transform:translateX(-50%);transform:translateX(-50%);background:rgba(0,0,0,.7);color:#fff;padding:12px 22px;border-radius:99px;font-size:16px;opacity:0;transition:opacity .4s;pointer-events:none}
.steam path{-webkit-animation:steam 2.6s ease-in-out infinite;animation:steam 2.6s ease-in-out infinite}
.steam path:nth-child(2){-webkit-animation-delay:.8s;animation-delay:.8s}
.steam path:nth-child(3){-webkit-animation-delay:1.6s;animation-delay:1.6s}
@-webkit-keyframes steam{0%{opacity:0;-webkit-transform:translateY(6px)}40%{opacity:1}100%{opacity:0;-webkit-transform:translateY(-8px)}}
@keyframes steam{0%{opacity:0;transform:translateY(6px)}40%{opacity:1}100%{opacity:0;transform:translateY(-8px)}}
</style>
</head>
<body>
<div id="bg"></div>
<div id="glow"><i class="g1"></i><i class="g2"></i></div>
<div id="app">
  <div class="hero">
    <div class="ca">
      <div class="date"><span id="date"></span><span id="lunar"></span></div>
      <div class="clock" id="clockBox"><div class="cw"><div class="hm" id="hm">--<span class="colon">:</span>--</div><div class="sec" id="sec"></div></div></div>
      <div class="air" id="air" style="display:none"></div>
      <div class="note" id="note"></div>
    </div>
    <div class="side">
      <div class="stat"><span id="conn">连接中…</span><svg id="gear" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="5" cy="12" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="19" cy="12" r="1.4"/></svg></div>
      <div id="weather"></div>
      <div class="days" id="days"></div>
    </div>
  </div>
  <div class="tiles">
    <div class="tile" id="nba"></div>
    <div class="tile" id="push"></div>
    <div class="tile" id="tmr"></div>
  </div>
</div>
<div id="big"><div id="bigHm"></div><div id="bigSub"></div><div id="bigW"></div><div id="bigT"></div></div>
<div id="night"></div>
<div id="ov"><div class="panel" data-keep="1"><h3>换个背景</h3><p>点一下就换，所有看板同步。想自己调颜色，在路由管家「设置 → 家庭看板」里选「自定义」。</p><div class="swg" id="swatches"></div></div></div>
<div id="ov2" style="position:fixed;left:0;top:-80px;right:0;bottom:-80px;background:rgba(0,0,0,.55);display:none;-webkit-align-items:center;align-items:center;-webkit-justify-content:center;justify-content:center"><div class="panel" data-keep="1" style="width:560px"><h3>自定义倒计时</h3><div class="big"><div class="unit"><div class="v" id="cH">1</div><div class="u">小时</div><div class="pm"><div class="btn" data-adj="h-1">−</div><div class="btn" data-adj="h1">＋</div></div></div><div class="unit"><div class="v" id="cM">00</div><div class="u">分钟</div><div class="pm"><div class="btn" data-adj="m-10">−10</div><div class="btn" data-adj="m-1">−1</div><div class="btn" data-adj="m1">+1</div><div class="btn" data-adj="m10">+10</div></div></div></div><div class="hint">按住 −1 / +1 不放可以连续加减</div><div class="go" data-go="1">开始倒计时</div></div></div>
<div id="alarm"><b id="alarmT"></b><span id="alarmS"></span><em>点一下关掉</em></div>
<div id="toast"></div>
<script>
(function(){
var K=(location.search.match(/[?&]k=([^&]+)/)||[])[1]||"";
var D=null,ver="",off=0,rev=-1,cH=1,cM=0,acked=0,lastOk=0,wakeUntil=0,timer=null,shiftN=0,tickI=0,tickItems=[];
var WK=["星期日","星期一","星期二","星期三","星期四","星期五","星期六"];
var THEMES={midnight:["午夜蓝","#060a18","#152448","#8fb4ff"],obsidian:["曜石金","#050505","#1c1a17","#d9b65d"],aurora:["极光","#03100f","#0d2a33","#5ee6c1"],dusk:["暮色","#140a16","#3a1d36","#ffb38a"],forest:["深林","#04110b","#113022","#a6e3b8"],ember:["炭火","#120806","#33140c","#ff8a5c"],mist:["晨雾","#eef1f6","#d9e0ea","#2f5bea"]};
function $(i){return document.getElementById(i)}
function pad(n){return(n<10?"0":"")+n}
function rainBar(a){if(!a||!a.length)return '';var h='',i,v,p;for(i=0;i<a.length;i++){v=+a[i]||0;p=v>0?Math.max(12,Math.min(100,Math.round(Math.sqrt(v/1.5)*100))):4;h+='<i'+(v>0?'':' class="z"')+' style="height:'+p+'%"></i>'}return '<div class="rbar">'+h+'</div><div class="rlab"><span>现在</span><span>1小时</span><span>2小时</span></div>'}
function esc(s){return String(s==null?"":s).replace(/[&<>"]/g,function(c){return{"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]})}
function rgb(h){h=h.replace("#","");return[parseInt(h.substr(0,2),16),parseInt(h.substr(2,2),16),parseInt(h.substr(4,2),16)]}
function rgba(h,a){var c=rgb(h);return"rgba("+c[0]+","+c[1]+","+c[2]+","+a+")"}
function lum(h){var c=rgb(h);return(0.299*c[0]+0.587*c[1]+0.114*c[2])/255}
var curTheme="";
function applyTheme(t){
  var key=t.bg1+t.bg2+t.accent+(t.glow?1:0);if(key===curTheme)return;curTheme=key;
  var light=(lum(t.bg1)+lum(t.bg2))/2>0.6,fg=light?"#141821":"#f3f5fa",r=document.documentElement.style;
  r.setProperty("--bg1",t.bg1);r.setProperty("--bg2",t.bg2);r.setProperty("--acc",t.accent);r.setProperty("--fg",fg);
  r.setProperty("--fg2",rgba(fg,light?.72:.74));r.setProperty("--fg3",rgba(fg,light?.52:.5));
  r.setProperty("--card",light?"rgba(255,255,255,.55)":"rgba(255,255,255,.05)");r.setProperty("--line",light?"rgba(20,24,33,.10)":"rgba(255,255,255,.10)");
  r.setProperty("--acc12",rgba(t.accent,light?.10:.12));r.setProperty("--acc22",rgba(t.accent,light?.22:.24));
  r.setProperty("--warn",light?"#c96a00":"#ffb45e");r.setProperty("--ok",light?"#1f9d5b":"#7be0a6");
  $("glow").style.opacity=t.glow===false?0:(light?.55:.9);
  document.querySelector('meta[name=apple-mobile-web-app-status-bar-style]').setAttribute("content",light?"default":"black-translucent");
}
var I={
 sun:'<circle cx="12" cy="12" r="4.2"/><path d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5.3 5.3l1.6 1.6M17.1 17.1l1.6 1.6M5.3 18.7l1.6-1.6M17.1 6.9l1.6-1.6"/>',
 moon:'<path d="M19.5 14.6A8 8 0 0 1 9.4 4.5a8 8 0 1 0 10.1 10.1z"/>',
 cloud:'<path d="M7 18.5h10.2a4.3 4.3 0 0 0 .5-8.6 6 6 0 0 0-11.6 1.6A3.6 3.6 0 0 0 7 18.5z"/>',
 "sun-cloud":'<path d="M8.6 5.2V3.6M3.9 9.9H2.3M5.2 6.5 4.1 5.4M13 6.5l1.1-1.1"/><path d="M5.6 12.3a3.4 3.4 0 0 1 6.3-3.1"/><path d="M9 20h8.6a3.6 3.6 0 0 0 .4-7.2 5 5 0 0 0-9.7 1.3A3 3 0 0 0 9 20z"/>',
 fog:'<path d="M7 13.5h10.2a4.3 4.3 0 0 0 .5-8.6 6 6 0 0 0-11.6 1.6A3.6 3.6 0 0 0 7 13.5z"/><path d="M4 17h16M6 20.5h12"/>',
 drizzle:'<path d="M7 14.5h10.2a4.3 4.3 0 0 0 .5-8.6 6 6 0 0 0-11.6 1.6A3.6 3.6 0 0 0 7 14.5z"/><path d="M9 18v1.5M13 18v1.5M17 18v1.5"/>',
 rain:'<path d="M7 14.5h10.2a4.3 4.3 0 0 0 .5-8.6 6 6 0 0 0-11.6 1.6A3.6 3.6 0 0 0 7 14.5z"/><path d="M8.5 17.5 7.5 21M12.5 17.5l-1 3.5M16.5 17.5l-1 3.5"/>',
 snow:'<path d="M7 14.5h10.2a4.3 4.3 0 0 0 .5-8.6 6 6 0 0 0-11.6 1.6A3.6 3.6 0 0 0 7 14.5z"/><path d="M9 18.5h.01M12 20.5h.01M15 18.5h.01M10.5 22h.01M13.5 22h.01" stroke-width="2.4"/>',
 storm:'<path d="M7 14.5h10.2a4.3 4.3 0 0 0 .5-8.6 6 6 0 0 0-11.6 1.6A3.6 3.6 0 0 0 7 14.5z"/><path d="m12.5 15.5-2 3.5h3l-2 3.5"/>',
 rise:'<path d="M3 18h18M6.3 14.5a5.7 5.7 0 0 1 11.4 0M12 3.5v4M9.5 6 12 3.5 14.5 6"/>',
 set:'<path d="M3 18h18M6.3 14.5a5.7 5.7 0 0 1 11.4 0M12 3.5v4M9.5 5 12 7.5 14.5 5"/>',
 speak:'<path d="M4 9.5v5h3.5L12 18V6L7.5 9.5H4z"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/>',
 timer:'<circle cx="12" cy="13.5" r="7.5"/><path d="M12 9.5v4l2.5 1.5M9.5 2.5h5"/>',
 power:'<path d="M12 3v8M7 6.3a7.5 7.5 0 1 0 10 0"/>',
 alarm:'<circle cx="12" cy="13" r="7.5"/><path d="M12 9.5V13l2.3 1.6M4.5 4.5 2.5 6.5M19.5 4.5l2 2M7 20l-1.5 1.8M17 20l1.5 1.8"/>'
};
function icon(n,c){return'<svg viewBox="0 0 24 24" fill="none" stroke="'+(c||"currentColor")+'" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">'+(I[n]||I.cloud)+'</svg>'}
function pot(state){
  var steam=state==="cook"?'<g class="steam" stroke="var(--acc)" stroke-width="2.2" fill="none" stroke-linecap="round"><path d="M27 18c-3-4 3-6 0-10"/><path d="M37 18c-3-4 3-6 0-10"/><path d="M47 18c-3-4 3-6 0-10"/></g>':"";
  var c=state==="cook"||state==="warm"?"var(--acc)":(state==="miss"?"var(--warn)":"var(--fg2)");
  return'<svg class="pot" viewBox="0 0 74 74" fill="none" stroke="'+c+'" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">'+steam+'<path d="M12 30h50"/><path d="M15 30v20a12 12 0 0 0 12 12h20a12 12 0 0 0 12-12V30"/><path d="M8 36h7M59 36h7"/><path d="M31 24h12"/>'+(state==="warm"?'<path d="M30 46h14" stroke-dasharray="2 4"/>':"")+'</svg>';
}
function dur(s){if(s==null)return"";var m=Math.floor(s/60);if(m<60)return m+" 分钟";return Math.floor(m/60)+" 小时 "+(m%60)+" 分"}
function clock(){
  var n=new Date(),h=n.getHours(),m=n.getMinutes(),s=n.getSeconds();
  $("hm").innerHTML=pad(h)+'<span class="colon" style="opacity:'+(s%2?0.35:0.85)+'">:</span>'+pad(m);
  $("sec").textContent=(!D||D.seconds!==false)?pad(s):"";
  $("date").innerHTML=(D&&D.city?'<b>'+esc(D.city)+'</b>':"")+(n.getMonth()+1)+"月"+n.getDate()+"日　"+WK[n.getDay()];
  if(s===0||!clockFitted)fitClock();
  night(n);bigTick(n);
  if(s===0&&n.getMinutes()%3===0){shiftN++;var dx=[0,4,0,-4][shiftN%4],dy=[0,3,-3,0][shiftN%4];$("app").style.transform="translate("+dx+"px,"+dy+"px)";$("big").style.transform="translate("+(dx*3)+"px,"+(dy*3)+"px)";}
}
function hm2m(t){var p=String(t).split(":");return(+p[0])*60+(+p[1])}
// ---- 显示模式:full 完整看板 / clock 大时钟 / clockw 大时钟+天气;按时间段自动切,点一下大时钟可临时看 1 分钟完整看板 ----
var bigUntil=0,bigMode="",bigFit="";
function modeNow(n){if(!D)return"full";var c=n.getHours()*60+n.getMinutes(),S=D.mode_sched||[],i,a,b;
  for(i=0;i<S.length;i++){a=hm2m(S[i].from);b=hm2m(S[i].to);if(a===b)continue;if(a<b?(c>=a&&c<b):(c>=a||c<b))return S[i].mode}
  return D.mode||"full"}
function bigTick(n){var m=modeNow(n);if(m!=="full"&&Date.now()<bigUntil)m="full";
  var B=$("big"),on=m!=="full";
  if(m!==bigMode){bigMode=m;B.className=on?"show":"";$("app").style.visibility=on?"hidden":"visible";bigFit=""}
  if(!on)return;
  var h=n.getHours(),mi=n.getMinutes(),s=n.getSeconds();
  $("bigHm").innerHTML=pad(h)+'<span class="colon" style="opacity:'+(s%2?0.35:0.85)+'">:</span>'+pad(mi)+((D&&D.seconds!==false)?'<span class="bs">'+pad(s)+'</span>':'');
  var L=D&&D.lunar;$("bigSub").innerHTML=(n.getMonth()+1)+"月"+n.getDate()+"日　"+WK[n.getDay()]+(L&&L.text?'　'+esc(L.text):'');
  var W=D&&D.weather,wh="";
  if(m==="clockw"&&W){var ic=W.icon;if(!W.day&&(ic==="sun"||ic==="sun-cloud"))ic=ic==="sun"?"moon":"cloud";
    wh=icon(ic,"var(--acc)")+W.temp+'°　'+esc(W.text)+'<span>湿度 '+W.hum+'%'+(W.air?'　空气 '+esc(W.air):'')+'</span>'+(W.rain_hint?'<em class="'+(W.rain_soon?'soon':'')+'">'+esc(W.rain_hint)+'</em>':'')}
  $("bigW").innerHTML=wh;$("bigW").style.display=wh?"":"none";
  var T=D&&D.timer,th="";if(T&&T.end){var lf=Math.round((T.end*1000-now())/1000);if(lf>0){var hh=Math.floor(lf/3600),mm=Math.floor(lf%3600/60),ss=lf%60;th='倒计时'+(T.name?' '+esc(T.name):'')+'　还剩 '+(hh?hh+':'+pad(mm):mm)+':'+pad(ss)}}
  $("bigT").innerHTML=th;$("bigT").style.display=th?"":"none";
  var key=m+"|"+(D&&D.seconds!==false)+"|"+window.innerWidth;if(key!==bigFit||s===0){bigFit=key;bigFitNow(m)}}
function bigFitNow(m){var hm=$("bigHm");hm.style.fontSize="200px";var w=hm.scrollWidth||hm.offsetWidth;if(!w)return;
  var vw=window.innerWidth||1024,vh=window.innerHeight||768,maxH=vh*(m==="clockw"?0.52:0.66);
  hm.style.fontSize=Math.floor(Math.min(200*vw*0.92/w,maxH/0.92))+"px"}
function night(n){
  var o=0;
  if(D&&D.night&&D.night.on&&Date.now()>wakeUntil){
    var c=n.getHours()*60+n.getMinutes(),a=hm2m(D.night.from),b=hm2m(D.night.to);
    var inN=a<b?(c>=a&&c<b):(c>=a||c<b);if(inN)o=1-(+D.night.level||.35);
  }
  $("night").style.opacity=o;
}
function render(){
  if(!D)return;applyTheme(D.theme||{bg1:"#060a18",bg2:"#152448",accent:"#8fb4ff"});
  var L=D.lunar;
  $("lunar").innerHTML=L?esc(L.text)+(L.jieqi?'<span class="chip">'+esc(L.jieqi)+'</span>':"")+(L.festival?'<span class="chip">'+esc(L.festival)+'</span>':(L.holiday?'<span class="chip">'+esc(L.holiday)+'</span>':"")):"";
  var W=D.weather;
  if(W){
    var ic=W.icon;if(!W.day&&(ic==="sun"||ic==="sun-cloud"))ic=ic==="sun"?"moon":"cloud";
    $("weather").innerHTML='<div class="wnow"><div class="wicon">'+icon(ic,"var(--acc)")+'</div><div class="wtemp">'+W.temp+'<sup>°</sup></div></div><div class="wtext">'+esc(W.text)+'<span>体感 '+W.feel+'°　湿度 '+W.hum+'%'+(W.air?'　空气 '+esc(W.air):'')+'</span>'+(W.rain_hint?'<em class="'+(W.rain_soon?'soon':'')+'">'+esc(W.rain_hint)+'</em>':'')+rainBar(W.rain_bar)+'</div>';
    var h="";for(var i=0;i<W.days.length;i++){var d=W.days[i];h+='<div class="day"><div class="dn">'+d.name+'</div>'+icon(d.icon,"var(--fg2)")+'<div class="dx'+(d.rain>=30?' r">降雨 '+d.rain+'%':'">'+esc(d.text))+'</div><div class="dt">'+d.hi+'°<span> / '+d.lo+'°</span></div></div>'}
    $("days").innerHTML=h;$("days").className="days"+(W.rain_bar&&W.rain_bar.length?" tight":"");
  }else{$("weather").innerHTML='<div class="wtext" style="margin-top:34px">天气获取中…</div>';$("days").innerHTML=""}
  renderAir();renderNBA();renderActs();buildTicker();
}
// ---- 空气(大金空气传感器):挂在大时钟下面 ----
var airKey="";
function aqLv(k,v){
  if(v==null)return["",""];
  if(k==="co2")return v<=800?["good","清新"]:v<=1000?["ok","正常"]:v<=1500?["warn","该通风了"]:["bad","很闷，快开窗"];
  if(k==="pm25")return v<=35?["good","优"]:v<=75?["ok","良"]:v<=115?["warn","轻度污染"]:["bad","污染"];
  if(k==="tvoc")return v<=300?["good","优"]:v<=600?["ok","良"]:v<=1000?["warn","偏高"]:["bad","超标"];
  if(k==="hum")return v<35?["warn","偏干"]:v<=70?["good","舒适"]:["warn","潮湿"];
  if(k==="temp")return v<16?["cold","偏冷"]:v<=28?["good","舒适"]:["warn","偏热"];
  return["",""]}
function renderAir(){
  var A=D&&D.air,el=$("air"),h="",show=!!A;
  if(A&&A.loading)h='<div class="airx">空气数据获取中…</div>';
  else if(A&&A.online===false)h='<div class="airx"><i class="dot off"></i>空气传感器连不上，看看大金有没有通电</div>';
  else if(A){
    var L=[["co2","CO₂","ppm","",0],["pm25","PM2.5","µg/m³","",0],["temp","温度","","°",1],["hum","湿度","","%",0],["tvoc","TVOC","µg/m³","",0]],i,k,v,lv,t;
    for(i=0;i<L.length;i++){k=L[i][0];v=A[k];lv=aqLv(k,v);
      t=v==null?"--":(L[i][4]?(Math.round(v*10)/10).toFixed(1):Math.round(v));
      h+='<div class="aq '+lv[0]+'"><div class="al">'+L[i][1]+(L[i][2]?'<i>'+L[i][2]+'</i>':'')+'</div><div class="av">'+t+(L[i][3]&&v!=null?'<small>'+L[i][3]+'</small>':'')+'</div><div class="as">'+(lv[1]||"&nbsp;")+'</div></div>'}
  }
  var key=show+"|"+(A&&(A.loading?"l":A.online===false?"o":"y"));
  el.innerHTML=h;el.style.display=show?"":"none";
  if(key!==airKey){airKey=key;clockFitted=false;fitClock()}
}
function renderCooker(){
  var C=D.cooker||{},st="idle",big="空闲",sub="",anyMiss=false;
  var meals=C.meals||[],mh="";
  for(var i=0;i<meals.length;i++){var m=meals[i],cls="",tip="";
    if(m.cooked){cls="done";tip="已煮"}else if(m.reserved){cls="res";tip="已预约"}else if(m.stage==="now"){cls="miss";tip="还没煮";anyMiss=true}else if(m.stage==="past"){tip="没煮"}else{tip=String(m.from).substr(0,5)}
    mh+='<div class="meal '+cls+'">'+esc(m.name)+'<small>'+tip+'</small></div>'}
  if(C.online===false){big="连不上";sub=C.error?esc(C.error).substr(0,40):"看看电饭锅有没有通电"}
  else{var s=String(C.state||"");
    if(/煮|烹|加热/.test(s)&&!/保温/.test(s)){st="cook";big=s;sub=C.since_sec!=null?"已经煮了 "+dur(C.since_sec):""}
    else if(/保温/.test(s)){st="warm";big="保温中";sub=C.since_sec!=null?"保温了 "+dur(C.since_sec):"饭好了"}
    else if(/预约/.test(s)){st="res";big="预约中";if(C.done_at){var t=new Date(C.done_at*1000);sub=pad(t.getHours())+":"+pad(t.getMinutes())+" 煮好"}else sub=esc(C.precook||"")}
    else{big=s&&s!=="未知"?s:"空闲";if(anyMiss){st="miss";sub="到饭点了，还没煮"}}
  }
  $("cooker").innerHTML='<div class="th"><span>'+esc(C.name||"电饭锅")+'</span><span><i class="dot'+(C.online===false?" off":"")+'"></i>'+(C.online===false?"离线":"在线")+'</span></div><div class="ckm">'+pot(st)+'<div><div class="cks" style="color:'+(st==="miss"?"var(--warn)":(st==="cook"||st==="warm"?"var(--acc)":"var(--fg)"))+'">'+esc(big)+'</div><div class="ckd">'+sub+'</div></div></div>'+(mh?'<div class="meals">'+mh+'</div>':"")+((C.today&&C.today.length)?'<div class="ckf">今天煮过　'+C.today.join(" · ")+'</div>':'<div class="ckf">今天还没煮过</div>');
}
var sayKey="",sayI=0,sayT=null;
// ---- iPad 朗读:iOS 规定网页打开后要先有人点一下屏幕才能出声,点过一次以后新推送就自动念 ----
var ttsHas=!!(window.speechSynthesis&&window.SpeechSynthesisUtterance),ttsOk=false,ttsLast=null,ttsVoice=null;
function ttsPick(){if(!ttsHas||ttsVoice)return;var V=speechSynthesis.getVoices()||[],i;for(i=0;i<V.length;i++){if(/^zh[-_]CN/i.test(V[i].lang)){ttsVoice=V[i];return}}for(i=0;i<V.length;i++){if(/^zh/i.test(V[i].lang)){ttsVoice=V[i];return}}}
// 点「念」时那一下点击本身就用来开声音,不再先念一句无声的(iOS 12 上先念再打断会整个没声)
function ttsUnlock(t){if(!ttsHas||ttsOk)return;if(t&&t.getAttribute&&t.getAttribute("data-sp")==="read"){ttsOk=true;ttsMute();return}
  try{var u=new SpeechSynthesisUtterance("嗯");u.volume=0.01;u.rate=2;u.lang="zh-CN";speechSynthesis.speak(u);ttsOk=true}catch(e){}ttsMute()}
var ttsMsgT=null;
function ttsMsg(h,ms){var m=$("tmu");if(!m)return;clearTimeout(ttsMsgT);m.innerHTML=h?'<div class="mute">'+h+'</div>':'';if(h&&ms)ttsMsgT=setTimeout(function(){ttsMsgT=null;ttsMute()},ms)}
function ttsMute(){if(ttsMsgT)return;var m=$("tmu");if(!m)return;m.innerHTML=(D&&D.ipad_tts&&ttsHas&&!ttsOk)?'<div class="mute">🔇 点一下屏幕，开启 iPad 朗读</div>':''}
// 念之前去掉:表情和各种符号(▶️ ⏰ ✅ ☀️ 这类)、[图片] 这类标记、网址
var TTS_SYM=/[\uD800-\uDFFF\u2190-\u21FF\u2300-\u23FF\u2460-\u24FF\u25A0-\u27BF\u2900-\u297F\u2B00-\u2BFF\u3030\u303D\u3297\u3299\u200D\u20E3\uFE0E\uFE0F]/g;
function ttsGo(t,show){t=String(t).replace(/\[[^\]]{1,4}\]/g," ").replace(TTS_SYM," ").replace(/https?:\/\/\S+/g,"链接").replace(/\s+/g," ").trim();var u=new SpeechSynthesisUtterance(t.slice(0,300)),st=0;u.lang="zh-CN";u.rate=1;u.volume=1;
  if(show){u.onstart=function(){st=1;ttsMsg("🔊 正在念…",60000)};u.onend=function(){ttsMsg("",0);ttsMute()};
    u.onerror=function(e){st=1;ttsMsg("iPad 没念出来（"+esc(e&&e.error||"出错")+"）",8000)};
    setTimeout(function(){if(!st)ttsMsg("iPad 没出声：看看音量、侧边静音开关和控制中心的静音",10000)},2500)}
  speechSynthesis.speak(u)}
function ttsSay(t,now){if(!ttsHas||!t)return;try{
  if(now&&(speechSynthesis.speaking||speechSynthesis.pending)){speechSynthesis.cancel();setTimeout(function(){ttsGo(t,1)},250)}
  else ttsGo(t,now)}catch(e){ttsMsg("iPad 朗读出错："+esc(String(e)),8000)}}
// 新推送:页面刚打开时只记下最新一条的时间,不念旧的;之后比它新的按时间顺序念
// 念的内容跟小爱一样:「张三发来微信：内容」;日期时间、星期、[链接]、表情、网址都不念
function ttsStrip(x){return String(x||"")
  .replace(/\d{2,4}\s*[-\/.年]\s*\d{1,2}\s*[-\/.月]\s*\d{1,2}\s*[日号]?/g," ")     // 2026-12-07、2026/12/7、2026年12月7日
  .replace(/\d{1,2}\s*月\s*\d{1,2}\s*[日号]/g," ")                                  // 12月7日
  .replace(/\d{1,2}\s*[:：]\s*\d{2}(\s*[:：]\s*\d{2})?/g," ")                        // 09:44、09:44:27
  .replace(/\d{1,2}\s*[点时]\s*\d{1,2}\s*分(\s*\d{1,2}\s*秒)?/g," ")                  // 9点44分
  .replace(/(星期|周|礼拜)[一二三四五六日天]/g," ")
  .replace(TTS_SYM," ").replace(/\s+/g," ").replace(/^[\s，,。:：、\-·|]+/,"").trim()}
function ttsText(P){var t=ttsStrip(P.text);
  var f=String(P.from||"").trim();if(!f||f==="家庭看板")return t;
  if(P.app==="wechat")return f+"发来微信："+t;if(P.app==="sms")return f+"发来短信："+t;return f+"："+t}
function ttsCheck(){var L=saidList(),mx=0,i,nw=[];for(i=0;i<L.length;i++)if((L[i].t||0)>mx)mx=L[i].t||0;
  if(ttsLast===null){ttsLast=mx;return}
  if(mx<=ttsLast)return;for(i=L.length-1;i>=0;i--)if((L[i].t||0)>ttsLast)nw.push(L[i]);ttsLast=mx;
  if(!(D&&D.ipad_tts)||!ttsOk)return;for(i=0;i<nw.length;i++)ttsSay(ttsText(nw[i]))}
if(ttsHas){ttsPick();try{speechSynthesis.onvoiceschanged=ttsPick}catch(e){}}
function saidList(){var L=D&&D.said||[];return L instanceof Array?L:[L]}
function sayClean(t){return String(t||"").replace(/^\s*\d{4}-\d{1,2}-\d{1,2}\s+\d{1,2}:\d{2}(:\d{2})?(\s*星期.)?\s*/,"").replace(/\n{2,}/g,"\n")}
// 默认显示最新一条；「上一条」往前翻，「最新」跳回来，翻旧的 1 分钟没动也自动跳回最新。
// 字放不下先缩小字号（最小 14px），还放不下才慢慢往上滚，滚到底停住，过一会儿回顶部再来。
function sayShow(){
  clearTimeout(sayT);var L=saidList(),box=$("sv"),sx=$("sx");if(!box)return;
  sx.style.webkitTransition=sx.style.transition="none";sx.style.webkitTransform=sx.style.transform="translateY(0)";
  if(D&&D.ipad_show===false){sx.innerHTML='<div class="px">推送不在 iPad 上显示'+(D.ipad_tts?'，有新推送照样会念':'')+'<br><small>在路由管家「家庭看板 → iPad 推送」里打开</small></div>';$("sn").innerHTML="";return}
  if(!L.length){sx.innerHTML='<div class="px">收到的推送会显示在这里</div>';$("sn").innerHTML="";return}
  if(sayI>=L.length)sayI=L.length-1;if(sayI<0)sayI=0;var P=L[sayI];
  $("sn").innerHTML=(ttsHas?'<span class="sb" data-sp="read">念</span>':'')+'<span class="sb'+(sayI>=L.length-1?" off":"")+'" data-sp="prev">‹ 上一条</span><span class="sb'+(sayI?"":" off")+'" data-sp="new">最新</span>';
  sx.innerHTML='<div class="sh">'+fmtT(P.t)+'　'+ago(P.t)+(P.spk===false?'<em>小爱没念</em>':'')+(sayI?'<i>往前第 '+sayI+' 条</i>':'')+'</div><div class="st" id="sst">'+(P.from&&P.from!=="家庭看板"?'<span class="sf">'+esc(P.from)+'：</span>':'')+esc(sayClean(P.text))+'</div>';
  var st=$("sst"),fs=19;st.style.fontSize=fs+"px";
  while(fs>14&&sx.offsetHeight>box.clientHeight){fs--;st.style.fontSize=fs+"px"}
  var over=sx.offsetHeight-box.clientHeight;
  if(over>4){var dur=Math.max(3,over/18);
    var go=function(){var tr="-webkit-transform "+dur+"s linear";sx.style.webkitTransition=tr;sx.style.transition="transform "+dur+"s linear";sx.style.webkitTransform=sx.style.transform="translateY(-"+over+"px)";
      sayT=setTimeout(function(){sx.style.webkitTransition=sx.style.transition="none";sx.style.webkitTransform=sx.style.transform="translateY(0)";sayT=setTimeout(go,4000)},(dur+5)*1000)};
    sayT=setTimeout(go,4000)}
  if(sayI){clearTimeout(sayBack);sayBack=setTimeout(function(){sayI=0;sayShow()},60000)}
}
var sayBack=null,swKey=null;
function sayGo(d){var L=saidList();if(d==="read"){var P=L[sayI];if(P)ttsSay(ttsText(P),1);return}if(d==="new")sayI=0;else if(sayI<L.length-1)sayI++;else return;sayShow()}
var nbaKey="";
function renderNBA(){
  var N=D.nba||{},k=JSON.stringify(N);if(k===nbaKey)return;nbaKey=k;
  var G=N.games||[],X=N.next||[],h='<div class="th"><span>NBA</span><span>'+esc((N.teams||[]).join(" · "))+'</span></div>';
  function vs(g){return'<b>'+esc(g.team)+'</b><i>VS</i>'+esc(g.opp)+'<small>'+(g.home?"主场":"客场")+'</small>'}
  function res(g){return g.my>g.op?'<span style="color:var(--acc)">胜</span>':'<span style="color:var(--fg3)">负</span>'}
  if(G.length===1){var g=G[0];h+='<div class="ng"><div class="nt">'+vs(g)+'</div>';
    if(g.state==="pre")h+='<div class="ns">'+g.time+'</div><div class="nd">'+g.day+'开打</div>';
    else h+='<div class="ns"><span class="'+(g.my>=g.op?"w":"")+'">'+g.my+'</span><em>:</em>'+g.op+'</div><div class="nd'+(g.state==="in"?" live":"")+'">'+(g.state==="in"?"● 直播中　":"")+esc(g.detail)+(g.state==="post"?"　"+res(g):"")+'</div>';
    h+='</div>'}
  else for(var i=0;i<G.length;i++){var q=G[i];h+='<div class="nr"><div class="nt">'+vs(q)+'</div><div class="sc">'+(q.state==="pre"?q.time:(q.my+" : "+q.op))+'</div></div><div class="nd'+(q.state==="in"?" live":"")+'">'+(q.state==="pre"?q.day+"开打":esc(q.detail)+(q.state==="post"?"　"+res(q):""))+'</div>'}
  if(!G.length)h+='<div class="nn">'+(N.loading?"正在获取比赛…":N.error&&!X.length?"比分暂时获取不到":"今天没有比赛")+'</div>';
  if(X.length){h+='<div class="nx">';for(var j=0;j<X.length&&j<(G.length?1:2);j++){var n=X[j];h+='<div><b>下一场</b>'+n.day+' '+n.week+' '+n.time+'　'+esc(n.team)+" VS "+esc(n.opp)+'</div>'}h+='</div>'}
  $("nba").innerHTML=h;
}
var actsKey="";
function fmtT(ts){var d=new Date(ts*1000);return pad(d.getHours())+":"+pad(d.getMinutes())}
function durCn(m){m=+m;if(m<60)return m+" 分钟";return Math.floor(m/60)+" 小时"+(m%60?" "+(m%60)+" 分钟":"")}
function ago(t){var a=Math.max(0,Math.round((now()/1000-t)/60));return a<1?"刚刚":(a<60?a+" 分钟前":(a<1440?Math.floor(a/60)+" 小时前":Math.floor(a/1440)+" 天前"))}
function renderActs(){
  var T=D.timer&&now()<D.timer.end*1000?D.timer:null;
  var key=JSON.stringify([D.timers,D.switches,T,D.timer,acked,D.said,D.ipad_show,D.ipad_tts,Math.floor(Date.now()/60000)]);if(key===actsKey)return;actsKey=key;
  if(!$("sv"))$("push").innerHTML='<div class="th"><span>最近推送</span><span id="sn"></span></div><div id="tmu"></div><div class="sv" id="sv"><div id="sx"></div></div><div id="swb"></div>';  var h="";
  if(D.switches&&D.switches.length){h+='<div class="sw" style="margin-top:8px">';for(var i=0;i<D.switches.length;i++){var s=D.switches[i];h+='<div class="btn'+(s.on?" on":"")+'" data-sw="'+s.id+'">'+icon("power")+esc(s.name)+'</div>'}h+='</div>'}
  var swk=h!==swKey;if(swk){swKey=h;$("swb").innerHTML=h}
  var sk=JSON.stringify([D.said||[],D.ipad_show]);if(sk!==sayKey){sayKey=sk;sayI=0;sayShow();ttsCheck()}else if(swk)sayShow()
  ttsMute()

  var t=$("tmr");
  var TD=D.timer&&acked!==D.timer.end&&now()>=D.timer.end*1000?D.timer:null;
  if(T){t.className="tile run";t.innerHTML='<div class="th"><span>倒计时</span><span></span></div><div class="tmC"><div class="tmN">'+(T.name?'<b>'+esc(T.name)+'</b>'+esc(T.label):esc(T.label))+'</div><div class="tmL" id="tmrLeft"></div><div class="tmS">开始于 '+fmtT(T.start)+'　·　'+fmtT(T.end)+' 到</div></div><div class="btn stop" data-stop="1">取消</div>'}
  else if(TD){t.className="tile done";t.innerHTML='<div class="th"><span>倒计时</span><span class="unack">未确认</span></div><div class="tmC"><div class="tmD">'+esc(TD.name?TD.name+"时间到了":TD.label.replace(/ /g,"")+"到了")+'</div><div class="tmS">开始 '+fmtT(TD.start)+'　·　到点 '+fmtT(TD.end)+'</div></div><div class="btn stop" data-ack="1">知道了</div>'}
  else{t.className="tile";var g='<div class="th"><span>倒计时</span><span class="lk" data-custom="1">其它时间…</span></div>';var ts=D.timers||[];var tn=D.timer_names||[];for(var k=0;k<ts.length&&k<3;k++){g+='<div class="btn tb" data-tm="'+ts[k]+'" data-nm="'+esc(tn[k]||"")+'">'+icon("timer")+durCn(ts[k])+'</div>'}if(!ts.length)g+='<div class="btn tb" data-custom="1">设置时间…</div>';t.innerHTML=g}
  tmrTick();
}
function tmrTick(){
  var T=D&&D.timer;if(!T)return;var left=Math.round((T.end*1000-now())/1000);
  if(left>0){var el=$("tmrLeft");if(el){var hh=Math.floor(left/3600),mm=Math.floor(left%3600/60),ss=left%60;el.textContent=(hh?hh+":"+pad(mm):mm)+":"+pad(ss)}return}
  if($("tmrLeft")){actsKey="";renderActs();return}
  var A=$("alarm");
  if(acked===T.end){if(A.className==="show")A.className="";return}
  var flash=-left<(D.alarm_min||10)*60;          // 闪够设定的分钟数就回到正常页面,卡片上留「未确认」
  if(flash&&A.className!=="show"){$("alarmT").textContent=T.name?T.name+"时间到了":T.label.replace(/ /g,"")+"到了";$("alarmS").textContent="开始 "+fmtT(T.start)+"　·　到点 "+fmtT(T.end);A.className="show";wakeUntil=Date.now()+(D.alarm_min||10)*60000;night(new Date())}
  else if(!flash&&A.className==="show"){A.className="";actsKey="";renderActs()}
}
function adj(v0){var n=parseInt(v0.substr(1),10);
  if(v0[0]==="h")cH=Math.max(0,Math.min(23,cH+n));
  else{cM+=n;while(cM>=60){cM-=60;cH++}while(cM<0){if(cH>0){cM+=60;cH--}else cM=0}if(cH>23){cH=23;cM=59}}
  $("cH").textContent=cH;$("cM").textContent=pad(cM)}
var holdT=null,holdI=null,holdEnd=0,holdRan=false;
function holdStop(){if(holdT){clearTimeout(holdT);holdT=null}if(holdI){clearInterval(holdI);holdI=null;holdEnd=Date.now()}}
document.addEventListener("touchstart",function(e){var t=e.target;while(t&&t.getAttribute&&!t.getAttribute("data-adj"))t=t.parentNode;
  if(!t||!t.getAttribute)return;var v=t.getAttribute("data-adj");holdStop();
  holdT=setTimeout(function(){holdT=null;adj(v);holdI=setInterval(function(){adj(v)},110)},450)},false);
document.addEventListener("touchend",holdStop,false);document.addEventListener("touchcancel",holdStop,false);
function showCustom(){$("cH").textContent=cH;$("cM").textContent=pad(cM);$("ov2").style.display="-webkit-flex";$("ov2").style.display="flex"}
function buildTicker(){
  var it=[];
  if(D.message){it.push('<span class="t">留言</span><b>'+esc(D.message)+'</b>')}
  var cd=D.countdowns||[];if(cd.length){it.push('<span class="t">倒数</span>'+(cd[0].days===0?'<b>今天是'+esc(cd[0].name)+'</b>':esc(cd[0].name)+'还有 <b>'+cd[0].days+'</b> 天'))}
  if(D.lunar&&D.lunar.tomorrow)it.push('<span class="t">提醒</span><b>'+esc(D.lunar.tomorrow)+'</b>');
  $("note").innerHTML=it.join('<span style="display:inline-block;width:28px"></span>');
}
var clockFitted=false;
function fitClock(){
  var box=$("clockBox"),hm=$("hm"),sec=$("sec");if(!box||!hm)return;
  var avail=box.clientWidth-(sec.textContent?80:0),hAvail=box.clientHeight;if(avail<100)return;
  hm.style.fontSize="200px";var w=hm.scrollWidth||hm.offsetWidth;if(!w)return;
  var fs=Math.floor(200*avail/w);fs=Math.min(fs,Math.floor(hAvail*0.98),330);hm.style.fontSize=fs+"px";
  sec.style.fontSize=Math.round(fs*0.15)+"px";sec.style.marginTop=Math.round(fs*0.13)+"px";clockFitted=true;
}
function req(m,u,b,cb){var x=new XMLHttpRequest();x.open(m,u+(u.indexOf("?")<0?"?":"&")+"k="+encodeURIComponent(K),true);x.timeout=15000;
  x.onload=function(){var j=null;try{j=JSON.parse(x.responseText)}catch(e){}cb(x.status===200?j:null,j)};x.onerror=x.ontimeout=function(){cb(null)};
  if(b){x.setRequestHeader("Content-Type","application/json");x.send(JSON.stringify(b))}else x.send()}
var busyL=0,busyP=0;
function load(){if(busyL&&Date.now()-busyL<20000)return;busyL=Date.now();req("GET","board/data",null,function(j){busyL=0;if(j&&j.ok){if(ver&&j.version!==ver){location.reload();return}ver=j.version;D=j;off=j.ts*1000-Date.now();rev=j.rev;lastOk=Date.now();render();clock()}conn()})}
function poll(){if(busyP&&Date.now()-busyP<20000)return;busyP=Date.now();req("GET","board/rev",null,function(j){busyP=0;if(j&&j.ok&&j.rev!==rev)load()})}
function now(){return Date.now()+off}
function conn(){var a=(Date.now()-lastOk)/1000,c=$("conn");if(!lastOk)c.textContent="连接中…";else if(a<20){var n=new Date(lastOk);c.textContent="已同步 "+pad(n.getHours())+":"+pad(n.getMinutes())+" · v"+ver}else c.textContent="连不上路由器，重试中…"}
function toast(t){var e=$("toast");e.textContent=t;e.style.opacity=1;clearTimeout(e._t);e._t=setTimeout(function(){e.style.opacity=0},2200)}
function act(b,ok){req("POST","board/act",b,function(j,raw){var r=j||raw;if(r&&r.ok){if(ok)toast(ok);setTimeout(load,600)}else toast((r&&r.msg)||"没连上路由器")})}
// iOS 12 上点击事件不可靠:直接认手指抬起(没滑动就算点了),同时兼容鼠标点击
var tS=null,lastTouch=0;
document.addEventListener("touchstart",function(e){var p=e.touches[0];tS={x:p.clientX,y:p.clientY}},false);
document.addEventListener("touchend",function(e){if(!tS)return;var p=e.changedTouches[0],ok=Math.abs(p.clientX-tS.x)<14&&Math.abs(p.clientY-tS.y)<14;tS=null;if(!ok)return;lastTouch=Date.now();if(tap(e.target))e.preventDefault()},false);
document.addEventListener("click",function(e){if(Date.now()-lastTouch<800)return;tap(e.target)},false);
function tap(t0){
  ttsUnlock(t0&&t0.closest?t0.closest("[data-sp]"):t0);
  wakeUntil=Date.now()+30000;night(new Date());
  if(bigMode&&bigMode!=="full"&&$("alarm").className!=="show"){bigUntil=Date.now()+60000;bigTick(new Date());return true}   // 大时钟上点一下:临时看 1 分钟完整看板
  if(bigUntil&&Date.now()<bigUntil)bigUntil=Date.now()+60000;
  var t=t0;while(t&&t!==document.body&&!(t.getAttribute&&(t.getAttribute("data-say")||t.getAttribute("data-sp")||t.getAttribute("data-sw")||t.getAttribute("data-tm")||t.getAttribute("data-stop")||t.getAttribute("data-ack")||t.getAttribute("data-th")||t.getAttribute("data-custom")||t.getAttribute("data-adj")||t.getAttribute("data-go")||t.getAttribute("data-keep")||t.id==="gear"||t.id==="ov"||t.id==="ov2"||t.id==="alarm")))t=t.parentNode;
  if(t&&t.getAttribute&&t.getAttribute("data-keep"))return false;
  if(!t||t===document.body)return false;
  handle(t);return true;
}
function handle(t){
  if(t.getAttribute("data-sp")){sayGo(t.getAttribute("data-sp"));return}
  if(t.id==="alarm"||t.getAttribute("data-ack")){$("alarm").className="";if(D&&D.timer){acked=D.timer.end;act({act:"timer_ack"})}actsKey="";renderActs();return}
  if(t.id==="ov2"){t.style.display="none";return}
  if(t.getAttribute("data-custom")){showCustom();return}
  if((v0=t.getAttribute("data-adj"))){if(holdI||Date.now()-holdEnd<400)return;adj(v0);return}
  if(t.getAttribute("data-go")){var mins=cH*60+cM;if(mins<1){toast("至少 1 分钟");return}$("ov2").style.display="none";act({act:"timer_start",min:mins},"开始倒计时 "+durCn(mins));return}
  if(t.id==="gear"){showThemes();return}
  if(t.id==="ov"){t.className="";return}
  var v,v0;
  if((v=t.getAttribute("data-say"))){act({act:"say",text:v},"小爱：「"+v+"」");return}
  if((v=t.getAttribute("data-sw"))){t.className=t.className.indexOf(" on")>=0?"btn":"btn on";act({act:"switch",id:+v});return}
  if((v=t.getAttribute("data-tm"))){var nm=t.getAttribute("data-nm")||"";act({act:"timer_start",min:+v,name:nm},"开始倒计时 "+(nm?nm+" ":"")+durCn(+v));return}
  if(t.getAttribute("data-stop")){act({act:"timer_stop"},"倒计时取消了");return}
  if((v=t.getAttribute("data-th"))){act({act:"theme",theme:v},"已换成「"+THEMES[v][0]+"」");$("ov").className=""}
}
function showThemes(){var h="",cur=D&&D.theme?D.theme.bg1+D.theme.bg2:"";for(var k in THEMES){var t=THEMES[k];h+='<div class="swc'+(cur===t[1]+t[2]?" cur":"")+'" data-th="'+k+'"><i style="background:linear-gradient(135deg,'+t[1]+','+t[2]+');position:relative"><b style="position:absolute;right:12px;bottom:12px;width:18px;height:18px;border-radius:50%;background:'+t[3]+'"></b></i><span>'+t[0]+'</span></div>'}$("swatches").innerHTML=h;$("ov").className="show"}
function fit(){var h=window.innerHeight,w=window.innerWidth,d=document.documentElement.style;
  if(window.navigator.standalone&&window.screen){var A=Math.max(screen.width,screen.height),B=Math.min(screen.width,screen.height);if(w>h){w=A;h=B}else{w=B;h=A}}
  d.height=h+"px";document.body.style.height=h+"px";$("app").style.height=h+"px";$("app").style.width=w+"px";clockFitted=false;fitClock()}
window.addEventListener("resize",fit);window.addEventListener("orientationchange",function(){setTimeout(fit,300)});fit();setTimeout(fit,500);
setInterval(function(){clock();tmrTick()},1000);
setInterval(load,10000);var pollN=0;setInterval(function(){pollN++;if(pollN%3===0)poll()},500);setInterval(conn,2000);
clock();load();
})();
</script>
</body>
</html>
'''


BOARD_PHONE_HTML = r'''<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no,viewport-fit=cover">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="__BAR__">
<meta name="apple-mobile-web-app-title" content="家庭看板">
<meta name="theme-color" content="__BG1__">
<title>家庭看板</title>
<link rel="apple-touch-icon" href="/board/icon.png">
<link rel="icon" href="/board/icon.png">
<style>
/* 手机版:只有天气、空气、NBA,一屏放完。尺寸全用 rem,脚本按屏幕大小算 1rem 是多少(设计稿 420x912 时 1rem=10px) */
:root{--bg1:__BG1__;--bg2:__BG2__;--acc:#8fb4ff;--fg:#f3f5fa;--fg2:rgba(243,245,250,.74);--fg3:rgba(243,245,250,.6);--card:rgba(255,255,255,.06);--line:rgba(255,255,255,.12);--acc22:rgba(143,180,255,.2);--ok:#7be0a6;--mid:#f2d16b;--cold:#94c4ff;--warn:#ffb45e;--bad:#ff8a7a}
*{box-sizing:border-box;margin:0;padding:0;-webkit-tap-highlight-color:transparent;-webkit-user-select:none;user-select:none}
html{font-size:10px;height:100%;background:var(--bg2);-webkit-text-size-adjust:100%}
body{height:100%;overflow:hidden;font-family:-apple-system,"SF Pro Display","PingFang SC","Noto Sans CJK SC",sans-serif;color:var(--fg);-webkit-font-smoothing:antialiased;font-variant-numeric:tabular-nums}
#bg{position:fixed;left:0;top:0;right:0;bottom:0;background:linear-gradient(155deg,var(--bg1) 0%,var(--bg2) 100%)}
#bg.glow:before{content:"";position:absolute;left:-10%;top:-4%;width:120%;height:60%;background:radial-gradient(closest-side,var(--acc22),rgba(0,0,0,0))}
#app{position:fixed;left:0;top:0;right:0;bottom:0;padding:calc(env(safe-area-inset-top) + 1rem) calc(env(safe-area-inset-right) + 2.2rem) calc(env(safe-area-inset-bottom) + 1rem) calc(env(safe-area-inset-left) + 2.2rem);display:flex;flex-direction:column;justify-content:space-evenly}
#rest{display:contents}
.hero{display:flex;flex-direction:column;align-items:center;text-align:center}
.date{font-size:1.6rem;line-height:2.2rem;color:var(--fg2);white-space:nowrap}
.date span{margin-left:1em}
.off{font-size:1.4rem;line-height:2rem;color:var(--warn);margin-top:.4rem}
.wi{margin-top:1.6rem;height:10.4rem}
.wi svg{width:10.4rem;height:10.4rem}
.wt{position:relative;font-size:13.2rem;font-weight:200;line-height:1;letter-spacing:-.04em;margin-left:-.16em;white-space:nowrap}
.wt i{position:absolute;left:100%;top:0;font-style:normal}
.wx{font-size:2.1rem;line-height:1.4;margin-top:.8rem}
.wx em{display:inline-block;font-style:normal;color:var(--fg2);margin:0 .5em}
.wx em.soon{color:var(--acc)}
.wait{font-size:1.8rem;color:var(--fg2);padding:6rem 0}
.rain{width:100%;margin-top:1.2rem}
.bar{display:flex;align-items:flex-end;height:2.6rem;border-bottom:1px solid var(--line)}
.bar b{flex:1;margin-right:2px;background:var(--acc);border-radius:2px 2px 0 0;min-height:1px}
.bar b.z{background:var(--line)}
.rl{display:flex;justify-content:space-between;font-size:1.2rem;line-height:1.8rem;color:var(--fg3)}
.days{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));grid-gap:1rem;gap:1rem}
.day{display:flex;flex-direction:column;align-items:center;padding:1.3rem .4rem;border-radius:2rem;background:var(--card);border:1px solid var(--line)}
.day u{text-decoration:none;font-size:1.4rem;line-height:2rem;color:var(--fg2)}
.day svg{width:3.2rem;height:3.2rem;margin:.6rem 0}
.day p{font-size:1.8rem;line-height:2.4rem;white-space:nowrap}
.day p s{text-decoration:none;color:var(--fg3)}
.day q{quotes:none;font-size:1.3rem;line-height:2rem;margin-top:.3rem;color:var(--fg2);white-space:nowrap;max-width:100%;overflow:hidden;text-overflow:ellipsis}
.day q.r{color:var(--acc)}
.air{display:flex;justify-content:space-between}
.aq{flex:none}
.aq u{display:block;text-decoration:none;font-size:1.3rem;line-height:2rem;color:var(--fg3)}
.aq p{font-size:2.6rem;font-weight:300;line-height:3.6rem;white-space:nowrap}
.aq p small{font-size:1.4rem;line-height:0;color:var(--fg2);margin-left:.1rem}
.aq q{display:block;quotes:none;font-size:1.3rem;line-height:2rem;color:var(--fg2);white-space:nowrap}
.aq.good q{color:var(--ok)}.aq.ok q{color:var(--mid)}.aq.cold q{color:var(--cold)}
.aq.warn p,.aq.warn q{color:var(--warn)}.aq.bad p,.aq.bad q{color:var(--bad)}
.msg{font-size:1.5rem;line-height:2.2rem;color:var(--fg2)}
.nba{border-top:1px solid var(--line);padding-top:1.6rem}
.nh{font-size:1.4rem;line-height:2rem;color:var(--fg3)}
.g{display:flex;justify-content:space-between;align-items:baseline;margin-top:1rem;line-height:2.8rem;white-space:nowrap}
.g .t{font-size:2rem;min-width:0;overflow:hidden;text-overflow:ellipsis}
.g .t b{font-weight:500;color:var(--acc)}
.g .t i{font-style:normal;font-size:1.4rem;color:var(--fg3);margin:0 .8rem}
.g .r{flex:none;font-size:1.5rem;color:var(--fg2);margin-left:1rem}
.g .r b{font-weight:400;font-size:2rem;color:var(--fg);margin-left:.8rem}
.g .r b em{font-style:normal;color:var(--acc)}
.g .live{color:var(--bad)}
/* 手机横着放:左边天气,右边其它 */
@media (orientation:landscape){
 #app{flex-direction:row;align-items:center;justify-content:space-between}
 .hero{width:38%}
 #rest{display:flex;flex-direction:column;width:57%;height:100%;justify-content:space-evenly}
 .date{font-size:1.4rem}.wi,.wi svg{height:7.6rem}.wi{margin-top:.6rem}.wt{font-size:10rem}.wx{font-size:1.8rem}.wx em{display:block;margin:0;font-size:1.5rem}
}
</style>
</head>
<body>
<div id="bg"></div>
<div id="app">
  <section class="hero" id="hero"></section>
  <div id="rest">
    <section class="days" id="days"></section>
    <section id="air"></section>
    <section class="nba" id="nba"></section>
  </div>
</div>
<script>
(function(){
var K=(location.search.match(/[?&]k=([^&]+)/)||[])[1]||"",D=null,ver="",lastOk=0,fails=0,busy=0,KEEP="rk_phone_board";
var WK=["星期日","星期一","星期二","星期三","星期四","星期五","星期六"];
function $(i){return document.getElementById(i)}
function pad(n){return(n<10?"0":"")+n}
function esc(s){return String(s==null?"":s).replace(/[&<>"]/g,function(c){return{"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]})}
function rgb(h){h=String(h).replace("#","");return[parseInt(h.substr(0,2),16),parseInt(h.substr(2,2),16),parseInt(h.substr(4,2),16)]}
function rgba(h,a){var c=rgb(h);return"rgba("+c[0]+","+c[1]+","+c[2]+","+a+")"}
function lum(h){var c=rgb(h);return(0.299*c[0]+0.587*c[1]+0.114*c[2])/255}
var C='<path d="M7 14.5h10.2a4.3 4.3 0 0 0 .5-8.6 6 6 0 0 0-11.6 1.6A3.6 3.6 0 0 0 7 14.5z"/>';
var I={
 sun:'<circle cx="12" cy="12" r="4.2"/><path d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5.3 5.3l1.6 1.6M17.1 17.1l1.6 1.6M5.3 18.7l1.6-1.6M17.1 6.9l1.6-1.6"/>',
 moon:'<path d="M19.5 14.6A8 8 0 0 1 9.4 4.5a8 8 0 1 0 10.1 10.1z"/>',
 cloud:'<path d="M7 18.5h10.2a4.3 4.3 0 0 0 .5-8.6 6 6 0 0 0-11.6 1.6A3.6 3.6 0 0 0 7 18.5z"/>',
 "sun-cloud":'<path d="M8.6 5.2V3.6M3.9 9.9H2.3M5.2 6.5 4.1 5.4M13 6.5l1.1-1.1"/><path d="M5.6 12.3a3.4 3.4 0 0 1 6.3-3.1"/><path d="M9 20h8.6a3.6 3.6 0 0 0 .4-7.2 5 5 0 0 0-9.7 1.3A3 3 0 0 0 9 20z"/>',
 fog:'<path d="M7 13.5h10.2a4.3 4.3 0 0 0 .5-8.6 6 6 0 0 0-11.6 1.6A3.6 3.6 0 0 0 7 13.5z"/><path d="M4 17h16M6 20.5h12"/>',
 drizzle:C+'<path d="M9 18v1.5M13 18v1.5M17 18v1.5"/>',
 rain:C+'<path d="M8.5 17.5 7.5 21M12.5 17.5l-1 3.5M16.5 17.5l-1 3.5"/>',
 snow:C+'<path d="M9 18.5h.01M12 20.5h.01M15 18.5h.01M10.5 22h.01M13.5 22h.01" stroke-width="2.4"/>',
 storm:C+'<path d="m12.5 15.5-2 3.5h3l-2 3.5"/>'
};
function icon(n){return'<svg viewBox="0 0 24 24" fill="none" stroke="var(--acc)" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+(I[n]||I.cloud)+'</svg>'}
var curTheme="";
function applyTheme(t){
  if(!t||!t.bg1)return;var key=t.bg1+t.bg2+t.accent+(t.glow===false?0:1);if(key===curTheme)return;curTheme=key;
  var light=(lum(t.bg1)+lum(t.bg2))/2>0.6,fg=light?"#141821":"#f3f5fa",r=document.documentElement.style;
  r.setProperty("--bg1",t.bg1);r.setProperty("--bg2",t.bg2);r.setProperty("--acc",t.accent);r.setProperty("--fg",fg);
  r.setProperty("--fg2",rgba(fg,light?.78:.74));r.setProperty("--fg3",rgba(fg,light?.66:.6));
  r.setProperty("--card",light?"rgba(255,255,255,.55)":"rgba(255,255,255,.06)");r.setProperty("--line",light?"rgba(20,24,33,.12)":"rgba(255,255,255,.12)");
  r.setProperty("--acc22",rgba(t.accent,light?.14:.2));
  r.setProperty("--ok",light?"#13733f":"#7be0a6");r.setProperty("--mid",light?"#7a5c00":"#f2d16b");r.setProperty("--cold",light?"#1f5fb0":"#94c4ff");r.setProperty("--warn",light?"#9c4f00":"#ffb45e");r.setProperty("--bad",light?"#b3261e":"#ff8a7a");
  $("bg").className=t.glow===false?"":"glow";
  document.querySelector("meta[name=theme-color]").setAttribute("content",t.bg1);
}
// 分级跟 iPad 看板一样,字短一点
function aqLv(k,v){
  if(v==null)return["",""];
  if(k==="co2")return v<=800?["good","清新"]:v<=1000?["ok","正常"]:v<=1500?["warn","该通风"]:["bad","快开窗"];
  if(k==="pm25")return v<=35?["good","优"]:v<=75?["ok","良"]:v<=115?["warn","轻度"]:["bad","污染"];
  if(k==="tvoc")return v<=300?["good","优"]:v<=600?["ok","良"]:v<=1000?["warn","偏高"]:["bad","超标"];
  if(k==="hum")return v<35?["warn","偏干"]:v<=70?["good","舒适"]:["warn","潮湿"];
  return v<16?["cold","偏冷"]:v<=28?["good","舒适"]:["warn","偏热"]}
function staleText(){
  if(!fails)return"";
  if(D&&D.at){var d=new Date(D.at*1000);return"连不上家里，这是 "+(Date.now()/1000-D.at>72000?(d.getMonth()+1)+"月"+d.getDate()+"日 ":"")+pad(d.getHours())+":"+pad(d.getMinutes())+" 的数据"}
  return"连不上家里，看看 Wi-Fi 或 Loon 有没有开"}
var last={};
function put(id,h){if(last[id]===h)return false;last[id]=h;$(id).innerHTML=h;return true}
function render(){
  var n=new Date(),ch=false,W=D&&D.weather,A=D&&D.air,N=D&&D.nba||{},L=D&&D.lunar,i,h;
  if(D)applyTheme(D.theme);
  h='<div class="date">'+(n.getMonth()+1)+"月"+n.getDate()+"日 "+WK[n.getDay()]+(L&&L.text?'<span>'+esc(L.festival||L.jieqi||L.text)+'</span>':'')+'</div>';
  var off=staleText();if(off)h+='<div class="off">'+off+'</div>';
  if(W){var ic=W.icon;if(!W.day&&(ic==="sun"||ic==="sun-cloud"))ic=ic==="sun"?"moon":"cloud";
    h+='<div class="wi">'+icon(ic)+'</div><div class="wt">'+esc(W.temp)+'<i>°</i></div><div class="wx">'+esc(W.text)+(W.rain_hint?'<em class="'+(W.rain_soon?'soon':'')+'">'+esc(W.rain_hint)+'</em>':'')+'</div>';
    var R=W.rain_bar||[];if(R.length){h+='<div class="rain"><div class="bar">';for(i=0;i<R.length;i++){var rv=+R[i]||0;h+='<b'+(rv>0?'':' class="z"')+' style="height:'+(rv>0?Math.max(12,Math.min(100,Math.round(Math.sqrt(rv/1.5)*100))):4)+'%"></b>'}h+='</div><div class="rl"><span>现在</span><span>1 小时</span><span>2 小时</span></div></div>'}
  }else h+='<div class="wait">'+(D?"天气获取中…":off?"":"正在连接家里…")+'</div>';
  ch=put("hero",h)||ch;
  h="";var Y=W&&W.days||[];
  for(i=0;i<Y.length&&i<3;i++){var d=Y[i];h+='<div class="day"><u>'+esc(d.name)+'</u>'+icon(d.icon)+'<p>'+esc(d.hi)+'°<s> / '+esc(d.lo)+'°</s></p><q'+(d.rain>=30?' class="r">降雨 '+esc(d.rain)+'%':'>'+esc(d.text))+'</q></div>'}
  ch=put("days",h)||ch;$("days").style.display=h?"":"none";
  h="";
  if(A&&A.loading)h='<div class="msg">空气数据获取中…</div>';
  else if(A&&A.online===false)h='<div class="msg">空气传感器连不上，看看大金有没有通电</div>';
  else if(A){var Q=[["co2","CO₂",""],["temp","室温","°"],["hum","湿度","%"],["pm25","PM2.5",""],["tvoc","TVOC",""]];h='<div class="air">';
    for(i=0;i<Q.length;i++){var k=Q[i][0],v=A[k],lv=aqLv(k,v);h+='<div class="aq '+lv[0]+'"><u>'+Q[i][1]+'</u><p>'+(v==null?"--":(k==="temp"?(Math.round(v*10)/10).toFixed(1):Math.round(v))+(Q[i][2]?'<small>'+Q[i][2]+'</small>':''))+'</p><q>'+(lv[1]||"&nbsp;")+'</q></div>'}
    h+='</div>'}
  ch=put("air",h)||ch;$("air").style.display=h?"":"none";
  var G=N.games||[],X=N.next||[],rows=[],live=0,title;
  for(i=0;i<G.length&&rows.length<2;i++){var g=G[i],nm='<span class="t"><b>'+esc(g.team)+'</b><i>VS</i>'+esc(g.opp)+'</span>';
    if(g.state==="pre")rows.push(nm+'<span class="r">今天<b>'+esc(g.time)+'</b></span>');
    else{var win=+g.my>+g.op;if(g.state==="in")live=1;
      rows.push(nm+'<span class="r"><span class="'+(g.state==="in"?"live":"")+'">'+(g.state==="in"?"● "+esc(g.detail||"进行中"):(win?"胜":"负"))+'</span><b>'+(win?'<em>'+esc(g.my)+'</em>':esc(g.my))+' : '+esc(g.op)+'</b></span>')}}
  for(i=0;i<X.length&&rows.length<2;i++)rows.push('<span class="t"><b>'+esc(X[i].team)+'</b><i>VS</i>'+esc(X[i].opp)+'</span><span class="r">'+esc(X[i].day)+(/^\d/.test(X[i].day)?" "+esc(X[i].week):"")+'<b>'+esc(X[i].time)+'</b></span>');
  title=live?'NBA 正在打':G.length?'NBA 今天':'NBA 下一场';
  h=rows.length?'<div class="nh">'+title+'</div>':'';
  for(i=0;i<rows.length;i++)h+='<div class="g">'+rows[i]+'</div>';
  if(D&&!rows.length)h='<div class="nh">NBA</div><div class="g"><span class="t">'+(N.loading?"正在获取比赛…":N.error?"比赛暂时获取不到":"最近一周没有比赛")+'</span></div>';
  ch=put("nba",h)||ch;$("nba").style.display=h?"":"none";
  if(ch)fit();
}
// 一屏放完:先按 1rem=10px 量出内容要多高,再按屏幕能用的高度缩放
function fit(){
  var R=document.documentElement,a=$("app"),w=window.innerWidth,land=w>window.innerHeight,cs,i,f,need,avail;
  R.style.fontSize="10px";cs=getComputedStyle(a);
  // 从主屏幕全屏打开时,iOS 给的网页高度会少一截状态栏,底下就露出黑边。内容伸到状态栏下面时(上边距>0)改用屏幕的真实高度
  var H=0;if(window.navigator.standalone&&window.screen&&!land&&parseFloat(cs.paddingTop)>15)H=Math.max(screen.width,screen.height);
  R.style.height=document.body.style.height=H?H+"px":"";
  a.style.bottom=$("bg").style.bottom=H?"auto":"";a.style.height=$("bg").style.height=H?H+"px":"";
  avail=a.clientHeight-(parseFloat(cs.paddingTop)-10)-(parseFloat(cs.paddingBottom)-10);
  function sum(list){var s=20,c=0;for(var j=0;j<list.length;j++){var e=$(list[j]);if(e.offsetHeight){s+=e.offsetHeight;c++}}return s+Math.max(0,c-1)*(land?12:20)}
  need=land?Math.max(sum(["hero"]),sum(["days","air","nba"])):sum(["hero","days","air","nba"]);
  f=Math.min(avail/need,land?w/860:w/420*1.02,1.25);f=Math.max(f,.5);
  R.style.fontSize=(10*f).toFixed(3)+"px";
  // 换算后字会重新折行,再核对一次,放不下就继续缩
  for(i=0;i<6;i++){var box=a.getBoundingClientRect(),pb=parseFloat(getComputedStyle(a).paddingBottom),low=0,right=0,E=["hero","days","air","nba"],q;
    for(q=0;q<E.length;q++){var b=$(E[q]).getBoundingClientRect();if(b.height){low=Math.max(low,b.bottom);right=Math.max(right,$(E[q]).scrollWidth-$(E[q]).clientWidth)}}
    if(low<=box.bottom-pb+1&&right<=1)break;f*=.96;R.style.fontSize=(10*f).toFixed(3)+"px"}
}
function keep(){try{localStorage.setItem(KEEP,JSON.stringify(D))}catch(e){}}
try{var s0=JSON.parse(localStorage.getItem(KEEP)||"null");if(s0&&s0.at&&Date.now()/1000-s0.at<86400*3)D=s0}catch(e){}
function load(){
  if(document.hidden)return;if(busy&&Date.now()-busy<20000)return;busy=Date.now();
  var x=new XMLHttpRequest();x.open("GET","board/lite?k="+encodeURIComponent(K),true);x.timeout=15000;
  x.onload=function(){busy=0;var j=null;try{j=JSON.parse(x.responseText)}catch(e){}
    if(x.status===200&&j&&j.ok){if(ver&&j.version!==ver){location.reload();return}ver=j.version;j.at=Math.round(Date.now()/1000);D=j;fails=0;lastOk=Date.now();keep();render()}
    else if(x.status!==503)bad()};
  x.onerror=x.ontimeout=function(){busy=0;bad()};x.send()}
// 连着两次取不到才提示,免得偶尔抖一下就变
function bad(){fails++;if(fails===1&&D&&lastOk){fails=0;lastOk=0;setTimeout(load,3000);return}render()}
window.addEventListener("resize",fit);window.addEventListener("orientationchange",function(){setTimeout(fit,300)});
document.addEventListener("visibilitychange",function(){if(!document.hidden){busy=0;render();load()}});
setInterval(load,30000);setInterval(render,20000);
render();fit();setTimeout(fit,400);setTimeout(fit,1500);load();
})();
</script>
</body>
</html>
'''
# <<< BOARD


# ============================================================
# 代理(路由器上已有的 mihomo:/usr/bin/mihomo -d /etc/mihomo)
# ============================================================

MIHOMO_DIR = "/etc/mihomo"
MIHOMO_CONF = os.path.join(MIHOMO_DIR, "config.yaml")
MIHOMO_INIT = "/etc/init.d/mihomo"


def _mihomo_text():
    return _read(MIHOMO_CONF)


def _mihomo_port(txt=None):
    m = re.search(r"^(?:mixed-port|port):\s*(\d+)", txt if txt is not None else _mihomo_text(), re.M)
    return int(m.group(1)) if m else 7890


def _mihomo_ctrl(txt):
    m = re.search(r"^external-controller:\s*['\"]?([^'\"\s#]+)", txt, re.M)
    if not m:
        return None, ""
    addr = m.group(1)
    if addr.startswith(":"):
        addr = "127.0.0.1" + addr
    addr = addr.replace("0.0.0.0", "127.0.0.1")
    sm = re.search(r"^secret:\s*['\"]?([^'\"\n#]*)", txt, re.M)
    return "http://" + addr, (sm.group(1).strip() if sm else "")


def _mihomo_pid():
    try:
        out = subprocess.run(["pidof", "mihomo"], capture_output=True, text=True, timeout=5).stdout.split()
        return int(out[0]) if out else None
    except Exception:
        return None


def _rss_mb(pid):
    for line in _read(f"/proc/{pid}/status").splitlines():
        if line.startswith("VmRSS:"):
            return round(int(line.split()[1]) / 1024, 1)
    return None


def _port_open(port):
    import socket
    s = socket.socket()
    s.settimeout(1.5)
    try:
        s.connect(("127.0.0.1", port))
        return True
    except Exception:
        return False
    finally:
        s.close()


def _providers(txt):
    """解析 proxy-providers:[{name, url, path, line(url 所在行号)}]。不依赖 PyYAML。"""
    lines = txt.splitlines()
    out, inblock, base, cur = [], False, None, None
    for i, ln in enumerate(lines):
        if re.match(r"^proxy-providers:\s*(#.*)?$", ln):
            inblock = True
            continue
        if not inblock:
            continue
        if ln.strip() == "" or ln.lstrip().startswith("#"):
            continue
        if not ln[0].isspace():
            break
        indent = len(ln) - len(ln.lstrip())
        if base is None:
            base = indent
        if indent == base:
            m = re.match(r"^\s*['\"]?([^:'\"]+)['\"]?:\s*(\{.*\})?\s*$", ln)
            if not m:
                continue
            cur = {"name": m.group(1).strip(), "url": "", "path": "", "line": None}
            out.append(cur)
            if m.group(2):
                um = re.search(r"url:\s*['\"]?([^'\",}\s]+)", m.group(2))
                pm = re.search(r"path:\s*['\"]?([^'\",}\s]+)", m.group(2))
                if um:
                    cur["url"], cur["line"] = um.group(1), i
                if pm:
                    cur["path"] = pm.group(1)
        elif cur is not None:
            um = re.match(r"^\s*url:\s*['\"]?([^'\"\s#]+)", ln)
            pm = re.match(r"^\s*path:\s*['\"]?([^'\"\s#]+)", ln)
            if um and not cur["url"]:
                cur["url"], cur["line"] = um.group(1), i
            if pm and not cur["path"]:
                cur["path"] = pm.group(1)
    return out


def _mask_url(u):
    m = re.match(r"^(https?://[^/]+)(.*)$", u)
    if not m:
        return u[:12] + "…"
    tail = m.group(2)
    return m.group(1) + ("/…" + tail[-4:] if len(tail) > 10 else ("/…" if len(tail) > 1 else ""))


def _provider_file(p):
    path = p.get("path") or f"./proxies/{p['name']}.yaml"
    return os.path.normpath(os.path.join(MIHOMO_DIR, path))


def _count_nodes(path):
    txt = _read(path)
    if not txt:
        return None
    # 只数 proxies: 下面的节点;proxy-groups 里的策略组也是「- name:」开头,不能算进来
    sec = re.search(r"^proxies:[^\n]*\n(.*?)(?=^[^\s#-]|\Z)", txt, re.M | re.S)
    body = sec.group(1) if sec else txt
    n = len(re.findall(r"^\s*-\s*\{?\s*['\"]?name['\"]?\s*:", body, re.M))
    return n or None


def _ctrl_get(ctrl, secret, path, method="GET"):
    req = urllib.request.Request(ctrl + path, method=method)
    if secret:
        req.add_header("Authorization", f"Bearer {secret}")
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    with opener.open(req, timeout=8) as r:
        body = r.read()
        return json.loads(body) if body else {}


def proxy_status(data):
    installed = os.path.exists("/usr/bin/mihomo") or os.path.exists(MIHOMO_CONF)
    txt = _mihomo_text()
    pid = _mihomo_pid()
    port = _mihomo_port(txt)
    provs = []
    for p in _providers(txt):
        f = _provider_file(p)
        mtime = os.path.getmtime(f) if os.path.exists(f) else None
        provs.append({"name": p["name"], "url": _mask_url(p["url"]) if p["url"] else "",
                      "updated": datetime.fromtimestamp(mtime).strftime("%Y-%m-%d %H:%M:%S") if mtime else None,
                      "nodes": _count_nodes(f)})
    now_node, group = None, None
    ctrl, secret = _mihomo_ctrl(txt)
    if ctrl and pid:
        try:
            px = _ctrl_get(ctrl, secret, "/proxies").get("proxies", {})
            for name, v in px.items():
                if name != "GLOBAL" and v.get("type") in ("Selector", "URLTest", "Fallback", "LoadBalance") and v.get("now"):
                    group, now_node = name, v["now"]
                    break
        except Exception:
            pass
    return {
        "installed": installed,
        "running": bool(pid),
        "rss_mb": _rss_mb(pid) if pid else None,
        "port": port,
        "listening": _port_open(port),
        "autostart": any("mihomo" in f for f in (os.listdir("/etc/rc.d") if os.path.isdir("/etc/rc.d") else [])),
        "providers": provs,
        "controller": bool(ctrl),
        "group": group,
        "node": now_node,
    }


def _timed_get(url, proxy):
    handler = urllib.request.ProxyHandler({"http": proxy, "https": proxy} if proxy else {})
    opener = urllib.request.build_opener(handler)
    t = time.time()
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
        with opener.open(req, timeout=8) as r:
            r.read(2048)
        return int((time.time() - t) * 1000)
    except Exception:
        return None


def proxy_test(data):
    port = _mihomo_port()
    purl = f"http://127.0.0.1:{port}"
    targets = [("Google", "https://www.gstatic.com/generate_204"),
               ("YouTube", "https://www.youtube.com/generate_204"),
               ("GitHub", "https://github.com/"),
               ("百度", "https://www.baidu.com/")]
    up = _port_open(port)
    res = [{"name": n, "direct_ms": None, "proxy_ms": None} for n, _ in targets]

    def one(i, url, key, proxy):
        res[i][key] = _timed_get(url, proxy)

    ths = []
    for i, (_, url) in enumerate(targets):
        ths.append(threading.Thread(target=one, args=(i, url, "direct_ms", None), daemon=True))
        if up:
            ths.append(threading.Thread(target=one, args=(i, url, "proxy_ms", purl), daemon=True))
    for t in ths:
        t.start()
    for t in ths:
        t.join(12)
    return {"results": res, "proxy_up": up}


def _mihomo_restart(wait=20):
    try:
        subprocess.run([MIHOMO_INIT, "restart"], capture_output=True, timeout=40)
    except Exception as e:
        raise ApiError(f"重启 mihomo 失败: {e}")
    port = _mihomo_port()
    for _ in range(wait * 2):
        time.sleep(0.5)
        if _port_open(port):
            return True
    return False


def proxy_restart(data):
    if not os.path.exists(MIHOMO_INIT):
        raise ApiError("没找到 /etc/init.d/mihomo")
    ok = _mihomo_restart()
    log("重启 mihomo")
    if not ok:
        raise ApiError("mihomo 重启后 20 秒内没起来,检查配置")
    return {"msg": "已重启,代理正常"}


def proxy_update_sub(data):
    txt = _mihomo_text()
    provs = [p for p in _providers(txt) if p["url"].startswith("http")]
    if not provs:
        raise ApiError("配置里没有订阅(proxy-providers)")
    ctrl, secret = _mihomo_ctrl(txt)
    if ctrl and _mihomo_pid():
        done = []
        for p in provs:
            try:
                _ctrl_get(ctrl, secret, "/providers/proxies/" + quote(p["name"], safe=""), method="PUT")
                done.append(p["name"])
            except Exception as e:
                raise ApiError(f"更新「{p['name']}」失败: {e}")
        return {"msg": "已更新订阅:" + "、".join(done)}
    # 没开控制接口:把旧节点文件挪开再重启,让它重新下载;下载失败就还原
    moved = []
    for p in provs:
        f = _provider_file(p)
        if os.path.exists(f):
            os.replace(f, f + ".rkbak")
            moved.append(f)
    _mihomo_restart(wait=15)
    for _ in range(40):
        if all(os.path.exists(f) for f in moved):
            break
        time.sleep(0.5)
    failed = [f for f in moved if not os.path.exists(f)]
    for f in moved:
        if f in failed:
            os.replace(f + ".rkbak", f)
        else:
            try:
                os.remove(f + ".rkbak")
            except FileNotFoundError:
                pass
    if failed:
        _mihomo_restart(wait=15)
        raise ApiError("订阅下载失败,已恢复原来的节点")
    log("更新代理订阅")
    return {"msg": "订阅已更新"}


def proxy_set_sub(data):
    url = str(data.get("url") or "").strip()
    if not re.match(r"^https?://\S+$", url):
        raise ApiError("订阅链接要以 http:// 或 https:// 开头")
    txt = _mihomo_text()
    provs = [p for p in _providers(txt) if p["line"] is not None]
    if not provs:
        raise ApiError("配置里没有订阅(proxy-providers),没法自动替换")
    name = str(data.get("name") or provs[0]["name"])
    p = next((x for x in provs if x["name"] == name), None)
    if not p:
        raise ApiError(f"没有叫「{name}」的订阅")
    lines = txt.splitlines(True)
    lines[p["line"]] = lines[p["line"]].replace(p["url"], url.replace("\\", ""), 1)
    new = "".join(lines)
    os.makedirs(BACKUP_DIR, exist_ok=True)
    bak = os.path.join(BACKUP_DIR, f"mihomo-config.yaml.{datetime.now():%Y%m%d%H%M%S}")
    shutil.copy2(MIHOMO_CONF, bak)
    with open(MIHOMO_CONF + ".tmp", "w", encoding="utf-8") as f:
        f.write(new)
    os.replace(MIHOMO_CONF + ".tmp", MIHOMO_CONF)
    # 旧订阅的节点文件删掉,让 mihomo 按新链接下载
    f = _provider_file(p)
    if os.path.exists(f):
        os.replace(f, f + ".rkbak")
    up = _mihomo_restart(wait=25)
    for _ in range(40):
        if not up or os.path.exists(f):
            break
        time.sleep(0.5)
    if not up or not os.path.exists(f):
        shutil.copy2(bak, MIHOMO_CONF)
        if os.path.exists(f + ".rkbak"):
            os.replace(f + ".rkbak", f)
        _mihomo_restart(wait=15)
        raise ApiError("新订阅没拉下来节点,已恢复原来的配置")
    try:
        os.remove(f + ".rkbak")
    except FileNotFoundError:
        pass
    log(f"更换代理订阅「{name}」")
    return {"msg": f"订阅已更换,共 {_count_nodes(f) or '?'} 个节点"}


# ============================================================
# 电饭锅(task_trigger 加载的 /root/speaker/cooker.py,只读)
# ============================================================

def _cooker_mod():
    import sys
    m = _g.get("_cooker") or sys.modules.get("cooker")
    if not m or not hasattr(m, "command"):
        raise ApiError("电饭锅模块没加载(task_trigger 里没启动 cooker.py)")
    _cooker_patch(m)
    _cooker_ip_patch(m)
    return m


def _meal_window(ck, t1, t2, now=None):
    """一顿饭现在对应的时间窗 → (开始时间戳, 结束时间戳, stage)。
    支持跨零点的时段,比如早餐 20:00–09:00(晚上预约、第二天早上吃)。"""
    now = now or datetime.now()
    day0 = now.replace(hour=0, minute=0, second=0, microsecond=0).timestamp()
    a, b = ck._minutes(t1), ck._minutes(t2)
    m = now.hour * 60 + now.minute
    ts = now.timestamp()
    if a < b:
        wa, wb = day0 + a * 60, day0 + b * 60
    elif m >= a:                       # 今晚开始,到明天结束
        wa, wb = day0 + a * 60, day0 + 86400 + b * 60
    else:                              # 昨晚开始,到今天结束(过了结束时间就算已过)
        wa, wb = day0 - 86400 + a * 60, day0 + b * 60
    stage = "past" if ts >= wb else ("now" if ts >= wa else "later")
    return wa, wb, stage


def _cooker_patch(ck):
    """cooker.py 自带的 _period_of 不认跨零点的时段(早餐 20:00–09:00 永远匹配不上),
    这里换成认跨零点的版本。只改判断用的函数,不碰电饭锅本身。"""
    if getattr(ck, "_rk_wrap_patched", False) or not hasattr(ck, "_period_of"):
        return

    def _period_of(dt):
        mins = dt.hour * 60 + dt.minute
        day0 = dt.replace(hour=0, minute=0, second=0, microsecond=0).timestamp()
        for name, t1, t2 in getattr(ck, "PERIODS", []):
            a, b = ck._minutes(t1), ck._minutes(t2)
            if a < b:
                if a <= mins < b:
                    return name, day0 + a * 60, day0 + b * 60
            elif a > b:
                if mins >= a:
                    return name, day0 + a * 60, day0 + 86400 + b * 60
                if mins < b:
                    return name, day0 - 86400 + a * 60, day0 + b * 60
        return None, 0, 0

    try:
        ck._period_of = _period_of
        ck._rk_wrap_patched = True
    except Exception:
        pass


# 电饭锅的固定 IP(可不填):cooker.py 找电饭锅时先试这个地址,它不回应再照旧在家里网络里挨个找
COOKER_IP_FILE = os.path.join(BASE_DIR, "cooker_ip.json")


def _miio_hello_did(ip, timeout=1.5):
    """向一个地址打小米局域网招呼,返回它的设备 ID;不回应返回 None"""
    so = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    so.settimeout(timeout)
    try:
        so.sendto(bytes.fromhex("21310020" + "ff" * 28), (ip, 54321))
        d, _ = so.recvfrom(1024)
        return int.from_bytes(d[8:12], "big") if len(d) >= 16 else None
    except Exception:
        return None
    finally:
        so.close()


def _cooker_ip_patch(ck):
    if ck is None or getattr(ck, "_rk_ip_patched", False) or not callable(getattr(ck, "discover", None)):
        return
    orig = ck.discover

    def discover(did, *a, **kw):
        ip = str(_read_json(COOKER_IP_FILE, {}).get("ip") or "")
        if ip:
            try:
                if _miio_hello_did(ip) == int(did):
                    return ip
                log(f"[电饭锅] 固定地址 {ip} 没回应,改成在网络里找")
            except Exception:
                pass
        return orig(did, *a, **kw)

    discover._rk_orig = orig
    try:
        ck.discover = discover
        ck._rk_ip_patched = True
    except Exception:
        pass


def cooker_ip_save(data):
    ck, path = _cooker_file()
    _cooker_ip_patch(ck)
    ip = str(data.get("ip") or "").strip()
    if ip:
        if not re.fullmatch(r"\d{1,3}(\.\d{1,3}){3}", ip):
            raise ApiError("IP 格式不对，像 192.168.31.166 这样")
        did = getattr(ck, "COOKER_DID", None)
        got = _miio_hello_did(ip, 2)
        if got is None:
            raise ApiError(f"{ip} 没有回应：确认电饭锅插着电、IP 没填错")
        if did and str(got) != str(did):
            raise ApiError(f"{ip} 上是别的小米设备，不是电饭锅")
    _write_json(COOKER_IP_FILE, {"ip": ip})
    log(f"[电饭锅] 固定地址设为 {ip or '(不用,自动找)'}")
    out = _cooker_settings_out(ck, _read(path))
    out["msg"] = f"已保存：先连 {ip}，连不上再自动找" if ip else "已清空：每次自动在家里网络里找"
    return out


def _cooker_check(to=""):
    """这顿煮了没:没煮就由 cooker.py 自己推送提醒。"""
    r = _cooker_mod().command("check", "", to or "")
    return bool(r.get("ok")), str(r.get("msg", ""))[:300]


def cooker_status(data):
    """只读查状态,不推送。默认用后台监控缓存的状态;refresh=true 时现读一次。"""
    ck = _cooker_mod()
    c = ck._get()
    st = getattr(c, "state", None)
    online, err = True, ""
    if data.get("refresh") or st is None:
        try:
            st = c.read()
        except Exception as e:
            online, err = False, str(e)[:120]
            st = getattr(c, "state", None)
    names = getattr(ck, "STATE_CN", {})
    out = {
        "name": getattr(ck, "COOKER_NAME", "电饭锅"),
        "online": online,
        "error": err,
        "state": names.get(st, str(st)) if st is not None else "未知",
        "code": st if isinstance(st, int) else None,
        "since_sec": None,
        "precook": "",
    }
    running, warm, pre = getattr(ck, "RUNNING", 2), getattr(ck, "KEEP_WARM", 3), getattr(ck, "PRECOOK", 5)
    if st in (running, warm) and getattr(c, "state", None) == st and getattr(c, "since", None):
        out["since_sec"] = int(time.time() - c.since)
    if st == pre:
        try:
            out["precook"] = c.precook_info() or ""
        except Exception:
            pass
        try:
            v = c.precook_done()          # 预约煮好的时间:时间戳 / datetime / (时间戳, …)
            if isinstance(v, (list, tuple)) and v:
                v = v[0]
            if hasattr(v, "timestamp"):
                v = v.timestamp()
            if isinstance(v, (int, float)) and v > time.time() - 86400:
                out["done_at"] = int(v)
        except Exception:
            pass
    # 今天每一顿煮了没
    meals = []
    now = datetime.now()
    day0 = now.replace(hour=0, minute=0, second=0, microsecond=0).timestamp()
    done_at = out.get("done_at")
    for p in getattr(ck, "PERIODS", []):
        try:
            name, t1, t2 = p[0], p[1], p[2]
            a, b, stage = _meal_window(ck, t1, t2, now)
            cooked = bool(ck._cooked_between(a, b))
            if stage == "now" and st in (running, warm):
                cooked = True
            reserved = bool(st == pre and done_at and a <= done_at < b and not cooked)
            meals.append({"name": str(name), "from": str(t1), "to": str(t2), "cooked": cooked,
                          "stage": stage, "reserved": reserved})
        except Exception:
            continue
    out["meals"] = meals
    # 今天煮过的时间
    hist = _read_json(getattr(ck, "HISTORY_FILE", "/root/speaker/.cooker_history.json"), [])
    out["today"] = [datetime.fromtimestamp(t).strftime("%H:%M") for t in hist
                    if isinstance(t, (int, float)) and t >= day0][-10:]
    return out


# ============================================================
# 音箱(task_trigger 加载的 /root/speaker/speak.py,通过它自己的 handle_speak 入口)
# ============================================================

# ---------- 总开关:关了就什么都不念(短信、微信、自动化、电饭锅……),App 里自己打字 / 喊话的照念 ----------

SPEAKER_MASTER_FILE = os.path.join(BASE_DIR, "speaker_master.json")
_speak_local = threading.local()


def _master_on():
    return bool(_read_json(SPEAKER_MASTER_FILE, {"on": True}).get("on", True))


def _speak_patch(sp):
    """把 speak.py 的 enqueue / play_voice 包一层:总开关关着就直接丢掉。
    这样不管消息从哪来(MQTT、HTTP、电饭锅、自动化)都拦得住,不用改 speak.py。"""
    if sp is None or getattr(sp, "_rk_master_patched", False):
        return

    def wrap(fn, what):
        def inner(*a, **kw):
            if not _master_on() and not getattr(_speak_local, "bypass", False):
                log(f"[音箱] 总开关关着,{what}没念")
                try:   # 小爱不念,但看板 / iPad 照样要收到这条
                    if what == "这段喊话":
                        _said_record("（一段语音喊话）", "", False)
                    else:
                        _t, _f, _ap = _said_text(fn, a, kw)
                        _said_record(_t, _f, False, _ap)
                except Exception:
                    pass
                return {"ok": True, "muted": True, "msg": f"音箱总开关关着,{what}没念"}
            return fn(*a, **kw)
        inner._rk_orig = fn
        return inner

    try:
        if callable(getattr(sp, "enqueue", None)):
            sp.enqueue = wrap(sp.enqueue, "这条消息")
        if callable(getattr(sp, "play_voice", None)):
            sp.play_voice = wrap(sp.play_voice, "这段喊话")
        sp._rk_master_patched = True
    except Exception as e:
        log(f"音箱总开关挂不上: {e}")


def speaker_master(data):
    on = bool(data.get("on"))
    _write_json(SPEAKER_MASTER_FILE, {"on": on, "at": f"{datetime.now():%Y-%m-%d %H:%M:%S}"})
    _speak_patch(_g.get("_speak"))
    log(f"音箱总开关{'打开' if on else '关闭'}")
    out = speaker_status({})
    out["result"] = "总开关已打开" if on else "总开关已关闭,什么都不念了"
    return out


def _speak_call(data, source="路由管家", bypass=False):
    _speak_patch(_g.get("_speak"))
    _speak_local.bypass = bypass
    _speak_local.src = source
    try:
        return _speak_call_raw(data, source)
    finally:
        _speak_local.bypass = False
        _speak_local.src = ""


def _speak_call_raw(data, source="路由管家"):
    fn = _g.get("handle_speak")
    if not callable(fn):
        raise ApiError("task_trigger 里没有 handle_speak(播报功能没装)")
    if not _g.get("_speak"):
        raise ApiError("播报模块没加载(/root/speaker/speak.py)")
    r = fn(data, source=source)
    return r if isinstance(r, dict) else {"ok": bool(r), "msg": str(r)}


def _jsonable(v, depth=0):
    if isinstance(v, (str, int, float, bool)) or v is None:
        return v
    if depth > 3:
        return str(v)[:200]
    if isinstance(v, dict):
        return {str(k): _jsonable(x, depth + 1) for k, x in list(v.items())[:40]}
    if isinstance(v, (list, tuple, set)):
        return [_jsonable(x, depth + 1) for x in list(v)[:40]]
    if hasattr(v, "timestamp"):
        try:
            return datetime.fromtimestamp(v.timestamp()).strftime("%Y-%m-%d %H:%M:%S")
        except Exception:
            pass
    return str(v)[:200]


def _bool_of(v):
    if isinstance(v, bool):
        return v
    if isinstance(v, (int, float)) and v in (0, 1):
        return bool(v)
    if isinstance(v, str):
        t = v.strip().lower()
        if t in ("on", "true", "1", "开", "开着", "已开", "有人", "yes"):
            return True
        if t in ("off", "false", "0", "关", "关着", "已关", "没人", "无人", "no"):
            return False
    return None


def _pick(d, words, avoid=()):
    """在返回的字典里按关键字找一个开/关值(speak.py 的字段名不固定,尽量认)。"""
    for k, v in d.items():
        lk = str(k).lower()
        if any(w in lk for w in words) and not any(a in lk for a in avoid):
            b = _bool_of(v)
            if b is not None:
                return b
    return None


def speaker_status(data):
    sp = _g.get("_speak")
    out = {"loaded": bool(sp), "ok": False, "msg": "", "switch": None, "sensor": None, "presence": None, "raw": {},
           "master": _master_on()}
    if not sp:
        out["msg"] = "播报模块没加载"
        return out
    try:
        st = _speak_call({"cmd": "state"})
    except ApiError as e:
        out["msg"] = str(e)
        return out
    flat = dict(st)
    for k, v in st.items():                       # 嵌套一层的也看看
        if isinstance(v, dict):
            for k2, v2 in v.items():
                flat.setdefault(f"{k}.{k2}", v2)
    out["ok"] = bool(st.get("ok", True))
    out["msg"] = str(st.get("msg") or "")[:300]
    out["sensor"] = _pick(flat, ("sensor", "mode", "传感器"), avoid=("presence", "someone", "有人"))
    out["presence"] = _pick(flat, ("presence", "someone", "people", "occup", "有人", "在家"))
    out["switch"] = _pick(flat, ("switch", "enable", "speak_on", "is_on", "开关", "state", "on"),
                          avoid=("sensor", "mode", "presence", "someone", "msg", "ok"))
    m = out["msg"]
    if out["sensor"] is None and "传感器" in m:
        out["sensor"] = ("传感器模式开" in m or "传感器模式 on" in m.lower() or "有人才念" in m)
    if out["switch"] is None and m:
        if any(w in m for w in ("已关", "关闭", "关着", "不念")):
            out["switch"] = False
        elif any(w in m for w in ("已开", "开启", "开着", "会念")):
            out["switch"] = True
    out["raw"] = _jsonable(st)
    out["queue"] = _jsonable(getattr(sp, "queue_size", lambda: None)()) if callable(getattr(sp, "queue_size", None)) else None
    return out


def speaker_cmd(data):
    cmd = str(data.get("cmd") or "")
    if cmd not in ("on", "off", "sensor_on", "sensor_off", "sensor_toggle"):
        raise ApiError("不支持的指令")
    r = _speak_call({"cmd": cmd})
    if not r.get("ok", True):
        raise ApiError(str(r.get("msg") or "失败"))
    if cmd.startswith("sensor_"):        # 自己在 App 里选了模式,就不算「临时」的了
        with _mi_lock:
            c = _mi_cfg()
            if c.pop("auto_sensor_off", None):
                _write_json(MI_CFG_FILE, c)
    out = speaker_status({})
    out["result"] = str(r.get("msg") or "")
    return out


def speaker_say(data):
    text = str(data.get("text") or "").strip()[:500]
    if not text:
        raise ApiError("内容不能为空")
    sensor = str(data.get("sensor") or "")
    r = _speak_call({"from": str(data.get("from") or "")[:20], "text": text, "app": str(data.get("app") or "sms")[:10],
                     "lang": str(data.get("lang") or "")[:10], "sensor": sensor if sensor in ("on", "off") else ""},
                    bypass=True)
    if not r.get("ok", True):
        raise ApiError(str(r.get("msg") or "播报失败"))
    return {"msg": str(r.get("msg") or "已发给音箱")}


def speaker_voice_part(data):
    """App 录的喊话,一段一段发过来(单条 MQTT 消息有大小上限),收齐了 task_trigger 自己拼起来播。"""
    d = {"cmd": "voice_part", "id": str(data.get("id") or "")[:40], "seq": data.get("seq"),
         "total": data.get("total"), "data": str(data.get("data") or ""),
         "from": str(data.get("from") or "")[:20]}
    sensor = str(data.get("sensor") or "")
    if sensor in ("on", "off"):
        d["sensor"] = sensor
    r = _speak_call(d, bypass=True)
    if not r.get("ok", True):
        raise ApiError(str(r.get("msg") or "喊话失败"))
    return {"msg": str(r.get("msg") or "")}



def cooker_check(data):
    ok, msg = _cooker_check(str(data.get("to") or ""))
    if not ok:
        raise ApiError(msg)
    return {"msg": msg}


# ---------- 电饭锅设置:改 cooker.py 里的配置,同时让正在运行的模块立刻用上新值 ----------

COOKER_PARAMS = ["NOTIFY_START", "NOTIFY_PRECOOK", "KEEP_WARM_REMIND_H", "MIN_COOK_MIN", "SPEAK_TOO",
                 "OFFLINE_NOTIFY", "OFFLINE_AFTER_FAILS", "NOTIFY_TO", "REPLY_TO", "COOKER_NAME", "POLL_SEC"]


COOKER_LABELS = {"COOKER_NAME": "名字（推送里显示）", "POLL_SEC": "多少秒查一次状态",
                 "KEEP_WARM_REMIND_H": "保温超过几小时提醒一次", "NOTIFY_TO": "煮好等通知推给谁",
                 "REPLY_TO": "「这顿煮了没」提醒默认推给谁"}


def _cooker_file():
    ck = _cooker_mod()
    path = getattr(ck, "__file__", "") or "/root/speaker/cooker.py"
    if not os.path.exists(path):
        raise ApiError(f"找不到 {path}")
    return ck, path


def _cooker_periods_node(src):
    for n in ast.parse(src).body:
        if isinstance(n, ast.Assign) and len(n.targets) == 1 and getattr(n.targets[0], "id", "") == "PERIODS":
            return n
    raise ApiError("cooker.py 里没有 PERIODS")


def _cooker_settings_out(ck, src):
    names = ["全部"] + list(_wecom_apps().keys())
    params = []
    found = {p["var"]: p for p in _script_params(src, use_block=False)}
    for var in COOKER_PARAMS:
        p = found.get(var)
        if not p:
            continue
        if var in ("NOTIFY_TO", "REPLY_TO"):
            p = dict(p, options=names)
        if var in COOKER_LABELS:
            p = dict(p, label=COOKER_LABELS[var])
        params.append(_param_out(p))
    periods = []
    try:
        for x in ast.literal_eval(_cooker_periods_node(src).value):
            periods.append({"name": str(x[0]), "from": str(x[1]), "to": str(x[2])})
    except Exception:
        pass
    return {"params": params, "periods": periods, "ip": str(_read_json(COOKER_IP_FILE, {}).get("ip") or "")}


def cooker_settings(data):
    ck, path = _cooker_file()
    return _cooker_settings_out(ck, _read(path))


def cooker_param_save(data):
    var = str(data.get("var") or "")
    if var not in COOKER_PARAMS:
        raise ApiError("这个参数不能在 App 里改")
    ck, path = _cooker_file()
    with _file_lock:
        src = _read(path)
        p = next((x for x in _script_params(src, use_block=False) if x["var"] == var), None)
        if not p:
            raise ApiError(f"cooker.py 里找不到 {var}")
        literal, val = _param_literal(p["type"], data.get("value"))
        if ast.literal_eval(literal) != val:
            raise ApiError("这个值没法安全写入")
        new = _replace_value(src, p["node"].value, literal)
        _write_script(path, new)
    setattr(ck, var, val)                 # 正在运行的电饭锅监控马上用新值
    log(f"改电饭锅设置 {var}")
    return _cooker_settings_out(ck, new)


def cooker_periods_save(data):
    raw = data.get("periods") or []
    if not isinstance(raw, list) or not raw:
        raise ApiError("至少留一个饭点")
    items = []
    for x in raw[:6]:
        name = str((x or {}).get("name") or "").strip()[:8]
        a, b = str(x.get("from") or ""), str(x.get("to") or "")
        if not name:
            raise ApiError("饭点名字不能为空")
        for t in (a, b):
            if not re.match(r"^([01]\d|2[0-3]):[0-5]\d$", t):
                raise ApiError(f"「{name}」的时间格式不对")
        if a == b:
            raise ApiError(f"「{name}」开始和结束不能一样")
        items.append((name, a, b))
    # 允许跨零点(比如早餐 20:00–09:00);按分钟检查有没有重叠
    used = {}
    for name, a, b in items:
        ma, mb = int(a[:2]) * 60 + int(a[3:]), int(b[:2]) * 60 + int(b[3:])
        mins = range(ma, mb) if ma < mb else list(range(ma, 1440)) + list(range(0, mb))
        for x in mins:
            if x in used:
                raise ApiError(f"「{used[x]}」和「{name}」的时间重叠了")
            used[x] = name
    srt = items
    literal = "[\n" + "".join(f"    ({json.dumps(n, ensure_ascii=False)}, \"{a}\", \"{b}\"),\n" for n, a, b in srt) + "]"
    if ast.literal_eval(literal) != srt:
        raise ApiError("没法安全写入")
    ck, path = _cooker_file()
    with _file_lock:
        src = _read(path)
        new = _replace_value(src, _cooker_periods_node(src).value, literal)
        _write_script(path, new)
    ck.PERIODS = list(srt)
    log("改电饭锅饭点时段: " + "、".join(f"{n} {a}-{b}" for n, a, b in srt))
    return _cooker_settings_out(ck, new)


# ============================================================
# 全部备份 / 恢复:自动化规则、推送渠道、脚本(含代码)、云端兜底、脚本参数、电饭锅设置
# ============================================================

def backup_export(data):
    scripts = []
    for m in _scripts():
        code = _read(os.path.join(SCRIPTS_DIR, m["id"] + ".py"))
        scripts.append({"meta": m, "code": code})
    settings = {}
    for g in SCRIPT_SETTINGS:
        src = _read(g["file"]) if os.path.exists(g["file"]) else ""
        vals = {}
        for it in g["items"]:
            m = _assign_re(it["var"]).search(src)
            v = _parse_rhs(m.group(2))[0] if m else None
            if v is not None:
                vals[it["var"]] = v
        if vals:
            settings[g["file"]] = vals
    cooker = None
    try:
        ck, path = _cooker_file()
        src = _read(path)
        vals = {p["var"]: p["value"] for p in _script_params(src, use_block=False) if p["var"] in COOKER_PARAMS}
        cooker = {"params": vals, "periods": _cooker_settings_out(ck, src)["periods"]}
    except Exception:
        pass
    return {
        "kind": "routerkeeper-backup",
        "version": 1,
        "router_version": VERSION,
        "created": f"{datetime.now():%Y-%m-%d %H:%M:%S}",
        "rules": _read_json(RULES_FILE, {"rules": []}),
        "channels": _read_json(CHANNELS_FILE, {}),
        "cloud": _read_json(CLOUD_FILE, {}),
        "scripts": scripts,
        "script_settings": settings,
        "cooker": cooker,
        "presence": _presence_export(),
        "camhealth": _read_json(CAMH_FILE, {}),
    }


def _presence_export():
    """路由管家备份里带上在家检测:路由器这边的设置 + 最近一份 ESP32 配置(含 IRK)。"""
    out = {"config": _read_json(PRESENCE_FILE, {}), "esp": None}
    fs = _presence_backup_files()
    if fs:
        out["esp"] = _read_json(os.path.join(PRESENCE_BK_DIR, fs[0]), {})
    return out


def _presence_import(p):
    if not isinstance(p, dict):
        return ""
    if isinstance(p.get("config"), dict) and p["config"]:
        _write_json(PRESENCE_FILE, p["config"])
    e = p.get("esp")
    if isinstance(e, dict) and isinstance(e.get("data"), dict):
        os.makedirs(PRESENCE_BK_DIR, exist_ok=True)
        name = "esp-" + re.sub(r"[^0-9]", "", str(e.get("at") or ""))[:8] + "-" + re.sub(r"[^0-9]", "", str(e.get("at") or ""))[8:14] + ".json"
        if len(name) < 20:
            name = f"esp-{datetime.now():%Y%m%d-%H%M%S}.json"
        e = dict(e)
        e["reason"] = "从路由管家备份导入"
        _write_json(os.path.join(PRESENCE_BK_DIR, name), e)
        return "、在家检测配置(到「在家」页可以恢复到 ESP32)"
    return ""


def backup_import(data):
    b = data.get("backup") or {}
    if b.get("kind") != "routerkeeper-backup":
        raise ApiError("这不是路由管家的备份文件")
    rules = b.get("rules") or {"rules": []}
    channels = b.get("channels") or {}
    cloud = b.get("cloud") or {}
    if not isinstance(rules.get("rules", []), list) or not isinstance(channels, dict) or not isinstance(cloud, dict):
        raise ApiError("备份文件内容不对")
    scripts = []
    for x in b.get("scripts") or []:
        meta, code = dict(x.get("meta") or {}), str(x.get("code") or "")
        sid = str(meta.get("id") or "")
        if not re.match(r"^sc_[0-9a-f]{8}$", sid):
            raise ApiError(f"脚本编号不对:{sid[:20]}")
        try:
            _check_code(code)
        except ApiError as e:
            raise ApiError(f"脚本「{meta.get('name', sid)}」{e}")
        scripts.append((meta, code))

    # 先把现在的全部存一份,恢复错了还能找回来
    snap = os.path.join(BACKUP_DIR, f"before-restore-{datetime.now():%Y%m%d%H%M%S}")
    os.makedirs(snap, exist_ok=True)
    for f in (RULES_FILE, CHANNELS_FILE, CLOUD_FILE, SCRIPTS_FILE):
        if os.path.exists(f):
            shutil.copy2(f, snap)
    if os.path.isdir(SCRIPTS_DIR):
        for f in os.listdir(SCRIPTS_DIR):
            if f.startswith("sc_") and f.endswith(".py"):
                shutil.copy2(os.path.join(SCRIPTS_DIR, f), snap)

    with _file_lock:
        _write_json(RULES_FILE, rules)
        _write_json(CHANNELS_FILE, channels)
        _write_json(CLOUD_FILE, cloud)
        os.makedirs(SCRIPTS_DIR, exist_ok=True)
        keep = {m["id"] for m, _ in scripts}
        for f in os.listdir(SCRIPTS_DIR):
            if f.startswith("sc_") and f.endswith(".py") and f[:-3] not in keep:
                os.remove(os.path.join(SCRIPTS_DIR, f))          # 已经备份在 snap 里
        for meta, code in scripts:
            with open(os.path.join(SCRIPTS_DIR, meta["id"] + ".py"), "w", encoding="utf-8") as f:
                f.write(code)
        _write_json(SCRIPTS_FILE, {"scripts": [m for m, _ in scripts]})
    _ensure_script_files()
    _register_scripts()
    cloud_dirty()

    notes = []
    for path, vals in (b.get("script_settings") or {}).items():
        cur_src = _read(path) if os.path.exists(path) else ""
        for var, v in (vals or {}).items():
            m = _assign_re(var).search(cur_src)
            if m and _parse_rhs(m.group(2))[0] == v:
                continue                                  # 没变就不动文件
            try:
                settings_save({"file": path, "var": var, "value": v})
            except Exception as e:
                notes.append(f"{os.path.basename(path)} {var}: {e}")
    ck = b.get("cooker") or {}
    if ck:
        try:
            ck_mod, cpath = _cooker_file()
            if ck.get("periods") and ck["periods"] != _cooker_settings_out(ck_mod, _read(cpath))["periods"]:
                cooker_periods_save({"periods": ck["periods"]})
            _, cpath = _cooker_file()
            cur = {p["var"]: p["value"] for p in _script_params(_read(cpath), use_block=False)}
            for var, v in (ck.get("params") or {}).items():
                if cur.get(var) != v:
                    cooker_param_save({"var": var, "value": v})
        except Exception as e:
            notes.append(f"电饭锅设置: {e}")
    ch = b.get("camhealth")
    if isinstance(ch, dict) and ch:
        _write_json(CAMH_FILE, ch)
    try:
        pnote = _presence_import(b.get("presence"))
    except Exception as e:
        pnote = ""
        notes.append(f"在家检测: {e}")
    msg = f"已恢复 {len(rules.get('rules', []))} 条规则、{len(channels.get('webhooks', []))} 个 Webhook、{len(scripts)} 个脚本{pnote}"
    if notes:
        msg += "。部分没恢复:" + ";".join(notes)[:300]
    log(f"从备份恢复({b.get('created', '?')}),恢复前的文件在 {snap}")
    return {"msg": msg}



# ============================================================
# 整机备份(换路由器用):把路由器上自己装的东西打成一个包,手机下载后加密保存
# ============================================================
#
# 扫描:/root 下每一项、自己加的开机服务、定时任务、/etc/config、改过的系统配置、
#       不属于任何软件包的程序和 /etc 目录、自己装的软件包和 pip 库、开机自启的服务。
# 导出:按选中的项目打成 /tmp/rkmig/backup.tar.gz,里面带 manifest.json(还原时照着装);
#       手机分段下载(migrate.chunk),校验 sha256,加密在手机上做,路由器不保存密码。
# 只能在家里内网用(包里有令牌、密码、IRK)。

MIG_DIR = "/tmp/rkmig"
MIG_TAR = os.path.join(MIG_DIR, "backup.tar.gz")
MIG_MAX_FILE = 60 * 1024 * 1024        # 单个文件超过这个就跳过(录像之类)
MIG_MAX_TOTAL = 300 * 1024 * 1024      # 打包前总大小上限
MIG_SKIP_EXT = (".mp4", ".mkv", ".ts", ".flv", ".h264", ".h265", ".avi", ".mov", ".m4v", ".pyc",
                ".log", ".tmp", ".part", ".swp")
MIG_SKIP_DIRS = ("__pycache__", ".cache", "node_modules", ".git")
_mig_lock = threading.Lock()
_mig_state = {"at": 0}


def _mig_skip_name(name):
    n = name.lower()
    return n.endswith(MIG_SKIP_EXT) or re.search(r"\.log\.\d+$", n) is not None


def _mig_walk_size(path):
    """总大小(会被打包的部分)和跳过的大文件数。"""
    total, skipped, files = 0, 0, 0
    if os.path.islink(path) or os.path.isfile(path):
        try:
            sz = os.lstat(path).st_size
        except Exception:
            return 0, 0, 0
        if not os.path.islink(path) and (sz > MIG_MAX_FILE or _mig_skip_name(os.path.basename(path))):
            return 0, 1, 0
        return sz, 0, 1
    for root, dirs, fs in os.walk(path):
        dirs[:] = [d for d in dirs if d not in MIG_SKIP_DIRS and not os.path.islink(os.path.join(root, d))]
        for f in fs:
            fp = os.path.join(root, f)
            try:
                st = os.lstat(fp)
            except Exception:
                continue
            if _mig_skip_name(f) or st.st_size > MIG_MAX_FILE:
                skipped += 1
                continue
            total += st.st_size
            files += 1
    return total, skipped, files


def _mig_biggest(path, n=3):
    """目录里最大的几个文件(会被打包的),帮用户判断要不要带。"""
    if not os.path.isdir(path):
        return []
    big = []
    for root, dirs, fs in os.walk(path):
        dirs[:] = [d for d in dirs if d not in MIG_SKIP_DIRS and not os.path.islink(os.path.join(root, d))]
        for f in fs:
            fp = os.path.join(root, f)
            try:
                sz = os.lstat(fp).st_size
            except Exception:
                continue
            if _mig_skip_name(f) or sz > MIG_MAX_FILE:
                continue
            big.append((sz, os.path.relpath(fp, path)))
    big.sort(reverse=True)
    return [{"name": nm, "size": sz} for sz, nm in big[:n] if sz >= 512 * 1024]


def _is_elf(path):
    try:
        with open(path, "rb") as f:
            return f.read(4) == b"\x7fELF"
    except Exception:
        return False


def _opkg_status(path):
    """解析 opkg status:{包名: {"user": bool, "conffiles": [(路径, md5)]}}"""
    out, cur = {}, None
    try:
        lines = open(path, encoding="utf-8", errors="ignore").read().split("\n")
    except Exception:
        return out
    in_conf = False
    for line in lines:
        if line.startswith("Package: "):
            cur = {"user": False, "installed": False, "conffiles": []}
            out[line[9:].strip()] = cur
            in_conf = False
        elif cur is None:
            continue
        elif line.startswith("Status: "):
            st = line[8:]
            cur["installed"] = "installed" in st and "not-installed" not in st
            cur["user"] = " user " in f" {st} "
            in_conf = False
        elif line.startswith("Conffiles:"):
            in_conf = True
        elif in_conf and line.startswith(" "):
            parts = line.split()
            if len(parts) >= 2:
                cur["conffiles"].append((parts[0], parts[1]))
        else:
            in_conf = False
    return out


def _opkg_owned_files():
    owned = set()
    d = "/usr/lib/opkg/info"
    try:
        for f in os.listdir(d):
            if f.endswith(".list"):
                for line in open(os.path.join(d, f), encoding="utf-8", errors="ignore"):
                    p = line.strip().split("\t")[0]
                    if p:
                        owned.add(p)
    except Exception:
        pass
    return owned


def _md5(path):
    try:
        return hashlib.md5(open(path, "rb").read()).hexdigest()
    except Exception:
        return ""


def _mig_sysinfo():
    info = {"model": _read("/tmp/sysinfo/model").strip() or _read("/proc/device-tree/model").strip("\x00\n "),
            "board": _read("/tmp/sysinfo/board_name").strip(), "machine": os.uname().machine,
            "hostname": os.uname().nodename}
    rel = _read("/etc/openwrt_release")
    for k in ("DISTRIB_ID", "DISTRIB_RELEASE", "DISTRIB_ARCH", "DISTRIB_TARGET", "DISTRIB_DESCRIPTION"):
        m = re.search(rf"^{k}='?([^'\n]*)'?", rel, re.M)
        if m:
            info[k.replace("DISTRIB_", "").lower()] = m.group(1)
    try:
        info["lan_ip"] = subprocess.run(["uci", "-q", "get", "network.lan.ipaddr"], capture_output=True, text=True, timeout=5).stdout.strip()
    except Exception:
        pass
    return info


def _mig_scan_all():
    owned = _opkg_owned_files()
    status = _opkg_status("/usr/lib/opkg/status")
    rom = _opkg_status("/rom/usr/lib/opkg/status")
    installed = sorted(n for n, v in status.items() if v["installed"])
    if rom:
        user_pkgs = sorted(n for n in installed if n not in rom)
    else:
        user_pkgs = sorted(n for n in installed if status[n]["user"])
    items = []

    def add(iid, path, group, label, default=True, note="", hide_empty=False):
        size, skipped, files = _mig_walk_size(path)
        if hide_empty and files == 0 and (skipped > 0 or os.path.isfile(path)):
            return                      # 只有日志 / 缓存这类会跳过的东西,不显示
        items.append({"id": iid, "path": path, "group": group, "label": label, "size": size,
                      "files": files, "skipped": skipped, "default": default and size <= 150 * 1024 * 1024, "note": note,
                      "biggest": _mig_biggest(path)})

    # /root 下每一项
    try:
        for name in sorted(os.listdir("/root")):
            p = os.path.join("/root", name)
            if name in (".cache",) or name in MIG_SKIP_DIRS or _mig_skip_name(name):
                continue
            big_media = os.path.isdir(p) and bool(re.search(r"(clip|record|video|录像|capture|media|download)", name, re.I))
            add("root:" + name, p, "我的脚本和数据(/root)", name, default=not big_media,
                note="看名字像录像 / 下载,默认不带" if big_media else "", hide_empty=True)
    except Exception:
        pass

    # 自己加的开机服务
    try:
        for name in sorted(os.listdir("/etc/init.d")):
            p = os.path.join("/etc/init.d", name)
            if p not in owned:
                add("init:" + name, p, "自己加的服务(/etc/init.d)", name)
    except Exception:
        pass

    add("etc:config", "/etc/config", "系统配置", "/etc/config(网络、DHCP 绑定、防火墙…还原时挑着用)")
    if os.path.exists("/etc/crontabs"):
        add("etc:crontabs", "/etc/crontabs", "系统配置", "定时任务(crontab)")
    if os.path.isdir("/etc/dropbear"):
        add("etc:dropbear", "/etc/dropbear", "系统配置", "SSH 密钥(dropbear)")

    # /etc 下不属于软件包、或者有自己加的文件的目录
    skip_etc = {"config", "init.d", "rc.d", "crontabs", "dropbear", "opkg", "ssl", "uci-defaults", "modules.d",
                "modules-boot.d", "hotplug.d", "board.d", "luci-uploads", "profile.d", "iproute2", "ppp", "sysctl.d"}
    try:
        for name in sorted(os.listdir("/etc")):
            p = os.path.join("/etc", name)
            if name in skip_etc or not os.path.isdir(p) or os.path.islink(p):
                continue
            custom = False
            for root, dirs, fs in os.walk(p):
                for f in fs:
                    if os.path.join(root, f) not in owned:
                        custom = True
                        break
                if custom:
                    break
            if custom:
                add("etcdir:" + name, p, "软件的配置(/etc 下)", "/etc/" + name)
    except Exception:
        pass

    # 改过的系统配置文件(软件包自带、但被改过的)
    changed = []
    for pkg, v in status.items():
        for path, md5 in v["conffiles"]:
            if path.startswith("/etc/config/") or path.startswith("/etc/crontabs/") or path.startswith("/etc/dropbear/"):
                continue
            if os.path.isfile(path) and _md5(path) != md5:
                changed.append(path)
    changed = sorted(set(changed))

    # 不属于软件包的程序
    for d in ("/usr/bin", "/usr/sbin", "/usr/local/bin", "/usr/local/sbin", "/opt"):
        try:
            for name in sorted(os.listdir(d)):
                p = os.path.join(d, name)
                if os.path.islink(p) or p in owned:
                    continue
                if os.path.isfile(p):
                    if _is_elf(p):
                        add("bin:" + p, p, "自己放的程序", p, note="程序本体,跟 CPU 架构有关;新路由器同架构可以直接用")
                    else:
                        head = _read(p)[:200] if os.path.getsize(p) < 64 * 1024 else ""
                        pyw = head.startswith("#!") and "python" in head.split("\n", 1)[0]
                        add("bin:" + p, p, "自己放的程序" if not pyw else "pip 库带的命令", p,
                            note="pip 装库时会自动生成,带不带都行" if pyw else "脚本")
                elif d == "/opt" and os.path.isdir(p):
                    add("bin:" + p, p, "自己放的程序", p)
        except Exception:
            pass

    # pip 装的 Python 库
    pip = []
    try:
        r = subprocess.run(["python3", "-m", "pip", "list", "--format=freeze", "--disable-pip-version-check"],
                           capture_output=True, text=True, timeout=60)
        pip = [x.strip() for x in r.stdout.splitlines() if "==" in x]
    except Exception:
        pass
    pip_user = []
    py_pkgs = {n.replace("python3-", "").lower() for n in installed if n.startswith("python3-")}
    for x in pip:
        nm = x.split("==")[0].lower().replace("_", "-")
        if nm not in py_pkgs and nm.replace("-", "_") not in py_pkgs:
            pip_user.append(x)

    services = []
    try:
        services = sorted({re.sub(r"^S\d+", "", f) for f in os.listdir("/etc/rc.d") if f.startswith("S")})
    except Exception:
        pass
    return {"items": items, "changed": changed, "packages": user_pkgs, "pip": pip_user,
            "services": services, "sysinfo": _mig_sysinfo()}


def migrate_scan(data):
    r = _mig_scan_all()
    total = sum(i["size"] for i in r["items"] if i["default"])
    r["default_total"] = total
    return r


def _mig_cleanup_later():
    def job():
        time.sleep(1800)
        if time.time() - _mig_state.get("at", 0) >= 1700:
            shutil.rmtree(MIG_DIR, ignore_errors=True)
    threading.Thread(target=job, daemon=True).start()


_mig_job = {"running": False, "key": "", "result": None, "error": "", "started": 0.0, "done_at": 0.0}
_mig_prog = {"phase": "", "done": 0, "total": 0}


def migrate_export(data):
    """bg=true:后台打包,马上返回,App 轮询 migrate.export_status。
    手机切到后台、连接断了都不要紧,包在路由器上照样打完;再点一次会接着上次的。"""
    if not data.get("bg"):
        return _migrate_export_sync(data)
    want = sorted(set(str(x) for x in (data.get("include") or [])))
    if not want:
        raise ApiError("至少选一项")
    key = hashlib.sha1(json.dumps(want).encode()).hexdigest()
    if _mig_job["running"]:
        return migrate_export_status({})
    r = _mig_job.get("result")
    if (r and _mig_job["key"] == key and os.path.exists(MIG_TAR)
            and time.time() - _mig_job["done_at"] < 900):
        return migrate_export_status({})       # 刚打好的还在,直接接着下载
    _mig_job.update(running=True, key=key, result=None, error="", started=time.time(), done_at=0.0)

    def job():
        try:
            res = _migrate_export_sync({"include": want}, wait=True)
            _mig_job.update(result=res, done_at=time.time())
        except ApiError as e:
            _mig_job["error"] = str(e)
        except Exception as e:
            _mig_job["error"] = f"打包出错:{e}"
        finally:
            _mig_job["running"] = False
    threading.Thread(target=job, daemon=True).start()
    return migrate_export_status({})


def migrate_export_status(data):
    if _mig_job["running"]:
        t = _mig_prog["total"]
        return {"state": "running", "since": int(time.time() - _mig_job["started"]), "phase": _mig_prog["phase"],
                "pct": min(99, int(100 * _mig_prog["done"] / t)) if t else 0}
    if _mig_job["error"]:
        return {"state": "error", "msg": _mig_job["error"]}
    if _mig_job["result"] and os.path.exists(MIG_TAR):
        return dict(_mig_job["result"], state="done")
    return {"state": "idle"}


def _migrate_export_sync(data, wait=False):
    import tarfile
    want = set(data.get("include") or [])
    if not want:
        raise ApiError("至少选一项")
    if not _mig_lock.acquire(blocking=wait, timeout=900 if wait else -1):
        raise ApiError("正在打包,等一会")
    try:
        _mig_prog.update(phase="扫描", done=0, total=0)
        scan = _mig_scan_all()
        chosen = [i for i in scan["items"] if i["id"] in want]
        total = sum(i["size"] for i in chosen)
        _mig_prog.update(phase="压缩", done=0, total=max(1, total))
        if total > MIG_MAX_TOTAL:
            raise ApiError(f"选中的东西太大({total // 1048576} MB),去掉几个大的再试")
        try:
            st = os.statvfs("/tmp")
            free = st.f_bavail * st.f_frsize
            if free < total * 0.8 + 20 * 1048576:
                raise ApiError(f"路由器内存不够打包({free // 1048576} MB 可用),去掉几个大的再试")
        except ApiError:
            raise
        except Exception:
            pass
        shutil.rmtree(MIG_DIR, ignore_errors=True)
        os.makedirs(MIG_DIR, exist_ok=True)
        skipped = []

        def filt(ti):
            base = os.path.basename(ti.name)
            if ti.isdir() and base in MIG_SKIP_DIRS:
                return None
            if ti.isfile() and (_mig_skip_name(base) or ti.size > MIG_MAX_FILE):
                skipped.append("/" + ti.name.split("/", 1)[1] if "/" in ti.name else ti.name)
                return None
            if ti.isdev() or ti.isfifo():
                return None
            if ti.isfile():
                _mig_prog["done"] += ti.size        # 进度按「已经压进去的原始大小」算;tarfile 先调 filter 再读文件,差一个文件无所谓
            return ti

        manifest = {
            "kind": "routerkeeper-migrate", "version": 1, "router_version": VERSION,
            "created": f"{datetime.now():%Y-%m-%d %H:%M:%S}",
            "sysinfo": scan["sysinfo"], "packages": scan["packages"], "pip": scan["pip"],
            "services": scan["services"], "changed": scan["changed"],
            "items": [{"id": i["id"], "path": i["path"], "group": i["group"], "label": i["label"], "size": i["size"]} for i in chosen],
        }
        with tarfile.open(MIG_TAR, "w:gz", compresslevel=6) as tf:
            for i in chosen:
                if os.path.exists(i["path"]) or os.path.islink(i["path"]):
                    tf.add(i["path"], arcname="files" + i["path"], filter=filt)
            for path in scan["changed"]:
                if not any(path == i["path"] or path.startswith(i["path"].rstrip("/") + "/") for i in chosen):
                    tf.add(path, arcname="files" + path, filter=filt)
            bs = MIG_BOOTSTRAP.encode("utf-8")
            import io as _io
            bi = tarfile.TarInfo("bootstrap.sh")
            bi.size = len(bs)
            bi.mode = 0o755
            bi.mtime = int(time.time())
            tf.addfile(bi, _io.BytesIO(bs))
            manifest["skipped"] = skipped[:500]
            raw = json.dumps(manifest, ensure_ascii=False, indent=1).encode("utf-8")
            import io
            ti = tarfile.TarInfo("manifest.json")
            ti.size = len(raw)
            ti.mtime = int(time.time())
            tf.addfile(ti, io.BytesIO(raw))
        _mig_prog.update(phase="校验", done=_mig_prog["total"])
        h = hashlib.sha256()
        with open(MIG_TAR, "rb") as f:
            for blk in iter(lambda: f.read(1048576), b""):
                h.update(blk)
        size = os.path.getsize(MIG_TAR)
        _mig_state["at"] = time.time()
        _mig_cleanup_later()
        log(f"整机备份已打包:{size // 1024} KB,{len(chosen)} 项,跳过 {len(skipped)} 个大文件")
        return {"size": size, "sha256": h.hexdigest(), "items": len(chosen), "skipped": skipped[:50],
                "skipped_count": len(skipped), "packages": len(scan["packages"]), "pip": len(scan["pip"]),
                "sysinfo": scan["sysinfo"], "created": manifest["created"]}
    finally:
        _mig_lock.release()


def migrate_chunk(data):
    if not os.path.exists(MIG_TAR):
        raise ApiError("包不在了(超过 30 分钟会自动删),重新备份一次")
    off = max(0, int(data.get("offset") or 0))
    n = max(1, min(1536 * 1024, int(data.get("size") or 1048576)))
    with open(MIG_TAR, "rb") as f:
        f.seek(off)
        blk = f.read(n)
    _mig_state["at"] = time.time()
    return {"offset": off, "data": base64.b64encode(blk).decode(), "total": os.path.getsize(MIG_TAR)}


def migrate_done(data):
    _mig_job.update(result=None, error="")
    shutil.rmtree(MIG_DIR, ignore_errors=True)
    return {"msg": "路由器上的临时包已删除"}


def migrate_cloud_cred(data):
    """手机直接把加密后的包传到云端 Worker,要地址和密钥(只给内网)。"""
    c = _cloud_cfg()
    if not _cloud_on(c):
        raise ApiError("还没设置云端兜底(Cloudflare Worker),只存手机")
    return {"url": c["url"].rstrip("/"), "key": c["key"]}


# ============================================================
# 浏览路由器上的文件(只读,只能在家里内网用)
# ============================================================

FS_HIDE = ("/proc", "/sys", "/dev")          # 这些是内核虚拟出来的,读了没意义还可能卡住
FS_MAX_READ = 1024 * 1024


def _fs_path(p):
    p = str(p or "/root").strip() or "/root"
    if not p.startswith("/"):
        p = "/" + p
    return os.path.normpath(p)


def fs_list(data):
    path = _fs_path(data.get("path"))
    if any(path == h or path.startswith(h + "/") for h in FS_HIDE):
        raise ApiError("这个目录是系统虚拟出来的,不能浏览")
    if not os.path.isdir(path):
        raise ApiError("没有这个文件夹")
    items = []
    try:
        names = os.listdir(path)
    except Exception as e:
        raise ApiError(f"打不开: {e}")
    for n in names:
        full = os.path.join(path, n)
        if full in FS_HIDE:
            continue
        try:
            st = os.lstat(full)
            link = os.path.islink(full)
            isdir = os.path.isdir(full)
            size = 0 if isdir else (os.path.getsize(full) if link else st.st_size)
            items.append({"name": n, "dir": isdir, "link": link, "size": int(size),
                          "mtime": datetime.fromtimestamp(st.st_mtime).strftime("%Y-%m-%d %H:%M")})
        except Exception:
            items.append({"name": n, "dir": False, "link": False, "size": 0, "mtime": ""})
    items.sort(key=lambda x: (not x["dir"], x["name"].lower()))
    return {"path": path, "parent": os.path.dirname(path) if path != "/" else None, "items": items[:2000]}


def fs_read(data):
    path = _fs_path(data.get("path"))
    if any(path.startswith(h + "/") for h in FS_HIDE):
        raise ApiError("这个文件是系统虚拟出来的,不能读")
    if not os.path.isfile(path):
        raise ApiError("没有这个文件")
    size = os.path.getsize(path)
    with open(path, "rb") as f:
        raw = f.read(FS_MAX_READ)
    if b"\x00" in raw[:4096]:
        return {"path": path, "size": size, "binary": True, "text": "", "truncated": False}
    return {"path": path, "size": size, "binary": False, "truncated": size > FS_MAX_READ,
            "text": raw.decode("utf-8", errors="replace"),
            "mtime": datetime.fromtimestamp(os.path.getmtime(path)).strftime("%Y-%m-%d %H:%M:%S")}



# ---------- 改文件:先输路由器 root 密码换一把 15 分钟的钥匙,改之前自动备份 ----------

FS_KEY_TTL = 15 * 60
_fs_keys = {}                       # 钥匙 → 过期时间
_fs_fail = {"n": 0, "until": 0.0}   # 密码连续输错 5 次锁 10 分钟
FS_BACKUP_DIR = os.path.join(BACKUP_DIR, "files")


def _root_password_ok(pw):
    """用 OpenWrt 自带的 ubus 登录验证 root 密码(跟网页后台登录一样);没有 ubus 再看 /etc/shadow。"""
    import subprocess
    try:
        r = subprocess.run(["ubus", "call", "session", "login",
                            json.dumps({"username": "root", "password": pw, "timeout": 30})],
                           capture_output=True, text=True, timeout=10)
        if r.returncode == 0:
            sid = (json.loads(r.stdout or "{}") or {}).get("ubus_rpc_session")
            if sid:
                subprocess.run(["ubus", "call", "session", "destroy", json.dumps({"ubus_rpc_session": sid})],
                               capture_output=True, timeout=10)
                return True
            return False
        if r.returncode not in (127,) and "not found" not in (r.stderr or "").lower():
            return False                # ubus 在,登录失败 = 密码不对
    except FileNotFoundError:
        pass
    except Exception as e:
        log(f"验证路由器密码出错: {e}")
    try:
        import crypt
        for line in _read("/etc/shadow").splitlines():
            parts = line.split(":")
            if parts and parts[0] == "root" and len(parts) > 1:
                h = parts[1]
                if not h or h in ("*", "!", "x"):
                    raise ApiError("路由器 root 还没设密码,先在路由器后台设一个")
                return crypt.crypt(pw, h) == h
    except ApiError:
        raise
    except Exception:
        pass
    raise ApiError("这台路由器上没法验证密码")


def _fs_key_ok(key):
    now = time.time()
    for k in [k for k, t in _fs_keys.items() if t < now]:
        del _fs_keys[k]
    if not key or key not in _fs_keys:
        raise ApiError("钥匙过期了,重新输一次路由器密码")
    _fs_keys[key] = now + FS_KEY_TTL      # 用一次续 15 分钟
    return True


def fs_unlock(data):
    import secrets
    now = time.time()
    if now < _fs_fail["until"]:
        raise ApiError(f"密码错太多次,{int((_fs_fail['until'] - now) / 60) + 1} 分钟后再试")
    pw = str(data.get("password") or "")
    if not pw:
        raise ApiError("请输入路由器密码")
    if not _root_password_ok(pw):
        _fs_fail["n"] += 1
        if _fs_fail["n"] >= 5:
            _fs_fail.update(n=0, until=now + 600)
            log("改文件:路由器密码连续输错 5 次,锁 10 分钟")
            raise ApiError("密码错了 5 次,锁 10 分钟")
        raise ApiError(f"路由器密码不对(还能试 {5 - _fs_fail['n']} 次)")
    _fs_fail["n"] = 0
    key = secrets.token_hex(16)
    _fs_keys[key] = now + FS_KEY_TTL
    log("改文件:路由器密码验证通过")
    return {"key": key, "ttl": FS_KEY_TTL}


def _fs_backup(path):
    os.makedirs(FS_BACKUP_DIR, exist_ok=True)
    tag = path.strip("/").replace("/", "_")
    dst = os.path.join(FS_BACKUP_DIR, f"{tag}.{datetime.now():%Y%m%d%H%M%S}")
    shutil.copy2(path, dst)
    olds = sorted((f for f in os.listdir(FS_BACKUP_DIR) if f.startswith(tag + ".")), reverse=True)
    for f in olds[10:]:
        try:
            os.remove(os.path.join(FS_BACKUP_DIR, f))
        except Exception:
            pass
    return dst


def fs_write(data):
    _fs_key_ok(str(data.get("key") or ""))
    path = _fs_path(data.get("path"))
    if any(path == h or path.startswith(h + "/") for h in FS_HIDE):
        raise ApiError("这个位置不能写")
    text = str(data.get("text") if data.get("text") is not None else "")
    raw = text.encode("utf-8")
    if len(raw) > FS_MAX_READ:
        raise ApiError("内容超过 1 MB,不能在手机上改")
    exists = os.path.exists(path)
    if exists and not os.path.isfile(path):
        raise ApiError("这不是普通文件")
    force = bool(data.get("force"))
    if exists and not force:
        base = str(data.get("mtime") or "")
        now_m = datetime.fromtimestamp(os.path.getmtime(path)).strftime("%Y-%m-%d %H:%M:%S")
        if base and base != now_m:
            raise ApiError("冲突:你打开以后这个文件又被改过了(" + now_m + "),重新打开再改,或者点「仍然保存」覆盖")
    if not force:
        if path.endswith(".py"):
            try:
                compile(text, path, "exec")
            except SyntaxError as e:
                raise ApiError(f"语法错误:第 {e.lineno} 行 {e.msg}。确定要保存的话点「仍然保存」")
        elif path.endswith(".json"):
            try:
                json.loads(text)
            except Exception as e:
                raise ApiError(f"语法错误:JSON 格式不对({e})。确定要保存的话点「仍然保存」")
    backup = ""
    with _file_lock:
        if exists:
            backup = _fs_backup(path)
        tmp = path + ".rk-tmp"
        with open(tmp, "wb") as f:
            f.write(raw)
        if exists:
            try:
                shutil.copymode(path, tmp)
            except Exception:
                pass
        os.replace(tmp, path)
    log(f"改文件 {path}({len(raw)} 字节,备份 {os.path.basename(backup) or '新文件'})")
    return {"msg": "已保存" + (",原文件备份在 routerkeeper/backups/files" if backup else ""),
            "mtime": datetime.fromtimestamp(os.path.getmtime(path)).strftime("%Y-%m-%d %H:%M:%S"),
            "size": len(raw)}


def fs_restart(data):
    """改了 task_trigger.py、speak.py 这些常驻程序后,重启任务触发服务让它生效。"""
    _fs_key_ok(str(data.get("key") or ""))
    threading.Thread(target=_restart_self, daemon=True).start()
    log("改文件后手动重启任务触发服务")
    return {"msg": "任务触发服务正在重启,大约 10 秒后恢复"}


# ============================================================
# 摄像头体检:go2rtc 链路(米家 / 摄像头 → 路由器 → 电脑转码 → 路由器 → HomeKit)
# ============================================================
#
# 每隔几分钟把家庭 App 用的那路流「探」一下(go2rtc 的 probe:临时当一次观众,马上走)。
# 探不通就从最上游(米家 / 摄像头)往下一段段探,找到断在哪一段,按原因处理:
#   米家登录过期(401)   → 自动重启那台 go2rtc 刷新登录;还不行才推送,让你在 App 里重新登录
#   电脑上转码失败       → 自动重启电脑上的 go2rtc
#   路由器 go2rtc 没运行 → 自动重启 go2rtc 服务
#   其它(电脑关机、防火墙 / VPN、摄像头断电、HomeKit 没配对)推送原因和处理办法
# go2rtc 把米家登录缓存在内存里,过期后不重启就一直 401;重新登录后也要重启才生效。
#
# 链路是自动认出来的:读每台 go2rtc 的 /api/config,顺着 rtsp://x:8554/流名、ffmpeg:… 往上找。

CAMH_FILE = os.path.join(BASE_DIR, "camhealth.json")
CAMH_STATE_FILE = os.path.join(BASE_DIR, "camhealth_state.json")
CAMH_DEFAULT = {"on": True, "interval": 10, "auto_fix": True, "notify_fixed": True, "remind_h": 24,
                "quiet": False, "quiet_from": "23:00", "quiet_to": "07:00",
                "go2rtc": "http://127.0.0.1:1984", "cams": [], "hosts": {}}
CAMH_INTERVALS = (5, 10, 15, 30, 60)
CAMH_HIST_MAX = 40
CAMH_PROBE_TIMEOUT = 40
_camh_lock = threading.Lock()          # 同一时间只跑一次体检
_camh_file_lock = threading.Lock()
_CAMH_NETERR = re.compile(r"refused|timed out|timeout|no route|unreachable|reset by peer|network is|"
                          r"could not connect|connection to tcp|broken pipe|eof", re.I)
_CAMH_IP = re.compile(r"^\d{1,3}(\.\d{1,3}){3}$")


def _camh_cfg():
    raw = _read_json(CAMH_FILE, {})
    c = dict(CAMH_DEFAULT)
    c.update({k: v for k, v in raw.items() if k in CAMH_DEFAULT or k == "channels"})
    c.setdefault("channels", None)            # None = 没设置过,推送时用默认的企业微信「我的」
    return c


def _camh_channels(c):
    r = _push_route("camera")
    if r is not None:
        return r
    if c.get("channels") is not None:
        return list(c["channels"])
    apps = list(_wecom_apps())
    pick = "我的" if "我的" in apps else (apps[0] if apps else "")
    return [f"wecom:{pick}"] if pick else []


def _camh_state():
    st = _read_json(CAMH_STATE_FILE, {})
    if not isinstance(st, dict):
        st = {}
    st.setdefault("cams", {})
    st.setdefault("pending", [])
    st.setdefault("last_run", 0)
    return st


def _camh_state_save(st):
    with _camh_file_lock:
        _write_json(CAMH_STATE_FILE, st)


def _camh_short(s, n=240):
    s = str(getattr(s, "reason", s) or "")
    s = re.sub(r"\[[a-z]+#\d+ @ [0-9a-fx]+\]\s*", "", s)
    s = re.sub(r"\s+", " ", s).strip()
    return s[:n]


def _camh_base_ok(base):
    """只许访问内网的 go2rtc(防止被借去访问别的地址)。"""
    m = re.fullmatch(r"http://([0-9.]+|localhost)(:\d{1,5})?", str(base or ""))
    if not m:
        return False
    h = m.group(1)
    if h in ("localhost", "127.0.0.1"):
        return True
    p = [int(x) for x in h.split(".")] if _CAMH_IP.match(h) else []
    return bool(p) and (p[0] == 10 or (p[0] == 192 and p[1] == 168) or (p[0] == 172 and 16 <= p[1] <= 31))


def _tcp_ok(host, port, t=3):
    try:
        with socket.create_connection((host, int(port)), timeout=t):
            return True
    except Exception:
        return False


def _g2r_req(base, path, method="GET", form=None, timeout=10):
    """请求 go2rtc 的接口,返回 (状态码, 文本)。连不上会抛异常。"""
    if form is not None:
        data = urlencode(form).encode("utf-8")
    else:
        data = b"" if method == "POST" else None
    req = urllib.request.Request(base.rstrip("/") + path, data=data, method=method)
    if form is not None:
        req.add_header("Content-Type", "application/x-www-form-urlencoded")
    try:
        with _no_proxy.open(req, timeout=timeout) as r:
            return r.status, r.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        try:
            body = e.read().decode("utf-8", "replace")
        except Exception:
            body = ""
        return e.code, body


def _g2r_alive(base, t=3):
    try:
        return _g2r_req(base, "/api/streams", timeout=t)[0] == 200
    except Exception:
        return False


def _g2r_restart(base, wait=25):
    """让 go2rtc 原地重启(它的 /api/restart),等它重新起来。"""
    try:
        _g2r_req(base, "/api/restart", method="POST", timeout=5)
    except Exception:
        pass                                   # 重启时连接被掐断是正常的
    time.sleep(2)
    end = time.time() + wait
    while time.time() < end:
        if _g2r_alive(base):
            time.sleep(1)
            return True
        time.sleep(1)
    return False


def _g2r_init_restart(base, wait=25):
    """路由器上的 go2rtc 没在运行:用 /etc/init.d 里的服务脚本重启。"""
    import glob
    for p in sorted(glob.glob("/etc/init.d/*go2rtc*")):
        try:
            subprocess.run([p, "restart"], capture_output=True, timeout=30)
        except Exception as e:
            log(f"[摄像头] 重启 {p} 失败: {e}")
            continue
        end = time.time() + wait
        while time.time() < end:
            if _g2r_alive(base):
                return True
            time.sleep(1)
    return False


def _unq(s):
    s = s.strip()
    if len(s) >= 2 and s[0] == s[-1] and s[0] in "'\"":
        return s[1:-1]
    return s


def _g2r_yaml_streams(text):
    """从 go2rtc.yaml 里读 streams: 段 → {流名: [源…]}。只认常见写法(够用就行)。"""
    out, cur, inside, ind0 = {}, None, False, None
    for raw in str(text or "").splitlines():
        if raw.lstrip().startswith("#") or not raw.strip():
            continue
        line = raw.rstrip()
        i = line.find(" #")
        if i >= 0 and line[:i].count("'") % 2 == 0 and line[:i].count('"') % 2 == 0:
            line = line[:i].rstrip()
        ind = len(line) - len(line.lstrip())
        s = line.strip()
        if ind == 0:
            inside = s.startswith("streams:")
            cur, ind0 = None, None
            continue
        if not inside:
            continue
        if s.startswith("- ") or s == "-":
            if cur is not None and s[1:].strip():
                out[cur].append(_unq(s[1:].strip()))
            continue
        if ind0 is None:
            ind0 = ind
        if ind == ind0 and ":" in s:
            name, _, rest = s.partition(":")
            cur = _unq(name)
            out[cur] = []
            rest = rest.strip()
            if rest.startswith("[") and rest.endswith("]"):
                out[cur] += [_unq(x) for x in rest[1:-1].split(",") if x.strip()]
            elif rest and rest not in ("|", ">"):
                out[cur].append(_unq(rest))
    return out


def _g2r_srcs(base):
    """这台 go2rtc 的 {流名: [源地址…]}。连不上返回 None。"""
    try:
        code, txt = _g2r_req(base, "/api/streams", timeout=6)
    except Exception:
        return None
    if code != 200:
        return None
    try:
        live = json.loads(txt) or {}
    except Exception:
        live = {}
    table = {}
    try:
        code2, txt2 = _g2r_req(base, "/api/config", timeout=6)
        if code2 == 200:
            table = _g2r_yaml_streams(txt2)
    except Exception:
        pass
    for name, s in (live.items() if isinstance(live, dict) else []):
        if name in table:
            continue
        urls = []
        for p in (s or {}).get("producers") or []:
            if isinstance(p, dict) and (p.get("url") or p.get("source")):
                urls.append(p.get("url") or p.get("source"))
        table[name] = urls
    return table


def _local_ips():
    ips = {"127.0.0.1", "localhost"}
    try:
        out = subprocess.run(["ip", "-o", "-4", "addr", "show"], capture_output=True, text=True, timeout=5).stdout
        ips.update(re.findall(r"inet (\d+\.\d+\.\d+\.\d+)", out))
    except Exception:
        pass
    return ips


def _lease_names():
    m = {}
    for line in _read("/tmp/dhcp.leases").splitlines():
        p = line.split()
        if len(p) >= 4 and p[3] != "*":
            m[p[2]] = p[3]
    return m


def _camh_chain(stream, c, prev=None):
    """从 HomeKit 用的那路流往上游找,返回节点列表(下游在前)。
    prev:上次认出来的链路。中间哪台连不上(比如电脑关机)就照上次的接着往上找。"""
    local = c["go2rtc"].rstrip("/")
    selfips = _local_ips()
    leases = _lease_names()
    names = c.get("hosts") or {}
    tables = {}

    def table(base):
        if base not in tables:
            tables[base] = _g2r_srcs(base)
        return tables[base]

    def label(base):
        if base == local:
            return "路由器"
        h = urlsplit(base).hostname or base
        return names.get(h) or leases.get(h) or h

    nodes = []

    def walk(base, name, depth):
        node = {"base": base, "host": label(base), "ip": urlsplit(base).hostname or "",
                "stream": name, "via": "", "leaf": None, "reach": True, "missing": False}
        nodes.append(node)
        t = table(base)
        if t is None:
            node["reach"] = False
            return
        if name not in t:
            node["missing"] = True
            return
        if depth >= 6:
            return
        for src in t[name]:
            s = str(src).strip()
            ff = s.startswith("ffmpeg:")
            if ff:
                s = s[len("ffmpeg:"):]
            s = s.split("#", 1)[0].strip()
            if not s:
                continue
            if ":" not in s:                       # 同一台 go2rtc 上的另一路流
                if s == name:
                    continue                       # ffmpeg:自己 = 给本路流转码音频,看别的源
                node["via"] = "ffmpeg" if ff else "same"
                walk(base, s, depth + 1)
                return
            try:
                u = urlsplit(s)
                port = u.port
            except Exception:
                continue
            sch, host = (u.scheme or "").lower(), u.hostname or ""
            if sch == "xiaomi":
                node["via"] = "xiaomi"
                node["leaf"] = {"kind": "mi", "ip": host}
                return
            if sch in ("rtsp", "rtsps") and port == 8554 and host:
                up = local if host in selfips else f"http://{host}:1984"
                upname = u.path.lstrip("/")
                if upname and (up, upname) != (base, name):
                    node["via"] = "ffmpeg" if ff else "rtsp"
                    walk(up, upname, depth + 1)
                    return
            node["via"] = "ffmpeg" if ff else sch
            node["leaf"] = {"kind": "cam", "ip": host}
            return

    walk(local, stream, 0)
    last = nodes[-1]
    if not last["reach"] and prev:
        keys = [(x.get("base"), x.get("stream")) for x in prev]
        j = keys.index((last["base"], last["stream"])) if (last["base"], last["stream"]) in keys else -1
        if 0 <= j < len(prev) - 1 and len(nodes) < 8:
            last["via"] = prev[j].get("via") or ""
            nxt = prev[j + 1]
            if _camh_base_ok(nxt.get("base")) and (nxt["base"], nxt.get("stream")) not in \
                    [(n["base"], n["stream"]) for n in nodes]:
                walk(nxt["base"], str(nxt.get("stream") or ""), len(nodes))
    return nodes


def _camh_chain_mem(nodes):
    """记下这次认出来的链路(连不上的那台不算),下次中间断了还能接上。"""
    return [{"base": n["base"], "stream": n["stream"], "via": n.get("via") or "", "leaf": n.get("leaf")}
            for n in nodes]


def _camh_probe(base, name, timeout=CAMH_PROBE_TIMEOUT):
    """临时当一次观众,看这路流能不能出画面。返回 (ok / fail / down / missing, 原因)。"""
    u = urlsplit(base)
    if not _tcp_ok(u.hostname, u.port or 80):
        return "down", f"连不上 {u.hostname}:{u.port or 80}"
    try:
        code, txt = _g2r_req(base, f"/api/streams?src={quote(name)}&video=all", timeout=timeout)
    except Exception as e:
        r = getattr(e, "reason", e)
        if isinstance(r, (TimeoutError, socket.timeout)) or "timed out" in str(r):
            return "fail", f"等了 {timeout} 秒还没出画面"
        return "down", _camh_short(r)
    if code == 200:
        return "ok", ""
    if code == 404:
        return "missing", "go2rtc 里没有这路流"
    return "fail", _camh_short(txt) or f"HTTP {code}"


def _camh_diagnose(stream, c, prev=None):
    """先探最下游;不通再从上游往下逐段探。返回 (节点, 问题或 None)。"""
    nodes = _camh_chain(stream, c, prev)
    end = nodes[0]
    end["k"], end["err"] = _camh_probe(end["base"], stream) if end["reach"] else ("down", "")
    if end["k"] == "ok":
        for n in nodes:
            n["k"] = "ok"
        return nodes, None
    for n in reversed(nodes[1:]):                  # 上游在前
        if not n["reach"]:
            n["k"], n["err"] = "down", ""
            continue
        n["k"], n["err"] = _camh_probe(n["base"], n["stream"])
        if n["k"] != "ok":
            break
    return nodes, _camh_problem(nodes, c)


def _camh_problem(nodes, c):
    local = c["go2rtc"].rstrip("/")
    order = list(reversed(nodes))                  # 上游(米家 / 摄像头)在前
    for i, n in enumerate(order):
        if n.get("k") in (None, "ok"):
            continue
        up = order[i - 1] if i > 0 else None
        host, err = n["host"], n.get("err") or ""
        p = {"kind": "fail", "title": "", "advice": "", "err": err, "host": host, "base": n["base"], "fix": ""}
        if n["k"] == "down":
            if n["base"] == local:
                p.update(kind="g2r_down", title="路由器上的 go2rtc 没在运行", fix="init",
                         advice="自动修复会重启路由器上的 go2rtc 服务。还不行就 SSH 进路由器看 go2rtc 的日志。")
            elif _tcp_ok(n["ip"], 8554):
                p.update(kind="api_blocked", title=f"查不到{host}那段的状态",
                         advice=f"{host}（{n['ip']}）开着，但它的 go2rtc 网页端口 1984 连不上（防火墙挡了？），"
                                f"路由器没法判断那段好不好。")
            else:
                p.update(kind="host_down", title=f"{host}连不上",
                         advice=f"{host}（{n['ip']}）可能关机、睡眠、断网了，或者上面的 go2rtc 没在运行。"
                                f"确认它开着，go2rtc 设成开机自启。")
        elif n["k"] == "missing" or n.get("missing"):
            p.update(kind="missing", title=f"{host}的 go2rtc 里没有「{n['stream']}」",
                     advice="go2rtc 的配置可能被改了，两边的流名字要对得上。")
        elif n.get("leaf") and n["leaf"]["kind"] == "mi":
            if "401" in err or "unauthorized" in err.lower():
                p.update(kind="mi_auth", title="米家登录过期了", fix="restart",
                         advice="自动修复会先重启 go2rtc 刷新登录；还不行就要在路由管家里重新登录米家。")
            else:
                p.update(kind="cam_offline", title="连不上小米摄像头",
                         advice=f"摄像头（{n['leaf']['ip']}）可能断电、断网，或者在米家里开了休眠 / 隐私模式。"
                                f"先用米家 App 看能不能看。")
        elif n.get("leaf"):
            p.update(kind="cam_offline", title="连不上摄像头",
                     advice=f"摄像头（{n['leaf']['ip'] or '源地址'}）可能断电、断网，或者账号密码改了。")
        elif up is not None and up.get("k") == "ok":
            uh = up["host"]
            if _CAMH_NETERR.search(err):
                p.update(kind="net", title=f"{host}拉不到{uh}的流",
                         advice=f"{host}连不上{uh}的 8554 端口。检查{uh}的防火墙有没有放行 8554，"
                                f"以及两边有没有开 VPN（TUN 模式要放行局域网 192.168.0.0/16）。")
            elif n.get("via") == "ffmpeg":
                p.update(kind="transcode", title=f"{host}上转码失败", fix="restart",
                         advice=f"ffmpeg 转码出错了。自动修复会重启{host}的 go2rtc；还不行打开它的 go2rtc 网页看 Log 页。")
            else:
                p.update(kind="relay", title=f"{host}拉不到{uh}的流",
                         advice=f"{uh}那边的流是好的，{host}却拉不到。重启{host}的 go2rtc 试试，或者看它 Log 页的报错。")
        else:
            p.update(kind="fail", title=f"{host}的「{n['stream']}」出不来画面",
                     advice="打开它的 go2rtc 网页看 Log 页的报错。")
        return p
    return {"kind": "fail", "title": "出不来画面", "advice": "打开 go2rtc 网页看 Log 页的报错。",
            "err": "", "host": "路由器", "base": local, "fix": ""}


def _camh_homekit(c):
    """go2rtc 导出到 HomeKit 的配件 {流名: {name, paired, …}}。"""
    try:
        code, txt = _g2r_req(c["go2rtc"], "/api/homekit", timeout=6)
        j = json.loads(txt) if code == 200 else {}
        return j if isinstance(j, dict) else {}
    except Exception:
        return {}


def _camh_cams(c, hk, save=True):
    """要体检的摄像头。没设置过就用 go2rtc 导出到 HomeKit 的那几路,并记下来。"""
    cams = [x for x in (c.get("cams") or []) if isinstance(x, dict) and x.get("stream")]
    if not cams and hk:
        cams = [{"stream": k, "name": str((v or {}).get("name") or k)[:20], "on": True} for k, v in hk.items()]
        if save:
            raw = _read_json(CAMH_FILE, {})
            raw["cams"] = cams
            _write_json(CAMH_FILE, raw)
    return cams


def _camh_fix(p, c, done):
    """按问题自动修一次,返回做了什么(没做返回空)。done:这轮已经重启过的 go2rtc。"""
    base = p.get("base") or ""
    if p.get("fix") == "restart" and base and base not in done:
        done.add(base)
        log(f"[摄像头] {p['title']},重启 {p['host']} 的 go2rtc")
        _g2r_restart(base)
        return f"重启了{p['host']}的 go2rtc"
    if p.get("fix") == "init" and base not in done:
        done.add(base)
        log("[摄像头] go2rtc 没在运行,重启服务")
        if _g2r_init_restart(base):
            return "重启了路由器上的 go2rtc 服务"
    return ""


def _camh_nodes_out(nodes, p, hk_state):
    """给 App 画链路:上游在前,最后是家庭 App。state: ok / fail / down / skip。"""
    out = []
    bad_leaf = p is not None and p["kind"] in ("mi_auth", "cam_offline")
    for n in reversed(nodes):
        k = n.get("k")
        lf = n.get("leaf")
        if lf:
            ls = "ok" if k == "ok" else ("fail" if (bad_leaf and k == "fail") else "skip")
            out.append({"role": lf["kind"], "host": "米家" if lf["kind"] == "mi" else "摄像头",
                        "detail": lf["ip"], "state": ls, "err": n.get("err", "") if ls == "fail" else "",
                        "base": ""})
            k = "skip" if (bad_leaf and k == "fail") else k
        role = "transcode" if n.get("via") == "ffmpeg" and not lf else "g2r"
        out.append({"role": role, "host": n["host"], "detail": n["stream"],
                    "state": {"ok": "ok", "fail": "fail", "down": "down", "missing": "fail"}.get(k, "skip"),
                    "err": n.get("err", "") if k in ("fail", "down", "missing") else "", "base": n["base"]})
    out.append({"role": "homekit", "host": "家庭 App", "detail": "", "state": hk_state, "err": "", "base": ""})
    return out


def _camh_msg(cam, p):
    lines = [f"{cam['name']}看不了：{p['title']}", p["advice"]]
    if p.get("tried"):
        lines.append(p["tried"])
    if p["kind"] == "mi_auth":
        lines.append("处理：打开路由管家 → 任务页「摄像头体检」→ 重新登录米家")
    return "\n".join(x for x in lines if x)


def _camh_push(c, st, text):
    if _in_quiet(c):
        st["pending"] = (st.get("pending") or [])[-9:] + [f"{datetime.now():%H:%M} {text}"]
        log(f"[摄像头] 免打扰时段,稍后推送:{text.splitlines()[0]}")
        return
    ch = _camh_channels(c)
    if ch:
        threading.Thread(target=send_to, args=(ch, "摄像头体检", text), kwargs={"source": "camera"}, daemon=True).start()


def _camh_hist(sc, kind, text):
    sc["history"] = ([{"at": f"{datetime.now():%Y-%m-%d %H:%M:%S}", "kind": kind, "text": text}]
                     + (sc.get("history") or []))[:CAMH_HIST_MAX]


def _camh_run(c, auto=True, only=None):
    """体检一轮。auto=True 是定时体检(会推送);手动体检只修不推(你正看着 App)。"""
    with _camh_lock:
        st = _camh_state()
        hk = _camh_homekit(c)
        cams = [x for x in _camh_cams(c, hk) if x.get("on", True)]
        done = set()
        recheck = False
        ts = time.time()
        now_s = f"{datetime.now():%Y-%m-%d %H:%M:%S}"
        for cam in cams:
            sid = cam["stream"]
            if only and sid != only:
                continue
            sc = st["cams"].get(sid) or {}
            prev = sc.get("chain")
            nodes, p = _camh_diagnose(sid, c, prev)
            first, fixed = p, ""
            if p and c.get("auto_fix") and p.get("fix") and not sc.get("fix_tried"):
                did = _camh_fix(p, c, done)
                if did:
                    nodes, p = _camh_diagnose(sid, c, prev)
                    if p is None:
                        fixed = did
                    else:
                        p["tried"] = f"已经自动{did}，没用。"
                        sc["fix_tried"] = True
            hk_state = "skip"
            if p is None:
                info = hk.get(sid)
                hk_state = "ok"
                if isinstance(info, dict) and not info.get("paired"):
                    code = info.get("setup_code") or ""
                    hk_state = "fail"
                    p = {"kind": "hk_unpaired", "title": "HomeKit 里还没配对", "err": "", "fix": "",
                         "host": "路由器", "base": c["go2rtc"],
                         "advice": "画面是好的，但 go2rtc 显示这台没有配对，家庭 App 里看不到。"
                                   f"在家庭 App 里添加配件{('，配对码 ' + code) if code else ''}。"}
            sc.update(name=cam["name"], checked=now_s, problem=p, nodes=_camh_nodes_out(nodes, p, hk_state))
            if all(n["reach"] for n in nodes):
                sc["chain"] = _camh_chain_mem(nodes)
            mi = next((n["base"] for n in nodes if n.get("leaf") and n["leaf"]["kind"] == "mi"), "")
            if mi:
                sc["mi_base"] = mi
            if p is None:
                if fixed:
                    _camh_hist(sc, "fixed", f"{first['title']}，{fixed}，恢复了")
                    if c.get("notify_fixed") and not sc.get("notified"):
                        _camh_push(c, st, f"{cam['name']}刚才看不了（{first['title']}），已经自动修好：{fixed}。")
                if sc.get("ok") is False:
                    if not fixed:
                        _camh_hist(sc, "up", "恢复正常")
                    if sc.get("notified"):
                        _camh_push(c, st, f"{cam['name']}恢复正常了" + (f"（{fixed}）" if fixed else "") + "。")
                if sc.get("ok") is not True:
                    sc["since"] = now_s
                sc.update(ok=True, fails=0, notified=False, fix_tried=False)
            else:
                if sc.get("ok") is not False:
                    sc["since"] = now_s
                    _camh_hist(sc, "down", p["title"])
                sc["ok"] = False
                sc["fails"] = int(sc.get("fails") or 0) + 1
                if auto:
                    if sc["fails"] < 2 and not p.get("tried"):
                        recheck = True                # 先别推:1 分钟后再查一次,防止偶尔抽风
                    elif not sc.get("notified"):
                        _camh_push(c, st, _camh_msg(cam, p))
                        sc["notified"], sc["reminded"] = True, ts
                    elif c.get("remind_h") and ts - float(sc.get("reminded") or 0) >= c["remind_h"] * 3600:
                        _camh_push(c, st, "还没好 · " + _camh_msg(cam, p))
                        sc["reminded"] = ts
            st["cams"][sid] = sc
        keep = {x["stream"] for x in (c.get("cams") or []) if isinstance(x, dict)} or {x["stream"] for x in cams}
        st["cams"] = {k: v for k, v in st["cams"].items() if k in keep}
        st["last_run"] = ts
        st["recheck_at"] = ts + 60 if recheck else 0
        _camh_state_save(st)
        return st


def _camh_loop():
    time.sleep(90)
    while True:
        try:
            c = _camh_cfg()
            st = _camh_state()
            if st.get("pending") and not _in_quiet(c):
                ch = _camh_channels(c)
                if ch:
                    send_to(ch, "摄像头体检", "免打扰期间的消息：\n" + "\n\n".join(st["pending"]), source="camera")
                st["pending"] = []
                _camh_state_save(st)
            if c.get("on"):
                now = time.time()
                iv = int(c.get("interval") or 10) * 60
                due = now - float(st.get("last_run") or 0) >= iv
                if st.get("recheck_at") and now >= float(st["recheck_at"]):
                    due = True
                if due and not _camh_lock.locked():
                    _camh_run(c, auto=True)
        except Exception as e:
            log(f"[摄像头] 体检出错: {e}")
        time.sleep(20)


def camhealth_status(data):
    c = _camh_cfg()
    st = _camh_state()
    hk = _camh_homekit(c)
    cams = _camh_cams(c, hk, save=False)
    out = []
    for cam in cams:
        sc = st["cams"].get(cam["stream"]) or {}
        out.append({"stream": cam["stream"], "name": cam.get("name") or cam["stream"], "on": cam.get("on", True),
                    "ok": sc.get("ok"), "checked": sc.get("checked"), "since": sc.get("since"),
                    "problem": sc.get("problem"), "nodes": sc.get("nodes") or [],
                    "history": (sc.get("history") or [])[:20]})
    avail = [{"stream": k, "name": str((v or {}).get("name") or k), "paired": int((v or {}).get("paired") or 0)}
             for k, v in hk.items()]
    hosts = {}
    for sc in st["cams"].values():
        for n in sc.get("nodes") or []:
            ip = urlsplit(n.get("base") or "").hostname or ""
            if n.get("base") and n["base"].rstrip("/") != c["go2rtc"].rstrip("/") and _CAMH_IP.match(ip):
                hosts[ip] = (c.get("hosts") or {}).get(ip, "")
    cfg = {k: c[k] for k in ("on", "interval", "auto_fix", "notify_fixed", "remind_h",
                             "quiet", "quiet_from", "quiet_to", "go2rtc")}
    cfg["channels"] = _camh_channels(c)
    cfg["cams"] = [{"stream": x["stream"], "name": x.get("name") or x["stream"], "on": bool(x.get("on", True))}
                   for x in cams]
    cfg["hosts"] = [{"ip": ip, "name": nm} for ip, nm in sorted(hosts.items())]
    return {"cfg": cfg, "cams": out, "available": avail, "channels": channels_list()["channels"],
            "running": _camh_lock.locked(), "go2rtc_ok": _g2r_alive(c["go2rtc"]),
            "last_run": datetime.fromtimestamp(st["last_run"]).strftime("%Y-%m-%d %H:%M:%S") if st.get("last_run") else ""}


def camhealth_save(data):
    raw = _read_json(CAMH_FILE, {})
    for k in ("on", "auto_fix", "notify_fixed", "quiet"):
        if k in data:
            raw[k] = bool(data[k])
    if "interval" in data:
        v = int(data["interval"] or 10)
        raw["interval"] = v if v in CAMH_INTERVALS else 10
    if "remind_h" in data:
        raw["remind_h"] = max(0, min(168, int(data["remind_h"] or 0)))
    for k in ("quiet_from", "quiet_to"):
        v = str(data.get(k) or "")
        if re.fullmatch(r"\d{1,2}:\d{2}", v):
            raw[k] = v
    if isinstance(data.get("channels"), list):
        raw["channels"] = [str(x)[:80] for x in data["channels"]][:10]
    if isinstance(data.get("cams"), list):
        cams = []
        for x in data["cams"][:12]:
            if isinstance(x, dict) and str(x.get("stream") or "").strip():
                sid = str(x["stream"]).strip()[:80]
                cams.append({"stream": sid, "name": str(x.get("name") or sid).strip()[:20] or sid,
                             "on": bool(x.get("on", True))})
        raw["cams"] = cams
    if isinstance(data.get("hosts"), list):
        hosts = {}
        for x in data["hosts"][:10]:
            ip, nm = str((x or {}).get("ip") or ""), str((x or {}).get("name") or "").strip()[:20]
            if _CAMH_IP.match(ip) and nm:
                hosts[ip] = nm
        raw["hosts"] = hosts
    if "go2rtc" in data:
        b = str(data["go2rtc"] or "").strip().rstrip("/")
        if not _camh_base_ok(b):
            raise ApiError("go2rtc 地址要写成 http://内网IP:1984")
        raw["go2rtc"] = b
    _write_json(CAMH_FILE, raw)
    return camhealth_status({})


def _camh_wait_idle(sec=150):
    end = time.time() + sec
    while _camh_lock.locked() and time.time() < end:
        time.sleep(0.5)


def camhealth_check(data):
    c = _camh_cfg()
    _camh_wait_idle()
    _camh_run(c, auto=False, only=str(data.get("stream") or "") or None)
    r = camhealth_status({})
    bad = [x for x in r["cams"] if x["on"] and x["ok"] is False]
    r["msg"] = "都正常" if not bad else "；".join(f"{x['name']}：{(x.get('problem') or {}).get('title', '有问题')}"
                                                 for x in bad)
    return r


def camhealth_restart(data):
    c = _camh_cfg()
    base = str(data.get("base") or "").strip().rstrip("/")
    if not _camh_base_ok(base):
        raise ApiError("go2rtc 地址不对")
    _camh_wait_idle()
    with _camh_lock:
        if base == c["go2rtc"].rstrip("/") and not _g2r_alive(base):
            ok = _g2r_init_restart(base)
        else:
            ok = _g2r_restart(base)
    if not ok:
        raise ApiError("重启后 25 秒还没起来，过一会儿再体检看看")
    log(f"[摄像头] App 里手动重启了 {base} 的 go2rtc")
    return camhealth_check({})


def _camh_mi_base(c):
    for sc in _camh_state()["cams"].values():
        b = sc.get("mi_base")
        if b and _camh_base_ok(b):
            return b
    return c["go2rtc"].rstrip("/")


_MI_ERR = {70016: "账号或密码不对（小米返回 70016）。账号可以直接填小米 ID（纯数字）",
           87001: "图片验证码不对", 70014: "验证码不对或已过期", 70022: "登录太频繁，过一会儿再试"}


def _camh_mi_err(txt, code):
    m = re.search(r'"code"\s*:\s*(\d+)', txt or "")
    if m and int(m.group(1)) in _MI_ERR:
        return _MI_ERR[int(m.group(1))]
    d = re.search(r'"desc(?:ription)?"\s*:\s*"([^"]+)"', txt or "")
    return "登录失败：" + (d.group(1) if d else (_camh_short(txt, 160) or f"HTTP {code}"))


def camhealth_mi_login(data):
    """在路由管家里重新登录米家:转给 go2rtc 的 /api/xiaomi。密码只用这一次,不保存。"""
    c = _camh_cfg()
    base = _camh_mi_base(c)
    step = "login"
    if str(data.get("captcha") or "").strip():
        step, form = "captcha", {"captcha": str(data["captcha"]).strip()[:20]}
    elif str(data.get("verify") or "").strip():
        step, form = "verify", {"verify": str(data["verify"]).strip()[:20]}
    else:
        u, pw = str(data.get("username") or "").strip(), str(data.get("password") or "")
        if not u or not pw:
            raise ApiError("填小米账号和密码")
        form = {"username": u[:80], "password": pw[:128]}
    try:
        code, txt = _g2r_req(base, "/api/xiaomi", method="POST", form=form, timeout=45)
    except Exception as e:
        if step != "login":
            raise ApiError("登录过程断了（go2rtc 重启过？），从头重新登录一次")
        raise ApiError(f"连不上 go2rtc（{base}）：{_camh_short(e, 120)}")
    if code == 401:
        try:
            j = json.loads(txt)
        except Exception:
            j = {}
        if j.get("captcha"):
            return {"need": "captcha", "image": j["captcha"], "msg": "小米要求输入图片里的验证码"}
        if j.get("verify_phone") or j.get("verify_email"):
            to = j.get("verify_phone") or j.get("verify_email")
            return {"need": "verify", "phone": j.get("verify_phone") or "", "email": j.get("verify_email") or "",
                    "msg": f"小米发了验证码到 {to}"}
        raise ApiError("小米要求额外验证，但没说用什么方式。到 go2rtc 网页 Add → Xiaomi 里登录试试")
    if code != 200:
        if step != "login" and ("wrong" in txt.lower() or code >= 500 and not txt.strip()):
            raise ApiError("登录过程断了，从头重新登录一次")
        raise ApiError(_camh_mi_err(txt, code))
    # 成功:新凭证 go2rtc 已经写进配置,但旧登录还缓存在它内存里,重启后才用新的
    log("[摄像头] 米家重新登录成功,重启 go2rtc 让它生效")
    _camh_wait_idle()
    with _camh_lock:
        _g2r_restart(base)
    st = _camh_state()
    for sc in st["cams"].values():
        sc["fix_tried"] = False
    _camh_state_save(st)
    r = camhealth_check({})
    bad = [x for x in r["cams"] if x["on"] and x["ok"] is False]
    r["done"] = True
    r["msg"] = ("登录成功，已重启 go2rtc，摄像头都正常了" if not bad else
                "登录成功，已重启 go2rtc。还有问题：" + r["msg"])
    return r


def camhealth_test(data):
    ch = _camh_channels(_camh_cfg())
    if not ch:
        raise ApiError("先选推送渠道")
    r = send_to(ch, "摄像头体检", "测试：小米云台看不了：米家登录过期了")
    bad = [x for x in r if not x["ok"]]
    if bad:
        raise ApiError("、".join(f"{x['name']}:{x['msg']}" for x in bad))
    return {"msg": f"已发到 {len(r)} 个渠道"}


# ---------- 小米账号登录凭据（passToken）：失效提醒 + 在 App 里/远程更新 ----------
# 小爱念消息、厨房人体检测都要用小米账号登录云端。passToken 过一段时间可能被小米作废
# （风控、改密码、退出所有设备）。这里：
#   1. 盯着 speak.py 的日志，一出现 Login failed 就推送提醒（12 小时内只提醒一次）；每 6 小时也主动查一次
#   2. mi.update：App 填新的 userId + passToken，当场试登录，成功才替换（走 MQTT，在外面也能更新）
#   3. mi.lock_kitchen：把厨房传感器的 IP 和设备密钥写进 speak.py，以后不用登录云端也能查

MI_TOKEN_DEFAULT = "/root/speaker/.mi.token"
MI_CFG_FILE = os.path.join(BASE_DIR, "mi_login.json")
_mi_lock = threading.Lock()


def _mi_cfg():
    c = _read_json(MI_CFG_FILE, {})
    return c if isinstance(c, dict) else {}


def _mi_token_path():
    return getattr(_g.get("_speak"), "MI_TOKEN_FILE", None) or MI_TOKEN_DEFAULT


def _mi_channels(c=None):
    r = _push_route("milogin")
    if r is not None:
        return r
    c = c if c is not None else _mi_cfg()
    if c.get("channels") is not None:
        return list(c["channels"])
    try:
        return _camh_channels(_camh_cfg())
    except Exception:
        return []


def _mi_set_state(ok, err="", source=""):
    with _mi_lock:
        c = _mi_cfg()
        was = c.get("state")
        c.update(state="ok" if ok else "bad", at=f"{datetime.now():%Y-%m-%d %H:%M}", err=str(err)[:200], source=source)
        if ok:
            c["ok_at"] = f"{datetime.now():%Y-%m-%d %H:%M}"
        elif was != "bad":
            c["bad_since"] = f"{datetime.now():%Y-%m-%d %H:%M}"
        tell_bad = (not ok) and (was != "bad" or time.time() - float(c.get("told_at") or 0) > 12 * 3600)
        tell_ok = ok and was == "bad"
        if tell_bad:
            c["told_at"] = time.time()
        if ok:
            c.pop("told_at", None)
        _write_json(MI_CFG_FILE, c)
    note = _mi_failopen(ok, c)
    ch = _mi_channels(c)
    if not ch:
        return
    try:
        if tell_bad and _mi_auto_will_try():
            log("[小米账号] 登录失效,有记住的账号密码,先自动重新登录,不急着推送")
            threading.Thread(target=_mi_auto_login, args=("登录失效",), daemon=True).start()
        elif tell_bad:
            log("[小米账号] 登录失效,推送提醒")
            send_to(ch, "⚠️ 小米账号登录失效", source="milogin", content=_mi_bad_text(err, note))
        elif tell_ok and source != "update":
            send_to(ch, "✅ 小米账号登录恢复了", "小爱念消息、厨房人体检测恢复正常" + (f"\n{note}" if note else ""), source="milogin")
    except Exception as e:
        log(f"[小米账号] 推送失败: {e}")


def _mi_failopen(ok, c=None):
    """厨房传感器只能走小米云端时:账号一失效就查不到有没有人,「有人才念」会一直当成没人、什么都不念。
    所以账号失效时临时改成「全部都念」,登录恢复后再改回「有人才念」。返回要附在提醒里的一句话。"""
    try:
        c = c if c is not None else _mi_cfg()
        need = c.get("failopen", True) is not False and not _mi_kitchen_info().get("local")
        if c.get("auto_sensor_off") and (ok or not need):
            # 登录恢复了 / 开关关掉了 / 传感器改成本地直连了:临时「全部都念」不再需要,改回「有人才念」
            # (以前开关关掉时直接 return,临时状态就一直卡着,2026-12-29 修)
            try:
                if speaker_status({}).get("sensor") is not True:
                    _speak_call({"cmd": "sensor_on"})
            finally:
                with _mi_lock:
                    c2 = _mi_cfg()
                    c2.pop("auto_sensor_off", None)
                    _write_json(MI_CFG_FILE, c2)
            log("[小米账号] 不用临时「全部都念」了,改回「有人才念」")
            return "已改回「有人才念」。"
        if not need:
            return ""
        if not ok and not c.get("auto_sensor_off"):
            st = speaker_status({})
            if st.get("sensor") is True:
                _speak_call({"cmd": "sensor_off"})
                with _mi_lock:
                    c2 = _mi_cfg()
                    c2["auto_sensor_off"] = True
                    _write_json(MI_CFG_FILE, c2)
                log("[小米账号] 失效:厨房查不到有没有人,临时改成「全部都念」")
                return "厨房查不到有没有人，已临时改成「全部都念」，登录恢复后自动改回「有人才念」。"
    except Exception as e:
        log(f"[小米账号] 自动切换播报模式失败: {e}")
    return ""


def _mi_patch_log(sp):
    """包一层 speak.py 的 _log:看到 Login failed 就记下来并提醒。"""
    if sp is None:
        return
    cur = getattr(sp, "_log", None)
    if not callable(cur) or getattr(cur, "_rk_mi", False):
        return

    def inner(msg, *a, **kw):
        r = cur(msg, *a, **kw)
        try:
            t = str(msg)
            if "Login fail" in t or "验证码输入错误" in t or "70016" in t:
                threading.Thread(target=_mi_verify, args=(t,), daemon=True).start()
        except Exception:
            pass
        return r

    inner._rk_mi = True
    try:
        sp._log = inner
    except Exception:
        pass


_mi_verify_at = [0.0]


def _mi_verify(t):
    """日志里出现登录失败:先自己重查一遍(小爱 + 米家设备两部分,失败会用 passToken 重登再试),
    重查也不行才算失效、推送提醒;偶尔一次失败、重登就好的不打扰你。2 分钟内只重查一次。"""
    if time.time() - _mi_verify_at[0] < 120:
        return
    _mi_verify_at[0] = time.time()
    try:
        time.sleep(3)
        if _mi_check_now() is None:
            log(f"[小米账号] 重查也登录不上,算失效(起因:{t[:120]})")
        else:
            log("[小米账号] 刚才有一次登录失败,重查正常,不提醒")
    except Exception as e:
        _mi_set_state(False, f"{t[:150]}（重查出错:{e}）", "日志")


# ---- passToken 历史：每次换 passToken（小米轮换、App 更新、路由器自己登录）都记下来，最多 6 个 ----
# 现在这个登不上时，先拿历史里的挨个试一次（10 分钟最多试一轮，免得触发风控），有能用的就换回去。
# 诊断里也列出来：哪个是什么时候、因为什么换上的，现在还能不能登，方便查到底是谁把它弄失效的。
MI_HIST_MAX = 6
_mi_hist_tried = {"t": 0.0}


def _mi_fp(t):
    """passToken 的指纹（不显示本身）"""
    import hashlib
    t = str(t or "")
    return ("#" + hashlib.sha1(t.encode()).hexdigest()[:6]) if t else "无"


def _mi_hist_path():
    return _mi_token_path() + ".hist"


def _mi_hist():
    h = _read_json(_mi_hist_path(), [])
    return h if isinstance(h, list) else []


def _mi_hist_add(tok, src):
    try:
        if not isinstance(tok, dict) or not tok.get("passToken"):
            return
        pt = str(tok["passToken"])
        h = _mi_hist()
        if h and h[-1].get("passToken") == pt:
            return
        prev = h[-1].get("passToken") if h else ""
        h = [x for x in h if x.get("passToken") != pt]
        h.append({"passToken": pt, "deviceId": str(tok.get("deviceId") or ""), "userId": str(tok.get("userId") or ""),
                  "at": f"{datetime.now():%Y-%m-%d %H:%M:%S}", "src": src})
        _write_json(_mi_hist_path(), h[-MI_HIST_MAX:])
        if prev:
            log(f"[小米账号] passToken 换了 {_mi_fp(prev)} → {_mi_fp(pt)}（{src}）")
    except Exception:
        pass


async def _mi_try_hist(acc, sid, bad):
    """现在的 passToken 登不上：拿历史里别的挨个试，能登就写回凭据文件和备份，回 True"""
    if time.time() - _mi_hist_tried["t"] < 600:
        return False
    _mi_hist_tried["t"] = time.time()
    path = _mi_token_path()
    cur = (_read_json(path, {}) or {}).get("passToken")
    tried = 0
    for x in reversed(_mi_hist()):
        pt = x.get("passToken")
        if not pt or pt in (bad, cur) or not x.get("userId"):
            continue
        tried += 1
        if tried > 4:
            break
        t = {k: x[k] for k in ("deviceId", "userId", "passToken") if x.get(k)}
        if not t.get("deviceId"):
            continue
        acc.token = dict(t)
        try:
            r = await acc._serviceLogin(f"serviceLogin?sid={sid}&_json=true")
        except Exception as e:
            log(f"[小米账号] 试历史里的 passToken {_mi_fp(pt)} 出错: {e}")
            continue
        code = r.get("code") if isinstance(r, dict) else None
        if code == 0:
            t = {k: acc.token[k] for k in ("deviceId", "userId", "passToken") if acc.token.get(k)}
            _write_json(path, dict(t))
            b = _read_json(path + ".bak", {}) or {}
            b.update(t)
            _write_json(path + ".bak", b)
            log(f"[小米账号] 现在的 passToken {_mi_fp(bad)} 登不上，历史里 {_mi_fp(pt)}（{x.get('at')} {x.get('src')}）还能用，已换回")
            return True
        log(f"[小米账号] 历史里的 passToken {_mi_fp(pt)}（{x.get('at')} {x.get('src')}）也登不上：code {code}")
    acc.token = None
    return False


def _mi_patch_lib():
    """修 miservice 的一个坑:云端令牌(serviceToken)过期时,它会把整个登录凭据连 passToken 一起扔掉,
    改用账号密码重新登录(路由器上基本都会失败,还容易触发小米风控),失败后再把 .mi.token 文件删掉。
    结果就是:passToken 明明还能用,却显示「登录失效」。
    这里改成:要重新登录时,先从 .mi.token.bak 把 passToken 拿回来,用它换新的 serviceToken;
    登录失败也不删文件。这个进程里 speak.py、电饭锅、检查都用同一个 miservice,改一处全都生效。"""
    try:
        import miservice
    except Exception:
        return
    MA = getattr(miservice, "MiAccount", None)
    if MA is None or getattr(MA, "_rk_patched", False):
        return
    orig_login = MA.login

    import asyncio as _aio
    _login_lock = threading.Lock()

    async def login(self, sid):
        # 同一时间只让一处登录(speak 的厨房检测、念消息、检查、来消息查厨房都可能同时要登录),
        # 免得几处拿着不同版本的凭据互相覆盖
        t0 = time.time()
        got = False
        while True:
            if _login_lock.acquire(blocking=False):
                got = True
                break
            if time.time() - t0 > 30:
                break
            await _aio.sleep(0.2)
        try:
            try:
                # 登录前先读文件里最新的凭据:长期运行的对象内存里可能还是你换之前的旧 passToken
                path = _mi_token_path()
                cur = _read_json(path, {}) or {}
                bak = _read_json(path + ".bak", {}) or {}
                mine = self.token if isinstance(self.token, dict) else {}
                if cur.get("passToken") and cur.get("passToken") != mine.get("passToken"):
                    self.token = dict(cur)
                    log(f"[小米账号] 登录前换成文件里最新的凭据({sid})")
                elif not mine.get("passToken") and bak.get("passToken") and bak.get("userId"):
                    self.token = {k: bak[k] for k in ("deviceId", "userId", "passToken") if bak.get(k)}
                    log(f"[小米账号] 重新登录:用备份里的 passToken 换新的令牌({sid})")
                elif mine and cur.get(sid) and mine.get(sid) != cur.get(sid):
                    self.token = dict(cur)         # 别处刚换过这个服务的令牌,直接用
            except Exception:
                pass
            before = (self.token or {}).get("passToken") if isinstance(self.token, dict) else None
            ok = await orig_login(self, sid)
            if not ok:
                try:
                    if await _mi_try_hist(self, sid, before):
                        ok = await orig_login(self, sid)
                except Exception as e:
                    log(f"[小米账号] 试历史 passToken 出错: {e}")
            try:
                if ok and isinstance(self.token, dict) and self.token.get("passToken"):
                    # 小米登录时可能发回新的 passToken:备份也跟着换,不然以后从备份恢复会用到作废的旧凭据
                    if self.token.get("passToken") != before:
                        log("[小米账号] 小米发回了新的 passToken,已同步到备份")
                        _mi_hist_add(self.token, f"登录 {sid} 时小米发回")
                    bakp = _mi_token_path() + ".bak"
                    b = _read_json(bakp, {}) or {}
                    if b.get("passToken") != self.token.get("passToken"):
                        b.update({k: self.token[k] for k in ("deviceId", "userId", "passToken") if self.token.get(k)})
                        _write_json(bakp, b)
                elif not ok:
                    log(f"[小米账号] 登录 {sid} 失败")
            except Exception:
                pass
            return ok
        finally:
            if got:
                try:
                    _login_lock.release()
                except Exception:
                    pass

    MA.login = login
    MA._rk_patched = True

    # 小米每次用 passToken 登录都会「轮换」:回应的 Cookie 里带一个新的 passToken,旧的几分钟后作废(code 70016)。
    # miservice 只读回应的 JSON,不读 Cookie,所以一直拿着要作废的旧值。这里把 Cookie 里的新 passToken 也存下来。
    orig_sl = getattr(MA, "_serviceLogin", None)
    if orig_sl is not None and not getattr(orig_sl, "_rk", False):
        def _jar_tok(self):
            jar = getattr(getattr(self, "session", None), "cookie_jar", None)
            v = ""
            try:
                for c in (jar or []):
                    if c.key == "passToken" and c.value and "EXPIRED" not in c.value.upper():
                        v = c.value
            except Exception:
                pass
            return v

        async def _serviceLogin(self, uri, data=None):
            before_jar = _jar_tok(self)
            resp = await orig_sl(self, uri, data)
            try:
                newtok = ""
                if isinstance(resp, dict) and resp.get("passToken"):
                    newtok = str(resp["passToken"])
                after_jar = _jar_tok(self)
                if after_jar and after_jar != before_jar:      # 只认这一次回应新种下的
                    newtok = after_jar
                ok = isinstance(resp, dict) and resp.get("code") == 0
                tok = self.token if isinstance(self.token, dict) else None
                if ok and tok is not None:
                    # 回应 JSON 里的和 Cookie 里的都记进历史：万一存错了，下次登不上还能从历史里找回能用的
                    jt = str(resp.get("passToken") or "")
                    if jt and jt != newtok:
                        _mi_hist_add(dict(tok, passToken=jt), "小米回应里的")
                if ok and newtok and tok is not None and newtok != tok.get("passToken"):
                    tok["passToken"] = newtok
                    path = _mi_token_path()
                    for fp in (path, path + ".bak"):
                        d = _read_json(fp, {}) or {}
                        if fp == path or d.get("userId") in (None, tok.get("userId")):
                            d.update({k: tok[k] for k in ("deviceId", "userId", "passToken") if tok.get(k)})
                            _write_json(fp, d)
                    log("[小米账号] 小米轮换了 passToken,已存下新的(凭据文件和备份)")
                    _mi_hist_add(tok, "小米轮换（Cookie）")
            except Exception as e:
                log(f"[小米账号] 存新 passToken 出错: {e}")
            return resp
        _serviceLogin._rk = True
        MA._serviceLogin = _serviceLogin
    TS = getattr(miservice, "MiTokenStore", None)
    if TS is not None and not getattr(TS, "_rk_patched", False):
        orig_save = TS.save_token

        def save_token(self, token=None):
            if token is None:              # 原来:登录失败就删掉 .mi.token。现在:留着,下次还能用 passToken
                return
            return orig_save(self, token)

        TS.save_token = save_token
        TS._rk_patched = True
    try:
        _mi_hist_add(_read_json(_mi_token_path(), {}) or _read_json(_mi_token_path() + ".bak", {}), "启动时已有的")
    except Exception:
        pass
    log("[小米账号] 已打补丁:令牌过期时用 passToken 自动续,不再丢掉登录凭据")


def _mi_check_now():
    """主动查一次:用 speak.py 自己的登录方式列一下音箱。第一次失败(令牌过期)会用 passToken 重登再试一次。"""
    sp = _g.get("_speak")
    if sp is None or not hasattr(sp, "_account"):
        raise ApiError("小爱模块没加载")
    import asyncio
    _mi_patch_lib()

    did = str(getattr(sp, "OCCUPY_DID", "") or "")
    need_io = bool(did) and not _mi_kitchen_info().get("local")

    async def run():
        from aiohttp import ClientSession
        from miservice import MiNAService, MiIOService
        async with ClientSession() as s:
            devs = await MiNAService(sp._account(s)).device_list()
            if not isinstance(devs, list):
                raise RuntimeError(f"小爱那部分返回不对:{str(devs)[:80]}")
            if need_io:       # 厨房传感器走的是另一套登录(米家设备),也要查,不然会出现「小爱好了就报恢复、厨房其实还坏着」
                try:
                    if _kq["occ"] is None and callable(getattr(sp, "_find_occupy_iid", None)):
                        _kq["occ"] = sp._find_occupy_iid()
                    if _kq["occ"]:
                        (si, pi), _ = _kq["occ"]
                        await MiIOService(sp._account(s)).miot_get_props(did, [(si, pi)])
                    else:
                        await MiIOService(sp._account(s)).device_list()
                except Exception as e:
                    raise RuntimeError(f"小爱正常，但米家设备（厨房传感器）登录不上: {e}")
            return devs

    last = None
    for i in range(2):
        try:
            devs = asyncio.run(run())
            _mi_set_state(True, "", "检查")
            return [d.get("name") or d.get("alias") or "音箱" for d in devs]
        except Exception as e:
            last = e
            log(f"[小米账号] 检查第 {i + 1} 次失败: {e}")
            if i == 0:
                # 把过期的云端令牌清掉,只留 passToken,下一次强制用 passToken 重新换
                try:
                    bak = _read_json(_mi_token_path() + ".bak", {})
                    if bak.get("passToken"):
                        _write_json(_mi_token_path(), {k: bak[k] for k in ("deviceId", "userId", "passToken") if bak.get(k)})
                except Exception:
                    pass
                time.sleep(1)
    _mi_set_state(False, str(last), "检查")
    return None


KITCHEN_POLL_DEFAULT = 0      # 厨房传感器走云端:0 = 来消息时才查(默认);>0 = 每隔几秒查一次。原来 2 秒一次,一天 4 万多次,会被小米风控作废 passToken
KITCHEN_IDLE_POLL = 3600      # 「来消息时才查」时,speak.py 自己的定时查询放慢到 1 小时一次(基本不动)
_kpoll_last = None
_kq = {"occ": None, "at": 0, "val": None, "ok_at": 0, "ok_val": None}
_kdec = []          # 最近 20 条消息的播报判断(诊断里看)


def _kdec_add(line):
    _kdec.insert(0, f"{datetime.now():%m-%d %H:%M:%S} {line}")
    del _kdec[20:]


def _mode_on(v):
    """speak.py 的传感器模式可能是 "on"/"off"、True/False 或 1/0,统一成「是不是有人才念」"""
    if isinstance(v, bool):
        return v
    if isinstance(v, (int, float)):
        return v == 1
    return str(v or "").strip().lower() in ("on", "true", "1", "yes", "sensor", "有人才念", "传感器模式开")


def _kitchen_poll_cfg(c=None):
    c = c if c is not None else _mi_cfg()
    v = c.get("kitchen_poll", KITCHEN_POLL_DEFAULT)
    try:
        v = int(v)
    except Exception:
        v = KITCHEN_POLL_DEFAULT
    return 0 if v <= 0 else max(5, min(600, v))


def _kitchen_now(sp):
    """现查一次厨房 AInice 有没有人(走小米云端)。返回 True/False,查不到返回 None。几秒内连着来的消息共用一次结果。"""
    if time.time() - _kq["at"] < 10 and _kq["val"] is not None:
        return _kq["val"]
    did = str(getattr(sp, "OCCUPY_DID", "") or "")
    if not did or not hasattr(sp, "_account"):
        return None
    if _kq["occ"] is None:
        f = getattr(sp, "_find_occupy_iid", None)
        if not callable(f):
            return None
        _kq["occ"] = f()                      # ((siid, piid), 无人时的值)
    (siid, piid), nobody = _kq["occ"]
    import asyncio
    box = {}

    def run():
        async def q():
            from aiohttp import ClientSession
            from miservice import MiIOService
            async with ClientSession() as s:
                return (await MiIOService(sp._account(s)).miot_get_props(did, [(siid, piid)]))[0]
        try:
            box["v"] = asyncio.run(q())
        except Exception as e:
            box["e"] = e
    t = threading.Thread(target=run, daemon=True)
    t.start()
    t.join(8)
    if "v" not in box:
        log(f"[厨房] 来消息时查厨房没查到: {box.get('e') or '超时'}")
        return None
    val = box["v"] != nobody
    _kq.update(at=time.time(), val=val, ok_at=time.time(), ok_val=val)
    return val


def _kitchen_patch(sp):
    """来消息时先现查一次厨房有没有人,按结果开 / 关播报开关,再交给 speak.py 处理。
    这样不用一直轮询云端,查到的就是来消息那一刻的状态,不会漏念。"""
    if sp is None or getattr(sp, "_rk_kitchen_patched", False) or not callable(getattr(sp, "enqueue", None)):
        return
    orig = sp.enqueue

    def enqueue(*a, **kw):
        try:
            # App 里自己打字发的(bypass)只绕过总开关,「有人才念」照样要查厨房(App 那边就是这么写的:不单独开后门)
            if (_kitchen_poll_cfg() == 0 and _master_on() and getattr(_speak_local, "src", "") != "家庭看板"
                    and not _mi_kitchen_info().get("local") and _mi_cfg().get("state") != "bad"):
                ms = ""
                try:     # 这条消息自己指定了 sensor=on / off 的,以它为准
                    import inspect
                    f0 = orig
                    while hasattr(f0, "_rk_orig"):
                        f0 = f0._rk_orig
                    ba = inspect.signature(f0).bind_partial(*a, **kw)
                    ms = str(ba.arguments.get("sensor") or "")
                except Exception:
                    ms = str(kw.get("sensor") or "")
                gm = getattr(sp, "get_sensor_mode", None)
                mode = gm() if callable(gm) else "on"
                rs = getattr(sp, "_read_switch", None)
                cur = None
                try:
                    cur = rs()[0] if callable(rs) else None
                except Exception:
                    pass
                if ms == "on" or (ms != "off" and _mode_on(mode)):
                    present = _kitchen_now(sp)
                    how = "现查"
                    if present is None:                 # 没查到:马上再查一次
                        _kq["at"] = 0
                        present = _kitchen_now(sp)
                        how = "重查"
                    if present is None and _kq.get("ok_val") is not None and time.time() - _kq.get("ok_at", 0) < 600:
                        present, how = _kq["ok_val"], "用 10 分钟内上次查到的"
                    if present is not None:
                        if cur != present:
                            ss = getattr(sp, "set_switch", None)
                            if callable(ss):
                                ss(present, by="来消息时查到厨房" + ("有人" if present else "没人"))
                            else:
                                _speak_call({"cmd": "on" if present else "off"})
                        _kdec_add(f"有人才念 · {how}:厨房{'有人' if present else '没人'} → {'念' if present else '不念'}"
                                  f"(开关 {cur}→{present})")
                    else:
                        _kdec_add(f"有人才念 · 查不到厨房,开关照旧({cur})→ {'会念' if cur else '不念'}")
                else:
                    _kdec_add(f"{'这条指定照念' if ms == 'off' else '全部都念'}(模式 {mode!r})→ 念")
            elif _kitchen_poll_cfg() == 0:
                _kdec_add("没查厨房:" + ("总开关关着" if not _master_on()
                          else "家庭看板的留言" if getattr(_speak_local, "src", "") == "家庭看板" else "传感器本地直连" if _mi_kitchen_info().get("local") else "小米登录失效中"))
        except Exception as e:
            log(f"[厨房] 来消息时查厨房出错: {e}")
        return orig(*a, **kw)
    enqueue._rk_orig = orig
    sp.enqueue = enqueue
    sp._rk_kitchen_patched = True


def _mi_apply_poll(sp=None):
    """把厨房传感器的云端查询间隔改成 App 里设的值;登录失效期间放慢到 5 分钟,免得一直拿坏凭据去撞登录。"""
    global _kpoll_last
    sp = sp or _g.get("_speak")
    if sp is None or not hasattr(sp, "CLOUD_POLL_SEC"):
        return
    c = _mi_cfg()
    want = _kitchen_poll_cfg(c) or KITCHEN_IDLE_POLL
    if c.get("state") == "bad":
        want = max(want, 300)
    if getattr(sp, "CLOUD_POLL_SEC", None) != want:
        sp.CLOUD_POLL_SEC = want
        if _kpoll_last != want:
            log("[厨房] 改成来消息时才查云端" if want == KITCHEN_IDLE_POLL and c.get("state") != "bad" else
                f"[厨房] 云端查询间隔改成 {want} 秒" + ("(小米登录失效,先放慢)" if c.get("state") == "bad" else ""))
        _kpoll_last = want


def _mi_loop():
    time.sleep(20)
    last = 0
    while True:
        try:
            _mi_patch_log(_g.get("_speak"))
            _mi_patch_tts(_g.get("_speak"))
            _mi_patch_lib()
            _mi_apply_poll()
            _kitchen_patch(_g.get("_speak"))
            if not _mi_local_cfg().get("token") and not _mi_local_cfg().get("tried"):
                c0 = _mi_local_cfg()
                c0["tried"] = True
                _write_json(MI_LOCAL_FILE, c0)
                try:
                    mi_local_detect({})
                except Exception as e:
                    log(f"[音箱] 本地念:自动查找没成功:{e}")
            if time.time() - last > 6 * 3600:
                last = time.time()
                _mi_check_now()
        except Exception as e:
            log(f"[小米账号] 检查出错: {e}")
        time.sleep(60)


def _mi_mask(uid):
    uid = str(uid or "")
    return uid[:3] + "***" + uid[-2:] if len(uid) > 5 else ("***" if uid else "")


def _mi_kitchen_info():
    sp = _g.get("_speak")
    if sp is None:
        return {"loaded": False}
    return {"loaded": True, "did": any(re.match(r"^(OCCUPY|AINICE|KITCHEN)\w*DID$", k) and getattr(sp, k, None) for k in dir(sp)),
            "local": bool(getattr(sp, "OCCUPY_IP", "") and getattr(sp, "OCCUPY_TOKEN", "")),
            "ip": getattr(sp, "OCCUPY_IP", "") or ""}


def mi_status(data):
    c = _mi_cfg()
    tok = _read_json(_mi_token_path() + ".bak", {}) or _read_json(_mi_token_path(), {})
    return {"state": c.get("state") or "unknown", "at": c.get("at") or "", "err": c.get("err") or "",
            "source": c.get("source") or "", "user": _mi_mask(tok.get("userId")),
            "failopen": c.get("failopen", True) is not False, "auto_sensor_off": bool(c.get("auto_sensor_off")),
            "kitchen_poll": _kitchen_poll_cfg(c),
            "has_token": bool(tok.get("passToken")), "channels": _mi_channels(c), "auto": mi_auto_status({}),
            "all_channels": channels_list()["channels"], "kitchen": _mi_kitchen_info(),
            "local": {k: v for k, v in _mi_local_cfg().items() if k != "token"} | {"ready": bool(_mi_local_cfg().get("token"))}}


def mi_save(data):
    with _mi_lock:
        c = _mi_cfg()
        if isinstance(data.get("channels"), list):
            c["channels"] = [str(x) for x in data["channels"]][:10]
        if "failopen" in data:
            c["failopen"] = bool(data["failopen"])
        if "kitchen_poll" in data:
            c["kitchen_poll"] = _kitchen_poll_cfg({"kitchen_poll": data["kitchen_poll"]})
        _write_json(MI_CFG_FILE, c)
    _mi_apply_poll()
    if "failopen" in data:
        _mi_failopen(_mi_cfg().get("state") != "bad")
    return mi_status({})


# ---- 让路由器自己用账号密码登录小米(发给路由器本人的 passToken,不会因为「换设备用」被作废) ----
# 流程:mi.pw_start 交账号密码 → 小米要验证就返回验证页地址(App 打开,收短信验证)/ 或图形验证码 →
#       mi.pw_finish 用同一个会话再登录一次,拿到 passToken → 交给 mi_update 存好、测好。
# 密码只在这一步用,不写文件、不写日志。设备号用固定的那个(app_device_id)。
_mi_pw = {}
_mi_pw_lock = threading.Lock()      # 不能用 _mi_lock:成功后要调 mi_update,它自己会拿 _mi_lock
MI_UA = "APP/com.xiaomi.mihome APPV/6.0.103 iosPassportSDK/3.9.0 iOS/14.4 miHSTS"


def _mi_app_did():
    import random, string
    mc = _mi_cfg()
    if not mc.get("app_device_id"):
        mc["app_device_id"] = "".join(random.choices(string.ascii_uppercase + string.digits, k=16))
        _write_json(MI_CFG_FILE, mc)
    return mc["app_device_id"]


def _mi_http(method, url, cookies, data=None):
    """发一个小米账号的请求,返回 (json, 回应里新种的 cookie)。"""
    import asyncio
    box = {}

    async def go():
        from aiohttp import ClientSession
        async with ClientSession() as s:
            async with s.request(method, url, data=data, cookies=cookies,
                                 headers={"User-Agent": MI_UA}, allow_redirects=False) as r:
                raw = await r.read()
                got = {k: m.value for k, m in r.cookies.items() if m.value and "EXPIRED" not in m.value.upper()}
                if url.endswith(".jpg") or "getCode" in url or r.headers.get("Content-Type", "").startswith("image"):
                    return {"_image": raw}, got
                txt = raw.decode("utf-8", errors="replace")
                txt = txt[txt.find("{"):] if "{" in txt else "{}"
                return json.loads(txt), got

    def run():
        try:
            box["r"] = asyncio.run(go())
        except Exception as e:
            box["e"] = e
    t = threading.Thread(target=run, daemon=True)
    t.start()
    t.join(25)
    if "r" not in box:
        raise ApiError(f"连小米账号服务器出错:{box.get('e') or '超时'}")
    return box["r"]


def _mi_pw_result(resp, ck):
    """看 serviceLoginAuth2 / serviceLogin 的回应:成功 / 要验证 / 要图形码 / 失败"""
    st = _mi_pw
    st["cookies"].update(ck)
    for k in ("userId", "passToken", "cUserId"):
        if resp.get(k):
            st["cookies"][k] = str(resp[k])
    code = resp.get("code")
    tok = st["cookies"].get("passToken") or resp.get("passToken")
    uid = str(st["cookies"].get("userId") or resp.get("userId") or "")
    if code == 0 and tok and uid and (resp.get("location") or resp.get("ssecurity")):
        st.clear()
        r = mi_update({"user_id": uid, "pass_token": tok, "device_id": _mi_app_did(), "_src": "pw"})
        log("[小米账号] 路由器自己登录成功,已换上它自己的 passToken")
        return dict(r, done=True, msg="路由器自己登录成功 ✅")
    nurl = resp.get("notificationUrl")
    if nurl:
        if nurl.startswith("/"):
            nurl = "https://account.xiaomi.com" + nurl
        try:
            how = _mi_identity_send(nurl)
            log(f"[小米账号] 小米要验证身份,路由器已经让小米发验证码({how})")
            return {"need_sms": True, "msg": f"小米给你{how}发了验证码。填到下面，或者让快捷指令自动转给路由器"}
        except Exception as e:
            log(f"[小米账号] 路由器自己发验证码没成功,改用验证页: {e}")
        st["stage"] = "verify"
        log(f"[小米账号] 路由器登录要验证身份(code {code})")
        return {"need_verify": True, "url": nurl,
                "msg": "小米要验证身份：在打开的页面里按提示收短信验证码，完成后点「验证完成」"}
    curl = resp.get("captchaUrl")
    if curl:
        if curl.startswith("/"):
            curl = "https://account.xiaomi.com" + curl
        img, ck2 = _mi_http("GET", curl, st["cookies"])
        st["cookies"].update(ck2)
        st["stage"] = "captcha"
        import base64
        log(f"[小米账号] 路由器登录要图形验证码(code {code})")
        return {"need_captcha": True, "image": base64.b64encode(img.get("_image") or b"").decode(),
                "msg": "小米要图形验证码：看图填上再点登录"}
    desc = resp.get("desc") or resp.get("description") or ""
    log(f"[小米账号] 路由器登录没成功: code {code} {desc}")
    if code == 70016:
        raise ApiError("账号或密码不对（账号可以填手机号、邮箱或小米 ID）")
    if code == 87001:
        raise ApiError("图形验证码不对，重新看图再填")
    raise ApiError(f"小米返回 code {code} {desc}".strip())


def mi_pw_start(data):
    import hashlib
    user = str(data.get("user") or "").strip()
    pwd = str(data.get("password") or "")
    if data.get("saved") or (not pwd and not user):
        cr = _mi_cred_load()
        if not cr:
            raise ApiError("路由器上没有记住的小米账号密码")
        user, pwd = cr["user"], cr["password"]
    elif data.get("remember") and user and pwd:
        _mi_cred_write(user, pwd)
    if not user or not pwd:
        raise ApiError("账号和密码都要填")
    with _mi_pw_lock:
        did = _mi_app_did()
        if data.get("captcha") and _mi_pw.get("stage") == "captcha":
            ck = dict(_mi_pw["cookies"])
            sign = _mi_pw.get("sign", {})
        else:
            _mi_pw.clear()
            ck = {"sdkVersion": "3.9", "deviceId": did}
            r1, c1 = _mi_http("GET", "https://account.xiaomi.com/pass/serviceLogin?sid=micoapi&_json=true", ck)
            ck.update(c1)
            sign = {k: r1.get(k) or "" for k in ("_sign", "qs", "callback", "sid")}
            _mi_pw.update(cookies=ck, sign=sign, at=time.time())
        form = {"_json": "true", "user": user, "hash": hashlib.md5(pwd.encode()).hexdigest().upper(),
                "sid": sign.get("sid") or "micoapi", "qs": sign.get("qs") or "%3Fsid%3Dmicoapi",
                "_sign": sign.get("_sign") or "", "callback": sign.get("callback") or "https://api.mina.mi.com/sts"}
        if data.get("captcha"):
            form["captCode"] = str(data["captcha"]).strip()
        _mi_pw.setdefault("cookies", ck)
        resp, c2 = _mi_http("POST", "https://account.xiaomi.com/pass/serviceLoginAuth2", ck, form)
        return _mi_pw_result(resp, c2)



# ---- 账号密码记在路由器 + 失效时自动重新登录(短信验证码由快捷指令经 MQTT 转发) ----
# 密码存在 /root 下只有 root 能读的文件里,做了简单混淆(不是加密:能登录路由器的人就能还原)。
# 自动登录流程:登录失效 → 用记住的账号密码登录 → 小米要验证就由路由器在同一个会话里让小米发短信 →
#   手机收到短信,快捷指令自动化把短信经 EMQX 发到 home/mi/sms → 路由器填进去 → 拿到新的 passToken。
MI_CRED_FILE = os.path.join(BASE_DIR, ".mi_cred.json")
TOPIC_MI_SMS = "home/mi/sms"
MI_AUTO_GAP = 1800          # 两次自动登录至少隔 30 分钟
MI_AUTO_DAY_SMS = 3         # 一天最多自动发 3 次验证码(小米一天最多 10 条)
_mi_auto = {"busy": False, "at": 0, "last": "", "last_at": "", "sms_day": "", "sms_n": 0}


def _mi_xor(b, key):
    k = (key or "rk").encode()
    return bytes(x ^ k[i % len(k)] for i, x in enumerate(b))


def _mi_cred_write(user, pwd):
    import base64
    d = {"user": user, "pw": base64.b64encode(_mi_xor(pwd.encode(), _mi_app_did())).decode(),
         "at": f"{datetime.now():%Y-%m-%d %H:%M}"}
    _write_json(MI_CRED_FILE, d)
    try:
        os.chmod(MI_CRED_FILE, 0o600)
    except Exception:
        pass
    log("[小米账号] 账号密码已记在路由器上(失效时自动重新登录)")


def _mi_cred_load():
    import base64
    d = _read_json(MI_CRED_FILE, {}) or {}
    if not d.get("user") or not d.get("pw"):
        return None
    try:
        return {"user": d["user"], "password": _mi_xor(base64.b64decode(d["pw"]), _mi_app_did()).decode(), "at": d.get("at", "")}
    except Exception:
        return None


def _mi_sms_key():
    with _mi_lock:
        c = _mi_cfg()
        if not c.get("sms_key"):
            import secrets
            c["sms_key"] = secrets.token_urlsafe(12)
            _write_json(MI_CFG_FILE, c)
        return c["sms_key"]


def _mi_auto_will_try():
    return bool(_mi_cred_load()) and _mi_cfg().get("auto_login", True) is not False and not _mi_auto["busy"] \
        and time.time() - _mi_auto["at"] > MI_AUTO_GAP


def _mi_bad_text(err, note="", extra=""):
    local_on = bool(_mi_local_cfg().get("on") and _mi_local_cfg().get("token"))
    kitchen_local = bool(_mi_kitchen_info().get("local"))
    hurt = []
    if not kitchen_local:
        hurt.append("厨房有没有人查不到了" + ("（会当成有人，消息照念）" if _mi_cfg().get("failopen", True) is not False else "（「有人才念」的消息不念了）"))
    if not local_on:
        hurt.append("小爱念消息用不了")
    hurt.append("喊话（播放录音）用不了")
    t = "影响：" + "；".join(hurt) + "。\n"
    if local_on:
        t += "念文字走本地，不受影响。\n"
    t += extra or ("打开路由管家 → 设置 → 小米账号 →「让路由器自己登录」重新登录一次（要在家里 Wi-Fi）。"
                   + ("" if _mi_cred_load() else "勾上「记住账号密码」，以后失效会自动重新登录。"))
    return t + f"\n原因：{str(err)[:100]}" + (f"\n{note}" if note else "")


def _mi_req(method, url, cookies, data=None):
    """小米账号请求,不跟跳转。返回 (状态码, 跳转地址, json 或 None, 新 cookie)"""
    import asyncio
    box = {}

    async def go():
        from aiohttp import ClientSession
        async with ClientSession() as s:
            hd = {"User-Agent": MI_UA}
            async with s.request(method, url, data=data, cookies=cookies, headers=hd, allow_redirects=False) as r:
                raw = (await r.read()).decode("utf-8", errors="replace")
                got = {k: m.value for k, m in r.cookies.items() if m.value and "EXPIRED" not in m.value.upper()}
                j = None
                if "{" in raw:
                    try:
                        j = json.loads(raw[raw.find("{"):])
                    except Exception:
                        j = None
                return r.status, r.headers.get("Location", ""), j, got

    def run():
        try:
            box["r"] = asyncio.run(go())
        except Exception as e:
            box["e"] = e
    t = threading.Thread(target=run, daemon=True)
    t.start()
    t.join(25)
    if "r" not in box:
        raise ApiError(f"连小米账号服务器出错:{box.get('e') or '超时'}")
    return box["r"]


def _mi_identity_send(nurl):
    """小米要验证身份:在路由器自己的会话里列出验证方式、让小米发验证码(优先短信)。返回「手机」/「邮箱」"""
    from urllib.parse import urlsplit, urlunsplit
    st = _mi_pw
    pu = urlsplit(nurl)
    if pu.scheme != "https" or pu.hostname != "account.xiaomi.com":
        raise RuntimeError("验证地址不对")
    ck = st.setdefault("cookies", {})
    _, _, _, c0 = _mi_req("GET", nurl, ck)
    ck.update(c0)
    code, _, j, c1 = _mi_req("GET", urlunsplit(pu._replace(path="/identity/list")), ck)
    ck.update(c1)
    sess = c1.get("identity_session") or ck.get("identity_session")
    if not sess or not isinstance(j, dict):
        raise RuntimeError(f"没拿到验证会话(HTTP {code})")
    opts = [o for o in (j.get("options") or [j.get("flag")]) if isinstance(o, int)]
    flag = 4 if 4 in opts else (8 if 8 in opts else None)
    if not flag:
        raise RuntimeError(f"小米给的验证方式不支持:{opts}")
    ch = "Phone" if flag == 4 else "Email"
    _, _, pj, c2 = _mi_req("GET", f"https://account.xiaomi.com/identity/auth/verify{ch}?_flag={flag}&_json=true",
                           dict(ck, identity_session=sess))
    ck.update(c2)
    _, _, sj, c3 = _mi_req("POST", f"https://account.xiaomi.com/identity/auth/send{ch}Ticket?_dc={int(time.time() * 1000)}",
                           dict(ck, identity_session=sess), {"_flag": flag, "retry": 0, "_json": "true", "icode": ""})
    ck.update(c3)
    if not isinstance(sj, dict) or sj.get("code") != 0:
        c = (sj or {}).get("code")
        if c == 87001:
            raise RuntimeError("小米发验证码前要图形验证码")
        raise RuntimeError(f"小米没发验证码(code {c} {(sj or {}).get('desc') or ''})")
    st.update(stage="sms", identity_session=sess, flag=flag, sms_at=time.time(), verify_url=nurl)
    return "手机" if flag == 4 else "邮箱"


def mi_sms_code(data):
    """把收到的验证码交给路由器,完成小米身份验证、拿到 passToken。data: code 或 text(整条短信)"""
    from urllib.parse import urljoin, urlsplit, parse_qs
    code = str(data.get("code") or "").strip()
    if not code:
        m = re.search(r"(?<!\d)(\d{6})(?!\d)", str(data.get("text") or ""))
        code = m.group(1) if m else ""
    if not re.fullmatch(r"\d{4,8}", code):
        raise ApiError("没找到验证码（要 6 位数字）")
    with _mi_pw_lock:
        st = _mi_pw
        if st.get("stage") != "sms" or not st.get("identity_session"):
            raise ApiError("现在没有在等验证码（登录流程已经结束或过期了）")
        if time.time() - float(st.get("sms_at") or 0) > 900:
            st.clear()
            raise ApiError("验证码等太久过期了，重新登录")
        ck = st["cookies"]
        sess = st["identity_session"]
        flag = st["flag"]
        ch = "Phone" if flag == 4 else "Email"
        for trust in ("true", "false"):
            _, _, j, c1 = _mi_req("POST", f"https://account.xiaomi.com/identity/auth/verify{ch}?_dc={int(time.time() * 1000)}",
                                  dict(ck, identity_session=sess), {"_flag": flag, "ticket": code, "trust": trust, "_json": "true"})
            ck.update(c1)
            if not isinstance(j, dict) or j.get("code") in (0, 70014):
                break
        if not isinstance(j, dict) or j.get("code") != 0 or not j.get("location"):
            c = (j or {}).get("code")
            log(f"[小米账号] 验证码没通过: code {c}")
            if c == 70014:
                raise ApiError("验证码不对或者过期了")
            raise ApiError(f"小米没认这个验证码（code {c} {(j or {}).get('desc') or ''}）")
        url = j["location"]
        url = urljoin("https://account.xiaomi.com/", url)
        for _ in range(12):           # 跟着跳转走完,一路上小米会种下 passToken
            host = urlsplit(url).hostname or ""
            if not (host.endswith("xiaomi.com") or host.endswith("mi.com")):
                break
            sc, loc, _, c = _mi_req("GET", url, ck)
            ck.update(c)
            pu = urlsplit(url)
            if pu.path.startswith("/fe/") and parse_qs(pu.query).get("skipUrl"):
                loc = loc or parse_qs(pu.query)["skipUrl"][0]
            if not (300 <= sc < 400 and loc):
                break
            url = urljoin(url, loc)
        st.pop("identity_session", None)
        st["stage"] = "verified"
        log("[小米账号] 验证码通过,重新登录拿 passToken")
        resp, c2 = _mi_http("GET", "https://account.xiaomi.com/pass/serviceLogin?sid=micoapi&_json=true", ck)
        retry = resp.get("code") != 0 and bool(_mi_cred_load())
        if not retry:
            return _mi_pw_result(resp, c2)
    # 验证通过后小米一般就认这台设备了,再用记住的账号密码登一次(要先放开锁)
    log("[小米账号] 验证后 passToken 还没到手,用记住的账号密码再登一次")
    return mi_pw_start({"saved": True})


def mi_cred_save(data):
    user = str(data.get("user") or "").strip()
    pwd = str(data.get("password") or "")
    if not user or not pwd:
        raise ApiError("账号和密码都要填")
    _mi_cred_write(user, pwd)
    return mi_auto_status({})


def mi_cred_clear(data):
    try:
        os.remove(MI_CRED_FILE)
    except FileNotFoundError:
        pass
    log("[小米账号] 已删掉路由器上记住的账号密码")
    return mi_auto_status({})


def mi_auto_status(data):
    if "auto_login" in data:
        with _mi_lock:
            c = _mi_cfg()
            c["auto_login"] = bool(data["auto_login"])
            _write_json(MI_CFG_FILE, c)
    cr = _mi_cred_load()
    return {"saved": bool(cr), "user": (cr or {}).get("user", ""), "saved_at": (cr or {}).get("at", ""),
            "auto_login": _mi_cfg().get("auto_login", True) is not False,
            "busy": _mi_auto["busy"], "waiting_sms": _mi_pw.get("stage") == "sms",
            "last": _mi_auto["last"], "last_at": _mi_auto["last_at"], "topic": TOPIC_MI_SMS}


def mi_sms_setup(data):
    """快捷指令要用的:topic 和口令(只在家里给)"""
    return {"topic": TOPIC_MI_SMS, "key": _mi_sms_key(),
            "payload": _mi_sms_key() + " "}


def mi_auto_test(data):
    if not _mi_cred_load():
        raise ApiError("先记住账号密码")
    if _mi_auto["busy"]:
        raise ApiError("正在自动登录")
    _mi_auto["at"] = 0
    threading.Thread(target=_mi_auto_login, args=("手动试",), daemon=True).start()
    return {"msg": "开始自动登录了。小米要验证的话，手机会收到短信，快捷指令转给路由器后自动完成"}


def _mi_auto_done(ok, msg):
    _mi_auto.update(last=msg, last_at=f"{datetime.now():%m-%d %H:%M}")
    log(f"[小米账号] 自动重新登录:{msg}")


def _mi_auto_login(why=""):
    if _mi_auto["busy"]:
        return
    _mi_auto.update(busy=True, at=time.time())
    ch = _mi_channels()
    try:
        try:
            r = mi_pw_start({"saved": True})
        except ApiError as e:
            _mi_auto_done(False, f"没成功:{e}")
            send_to(ch, "⚠️ 小米账号登录失效，自动重新登录没成功", source="milogin",
                    content=_mi_bad_text(_mi_cfg().get("err") or e, extra=f"自动登录出错：{e}\n请打开路由管家 → 设置 → 小米账号手动登录。"))
            return
        if r.get("done"):
            _mi_auto_done(True, "成功,不用验证")
            send_to(ch, "✅ 小米账号自动重新登录了", "刚才登录失效，路由器用记住的账号密码重新登录成功了，不用你做什么。", source="milogin")
            return
        if r.get("need_sms"):
            today = f"{datetime.now():%Y-%m-%d}"
            if _mi_auto["sms_day"] != today:
                _mi_auto.update(sms_day=today, sms_n=0)
            _mi_auto["sms_n"] += 1
            _mi_pw["auto"] = True
            _mi_auto_done(False, "等短信验证码")
            send_to(ch, "📩 小米账号自动重新登录，等短信验证码", source="milogin", content=
                    "小米要验证身份，已经给你手机发了验证码短信。\n"
                    "设好了快捷指令自动化的话，收到短信会自动转给路由器，不用管。\n"
                    "没设的话：在家打开路由管家 → 设置 → 小米账号，把验证码填进去（15 分钟内有效）。")
            for _ in range(180):           # 等 15 分钟
                time.sleep(5)
                if _mi_pw.get("stage") != "sms":
                    break
            if _mi_cfg().get("state") == "ok":
                _mi_auto_done(True, "成功,验证码由" + ("快捷指令转来" if _mi_auto.get("via") == "mqtt" else "App 填入"))
                send_to(ch, "✅ 小米账号自动重新登录了", "验证码已收到，重新登录成功。", source="milogin")
            else:
                if _mi_pw.get("stage") == "sms":
                    _mi_pw.clear()
                _mi_auto_done(False, "15 分钟没等到验证码")
                send_to(ch, "⚠️ 小米账号还没重新登录", source="milogin",
                        content=_mi_bad_text(_mi_cfg().get("err") or "", extra="15 分钟没等到验证码。检查快捷指令自动化，或者在家打开路由管家手动登录。"))
            return
        _mi_auto_done(False, "小米要图形验证码或验证页,只能手动")
        send_to(ch, "⚠️ 小米账号登录失效，需要手动登录", source="milogin",
                content=_mi_bad_text(_mi_cfg().get("err") or "", extra="小米这次要图形验证码，路由器没法自动完成。请在家打开路由管家 → 设置 → 小米账号 →「让路由器自己登录」。"))
    except Exception as e:
        _mi_auto_done(False, f"出错:{e}")
    finally:
        _mi_auto["busy"] = False


def _on_mi_sms(client, userdata, msg):
    """快捷指令经 EMQX 发来的短信:{"k":"口令","text":"整条短信"} 或 {"k":..,"code":"123456"}"""
    try:
        raw = msg.payload.decode("utf-8", errors="replace")
        try:
            d = json.loads(raw)
        except Exception:
            d = None
        if not isinstance(d, dict):
            # 也可以直接发「口令 + 短信原文」的纯文字(快捷指令里最好配)
            d = {"text": raw, "k": _mi_sms_key() if _mi_sms_key() in raw else ""}
        if not hmac.compare_digest(str(d.get("k") or "").encode(), _mi_sms_key().encode()):
            log("[小米账号] MQTT 短信口令不对,已忽略")
            return
        if _mi_pw.get("stage") != "sms":
            log("[小米账号] 收到快捷指令转来的短信,但现在没在等验证码,忽略")
            return
        _mi_auto["via"] = "mqtt"
        r = mi_sms_code(d)
        log(f"[小米账号] 快捷指令转来的验证码已用上:{r.get('msg') or 'ok'}")
    except ApiError as e:
        log(f"[小米账号] 快捷指令转来的验证码没成功:{e}")
        try:
            send_to(_mi_channels(), "⚠️ 小米验证码没用上", f"{e}\n在家打开路由管家 → 设置 → 小米账号手动登录。", source="milogin")
        except Exception:
            pass
    except Exception as e:
        log(f"[小米账号] 处理快捷指令短信出错: {e}")

def mi_pw_finish(data):
    """在手机上验证完以后,用同一个会话再登录一次拿 passToken。"""
    if not _mi_pw.get("cookies"):
        raise ApiError("登录过程已经过期了，重新点「登录」")
    with _mi_pw_lock:
        resp, ck = _mi_http("GET", "https://account.xiaomi.com/pass/serviceLogin?sid=micoapi&_json=true", _mi_pw["cookies"])
        if resp.get("code") != 0 and not resp.get("notificationUrl"):
            # 还没验证完 / 会话不认:提示再试
            desc = resp.get("desc") or resp.get("description") or ""
            log(f"[小米账号] 验证后重登没成功: code {resp.get('code')} {desc}")
            raise ApiError(f"小米还没认（code {resp.get('code')} {desc}）。确认手机上验证页显示成功了，再点一次「验证完成」；不行就重新点「登录」")
        return _mi_pw_result(resp, ck)


def mi_diag(data):
    """诊断登录:拿现在的凭据直接去小米登录一次(小爱、米家设备两套),加上最近的相关日志,整理成一段文字。
    不显示 passToken 本身。小米要是发回了新的 passToken,顺手存起来,免得旧的被作废。"""
    import asyncio
    out = [f"路由器后台 {VERSION} · {datetime.now():%Y-%m-%d %H:%M:%S}"]
    path = _mi_token_path()
    cur = _read_json(path, {}) or {}
    bak = _read_json(path + ".bak", {}) or {}
    mask = lambda v: (str(v)[:4] + "…" + str(v)[-2:]) if v and len(str(v)) > 8 else ("有" if v else "无")
    out.append(f"凭据文件:{'有' if cur else '没有'} · 项目 {sorted(k for k in cur if k != 'passToken')} · passToken {'有' if cur.get('passToken') else '无'}"
               f" · deviceId {mask(cur.get('deviceId'))} · userId {_mi_mask(cur.get('userId'))}")
    out.append(f"备份文件:passToken {'有' if bak.get('passToken') else '无'} · 跟凭据文件{'一样' if bak.get('passToken') == cur.get('passToken') else '不一样'}"
               f" · deviceId {'一样' if bak.get('deviceId') == cur.get('deviceId') else '不一样(' + mask(bak.get('deviceId')) + ')'}")
    sp = _g.get("_speak")
    out.append(f"小爱模块:{'已加载' if sp else '没加载'} · 厨房查询:{'来消息时才查' if _kitchen_poll_cfg() == 0 else str(_kitchen_poll_cfg()) + ' 秒一次'}"
               f" · speak 定时间隔 {getattr(sp, 'CLOUD_POLL_SEC', '?') if sp else '?'} 秒")

    def try_login(tok, sid):
        async def go():
            from aiohttp import ClientSession
            from miservice import MiAccount
            async with ClientSession() as s:
                a = MiAccount(s, "", "", "/tmp/rk_mi_diag.token")
                a.token = {k: tok[k] for k in ("deviceId", "userId", "passToken") if tok.get(k)}
                return await a._serviceLogin(f"serviceLogin?sid={sid}&_json=true")
        box = {}

        def run():
            try:
                box["r"] = asyncio.run(go())
            except Exception as e:
                box["e"] = e
        t = threading.Thread(target=run, daemon=True)
        t.start()
        t.join(20)
        return box

    sources = [("凭据文件", cur)] + ([("备份", bak)] if bak.get("passToken") and bak.get("passToken") != cur.get("passToken") else [])
    for name, tok in sources:
        if not tok.get("passToken"):
            out.append(f"用{name}登录:没有 passToken,跳过")
            continue
        for sid, label in (("micoapi", "小爱"), ("xiaomiio", "米家设备")):
            b = try_login(tok, sid)
            if "r" not in b:
                out.append(f"用{name}登录{label}:出错 {b.get('e') or '超时'}")
                continue
            r = b["r"] if isinstance(b["r"], dict) else {}
            out.append(f"用{name}登录{label}:code {r.get('code')} · {r.get('desc') or r.get('description') or ''}"
                       f" · 能登 {r.get('code') == 0 and bool(r.get('location'))} · 要验证 {bool(r.get('notificationUrl') or r.get('captchaUrl'))}"
                       + (" · 小米发回了新的 passToken" if r.get("passToken") and r.get("passToken") != tok.get("passToken") else ""))
            if r.get("passToken") and r.get("passToken") != tok.get("passToken") and name == "凭据文件" and r.get("code") == 0:
                try:      # 存下新的,免得旧的作废后大家都登不上
                    c2 = _read_json(path, {}) or {}
                    c2["passToken"] = r["passToken"]
                    _write_json(path, c2)
                    b2 = _read_json(path + ".bak", {}) or {}
                    b2.update({k: c2[k] for k in ("deviceId", "userId", "passToken") if c2.get(k)})
                    _write_json(path + ".bak", b2)
                    tok["passToken"] = r["passToken"]
                    _mi_hist_add(c2, "诊断时小米发回")
                    out.append("  已把新的 passToken 存进凭据文件和备份")
                except Exception as e:
                    out.append(f"  存新 passToken 失败:{e}")
    mc = _mi_cfg()
    out.append(f"上次登录正常:{mc.get('ok_at') or '没记录'} · 这次失效从:{mc.get('bad_since') or '没记录'} · 现在状态:{mc.get('state') or '?'}")
    hist = _mi_hist()
    out.append(f"passToken 历史(新的在上,共 {len(hist)} 个;现在用的 {_mi_fp(cur.get('passToken'))}):")
    for i, x in enumerate(reversed(hist)):
        line = f"  {_mi_fp(x.get('passToken'))} · {x.get('at')} · {x.get('src')} · deviceId {mask(x.get('deviceId'))}"
        if i < 4 and x.get("passToken") and x.get("passToken") != cur.get("passToken"):
            b = try_login(x, "micoapi")
            r = b.get("r") if isinstance(b.get("r"), dict) else {}
            line += f" · 现在登小爱 code {r.get('code')}" if "r" in b else f" · 试登出错 {b.get('e') or '超时'}"
        out.append(line)
    if not hist:
        out.append("  (还没有记录,从这版起换 passToken 都会记下来)")
    lines = _read(_g.get("LOG_FILE", "/root/task_trigger.log")).splitlines()
    acct = [l for l in lines if re.search(r"小米账号|Login fail|passToken|70016", l) and "[speak] 来源" not in l][:30]
    kit = [l for l in lines if "[厨房]" in l or "来消息时查" in l][:6]
    out.append("最近小米账号日志(新的在上):")
    out += [l[:220] for l in acct] or ["(没有)"]
    out.append("最近厨房查询:")
    out += [l[:200] for l in kit] or ["(没有)"]
    try:
        gm = getattr(sp, "get_sensor_mode", None) if sp else None
        rs = getattr(sp, "_read_switch", None) if sp else None
        out.append(f"音箱现在:模式 {gm()!r} · 开关 {rs()[0] if callable(rs) else '?'!r} · 临时全部都念 {bool(_mi_cfg().get('auto_sensor_off'))}"
                   if callable(gm) else "音箱现在:读不到模式")
    except Exception as e:
        out.append(f"音箱现在:读不到({e})")
    out.append("最近消息的播报判断(新的在上):")
    out += _kdec or ["(这次重启后还没来过消息)"]
    return {"text": "\n".join(out)}


def mi_check(data):
    names = _mi_check_now()
    r = mi_status({})
    r["speakers"] = names or []
    r["msg"] = (f"登录正常（小爱和米家设备都通），找到 {len(names)} 个音箱" if names is not None
                else (r.get("err") or "登录不上，按说明换一个新的 passToken")[:120])
    return r


def mi_update(data):
    import asyncio, random, shutil, string
    uid = re.sub(r"\D", "", str(data.get("user_id") or ""))
    tok = str(data.get("pass_token") or "").strip().strip("\"'").strip()
    if tok.lower().startswith("passtoken="):
        tok = tok.split("=", 1)[1].strip().strip("\"'")
    if not (5 <= len(uid) <= 15):
        raise ApiError("userId 不对：应该是一串纯数字")
    if not tok.startswith("V1:") or len(tok) < 40 or re.search(r"\s", tok):
        raise ApiError("passToken 不对：应该是 V1: 开头的一长串，中间不能有空格，要整串复制")
    path = _mi_token_path()
    bak = path + ".bak"
    if not os.path.isdir(os.path.dirname(path)):
        raise ApiError(f"路由器上没有 {os.path.dirname(path)}，小爱模块没装？")
    old_file = open(path, "rb").read() if os.path.exists(path) else None
    old_bak = _read_json(bak, {})

    async def attempt(t):
        from aiohttp import ClientSession
        from miservice import MiAccount, MiNAService
        with open(path, "w") as f:
            json.dump(t, f)
        async with ClientSession() as s:
            acc = MiAccount(s, "", "", path)          # 不给密码:只用 passToken 登,不会触发密码登录和验证码
            devs = await MiNAService(acc).device_list()
            io_ok = bool(await acc.login("xiaomiio"))
            return devs, io_ok

    # 设备号顺序:先用固定的「App 式」设备号(路由器是以米家 App 的身份登录的,用网页的 wb_ 设备号对不上,
    # 小米可能很快作废 passToken);再试旧的;网页 wb_ 设备号放最后
    mc = _mi_cfg()
    app_did = mc.get("app_device_id")
    if not app_did:
        app_did = "".join(random.choices(string.ascii_uppercase + string.digits, k=16))
        mc["app_device_id"] = app_did
        _write_json(MI_CFG_FILE, mc)
    given = re.sub(r"[^0-9A-Za-z_-]", "", str(data.get("device_id") or ""))[:40]
    tries = [app_did]
    od = old_bak.get("deviceId") if str(old_bak.get("userId")) == uid else ""
    if od and not str(od).startswith("wb_") and od not in tries:
        tries.append(od)
    for d in (given, od):
        if d and d not in tries:
            tries.append(d)
    last = ""
    with _mi_lock:
        for did in tries:
            try:
                devs, io_ok = asyncio.run(attempt({"deviceId": did, "userId": uid, "passToken": tok}))
                if isinstance(devs, list):
                    cur = _read_json(path, {})
                    _write_json(bak, {"deviceId": cur.get("deviceId") or did, "userId": uid,
                                      "passToken": cur.get("passToken") or tok})
                    names = [d.get("name") or d.get("alias") or "音箱" for d in devs]
                    log(f"[小米账号] App 里更新了 passToken,登录成功,音箱 {names}")
                    _mi_hist_add(_read_json(path, {}) or {"deviceId": did, "userId": uid, "passToken": tok},
                                 "路由器自己登录" if data.get("_src") == "pw" else "App 里填的")
                    break
            except Exception as e:
                last = str(e)
        else:
            if old_file is not None:                  # 新的不行:原样放回去,不把现在能用的弄坏
                with open(path, "wb") as f:
                    f.write(old_file)
            elif os.path.exists(path):
                os.remove(path)
            m = re.search(r"'desc(?:ription)?':\s*'([^']+)'", last)
            raise ApiError("这个 passToken 登不上" + (f"（小米说：{m.group(1)}）" if m else "")
                           + "。多半是复制不完整或已经过期，重新登录一次再抄")
    _mi_set_state(True, "", "update")
    r = mi_status({})
    r["speakers"] = names
    r["msg"] = f"更新成功，找到音箱：{'、'.join(names) or '无'}" + ("" if io_ok else "（米家设备那部分登录没过，厨房检测可能还不行）")
    return r


def mi_lock_kitchen(data):
    """厨房人体传感器:从云端查出它的局域网 IP 和设备密钥,写进 speak.py,以后直接在家里查,不用登录云端。"""
    import asyncio, shutil
    sp = _g.get("_speak")
    if sp is None:
        raise ApiError("小爱模块没加载")
    did = str(getattr(sp, "OCCUPY_DID", "") or "")
    if not did:
        for k in dir(sp):
            if re.match(r"^(OCCUPY|AINICE|KITCHEN)\w*DID$", k) and getattr(sp, k, None):
                did = str(getattr(sp, k))
                break
    if not did:
        raise ApiError("speak.py 里没有 OCCUPY_DID（厨房传感器的设备 ID），没法自动查")

    async def run():
        from aiohttp import ClientSession
        from miservice import MiIOService
        async with ClientSession() as s:
            return await MiIOService(sp._account(s)).device_list()

    try:
        devs = asyncio.run(run())
    except Exception as e:
        raise ApiError(f"从云端查设备失败（小米账号登录正常吗？）：{str(e)[:100]}")
    d = next((x for x in devs or [] if str(x.get("did")) == did), None)
    if not d:
        raise ApiError("云端设备列表里没找到厨房传感器")
    ip, tk = str(d.get("localip") or ""), str(d.get("token") or "")
    if not re.fullmatch(r"[0-9a-fA-F]{32}", tk):
        raise ApiError("云端没给它的设备密钥，没改")
    if not re.match(r"^\d+\.\d+\.\d+\.\d+$", ip):          # 云端不给 IP:在家里网段打招呼找
        ip = _mi_hello_scan({int(did)}).get(int(did), "") if did.isdigit() else ""
    if not ip:
        raise ApiError("这个传感器在家里网络里不回应，不支持本地直连，只能继续走小米云端（不影响使用，只是要小米账号登录正常）")
    fn = getattr(sp, "__file__", "") or "/root/speaker/speak.py"
    src = open(fn, encoding="utf-8").read()
    new, n1 = re.subn(r'^OCCUPY_IP\s*=.*$', f'OCCUPY_IP = "{ip}"', src, count=1, flags=re.M)
    new, n2 = re.subn(r'^OCCUPY_TOKEN\s*=.*$', f'OCCUPY_TOKEN = "{tk}"', new, count=1, flags=re.M)
    if not (n1 and n2):
        raise ApiError("speak.py 里没找到 OCCUPY_IP / OCCUPY_TOKEN 这两行，没改")
    if not os.path.exists(fn + ".rkbak"):
        shutil.copy(fn, fn + ".rkbak")
    with open(fn, "w", encoding="utf-8") as f:
        f.write(new)
    log(f"[厨房] 改成本地直连 {ip},2 秒后重启路由管家生效")
    subprocess.Popen(["sh", "-c", "sleep 2; /etc/init.d/task-trigger restart"], start_new_session=True)
    r = mi_status({})
    r["kitchen"] = {"loaded": True, "did": True, "local": True, "ip": ip}
    r["msg"] = f"厨房传感器改成本地直连了（{ip}）。路由管家正在重启，10 秒后生效。建议在路由器里给 {ip} 设成静态地址"
    return r



# ---------- 小爱音箱本地念文字 ----------
# 实测触屏音箱 Pro 8(x08e)在家里用设备密钥直接发 MIoT 动作就能念,不用登录小米。
# 念文字时先试本地,不行再走 speak.py 原来的云端;喊话(播放录音)只能走云端,不动。

MI_LOCAL_FILE = os.path.join(BASE_DIR, "mi_local.json")
_mi_local_lock = threading.Lock()


def _mi_local_cfg():
    c = _read_json(MI_LOCAL_FILE, {})
    return c if isinstance(c, dict) else {}


def _mi_subnet():
    for ip in sorted(_local_ips()):
        if ip.startswith("192.168.") or ip.startswith("10.") or ip.startswith("172."):
            return ip.rsplit(".", 1)[0]
    return "192.168.31"


def _mi_hello_scan(want, subnet=None, wait=2.5):
    """向整个网段发小米局域网「打招呼」包,按回包里的设备 ID 找 IP。want: {did(int)}"""
    subnet = subnet or _mi_subnet()
    so = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    so.setblocking(False)
    hello = bytes.fromhex("21310020" + "ff" * 28)
    found = {}
    try:
        for _ in range(2):
            for i in range(1, 255):
                try:
                    so.sendto(hello, (f"{subnet}.{i}", 54321))
                except OSError:
                    pass
            end = time.time() + wait
            while time.time() < end:
                try:
                    d, (ip, _p) = so.recvfrom(1024)
                    if len(d) >= 16:
                        k = int.from_bytes(d[8:12], "big")
                        if k in want:
                            found[k] = ip
                except (BlockingIOError, OSError):
                    time.sleep(0.05)
            if want and all(k in found for k in want):
                break
    finally:
        so.close()
    return found


def _mi_tts_pair(sp):
    """speak.py 里写的 MIoT 播报 siid/aiid,没写就用 x08e 的 7-3"""
    for k in dir(sp):
        v = getattr(sp, k, None)
        if re.search(r"TTS|SPEAK|MIOT", k) and isinstance(v, (tuple, list)) and len(v) == 2 \
                and all(isinstance(x, int) for x in v):
            return int(v[0]), int(v[1])
    return 7, 3


def mi_local_detect(data=None):
    """从云端拿音箱的设备 ID 和密钥(只要登录一次),在家里网段找到 IP,存下来"""
    sp = _g.get("_speak")
    if sp is None or not hasattr(sp, "_account"):
        raise ApiError("小爱模块没加载")
    import asyncio

    async def run():
        from aiohttp import ClientSession
        from miservice import MiIOService
        async with ClientSession() as s:
            return await MiIOService(sp._account(s)).device_list()

    try:
        devs = asyncio.run(run()) or []
    except Exception as e:
        raise ApiError(f"从云端查音箱失败（小米账号要先登录正常）：{str(e)[:100]}")
    spk = [d for d in devs if "wifispeaker" in str(d.get("model", "")).lower()
           and re.fullmatch(r"[0-9a-fA-F]{32}", str(d.get("token") or "")) and str(d.get("did", "")).isdigit()]
    if not spk:
        raise ApiError("云端没找到带密钥的小爱音箱")
    found = _mi_hello_scan({int(d["did"]) for d in spk})
    name_hint = ""
    for k in ("SPEAKER_NAME", "DEVICE_NAME", "MI_DID", "SPEAKER"):
        v = getattr(sp, k, "")
        if isinstance(v, str) and v:
            name_hint = v
            break
    pick = None
    for d in spk:
        if int(d["did"]) in found and name_hint and (name_hint in str(d.get("name")) or name_hint == str(d.get("did"))):
            pick = d
    pick = pick or next((d for d in spk if int(d["did"]) in found and "x08" in str(d.get("model"))), None) \
        or next((d for d in spk if int(d["did"]) in found), None)
    if not pick:
        raise ApiError("家里网络里没有一台小爱音箱回应，这几台都不支持本地念，只能走云端")
    siid, aiid = _mi_tts_pair(sp)
    with _mi_local_lock:
        c = _mi_local_cfg()
        c.update(did=str(pick["did"]), name=pick.get("name") or "音箱", model=pick.get("model"),
                 token=pick["token"], ip=found[int(pick["did"])], siid=siid, aiid=aiid)
        c.setdefault("on", True)
        _write_json(MI_LOCAL_FILE, c)
    log(f"[音箱] 本地念:找到 {c['name']}({c['ip']})")
    return mi_status({})


def _mi_local_say(text):
    """本地念一句。成功返回 True;不行返回 False(调用方再走云端)"""
    c = _mi_local_cfg()
    sp = _g.get("_speak")
    Local = getattr(sp, "_MiioLocal", None)
    if not (c.get("on") and c.get("token") and c.get("did") and Local and text):
        return False

    def once(ip):
        r = Local(ip, c["token"]).call("action", {"did": c["did"], "siid": int(c.get("siid") or 7),
                                                  "aiid": int(c.get("aiid") or 3), "in": [str(text)[:500]]})
        return isinstance(r, dict) and r.get("code") == 0

    ip = c.get("ip") or ""
    try:
        if ip and once(ip):
            c2 = _mi_local_cfg()
            c2.update(ok_at=f"{datetime.now():%m-%d %H:%M}", err="")
            _write_json(MI_LOCAL_FILE, c2)
            return True
    except Exception as e:
        c["err"] = str(e)[:80]
    try:                                                  # IP 可能变了:重新找一次
        new = _mi_hello_scan({int(c["did"])}).get(int(c["did"]))
        if new and new != ip and once(new):
            c2 = _mi_local_cfg()
            c2.update(ip=new, ok_at=f"{datetime.now():%m-%d %H:%M}", err="")
            _write_json(MI_LOCAL_FILE, c2)
            log(f"[音箱] 本地念:音箱换了地址 {ip} → {new}")
            return True
    except Exception as e:
        c["err"] = str(e)[:80]
    c2 = _mi_local_cfg()
    c2["err"] = c.get("err") or "音箱没回应"
    _write_json(MI_LOCAL_FILE, c2)
    return False


def _mi_patch_tts(sp):
    """找到 speak.py 里调 text_to_speech 的那个函数,包一层:先本地念,不行再走原来的云端。"""
    if sp is None or getattr(sp, "_rk_tts_patched", False):
        return
    import inspect
    target = None
    for k, f in list(vars(sp).items()):
        if not (inspect.isfunction(f) and getattr(f, "__module__", "") == sp.__name__):
            continue
        try:
            body = inspect.getsource(f)
        except Exception:
            continue
        if "text_to_speech" in body and "play_by_url" not in body:
            target = (k, f)
            break
    if not target:
        sp._rk_tts_patched = True
        log("[音箱] 本地念:没找到 speak.py 里念文字的函数,只走云端")
        return
    name, orig = target
    params = list(inspect.signature(orig).parameters)

    def pick_text(a, kw):
        for p in ("text", "msg", "content"):
            if isinstance(kw.get(p), str):
                return kw[p]
        return next((x for x in a if isinstance(x, str)), "")

    def plain(a, kw):                                    # 指定了粤语之类的口音就交给云端
        extra = [x for x in list(a)[1:] + [v for k, v in kw.items() if k not in ("text", "msg", "content")]]
        return not any(isinstance(x, str) and x and x.lower() not in ("default", "默认", "zh", "mandarin") for x in extra)

    if inspect.iscoroutinefunction(orig):
        async def wrapped(*a, **kw):
            t = pick_text(a, kw)
            if t and plain(a, kw) and _mi_local_say(t):
                return None
            return await orig(*a, **kw)
    else:
        def wrapped(*a, **kw):
            t = pick_text(a, kw)
            if t and plain(a, kw) and _mi_local_say(t):
                return None
            return orig(*a, **kw)
    wrapped._rk_orig = orig
    setattr(sp, name, wrapped)
    sp._rk_tts_patched = True
    log(f"[音箱] 本地念:已接上 {name}({', '.join(params)})")


def mi_local_save(data):
    with _mi_local_lock:
        c = _mi_local_cfg()
        if "on" in data:
            c["on"] = bool(data["on"])
        _write_json(MI_LOCAL_FILE, c)
    return mi_status({})


def mi_local_test(data):
    if not _mi_local_cfg().get("token"):
        mi_local_detect({})
    ok = _mi_local_say(str(data.get("text") or "本地念测试"))
    r = mi_status({})
    r["msg"] = "音箱在家里直接念了，没经过小米云端" if ok else f"本地念不了：{_mi_local_cfg().get('err') or '音箱没回应'}"
    return r

# ============================================================
# 定时提醒(路由器版):线上 tixing 原样跑在路由器的 node 上
# 文件在 BASE_DIR/tixing/(host.mjs 外壳 + tixing.mjs 程序 + config.json + kv/ 数据)
# App 的「提醒」页通过 tixing.http 把网页请求转进来,在家在外都能用
# ============================================================

TIXING_DIR = os.path.join(BASE_DIR, "tixing")
TIXING_CFG = os.path.join(TIXING_DIR, "config.json")
TIXING_PORT = 8095
TIXING_INIT = "/etc/init.d/tixing"
_tixing_job = {"running": False, "pct": 0, "log": [], "err": "", "done_at": 0}
_tixing_lock = threading.Lock()

TIXING_INIT_SRC = """#!/bin/sh /etc/rc.common
# 定时提醒(路由器版),由路由管家自动生成
START=99
USE_PROCD=1

start_service() {
    procd_open_instance
    procd_set_param command /usr/bin/node __DIR__/host.mjs
    procd_set_param env TIXING_CONFIG=__DIR__/config.json TZ=CST-8
    procd_set_param respawn 3600 5 0
    procd_set_param stdout 1
    procd_set_param stderr 1
    procd_close_instance
}
"""


def _tixing_cfg(save=True):
    try:
        with open(TIXING_CFG, encoding="utf-8") as f:
            c = json.load(f)
    except Exception:
        c = {}
    old = dict(c)
    c.setdefault("port", TIXING_PORT)
    if not c.get("adminPassword"):
        c["adminPassword"] = "".join(str(uuid.uuid4().int)[i] for i in range(8))
    if not c.get("trust"):
        c["trust"] = uuid.uuid4().hex + uuid.uuid4().hex
    c["rkToken"] = str(_g.get("HTTP_TOKEN") or "")
    c["rkPort"] = LAN_PORT
    c.setdefault("pub", "")
    if save and c != old and os.path.isdir(TIXING_DIR):
        tmp = TIXING_CFG + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(c, f, ensure_ascii=False, indent=1)
        os.chmod(tmp, 0o600)
        os.replace(tmp, TIXING_CFG)
    return c


def _tixing_version():
    m = re.search(r"从线上 worker\.js ([\d.]+) 生成", _read(os.path.join(TIXING_DIR, "tixing.mjs"))[:400])
    return m.group(1) if m else ""


def _tixing_log(msg):
    _tixing_job["log"] = (_tixing_job["log"] + [f"{datetime.now():%H:%M:%S} {msg}"])[-30:]
    log(f"[提醒] {msg}")


def tixing_status(data=None):
    node = shutil.which("node") or (os.path.exists("/usr/bin/node") and "/usr/bin/node")
    c = _tixing_cfg(save=False) if os.path.isdir(TIXING_DIR) else {}
    port = int(c.get("port") or TIXING_PORT)
    try:
        alive = time.time() * 1000 - float(_read(os.path.join(TIXING_DIR, "alive")).strip() or 0) < 90000
    except ValueError:
        alive = False
    running = alive and _port_open(port)
    nodev = ""
    if node:
        ok, out = _sh([node, "--version"], 10)
        nodev = out[-1] if ok and out else ""
    return {
        "node": bool(node), "node_version": nodev,
        "installed": os.path.exists(os.path.join(TIXING_DIR, "tixing.mjs")) and os.path.exists(TIXING_INIT),
        "version": _tixing_version(), "running": running, "port": port,
        "admin_password": c.get("adminPassword", ""), "pub": c.get("pub", ""),
        "job": {k: _tixing_job[k] for k in ("running", "pct", "log", "err")},
    }


def tixing_install(data):
    """App 把内置的提醒程序发过来:放文件 → 没有 node 就装 → 装好服务并启动。只能走内网。"""
    host = str(data.get("host") or "")
    app = str(data.get("app") or "")
    if "export default" not in app or "定时提醒" not in app or "async function runMinute" not in app:
        raise ApiError("这不是定时提醒的程序文件")
    if len(app.encode("utf-8")) > 2 * 1024 * 1024:
        raise ApiError("文件太大")
    if "定时提醒 · 路由器版的外壳" not in host:
        raise ApiError("外壳文件不对")
    with _tixing_lock:
        if _tixing_job["running"]:
            raise ApiError("正在安装,等一下")
        _tixing_job.update(running=True, pct=1, log=[], err="")
    threading.Thread(target=_tixing_install_job, args=(host, app), daemon=True).start()
    return {"msg": "开始安装"}


def _tixing_install_job(host, app):
    try:
        os.makedirs(os.path.join(TIXING_DIR, "kv"), exist_ok=True)
        old = _tixing_version()
        for name, txt in (("host.mjs", host), ("tixing.mjs", app)):
            p = os.path.join(TIXING_DIR, name)
            if os.path.exists(p):
                shutil.copy2(p, p + ".bak")
            with open(p + ".tmp", "w", encoding="utf-8") as f:
                f.write(txt)
            os.replace(p + ".tmp", p)
        _tixing_cfg()
        _tixing_log(f"程序文件放好了(定时提醒 {_tixing_version()}" + (f",原来是 {old}" if old else "") + ")")
        _tixing_job["pct"] = 10
        if not (shutil.which("node") or os.path.exists("/usr/bin/node")):
            _tixing_log("路由器上还没有 node,更新软件源…")
            ok, out = _sh("opkg update", 300)
            if not ok:
                _tixing_log("软件源更新有报错:" + " ".join(out[-2:]))
            _tixing_job["pct"] = 30
            _tixing_log("安装 node(二三十兆,要一两分钟)…")
            ok, out = _sh(["opkg", "install", "node"], 1200)
            if not ok or not (shutil.which("node") or os.path.exists("/usr/bin/node")):
                raise RuntimeError("node 没装上:" + " ".join(out[-2:]))
            _tixing_log("node 装好了")
        _tixing_job["pct"] = 80
        with open(TIXING_INIT, "w") as f:
            f.write(TIXING_INIT_SRC.replace("__DIR__", TIXING_DIR))
        os.chmod(TIXING_INIT, 0o755)
        _sh([TIXING_INIT, "enable"], 30)
        ok, out = _sh([TIXING_INIT, "restart"], 60)
        if not ok:
            raise RuntimeError("服务没启动:" + " ".join(out[-2:]))
        _tixing_job["pct"] = 90
        for _ in range(30):
            time.sleep(1)
            if _port_open(int(_tixing_cfg(save=False).get("port") or TIXING_PORT)):
                break
        else:
            raise RuntimeError("服务启动了但网页端口没开,看一下 logread | grep node")
        _tixing_job["pct"] = 100
        _tixing_log("定时提醒已经在路由器上跑起来了")
    except Exception as e:
        _tixing_job["err"] = str(e)
        _tixing_log("安装失败:" + str(e))
    finally:
        _tixing_job["running"] = False


def tixing_restart(data):
    if not os.path.exists(TIXING_INIT):
        raise ApiError("还没装定时提醒")
    ok, out = _sh([TIXING_INIT, "restart"], 60)
    if not ok:
        raise ApiError("重启失败:" + " ".join(out[-2:]))
    return {"msg": "已重启"}


def tixing_settings(data):
    """改浏览器登录管理页的密码、别人用的链接地址(pub)。"""
    c = _tixing_cfg()
    if "admin_password" in data:
        p = str(data.get("admin_password") or "").strip()
        if len(p) < 6:
            raise ApiError("管理密码至少 6 位")
        c["adminPassword"] = p
    if "pub" in data:
        p = str(data.get("pub") or "").strip().rstrip("/")
        if p and not re.match(r"^https?://[\w.\-:\[\]]+$", p):
            raise ApiError("地址格式不对,比如 http://192.168.31.2:8095")
        c["pub"] = p
    with open(TIXING_CFG + ".tmp", "w", encoding="utf-8") as f:
        json.dump(c, f, ensure_ascii=False, indent=1)
    os.chmod(TIXING_CFG + ".tmp", 0o600)
    os.replace(TIXING_CFG + ".tmp", TIXING_CFG)
    return tixing_status()


TIXING_FWD_HEADERS = ("content-type", "x-tx-sim", "x-tx-dev", "user-agent", "cookie", "accept")


def tixing_http(data):
    """App 的提醒页发来的网页请求:转给本机的定时提醒,当管理员。回来的内容压缩(raw deflate)后 base64。"""
    import zlib
    c = _tixing_cfg(save=False)
    port = int(c.get("port") or TIXING_PORT)
    path = str(data.get("path") or "/")
    if not path.startswith("/") or "\n" in path or "\r" in path:
        raise ApiError("地址不对")
    method = str(data.get("method") or "GET").upper()
    if method not in ("GET", "POST", "HEAD"):
        raise ApiError("不支持")
    body = None
    if data.get("body_b64"):
        body = base64.b64decode(str(data["body_b64"]))
    elif data.get("body") is not None:
        body = str(data["body"]).encode("utf-8")
    req = urllib.request.Request(f"http://127.0.0.1:{port}{path}", data=body if method == "POST" else None, method=method)
    for k, v in (data.get("headers") or {}).items():
        if str(k).lower() in TIXING_FWD_HEADERS:
            req.add_header(str(k), str(v))
    req.add_header("x-rk-admin", c.get("trust", ""))
    req.add_header("x-rk-ip", "rk-app")
    host = str(data.get("host") or "").strip()
    if re.match(r"^[\w.\-\[\]:]+$", host):
        req.add_header("x-rk-pub", f"{host}:{port}")
    try:
        r = urllib.request.urlopen(req, timeout=float(data.get("timeout") or 40))
        status, hdrs, raw = r.status, r.headers, r.read()
    except urllib.error.HTTPError as e:
        status, hdrs, raw = e.code, e.headers, e.read()
    except Exception as e:
        if not os.path.exists(TIXING_INIT):
            raise ApiError("路由器上还没装定时提醒")
        raise ApiError(f"定时提醒没回应({e}),可以在提醒页右上角菜单里重启")
    z = zlib.compressobj(6, zlib.DEFLATED, -15)
    return {"s": status, "ct": hdrs.get("Content-Type", ""),
            "d": base64.b64encode(z.compress(raw) + z.flush()).decode("ascii")}


# ============================================================
# 推送管理:列出所有会推送的来源,每个可以单独开关;推送账号和设置导入导出
# ============================================================

_PC_FIXED = [
    ("presence", "在家检测", "谁到家、谁出门"),
    ("camera", "摄像头体检", "小米摄像头看不了 / 恢复"),
    ("milogin", "小米账号登录提醒", "米家登录失效 / 恢复"),
    ("lottery", "彩票中奖", "阿波 App 同步来的彩票，开奖后中了推送"),
    ("system", "路由管家异常", "内存太高自动重启等"),
]
_TRIG_NAMES = [("cook", "电饭锅提醒"), ("rice", "电饭锅提醒"), ("cam", "摄像头视频"), ("motion", "摄像头视频"),
               ("clip", "摄像头视频"), ("video", "摄像头视频"), ("cfst", "CF 优选 IP"), ("emby", "Emby 保活"),
               ("tieba", "贴吧签到"), ("rakuten", "乐天"), ("yt", "直播源同步"), ("speak", "小爱"), ("sms", "短信")]


def _pc_label(key, seen):
    if key.startswith("trig:"):
        fn = key[5:]
        for k, name in _TRIG_NAMES:
            if k in fn.lower():
                return f"定时任务 · {name}", "定时任务"
        return f"定时任务 · {fn}", "定时任务"
    return key, "其它"


def push_list(data=None):
    d = _pc_load()
    off, seen, routes = set(d["off"]), d["seen"], d.get("to", {})
    items = []

    def add(key, label, group, desc=""):
        sv = seen.get(key) or {}
        items.append({"key": key, "label": label, "group": group, "desc": desc, "on": key not in off,
                      "to": _pc_actual(key, routes), "default_to": "",
                      "count": sv.get("n", 0), "last_at": sv.get("at"), "last": sv.get("title") or sv.get("text") or ""})

    for k, label, desc in _PC_FIXED:
        add(k, label, "系统功能", desc)
    try:
        for r in _air_cfg()["rules"]:
            add(f"air:rule:{r.get('id')}", r.get("name") or "虚拟传感器", "空气",
                "虚拟传感器触发 / 恢复" + ("（这个传感器的推送在空气页关了）" if r.get("push") is False else ""))
    except Exception:
        pass
    add("air:offline", "断线提醒", "空气", "大金传感器断线 / 恢复")
    add("air:daily", "每日报告", "空气", "每天早上的空气报告")
    for r in _rules():
        steps = [r] + list(r.get("then") or [])
        pushes = any(st.get("action") == "message" for st in steps) or (r.get("notify_result") and r.get("channels"))
        if pushes or f"rule:{r.get('id')}" in seen:
            add(f"rule:{r.get('id')}", r.get("name") or "未命名规则", "自动化",
                ("已停用的规则" if r.get("enabled") is False else "自动化规则里的推送"))
    for sc in _read_json(SCRIPTS_FILE, {}).get("scripts", []):
        add(f"script:{sc.get('id')}", sc.get("name") or sc.get("id"), "我的脚本", "脚本里 push() 发的")
    known = {i["key"] for i in items}
    for k in sorted(seen):
        if k in known or k == "air" or k.startswith(("rule:", "script:")):
            continue
        label, group = _pc_label(k, seen[k])
        add(k, label, group, "")
    chans = [{"id": c["id"], "name": c["name"]} for c in channels_list().get("channels", [])]
    return {"items": items, "off": len(off), "channels": chans}


def _pc_actual(key, routes):
    """这个推送现在推给谁(渠道 id 列表)。自动化、脚本存在它们自己那里,别的存在推送管理里"""
    try:
        if key.startswith("rule:"):
            r = next((x for x in _rules() if f"rule:{x.get('id')}" == key), None)
            ids = []
            if r:
                for st in [r] + list(r.get("then") or []):
                    if st is r or (st.get("action") or "message") == "message":
                        ids += st.get("channels") or []
            return list(dict.fromkeys(ids))
        if key.startswith("script:"):
            sc = next((x for x in _read_json(SCRIPTS_FILE, {}).get("scripts", []) if f"script:{x.get('id')}" == key), None)
            return list((sc or {}).get("channels") or [])
    except Exception:
        return []
    return list(routes.get(key) or [])


def _pc_legacy(key):
    """搬家用:这个推送以前在各自页面里设的推给谁"""
    try:
        if key == "presence":
            return list(_presence_notify_cfg().get("channels") or [])
        if key == "camera":
            return list(_camh_channels(_camh_cfg()) or [])
        if key == "milogin":
            return list(_mi_channels() or [])
        if key == "lottery":
            return list(_lot_channels() or [])
        if key in ("system", "air:offline", "air:daily"):
            return _air_channels()
        if key.startswith("air:rule:"):
            rid = key[len("air:rule:"):]
            r = next((x for x in _air_cfg()["rules"] if str(x.get("id")) == rid), None)
            if r and isinstance(r.get("to"), list):
                return [str(x) for x in r["to"]]
            return _air_channels()
    except Exception:
        pass
    return []


def _pc_migrate(d):
    """13.4:推给谁统一到推送管理。把各页面原来的设置搬过来(只做一次)"""
    changed = False
    # 13.3 以前空气推送整个算一个来源「air」,13.4 拆开了:旧记录清掉,关过的话拆开后的也都关上
    if "air" in d.get("seen", {}):
        d["seen"].pop("air", None)
        changed = True
    if "air" in d.get("off", []):
        d["off"].remove("air")
        try:
            ak = ["air:offline", "air:daily"] + [f"air:rule:{r.get('id')}" for r in _air_cfg()["rules"]]
        except Exception:
            ak = ["air:offline", "air:daily"]
        d["off"] += [k for k in ak if k not in d["off"]]
        changed = True
    if d.get("migrated") == 2:
        return changed
    to = d.setdefault("to", {})
    old_air = to.pop("air", None)
    keys = ["presence", "camera", "milogin", "system", "lottery", "air:offline", "air:daily"]
    try:
        keys += [f"air:rule:{r.get('id')}" for r in _air_cfg()["rules"]]
    except Exception:
        pass
    for k in keys:
        if to.get(k):
            continue
        ids = list(old_air) if (old_air and k.startswith("air")) else _pc_legacy(k)
        if ids:
            to[k] = ids
    # 自动化、脚本的推给谁存在它们自己那里:13.3 里在推送管理改过的写回去
    for k in [k for k in list(to) if k.startswith(("rule:", "script:"))]:
        try:
            _pc_write_through(k, to.pop(k))
        except Exception:
            pass
    d["migrated"] = 2
    return True


def _pc_write_through(key, to):
    if key.startswith("rule:"):
        rid = key[5:]
        with _file_lock:
            doc = _read_json(RULES_FILE, {"rules": []})
            for r in doc.get("rules", []):
                if str(r.get("id")) != rid:
                    continue
                if r.get("action") == "message" or r.get("channels") is not None:
                    r["channels"] = list(to)
                for st in r.get("then") or []:
                    if (st.get("action") or "message") == "message":
                        st["channels"] = list(to)
            _write_json(RULES_FILE, doc)
        return True
    if key.startswith("script:"):
        sid = key[7:]
        with _file_lock:
            doc = _read_json(SCRIPTS_FILE, {})
            for sc in doc.get("scripts", []):
                if str(sc.get("id")) == sid:
                    sc["channels"] = list(to)
            _write_json(SCRIPTS_FILE, doc)
        return True
    return False


def _pc_default_names(key):
    """这个来源原来推给谁(给页面显示)"""
    try:
        names = {c["id"]: c["name"] for c in channels_list().get("channels", [])}
        ids = []
        if key == "presence":
            ids = _presence_notify_cfg().get("channels") or []
        elif key == "camera":
            ids = _camh_channels(_camh_cfg()) if "_camh_cfg" in globals() else []
        elif key in ("air", "system"):
            ids = _air_channels()
        elif key == "lottery":
            ids = _lot_channels()
        elif key.startswith("rule:"):
            r = next((x for x in _rules() if f"rule:{x.get('id')}" == key), None)
            if r:
                for st in [r] + list(r.get("then") or []):
                    ids += st.get("channels") or []
        elif key.startswith("trig:"):
            return "企业微信·默认"
        return "、".join(dict.fromkeys(names.get(i, i) for i in ids)) or ""
    except Exception:
        return ""


def push_route(data):
    """改某个推送推给谁:to = [渠道 id](空 = 恢复成它原来的)"""
    key = str(data.get("key") or "")
    if not key:
        raise ApiError("缺少 key")
    to = [str(x) for x in (data.get("to") or []) if str(x)]
    valid = {c["id"] for c in channels_list().get("channels", [])}
    bad = [x for x in to if x not in valid]
    if bad:
        raise ApiError("没有这个推送渠道：" + "、".join(bad))
    if key.startswith(("rule:", "script:")):
        _pc_write_through(key, to)
    else:
        with _pc_lock:
            d = _pc_load()
            d["to"][key] = to   # 空列表 = 不推送
            _write_json(PUSHCTL_FILE, d)
            _pc_cache.update(d=d, t=time.time())
    cloud_dirty()
    return {"key": key, "to": to}


def push_toggle(data):
    key = str(data.get("key") or "")
    if not key:
        raise ApiError("缺少 key")
    on = bool(data.get("on"))
    with _pc_lock:
        d = _pc_load()
        off = [k for k in d["off"] if k != key]
        if not on:
            off.append(key)
        d["off"] = off
        _write_json(PUSHCTL_FILE, d)
        _pc_cache.update(d=d, t=time.time())
    cloud_dirty()
    log(f"推送{'打开' if on else '关闭'}:{key}")
    return {"key": key, "on": on}


def push_export(data=None):
    """推送账号(企业微信应用、Webhook)+ 开关,导出成一份 JSON(里面有密钥,注意保管)"""
    d = _pc_load()
    accounts = []
    for a in _wecom_apps().values():
        accounts.append({k: a.get(k) for k in a if isinstance(a.get(k), (str, int, float, bool))})
    doc = {"rk_push": 1, "exported": stamp(), "wecom": accounts,
           "webhooks": _read_json(CHANNELS_FILE, {}).get("webhooks", []), "off": d["off"], "to": d.get("to", {})}
    return {"text": json.dumps(doc, ensure_ascii=False, indent=2),
            "summary": f"企业微信应用 {len(accounts)} 个、Webhook {len(doc['webhooks'])} 个、关掉的推送 {len(d['off'])} 个"}


def _write_wecom_accounts(accounts):
    """把 camera_config.py 里的 WECOM_ACCOUNTS 换成新的(其它内容不动)"""
    try:
        with open(CAMERA_CONFIG, encoding="utf-8") as f:
            src = f.read()
    except FileNotFoundError:
        src = ""
    new_line = "WECOM_ACCOUNTS = " + json.dumps(accounts, ensure_ascii=False, indent=4) + "\n"
    lines = src.splitlines(keepends=True)
    try:
        tree = ast.parse(src)
    except SyntaxError:
        raise ApiError("camera_config.py 有语法错误，没敢改")
    node = next((n for n in tree.body if isinstance(n, ast.Assign)
                 and any(isinstance(t, ast.Name) and t.id == "WECOM_ACCOUNTS" for t in n.targets)), None)
    if node:
        out = "".join(lines[:node.lineno - 1]) + new_line + "".join(lines[node.end_lineno:])
    else:
        out = src + ("\n" if src and not src.endswith("\n") else "") + new_line
    ast.parse(out)
    if src:
        shutil.copy(CAMERA_CONFIG, CAMERA_CONFIG + ".bak")
    os.makedirs(os.path.dirname(CAMERA_CONFIG), exist_ok=True)
    tmp = CAMERA_CONFIG + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        f.write(out)
    os.replace(tmp, CAMERA_CONFIG)


def push_import(data):
    doc = data.get("data")
    if isinstance(doc, str):
        try:
            doc = json.loads(doc)
        except Exception:
            raise ApiError("不是推送设置文件（JSON 解析失败）")
    if not isinstance(doc, dict) or doc.get("rk_push") != 1:
        raise ApiError("不是路由管家导出的推送设置")
    done = []
    wecom = [a for a in doc.get("wecom") or [] if isinstance(a, dict) and a.get("name") and a.get("corpid") and a.get("secret")]
    if wecom:
        _write_wecom_accounts(wecom)
        done.append(f"企业微信应用 {len(wecom)} 个")
    hooks = [w for w in doc.get("webhooks") or [] if isinstance(w, dict) and w.get("id")]
    if hooks:
        with _file_lock:
            cur = _read_json(CHANNELS_FILE, {})
            byid = {w.get("id"): w for w in cur.get("webhooks", [])}
            for w in hooks:
                byid[w["id"]] = w
            cur["webhooks"] = list(byid.values())
            _write_json(CHANNELS_FILE, cur)
        done.append(f"Webhook {len(hooks)} 个")
    if isinstance(doc.get("off"), list):
        with _pc_lock:
            d = _pc_load()
            d["off"] = [str(k) for k in doc["off"]]
            _write_json(PUSHCTL_FILE, d)
            _pc_cache.update(d=d, t=time.time())
        done.append(f"推送开关（关掉的 {len(doc['off'])} 个）")
    if isinstance(doc.get("to"), dict):
        with _pc_lock:
            d = _pc_load()
            d["to"] = {str(k): [str(x) for x in v] for k, v in doc["to"].items() if isinstance(v, list) and v}
            _write_json(PUSHCTL_FILE, d)
            _pc_cache.update(d=d, t=time.time())
        done.append(f"推给谁（改过的 {len(d['to'])} 个）")
    cloud_dirty()
    log("导入推送设置:" + "、".join(done))
    return {"msg": "已导入：" + ("、".join(done) if done else "没有可导入的内容")}


# ============================================================
# 彩票中奖推送:「阿波」App 把「我买了的票」同步过来,开奖后路由器自己对奖,中了推企业微信
# ============================================================

LOTTERY_FILE = os.path.join(BASE_DIR, "lottery.json")
_LOT_NAMES = {"ssq": "双色球", "kl8": "快乐8", "dlt": "超级大乐透", "qxc": "七星彩"}
_LOT_SPORT = {"dlt": "85", "qxc": "04"}
_LOT_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1"
_CN = ["", "一", "二", "三", "四", "五", "六", "七", "八", "九", "十"]
_lot_lock = threading.Lock()


def _lot_state():
    st = _read_json(LOTTERY_FILE, {})
    st.setdefault("tickets", [])
    st.setdefault("checked", {})      # "票id|期号" -> 已对过
    st.setdefault("pushed", [])
    return st


def lottery_sync(data):
    """App 发来全部票:[{id, game, from, to, multiple, added, saved(时间戳), bets:[{f,b,m,p,a}]}]"""
    tickets = data.get("tickets")
    if not isinstance(tickets, list):
        raise ApiError("tickets 格式不对")
    clean = []
    for t in tickets[:300]:
        if not isinstance(t, dict) or t.get("game") not in _LOT_NAMES:
            continue
        clean.append({k: t.get(k) for k in ("id", "game", "from", "to", "multiple", "added", "saved", "bets", "fav")})
    with _lot_lock:
        st = _lot_state()
        st["tickets"] = clean
        st["synced"] = stamp()
        _write_json(LOTTERY_FILE, st)
    threading.Thread(target=_lottery_check, daemon=True).start()
    return {"count": len(clean), "synced": st["synced"]}


def lottery_status(data):
    st = _lot_state()
    return {"count": len(st["tickets"]), "synced": st.get("synced"), "last_check": st.get("last_check"),
            "last_msg": st.get("last_msg"), "channel": _lot_channel_name()}


def lottery_test(data):
    ids = _lot_channels()
    if not ids:
        raise ApiError("路由管家里还没有推送渠道")
    res = send_to(ids, "彩票中奖推送", "测试：以后你买的彩票中奖了，开奖后会在这里推送 🎉")
    return {"results": res}


def _lot_channels():
    r = _push_route("lottery")
    if r is not None:
        return r
    chans = channels_list().get("channels", [])
    mine = [c["id"] for c in chans if "我的" in c.get("name", "")]
    if mine:
        return mine[:1]
    wecom = [c["id"] for c in chans if c.get("type") == "wecom"]
    return (wecom or [c["id"] for c in chans])[:1]


def _lot_channel_name():
    ids = _lot_channels()
    for c in channels_list().get("channels", []):
        if ids and c["id"] == ids[0]:
            return c.get("name")
    return None


def _lot_get(url, referer):
    req = urllib.request.Request(url, headers={"User-Agent": _LOT_UA, "Referer": referer,
                                               "Accept": "application/json, text/plain, */*"})
    with _no_proxy.open(req, timeout=20) as r:
        return json.loads(r.read().decode("utf-8", errors="replace"))


def _lot_draws(game, n=8):
    """最近几期开奖:[{issue, date, front:[int], back:[int], prizes:{奖级: 单注奖金}, fuyun:bool}]"""
    out = []
    if game in ("ssq", "kl8"):
        q = urlencode({"name": game, "pageNo": 1, "pageSize": n, "systemType": "PC"})
        obj = _lot_get("https://www.cwl.gov.cn/cwl_admin/front/cwlkj/search/kjxx/findDrawNotice?" + q, "https://www.cwl.gov.cn/")
        for r in obj.get("result") or []:
            prizes, fuyun = {}, False
            for p in r.get("prizegrades") or []:
                try:
                    tp = int(p.get("type") or 0)
                except Exception:
                    continue
                name = "福运奖" if (game == "ssq" and tp == 7) else (f"{_CN[tp]}等奖" if 0 < tp < len(_CN) else "")
                money = str(p.get("typemoney") or "").replace(",", "")
                if name == "福运奖" and str(p.get("typenum") or "0").replace(",", "") not in ("", "0"):
                    fuyun = True
                try:
                    if name and float(money) > 0:
                        prizes[name] = float(money)
                except Exception:
                    pass
            out.append({"issue": str(r.get("code")), "date": str(r.get("date") or "")[:10],
                        "front": [int(x) for x in str(r.get("red") or "").split(",") if x.strip().isdigit()],
                        "back": [int(x) for x in str(r.get("blue") or "").split(",") if x.strip().isdigit()],
                        "prizes": prizes, "fuyun": fuyun})
    else:
        q = urlencode({"gameNo": _LOT_SPORT[game], "provinceId": 0, "pageSize": n, "isVerify": 1, "pageNo": 1})
        obj = _lot_get("https://webapi.sporttery.cn/gateway/lottery/getHistoryPageListV1.qry?" + q, "https://static.sporttery.cn/")
        bc = 2 if game == "dlt" else 1
        for r in (obj.get("value") or {}).get("list") or []:
            nums = [int(x) for x in str(r.get("lotteryDrawResult") or "").split() if x.isdigit()]
            prizes = {}
            for p in r.get("prizeLevelList") or []:
                try:
                    v = float(str(p.get("stakeAmount") or "0").replace(",", ""))
                    if v > 0:
                        prizes[str(p.get("prizeLevel"))] = v
                except Exception:
                    pass
            out.append({"issue": str(r.get("lotteryDrawNum")), "date": str(r.get("lotteryDrawTime") or "")[:10],
                        "front": nums[:-bc], "back": nums[-bc:], "prizes": prizes, "fuyun": False})
    return out


def _comb(n, k):
    if k < 0 or n < k:
        return 0
    from math import comb
    return comb(n, k)


_FIXED = {"ssq": {"三等奖": 3000, "四等奖": 200, "五等奖": 10, "六等奖": 5, "福运奖": 5},
          "dlt": {"三等奖": 5000, "四等奖": 300, "五等奖": 150, "六等奖": 15, "七等奖": 5},
          "qxc": {"三等奖": 3000, "四等奖": 500, "五等奖": 30, "六等奖": 5}}
_KL8 = {10: {9: 8000, 8: 800, 7: 80, 6: 5, 5: 3, 0: 2}, 9: {9: 300000, 8: 2000, 7: 200, 6: 20, 5: 5, 4: 3, 0: 2},
        8: {8: 50000, 7: 800, 6: 88, 5: 10, 4: 3, 0: 2}, 7: {7: 10000, 6: 288, 5: 28, 4: 4, 0: 2},
        6: {6: 3000, 5: 30, 4: 10, 3: 3}, 5: {5: 1000, 4: 21, 3: 3}, 4: {4: 100, 3: 5, 2: 3}, 3: {3: 53, 2: 3},
        2: {2: 19}, 1: {1: 4.6}}


def _tier(game, k, j, fuyun):
    if game == "ssq":
        if (k, j) == (3, 0):
            return "福运奖" if fuyun else None
        return {(6, 1): "一等奖", (6, 0): "二等奖", (5, 1): "三等奖", (5, 0): "四等奖", (4, 1): "四等奖",
                (4, 0): "五等奖", (3, 1): "五等奖", (2, 1): "六等奖", (1, 1): "六等奖", (0, 1): "六等奖"}.get((k, j))
    return {(5, 2): "一等奖", (5, 1): "二等奖", (5, 0): "三等奖", (4, 2): "三等奖", (4, 1): "四等奖",
            (4, 0): "五等奖", (3, 2): "五等奖", (3, 1): "六等奖", (2, 2): "六等奖", (3, 0): "七等奖",
            (2, 1): "七等奖", (1, 2): "七等奖", (0, 2): "七等奖"}.get((k, j))


def _amount(game, name, draw):
    v = draw["prizes"].get(name)
    if v:
        return v
    return _FIXED.get(game, {}).get(name)


def _check_bet(game, bet, draw, mult):
    """返回 [(奖级, 注数, 单注奖金或 None)]"""
    f, b = [int(x) for x in bet.get("f") or []], [int(x) for x in bet.get("b") or []]
    m = max(1, int(bet.get("m") or 1)) * max(1, int(mult or 1))
    hits = []
    if game in ("ssq", "dlt"):
        fn, bn = (5, 2) if game == "dlt" else (6, 1)
        df, db = set(draw["front"]), set(draw["back"])
        hf, hb = len([x for x in f if x in df]), len([x for x in b if x in db])
        counts = {}
        for k in range(fn + 1):
            for j in range(bn + 1):
                n = _comb(hf, k) * _comb(len(f) - hf, fn - k) * _comb(hb, j) * _comb(len(b) - hb, bn - j)
                t = _tier(game, k, j, draw.get("fuyun")) if n else None
                if t:
                    counts[t] = counts.get(t, 0) + n
        for name in ["一等奖", "二等奖", "三等奖", "四等奖", "五等奖", "六等奖", "七等奖", "福运奖"]:
            if name in counts:
                hits.append((name, counts[name] * m, _amount(game, name, draw)))
        if game == "dlt" and bet.get("a"):
            for name, c, each in list(hits):
                if name in ("一等奖", "二等奖"):
                    add = next((v for k, v in draw["prizes"].items() if name in k and "追加" in k), None)
                    hits.append((name + "（追加）", c, add or (each * 0.8 if each else None)))
    elif game == "kl8":
        drawn = set(draw["front"])
        h = len([x for x in f if x in drawn])
        N = min(int(bet.get("p") or len(f)), 10)
        for k in range(N, -1, -1):
            n = _comb(h, k) * _comb(len(f) - h, N - k)
            if not n:
                continue
            if N == 10 and k == 10:
                hits.append(("选十中十", n * m, None))
            elif k in _KL8.get(N, {}):
                hits.append((f"选{_CN[N]}中{'零' if k == 0 else _CN[k]}", n * m, _KL8[N][k]))
    elif game == "qxc":
        df, db = draw["front"], draw["back"]
        k = len([i for i in range(min(len(f), len(df))) if f[i] == df[i]])
        bh = bool(b and db and b[0] == db[0])
        name = {(6, True): "一等奖", (6, False): "二等奖", (5, True): "三等奖", (5, False): "四等奖", (4, True): "四等奖",
                (4, False): "五等奖", (3, True): "五等奖", (3, False): "六等奖", (2, True): "六等奖", (1, True): "六等奖",
                (0, True): "六等奖"}.get((k, bh))
        if name:
            hits.append((name, m, _amount("qxc", name, draw)))
    return hits


def _in_range(issue, a, b):
    try:
        i, a = int(issue), int(a)
        bb = int(b) if b else a
        return len(str(issue)) == len(str(a)) and a <= i <= bb
    except Exception:
        return False


def _fmt_nums(game, nums):
    return " ".join(str(x) if game == "qxc" else f"{x:02d}" for x in nums)


def _lottery_check():
    if not _lot_lock.acquire(blocking=False):
        return
    try:
        st = _lot_state()
        tickets = st["tickets"]
        games = sorted({t["game"] for t in tickets})
        now = datetime.now()
        msgs = []
        for g in games:
            try:
                draws = _lot_draws(g)
            except Exception as e:
                st["last_msg"] = f"{_LOT_NAMES[g]}开奖数据没拿到: {e}"
                continue
            for d in draws:
                try:
                    dd = datetime.strptime(d["date"], "%Y-%m-%d")
                except Exception:
                    continue
                if (now - dd).days > 2:          # 只推最近两天开的,老票不翻旧账
                    continue
                for t in tickets:
                    if t["game"] != g or not _in_range(d["issue"], t.get("from"), t.get("to")):
                        continue
                    key = f"{t.get('id')}|{d['issue']}"
                    if key in st["checked"]:
                        continue
                    saved = float(t.get("saved") or 0)
                    if saved and datetime.fromtimestamp(saved).date() > dd.date():
                        st["checked"][key] = "开奖后才加的"
                        continue
                    hits = []
                    for bet in t.get("bets") or []:
                        for h in _check_bet(g, bet, d, t.get("multiple")):
                            hits.append((bet, h))
                    st["checked"][key] = bool(hits)
                    if not hits:
                        continue
                    lines, total, floating = [], 0.0, False
                    for bet, (name, cnt, each) in hits:
                        if each is None:
                            floating = True
                            lines.append(f"{name} {cnt} 注（浮动奖，以官方为准）")
                        else:
                            total += each * cnt
                            lines.append(f"{name} {cnt} 注 × {each:g} 元")
                    draw_txt = _fmt_nums(g, d["front"]) + (" + " + _fmt_nums(g, d["back"]) if d["back"] else "")
                    mine = "\n".join(_fmt_nums(g, [int(x) for x in b.get("f") or []]) +
                                     (" + " + _fmt_nums(g, [int(x) for x in b.get("b") or []]) if b.get("b") else "")
                                     for b in {id(b): b for b, _ in hits}.values())
                    head = f"🎉 {_LOT_NAMES[g]} 第{d['issue']}期 中奖了！"
                    money = (f"合计 {total:,.0f} 元" if total >= 10 else f"合计 {total:g} 元") + ("（另有浮动奖）" if floating else "")
                    msgs.append(f"{head}\n开奖号码：{draw_txt}\n中奖号码：{mine}\n" + "\n".join(lines) + f"\n{money}")
        if msgs:
            ids = _lot_channels()
            for m in msgs:
                if ids:
                    send_to(ids, "彩票中奖", m, source="lottery")
                st["pushed"] = (st["pushed"] + [{"at": stamp(), "text": m}])[-30:]
            st["last_msg"] = f"推送了 {len(msgs)} 条中奖"
        # checked 只留最近的
        if len(st["checked"]) > 2000:
            st["checked"] = dict(list(st["checked"].items())[-1000:])
        st["last_check"] = stamp()
        _write_json(LOTTERY_FILE, st)
    except Exception as e:
        log(f"彩票对奖出错: {e}")
    finally:
        _lot_lock.release()


def _lottery_loop():
    """晚上 21:20 ~ 23:59 每 10 分钟看一次(各彩种 21:15~21:30 开奖,公告一般 21:40 前后出),早上 8 点再补一次"""
    time.sleep(60)
    while True:
        try:
            now = datetime.now()
            if _lot_state()["tickets"] and ((now.hour == 21 and now.minute >= 20) or now.hour in (22, 23)
                                           or (now.hour == 8 and now.minute < 10)):
                _lottery_check()
        except Exception as e:
            log(f"彩票对奖循环出错: {e}")
        time.sleep(600)


ACTIONS = {
    "ping": ping,
    "tasks.list": tasks_list,
    "tasks.run": tasks_run,
    "channels.list": lambda d: channels_list(),
    "channels.save": channels_save,
    "channels.delete": channels_delete,
    "channels.test": channels_test,
    "rules.list": rules_list,
    "rules.save": rules_save,
    "rules.delete": rules_delete,
    "rules.toggle": rules_toggle,
    "rules.run": rules_run,
    "rules.events": rules_events_status,
    "cron.list": cron_list,
    "cron.save": cron_save,
    "settings.list": settings_list,
    "settings.save": settings_save,
    "settings.undo": settings_undo,
    "cloud.get": cloud_get,
    "cloud.save": cloud_save,
    "cloud.test": cloud_test,
    "cloud.status": cloud_status,
    "scripts.list": scripts_list,
    "scripts.get": scripts_get,
    "scripts.param_save": scripts_param_save,
    "scripts.check": scripts_check,
    "scripts.save": scripts_save,
    "scripts.delete": scripts_delete,
    "scripts.run": scripts_run,
    "scripts.log": scripts_log,
    "scripts.stop": scripts_stop,
    "system.update": system_update,
    "system.restart": system_restart,
    "system.mem": system_mem,
    "proxy.status": proxy_status,
    "cooker.status": cooker_status,
    "speaker.status": speaker_status,
    "fs.list": fs_list,
    "fs.read": fs_read,
    "fs.unlock": fs_unlock,
    "fs.write": fs_write,
    "fs.restart": fs_restart,
    "speaker.cmd": speaker_cmd,
    "speaker.master": speaker_master,
    "presence.state": presence_state,
    "presence.person": presence_person,
    "presence.order": presence_order,
    "board.get": board_get,
    "mi.status": mi_status,
    "mi.save": mi_save,
    "mi.check": mi_check,
    "mi.diag": mi_diag,
    "mi.pw_start": mi_pw_start,
    "mi.pw_finish": mi_pw_finish,
    "mi.sms_code": mi_sms_code,
    "mi.cred_save": mi_cred_save,
    "mi.cred_clear": mi_cred_clear,
    "mi.auto_status": mi_auto_status,
    "mi.auto_test": mi_auto_test,
    "mi.sms_setup": mi_sms_setup,
    "mi.update": mi_update,
    "mi.lock_kitchen": mi_lock_kitchen,
    "mi.local_detect": mi_local_detect,
    "mi.local_save": mi_local_save,
    "mi.local_test": mi_local_test,
    "board.save": board_save,
    "board.timer": board_timer,
    "air.status": air_status,
    "air.led": air_led,
    "air.homekit": air_homekit,
    "air.hist": air_hist,
    "air.report": air_report,
    "air.save": air_save,
    "air.rule_del": air_rule_del,
    "air.rule_test": air_rule_test,
    "presence.person_del": presence_person_del,
    "presence.device": presence_device,
    "presence.device_del": presence_device_del,
    "presence.enroll": presence_enroll,
    "presence.enroll_cancel": presence_enroll_cancel,
    "presence.settings": presence_settings,
    "presence.restart": presence_restart,
    "presence.config": presence_config,
    "presence.virtual": presence_virtual,
    "presence.mi_cloud": presence_mi_cloud,
    "presence.mi_add": presence_mi_add,
    "presence.mi_edit": presence_mi_edit,
    "presence.mi_del": presence_mi_del,
    "presence.virtual_del": presence_virtual_del,
    "presence.virtual_set": presence_virtual_set,
    "presence.unpair": presence_unpair,
    "presence.wifireset": presence_wifireset,
    "presence.notify": presence_notify,
    "presence.notify_test": presence_notify_test,
    "presence.log": presence_log,
    "presence.zone": presence_zone,
    "presence.zone_del": presence_zone_del,
    "presence.sensor": presence_sensor,
    "presence.sensor_del": presence_sensor_del,
    "presence.backup_now": presence_backup_now,
    "presence.backups": presence_backups,
    "presence.restore": presence_restore,
    "migrate.scan": migrate_scan,
    "migrate.export": migrate_export,
    "migrate.export_status": migrate_export_status,
    "migrate.chunk": migrate_chunk,
    "migrate.done": migrate_done,
    "migrate.cloud_cred": migrate_cloud_cred,
    "migrate.restore_chunk": migrate_restore_chunk,
    "migrate.restore_plan": migrate_restore_plan,
    "migrate.restore_apply": migrate_restore_apply,
    "migrate.restore_status": migrate_restore_status,
    "migrate.reboot": migrate_reboot,
    "presence.ota_chunk": presence_ota_chunk,
    "presence.ota_flash": presence_ota_flash,
    "speaker.say": speaker_say,
    "speaker.voice_part": speaker_voice_part,
    "backup.export": backup_export,
    "backup.import": backup_import,
    "cooker.check": cooker_check,
    "cooker.settings": cooker_settings,
    "cooker.ip_save": cooker_ip_save,
    "cooker.param_save": cooker_param_save,
    "cooker.periods_save": cooker_periods_save,
    "proxy.test": proxy_test,
    "proxy.restart": proxy_restart,
    "proxy.update_sub": proxy_update_sub,
    "proxy.set_sub": proxy_set_sub,
    "log.tail": log_tail,
    "camhealth.status": camhealth_status,
    "camhealth.save": camhealth_save,
    "camhealth.check": camhealth_check,
    "camhealth.restart": camhealth_restart,
    "camhealth.mi_login": camhealth_mi_login,
    "camhealth.test": camhealth_test,
    "tixing.status": tixing_status,
    "tixing.install": tixing_install,
    "tixing.restart": tixing_restart,
    "tixing.settings": tixing_settings,
    "tixing.http": tixing_http,
    "push.list": push_list,
    "push.toggle": push_toggle,
    "push.route": push_route,
    "push.export": push_export,
    "push.import": push_import,
    "lottery.sync": lottery_sync,
    "lottery.status": lottery_status,
    "lottery.test": lottery_test,
}


# ============================================================
# MQTT 请求分发
# ============================================================

def handle_request(req: dict, via: str = "mqtt") -> dict:
    """处理一条请求,返回应答(不含 id)。via: mqtt(EMQX,可能来自外网) / lan(内网 HTTP)。"""
    token = str(req.get("token") or "")
    want = str(_g.get("HTTP_TOKEN") or "")
    action = str(req.get("action") or "")
    if token.startswith("air:"):
        # 家人用的「只看空气」连接码(阿波精简版小组件):只能读空气,别的都不行
        key = str(_board_cfg().get("key") or "")
        if not key or not hmac.compare_digest(token[4:].encode(), key.encode()):
            return {"ok": False, "msg": "空气连接码不对或已经换了,请重新复制"}
        if action in ("lottery.sync", "lottery.status", "lottery.test"):
            # 阿波 App 用同一个连接码同步彩票、开奖后中奖推送
            try:
                return {"ok": True, "data": ACTIONS[action](req.get("data") or {})}
            except ApiError as e:
                return {"ok": False, "msg": str(e)}
            except Exception as e:
                return {"ok": False, "msg": f"路由器出错: {e}"}
        if action != "air.status":
            return {"ok": False, "msg": "这个连接码只能看空气"}
        try:
            st = air_status({"hist": min(int((req.get("data") or {}).get("hist") or 0), 96)})
            return {"ok": True, "data": {k: st.get(k) for k in ("host", "now", "link", "hist") if k in st} | {"rules": []}}
        except Exception as e:
            return {"ok": False, "msg": f"路由器出错: {e}"}
    if not want or not hmac.compare_digest(token.encode(), want.encode()):
        return {"ok": False, "msg": "token 不对,检查 App 设置里的令牌"}
    fn = ACTIONS.get(action)
    if not fn:
        return {"ok": False, "msg": f"不认识的操作「{action[:30]}」,路由器端可能需要更新"}
    if action in LAN_ONLY and via != "lan":
        return {"ok": False, "msg": "为了安全,这个操作只能在家里 Wi-Fi 下用"}
    data = req.get("data") or {}
    if not isinstance(data, dict):
        return {"ok": False, "msg": "data 格式不对"}
    try:
        return {"ok": True, "data": fn(data)}
    except ApiError as e:
        return {"ok": False, "msg": str(e)}
    except Exception as e:
        log(f"处理 {action} 出错: {e}")
        return {"ok": False, "msg": f"路由器出错: {e}"}


def _on_req(client, userdata, msg):
    try:
        req = json.loads(msg.payload.decode("utf-8", errors="replace"))
        if not isinstance(req, dict):
            return
    except Exception:
        log("收到一条无法解析的请求,已忽略")
        return
    reply = str(req.get("reply") or "")
    if not reply.startswith(RESP_PREFIX) or len(reply) > 120 or any(c in reply for c in "#+"):
        log("请求里的 reply topic 不合法,已忽略")
        return

    def work():
        resp = handle_request(req)
        resp["id"] = req.get("id")
        try:
            client.publish(reply, json.dumps(resp, ensure_ascii=False), qos=1)
        except Exception as e:
            log(f"回复失败: {e}")

    threading.Thread(target=work, daemon=True).start()


TOPIC_BOARD = "home/board/timer"
TOPIC_AIR = "home/air/report"


def _on_air_report(client, userdata, msg):
    """快捷指令经 EMQX HTTP 接口发来:{"k":"看板口令"} → 把现在的空气推送到企业微信。
    只认看板口令,只能触发这一条推送。"""
    try:
        d = json.loads(msg.payload.decode("utf-8", errors="replace") or "{}")
        want = str(_board_cfg().get("key") or "")
        if not isinstance(d, dict) or not want or not hmac.compare_digest(str(d.get("k") or "").encode(), want.encode()):
            log("[空气] MQTT 查询口令不对,已忽略")
            return
        now = time.time()
        if now - _air.get("mqtt_at", 0) < 10:                # 防连点
            return
        _air["mqtt_at"] = now
        air_report({"push": True})
        log("[空气] 快捷指令查询,已推送")
    except Exception as e:
        log(f"[空气] MQTT 查询出错: {e}")


def _on_board_timer(client, userdata, msg):
    """快捷指令经 EMQX HTTP 接口发来的看板倒计时:{"k":"看板口令","until":"15:40","name":"闹钟"}
    也可以 {"k":..,"min":30} 或 {"k":..,"stop":1}。只认看板口令,只能开始 / 取消倒计时。"""
    try:
        d = json.loads(msg.payload.decode("utf-8", errors="replace"))
        if not isinstance(d, dict):
            return
        want = str(_board_cfg().get("key") or "")
        if not want or not hmac.compare_digest(str(d.get("k") or "").encode(), want.encode()):
            log("[看板] MQTT 倒计时口令不对,已忽略")
            return
        r = board_timer(d)
        log(f"[看板] MQTT 倒计时: {r.get('msg')}")
    except ApiError as e:
        log(f"[看板] MQTT 倒计时没成功: {e}")
    except Exception as e:
        log(f"[看板] MQTT 倒计时出错: {e}")


def _attach_loop():
    """等 task_trigger 的 MQTT 客户端建好,把请求 topic 挂上去。"""
    while True:
        client = _g.get("_mqtt_client")
        if client is not None:
            break
        if not _g.get("MQTT_ENABLE", True):
            log("MQTT 没启用,App 连不上")
            return
        time.sleep(0.5)

    # 只给这个 topic 单独注册回调,task_trigger 原来的 on_message 不会收到它
    client.message_callback_add(TOPIC_REQ, _on_req)
    client.message_callback_add(TOPIC_BOARD, _on_board_timer)
    client.message_callback_add(TOPIC_AIR, _on_air_report)
    client.message_callback_add(TOPIC_MI_SMS, _on_mi_sms)

    orig = client.on_connect

    def on_connect(*args, **kwargs):
        if orig:
            orig(*args, **kwargs)
        try:
            client.subscribe(TOPIC_REQ, qos=1)
            client.subscribe(TOPIC_BOARD, qos=1)
            client.subscribe(TOPIC_AIR, qos=1)
            client.subscribe(TOPIC_MI_SMS, qos=1)
            log(f"已订阅 App 请求 topic: {TOPIC_REQ}")
        except Exception as e:
            log(f"订阅 {TOPIC_REQ} 失败: {e}")

    client.on_connect = on_connect
    try:
        if client.is_connected():
            client.subscribe(TOPIC_REQ, qos=1)
            client.subscribe(TOPIC_BOARD, qos=1)
            client.subscribe(TOPIC_AIR, qos=1)
            client.subscribe(TOPIC_MI_SMS, qos=1)
            log(f"已订阅 App 请求 topic: {TOPIC_REQ}")
    except Exception:
        pass


_started = False


def _cooker_patch_loop():
    """cooker.py 可能比本模块晚加载:等一会儿,加载了就把跨零点时段的判断补上。
    顺便给播报模块挂上音箱总开关。"""
    import sys
    for _ in range(120):
        _speak_patch(_g.get("_speak"))
        m = _g.get("_cooker") or sys.modules.get("cooker")
        if m is not None and hasattr(m, "command"):
            _cooker_patch(m)
            _cooker_ip_patch(m)
            return
        time.sleep(1)


def start(g):
    """由 task_trigger.py 的 main() 调用,传入它的 globals()。"""
    global _g, _started
    if _started:
        return
    _started = True
    _g = g
    _boot_trace()
    _share_ssl_ctx()
    _share_fake_ua()
    threading.Thread(target=_attach_loop, daemon=True).start()
    threading.Thread(target=_scheduler_loop, daemon=True).start()
    threading.Thread(target=_cloud_loop, daemon=True).start()
    threading.Thread(target=_cooker_patch_loop, daemon=True).start()
    threading.Thread(target=_presence_watch_loop, daemon=True).start()
    threading.Thread(target=_rule_event_loop, daemon=True).start()
    threading.Thread(target=_board_loop, daemon=True).start()
    threading.Thread(target=_air_loop, daemon=True).start()
    threading.Thread(target=_air_sse_loop, daemon=True).start()
    threading.Thread(target=_mi_loop, daemon=True).start()
    threading.Thread(target=_camh_loop, daemon=True).start()
    try:
        _ensure_script_files()
        _register_scripts()
    except Exception as e:
        log(f"脚本初始化失败: {e}")
    _start_lan_server()
    log(f"模块已加载(v{VERSION}),规则 {len(_rules())} 条,Webhook {len(_webhooks())} 个")
