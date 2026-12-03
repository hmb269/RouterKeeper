# -*- coding: utf-8 -*-
"""
给其他脚本用的小工具：读「阿波在家」的状态。
放在 /root/abo_presence/ 下，用法：

    import sys; sys.path.insert(0, "/root/abo_presence")
    from abo_presence import xiaoai_enabled, anyone_home, person_home

    if not xiaoai_enabled():
        return            # 总开关关着，不播（app_api.py 已经替 speak.py 拦了，一般不用自己判断）
"""
import json
import time

STATE_FILE = "/tmp/abo_presence/state.json"
MASTER_FILE = "/root/routerkeeper/speaker_master.json"   # 路由管家的音箱总开关


def _state(max_age=None):
    try:
        with open(STATE_FILE, encoding="utf-8") as f:
            s = json.load(f)
        if max_age and time.time() - s.get("updated", 0) > max_age:
            return None
        return s
    except Exception:
        return None


def xiaoai_enabled(default=True):
    """小爱播报总开关（就是路由管家里的音箱总开关）。读不到时默认开。"""
    try:
        with open(MASTER_FILE, encoding="utf-8") as f:
            return bool(json.load(f).get("on", default))
    except Exception:
        return default


def anyone_home(default=True):
    s = _state()
    if s is None or s.get("anyone") is None:
        return default
    return bool(s["anyone"])


def person_home(name, default=None):
    s = _state()
    if s is None:
        return default
    for p in s.get("people", {}).values():
        if p.get("name") == name:
            return bool(p.get("home"))
    return default


if __name__ == "__main__":
    print("小爱播报：", "开" if xiaoai_enabled() else "关")
    print("有人在家：", anyone_home())
    s = _state() or {}
    for pid, p in s.get("people", {}).items():
        print("  %s：%s" % (p.get("name"), "在家" if p.get("home") else "不在家"))
