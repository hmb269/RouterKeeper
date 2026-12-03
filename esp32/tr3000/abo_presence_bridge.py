#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
阿波在家 · TR3000 端桥接服务
  1. 读取 ESP32 发布的设备清单（abo/presence/devices），对填了固定 IP 的设备做 Wi-Fi 在线检测，
     结果发回 abo/presence/wifi/<设备id>，ESP32 会和蓝牙结果合并判断。
  2. 「小爱播报」开关 ⇄ 路由管家的音箱总开关（/root/routerkeeper/speaker_master.json）双向同步：
     控制中心 / ESP 网页里改了 → 写进总开关文件；路由管家 App 里改了 → 推给 ESP32 → 家庭 App 跟着变。
     app_api.py 每次播报前都会读这个文件，所以不用改 speak.py。
  3. 谁在家等状态写到 /tmp/abo_presence/state.json，其他脚本 import abo_presence 就能读。
  4. 可选：有人到家 / 离家时执行一条推送命令（比如企业微信脚本）。

配置文件：/root/abo_presence/config.json（install.sh 会生成）
"""
import json
import os
import shutil
import subprocess
import sys
import threading
import time
from datetime import datetime

import paho.mqtt.client as mqtt

CONF_FILE = "/root/abo_presence/config.json"
STATE_DIR = "/tmp/abo_presence"
STATE_FILE = STATE_DIR + "/state.json"

CONF = {
    "host": "127.0.0.1",
    "port": 1883,
    "user": "abo",
    "password": "",
    "prefix": "abo",
    "iface": "br-lan",
    "interval": 20,        # 每隔多少秒探测一次 Wi-Fi
    "grace": 300,          # 多少秒没回应才算 Wi-Fi 离线（iPhone 锁屏会间歇性断 Wi-Fi）
    "notify_cmd": "",      # 例：python3 /root/wecom_push.py --to 我的 "{msg}"   留空 = 不推送
    "master_file": "/root/routerkeeper/speaker_master.json",   # 路由管家的音箱总开关
}

WEEK = ["星期一", "星期二", "星期三", "星期四", "星期五", "星期六", "星期日"]


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


def load_conf():
    try:
        with open(CONF_FILE, encoding="utf-8") as f:
            CONF.update(json.load(f))
    except FileNotFoundError:
        log("没有配置文件，使用默认值：", CONF_FILE)
    except Exception as e:
        log("配置文件读取失败：", e)


def T(sub):
    return CONF["prefix"].rstrip("/") + "/" + sub


lock = threading.Lock()
state = {"xiaoai": True, "anyone": None, "people": {}, "devices": [], "wifi": {}, "updated": 0}
devices = []          # 来自 ESP32 的设备清单
last_ok = {}          # 设备 id -> 最近一次 Wi-Fi 有回应的时间
published = {}        # 设备 id -> (值, 发布时间)


def save_state():
    os.makedirs(STATE_DIR, exist_ok=True)
    with lock:
        state["updated"] = int(time.time())
        data = json.dumps(state, ensure_ascii=False, indent=1)
    tmp = STATE_FILE + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        f.write(data)
    os.replace(tmp, STATE_FILE)


# ---------------- 音箱总开关同步 ----------------
esp_on = None          # ESP32 那边「小爱播报」的状态
file_on = None         # 总开关文件里的状态
esp_resync = True      # ESP32 刚上线：以总开关文件为准，把状态推给它
mqtt_client = None


def read_master():
    try:
        with open(CONF["master_file"], encoding="utf-8") as f:
            return bool(json.load(f).get("on", True))
    except FileNotFoundError:
        return True
    except Exception:
        return None     # 正在写 / 格式不对，这次先不管


def write_master(on):
    path = CONF["master_file"]
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump({"on": on, "at": datetime.now().strftime("%Y-%m-%d %H:%M:%S")}, f, ensure_ascii=False, indent=2)
    os.replace(tmp, path)


def push_to_esp(on):
    if mqtt_client is not None:
        mqtt_client.publish(T("switch/xiaoai/set"), "ON" if on else "OFF")


def on_esp_xiaoai(on):
    """ESP32 报来「小爱播报」状态。"""
    global esp_on, file_on, esp_resync
    esp_on = on
    cur = read_master()
    if cur is None:
        return
    file_on = cur
    if esp_resync:
        esp_resync = False
        if on != cur:
            log("ESP32 刚上线，按路由管家的总开关同步过去：", "开" if cur else "关")
            push_to_esp(cur)
        return
    if on != cur:
        write_master(on)
        file_on = on
        log("家庭 App / 网页改了小爱播报 → 总开关", "开" if on else "关")


def master_loop():
    """盯着总开关文件，路由管家 App 里一改就推给 ESP32。"""
    global file_on
    while True:
        try:
            cur = read_master()
            if cur is not None and cur != file_on:
                file_on = cur
                with lock:
                    state["xiaoai"] = cur
                save_state()
                if esp_on is not None and esp_on != cur:
                    log("路由管家改了总开关 → 小爱播报", "开" if cur else "关")
                    push_to_esp(cur)
        except Exception as e:
            log("总开关同步出错：", e)
        time.sleep(1)


def notify(msg):
    cmd = CONF.get("notify_cmd") or ""
    if not cmd:
        return
    now = datetime.now()
    text = "%s %s\n%s" % (now.strftime("%Y-%m-%d %H:%M:%S"), WEEK[now.weekday()], msg)
    try:
        subprocess.Popen(cmd.replace("{msg}", text.replace('"', "'")), shell=True)
    except Exception as e:
        log("推送失败：", e)


# ---------------- Wi-Fi 探测 ----------------
ARPING = shutil.which("arping")


def probe(ip):
    iface = CONF["iface"]
    if ARPING:
        try:
            r = subprocess.run([ARPING, "-q", "-c", "2", "-w", "3", "-I", iface, ip],
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=6)
            if r.returncode == 0:
                return True
        except Exception:
            pass
    # 兜底：ping 一下让内核去问 ARP，再看邻居表
    try:
        subprocess.run(["ping", "-c", "1", "-W", "1", ip],
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=4)
        out = subprocess.run(["ip", "neigh", "show", ip], capture_output=True, text=True, timeout=3).stdout
        return "lladdr" in out and any(s in out for s in ("REACHABLE", "DELAY", "PROBE"))
    except Exception:
        return False


def wifi_loop(client):
    while True:
        try:
            with lock:
                devs = [d for d in devices if (d.get("ip") or "").strip()]
            now = time.time()
            for d in devs:
                did = int(d["id"])
                if probe(d["ip"].strip()):
                    last_ok[did] = now
                online = (now - last_ok.get(did, 0)) < CONF["grace"]
                val = "1" if online else "0"
                old = published.get(did)
                if old is None or old[0] != val or now - old[1] > 300:
                    client.publish(T("presence/wifi/%d" % did), val, retain=True)
                    published[did] = (val, now)
                    if old is None or old[0] != val:
                        log("Wi-Fi", d.get("name"), d["ip"], "在线" if online else "离线")
                with lock:
                    state["wifi"][str(did)] = online
            save_state()
        except Exception as e:
            log("Wi-Fi 检测出错：", e)
        time.sleep(CONF["interval"])


# ---------------- MQTT ----------------
def on_connect(client, userdata, flags, rc, properties=None):
    log("MQTT 已连接", rc)
    client.subscribe(T("presence/devices"))
    client.subscribe(T("presence/anyone"))
    client.subscribe(T("presence/person/+"))
    client.subscribe(T("switch/xiaoai/state"))
    client.subscribe(T("presence/node/+/status"))


def on_message(client, userdata, msg):
    global devices, esp_resync
    topic = msg.topic
    payload = msg.payload.decode("utf-8", "ignore")
    changed = True
    if topic == T("presence/devices"):
        try:
            with lock:
                devices = json.loads(payload) if payload else []
                state["devices"] = devices
            log("设备清单更新：%d 台" % len(devices))
        except Exception as e:
            log("设备清单解析失败：", e)
    elif topic == T("switch/xiaoai/state"):
        on_esp_xiaoai(payload.strip().upper() == "ON")
        with lock:
            state["xiaoai"] = bool(file_on) if file_on is not None else True
    elif topic.startswith(T("presence/node/")) and topic.endswith("/status"):
        if payload.strip() == "online":
            esp_resync = True       # 接下来收到的播报状态以总开关文件为准
        changed = False
    elif topic == T("presence/anyone"):
        with lock:
            old = state["anyone"]
            state["anyone"] = payload.strip() == "1"
        if old is not None and old != state["anyone"] and not msg.retain:
            notify("家里现在" + ("有人" if state["anyone"] else "没人了"))
    elif topic.startswith(T("presence/person/")):
        pid = topic[len(T("presence/person/")):]
        if "/" in pid:
            return
        if not payload:
            with lock:
                state["people"].pop(pid, None)
        else:
            try:
                p = json.loads(payload)
            except Exception:
                return
            with lock:
                old = state["people"].get(pid)
                state["people"][pid] = {"name": p.get("name"), "home": bool(p.get("home"))}
            if old is not None and old.get("home") != bool(p.get("home")) and not msg.retain:
                notify("%s %s" % (p.get("name"), "到家了" if p.get("home") else "离家了"))
    else:
        changed = False
    if changed:
        save_state()


def main():
    load_conf()
    os.makedirs(STATE_DIR, exist_ok=True)
    save_state()
    cid = "abo-presence-bridge"
    try:
        client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id=cid)
    except AttributeError:
        client = mqtt.Client(client_id=cid)
    if CONF.get("user"):
        client.username_pw_set(CONF["user"], CONF.get("password") or None)
    client.on_connect = on_connect
    client.on_message = on_message
    client.reconnect_delay_set(min_delay=2, max_delay=60)
    while True:
        try:
            client.connect(CONF["host"], int(CONF["port"]), keepalive=60)
            break
        except Exception as e:
            log("连接 MQTT 失败，10 秒后重试：", e)
            time.sleep(10)
    global mqtt_client, file_on
    mqtt_client = client
    file_on = read_master()
    with lock:
        state["xiaoai"] = True if file_on is None else file_on
    client.loop_start()
    threading.Thread(target=master_loop, daemon=True).start()
    log("音箱总开关文件：", CONF["master_file"], "当前", "开" if file_on is not False else "关")
    log("arping：", ARPING or "没有，改用 ping + 邻居表")
    wifi_loop(client)


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        sys.exit(0)
