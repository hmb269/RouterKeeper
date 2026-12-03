# ============================================================
# 家庭看板(给旧 iPad 用的网页,内网 http://路由器:8089/board?k=口令)
# ============================================================
#
# 页面和数据都由内网通道直接提供,不走令牌,用一个短口令防止家里其他设备乱点。
# 设置存在 board.json,App 里「家庭看板」页面改。

BOARD_FILE = os.path.join(BASE_DIR, "board.json")
_board_cache = {"weather": None, "weather_at": 0, "weather_err": "", "virt": None, "virt_at": 0,
                "lunar_try": 0, "cooker": None, "cooker_at": 0}
_board_lock = threading.RLock()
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
    "timers": [60, 120],
    "timer_speak": True,                # 计时到了让小爱也说一声
    "switches": [],                     # 虚拟设备 id
    "night": {"on": True, "from": "23:00", "to": "06:30", "level": 0.35},
    "seconds": True,
}


def _board_cfg():
    c = _read_json(BOARD_FILE, {})
    out = json.loads(json.dumps(BOARD_DEFAULT))
    out.update({k: v for k, v in c.items() if k in BOARD_DEFAULT or k in ("key", "message_at", "rev", "timer", "alarms")})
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
        virt = [{"id": v.get("id"), "name": v.get("name"), "type": v.get("type")}
                for v in (_board_virtual(force=True) or [])]
    except Exception:
        pass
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
    if "seconds" in data:
        c["seconds"] = bool(data["seconds"])
    if "city" in data:
        c["city"] = str(data["city"] or "")[:20]
    if "lat" in data and "lon" in data:
        c["lat"] = max(-66.0, min(66.0, float(data["lat"])))
        c["lon"] = max(-180.0, min(180.0, float(data["lon"])))
        _board_cache["weather_at"] = 0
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
    if isinstance(data.get("timers"), list):
        c["timers"] = sorted({max(1, min(1440, int(t))) for t in data["timers"]})[:4]
    if "timer_speak" in data:
        c["timer_speak"] = bool(data["timer_speak"])
    if isinstance(data.get("switches"), list):
        c["switches"] = [int(x) for x in data["switches"]][:6]
    if isinstance(data.get("night"), dict):
        n = data["night"]
        okt = lambda s, d: s if re.fullmatch(r"\d{1,2}:\d{2}", str(s or "")) else d
        c["night"] = {"on": bool(n.get("on")), "from": okt(n.get("from"), "23:00"), "to": okt(n.get("to"), "06:30"),
                      "level": max(0.05, min(0.9, float(n.get("level") or 0.35)))}
    if data.get("clear_alarms"):
        c["alarms"] = []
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


def _board_weather(c):
    now = time.time()
    if _board_cache["weather"] is None:
        _board_cache["weather"] = _read_json(BOARD_WEATHER_FILE, None)   # 重启后先用上次的,不显示「获取中」
    if _board_cache["weather"] and _board_cache["weather_at"] and now - _board_cache["weather_at"] < 1200:
        return _board_cache["weather"]
    if now - _board_cache["weather_at"] < 120 and _board_cache["weather_err"]:
        return _board_cache["weather"]           # 刚失败过,两分钟内不重试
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
             "icon": _WMO.get(code, ("", "cloud"))[1], "day": bool(cur.get("is_day", 1)), "days": []}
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
    out["city"] = c.get("city") or ""
    out["message"] = c.get("message") or ""
    out["message_at"] = c.get("message_at") or 0
    out["timers"] = c.get("timers") or []
    out["rev"] = c.get("rev") or 0
    t = c.get("timer")
    if isinstance(t, dict) and t.get("end"):
        out["timer"] = {"start": t.get("start"), "end": t["end"], "min": t.get("min"), "label": _dur_cn(t.get("min") or 0)}
    lst = _read_json(PUSH_RECENT_FILE, [])
    out["push"] = lst[-1] if lst else None
    out["alarms"] = _board_alarms_live(c)
    rise, sset = _sun_minutes(c["lat"], c["lon"], now, True), _sun_minutes(c["lat"], c["lon"], now, False)
    fmt = lambda m: "--:--" if m is None else f"{m // 60:02d}:{m % 60:02d}"
    out["sun"] = {"rise": fmt(rise), "set": fmt(sset)}
    out["countdowns"] = _board_countdowns(c, now)
    out["lunar"] = _board_lunar(now)
    out["weather"] = _board_weather(c)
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
        m = max(1, min(1440, int(body.get("min") or 0)))
        now = int(time.time())
        with _board_lock:
            c = _read_json(BOARD_FILE, {})
            c["timer"] = {"start": now, "end": now + m * 60, "min": m}
            c["rev"] = int(c.get("rev") or 0) + 1
            _write_json(BOARD_FILE, c)
        return {"msg": f"开始倒计时 {_dur_cn(m)}"}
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
            send(200, BOARD_HTML.encode("utf-8"), "text/html; charset=utf-8")
        elif u.path == "/board/alarm":
            # 给 iPhone 快捷指令用:?t=07:30 加一个闹钟,?del=07:30 删一个,?clear=1 全删
            js(200, _board_alarm_api(q))
        elif u.path == "/board/rev" and method == "GET":
            js(200, {"ok": True, "rev": c.get("rev") or 0})
        elif u.path == "/board/data" and method == "GET":
            with _board_lock:
                js(200, _board_data())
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
            with _board_lock:
                c = _read_json(BOARD_FILE, {})
                t = c.get("timer")
                due = isinstance(t, dict) and not t.get("spoken") and time.time() >= (t.get("end") or 0)
                if due:
                    t["spoken"] = True
                    c["timer"] = t
                    _write_json(BOARD_FILE, c)
            if due and c.get("timer_speak", True):
                _speak_call({"from": "家庭看板", "text": f"倒计时{_dur_cn(t.get('min'))}到了".replace(" ", ""), "app": "sms"},
                            source="家庭看板", bypass=True)
        except Exception as e:
            log(f"看板计时出错: {e}")
        time.sleep(3)


# ---------- 闹钟(快捷指令设闹钟时顺便告诉看板) ----------

def _board_alarms_live(c):
    now = time.time()
    return sorted([a for a in (c.get("alarms") or []) if a.get("at", 0) + 60 > now], key=lambda a: a["at"])


def _board_alarm_next(hm):
    m = re.search(r"(\d{1,2})\s*[:：点时]\s*(\d{1,2})?", str(hm or ""))
    if not m:
        raise ApiError("时间看不懂,要像 07:30 这样")
    h, mi = int(m.group(1)), int(m.group(2) or 0)
    if not (0 <= h < 24 and 0 <= mi < 60):
        raise ApiError("时间不对")
    now = datetime.now()
    t = now.replace(hour=h, minute=mi, second=0, microsecond=0)
    if t <= now:
        t += timedelta(days=1)
    return f"{h:02d}:{mi:02d}", int(t.timestamp())


def _board_alarm_api(q):
    g = lambda k: (q.get(k) or [""])[0].strip()
    try:
        with _board_lock:
            c = _read_json(BOARD_FILE, {})
            lst = _board_alarms_live(c)
            if "set" in q:
                # 快捷指令「获取所有闹钟」后整批同步:set=07:30,08:15 (空 = 没有开着的闹钟)
                new = []
                for part in re.split(r"[,，\s\n]+", g("set")):
                    if part.strip():
                        try:
                            hm, at = _board_alarm_next(part)
                            if hm not in [a["t"] for a in new]:
                                new.append({"t": hm, "at": at, "label": ""})
                        except ApiError:
                            continue
                lst = sorted(new, key=lambda a: a["at"])[:8]
                msg = f"看板已同步 {len(lst)} 个闹钟" if lst else "没有开着的闹钟，看板上清空了"
            elif g("clear"):
                lst, msg = [], "看板上的闹钟都清掉了"
            elif g("del"):
                hm, _ = _board_alarm_next(g("del"))
                lst = [a for a in lst if a.get("t") != hm]
                msg = f"看板上 {hm} 的闹钟删掉了"
            elif g("t"):
                hm, at = _board_alarm_next(g("t"))
                lst = [a for a in lst if a.get("t") != hm] + [{"t": hm, "at": at, "label": g("label")[:20]}]
                lst = sorted(lst, key=lambda a: a["at"])[-8:]
                day = "今天" if datetime.fromtimestamp(at).date() == datetime.now().date() else "明天"
                msg = f"看板已显示闹钟 {day} {hm}"
            else:
                return {"ok": True, "alarms": lst, "msg": f"看板上有 {len(lst)} 个闹钟"}
            c["alarms"] = lst
            c["rev"] = int(c.get("rev") or 0) + 1
            _write_json(BOARD_FILE, c)
        return {"ok": True, "msg": msg, "alarms": lst}
    except ApiError as e:
        return {"ok": False, "msg": str(e)}
