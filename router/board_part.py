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
    "alarm_min": 10,
    "mid": "photos",                    # 中间那张卡片: photos 相册 / said 小爱刚说
    "photos": [],                       # [{id, w, h, fit: cover/contain, z: 缩放, x/y: 位置 0-100}]
    "photo_sec": 15,                    # 每张照片停多少秒                    # 时间到了全屏闪多少分钟,之后回到正常页面,留个「未确认」
    "switches": [],                     # 虚拟设备 id
    "night": {"on": True, "from": "23:00", "to": "06:30", "level": 0.35},
    "seconds": True,
}


def _board_cfg():
    c = _read_json(BOARD_FILE, {})
    out = json.loads(json.dumps(BOARD_DEFAULT))
    out.update({k: v for k, v in c.items() if k in BOARD_DEFAULT or k in ("key", "message_at", "rev", "timer", "photo_focus")})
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


_board_tile_size = {}


def board_get(data):
    c = _board_cfg()
    c["tile_size"] = _read_json(BOARD_FILE, {}).get("tile_size") or [270, 234]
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
    if isinstance(data.get("nba_teams"), list):
        c["nba_teams"] = [str(x).upper() for x in data["nba_teams"] if str(x).upper() in NBA_TEAMS][:6]
    if isinstance(data.get("timers"), list):
        c["timers"] = [max(1, min(1440, int(t))) for t in data["timers"] if int(t) > 0][:3]   # 按 App 里的顺序,可以重复
    if isinstance(data.get("timer_names"), list):
        c["timer_names"] = [str(x or "").strip()[:8] for x in data["timer_names"]][:3]
    if "timer_speak" in data:
        c["timer_speak"] = bool(data["timer_speak"])
    if data.get("mid") in ("photos", "said"):
        c["mid"] = data["mid"]
    if "photo_focus" in data:                        # App 正在调某张照片:看板马上切到这张、先不轮播;传空就是调完了
        if data["photo_focus"]:
            c["photo_focus"] = {"id": str(data["photo_focus"])[:16], "t": int(time.time() * 1000)}
        else:
            c.pop("photo_focus", None)
    if "photo_sec" in data:
        c["photo_sec"] = max(5, min(600, int(data["photo_sec"] or 15)))
    if isinstance(data.get("photos"), list):       # 只改顺序和显示方式;加照片、删照片走 board.photo_add / photo_del
        have = {p["id"]: p for p in (_read_json(BOARD_FILE, {}).get("photos") or [])}
        out = []
        for p in data["photos"]:
            o = have.get(str((p or {}).get("id")))
            if not o or o in out:
                continue
            o = dict(o)
            o["fit"] = "contain" if p.get("fit") == "contain" else "cover"
            o["z"] = round(max(1.0, min(3.0, float(p.get("z") or 1))), 2)
            o["x"] = round(max(0.0, min(100.0, float(p.get("x", 50)))), 1)
            o["y"] = round(max(0.0, min(100.0, float(p.get("y", 50)))), 1)
            out.append(o)
        c["photos"] = out
    if "alarm_min" in data:
        c["alarm_min"] = max(1, min(120, int(data["alarm_min"] or 10)))
    if isinstance(data.get("switches"), list):
        c["switches"] = [int(x) for x in data["switches"]][:6]
    if isinstance(data.get("night"), dict):
        n = data["night"]
        okt = lambda s, d: s if re.fullmatch(r"\d{1,2}:\d{2}", str(s or "")) else d
        c["night"] = {"on": bool(n.get("on")), "from": okt(n.get("from"), "23:00"), "to": okt(n.get("to"), "06:30"),
                      "level": max(0.05, min(0.9, float(n.get("level") or 0.35)))}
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
    out["alarm_min"] = int(c.get("alarm_min") or 10)
    out["mid"] = c.get("mid") or "photos"
    out["photos"] = [{k: p.get(k) for k in ("id", "w", "h", "fit", "z", "x", "y")} for p in (c.get("photos") or [])]
    out["photo_sec"] = int(c.get("photo_sec") or 15)
    f = c.get("photo_focus") or {}
    out["photo_focus"] = f if f.get("t", 0) > (time.time() - 120) * 1000 else None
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
        name = str(body.get("name") or "").strip()[:8]
        now = int(time.time())
        with _board_lock:
            c = _read_json(BOARD_FILE, {})
            c["timer"] = {"start": now, "end": now + m * 60, "min": m, "name": name}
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
        elif u.path == "/board/photo" and method == "GET":
            pid = re.sub(r"[^0-9a-z]", "", (q.get("id") or [""])[0])[:16]
            fn = os.path.join(PHOTO_DIR, pid + ("_t" if (q.get("s") or [""])[0] == "t" else "") + ".jpg")
            if not pid or not os.path.isfile(fn):
                js(404, {"ok": False, "msg": "没有这张照片"})
            else:
                with open(fn, "rb") as f:
                    body = f.read()
                handler.send_response(200)
                handler.send_header("Content-Type", "image/jpeg")
                handler.send_header("Cache-Control", "max-age=31536000, immutable")   # id 不会复用
                handler.send_header("Content-Length", str(len(body)))
                handler.end_headers()
                handler.wfile.write(body)
        elif u.path == "/board/rev" and method == "GET":
            try:                                     # 看板顺便报一下中间卡片多大,App 的照片预览按这个比例画
                tw, th = int((q.get("tw") or ["0"])[0]), int((q.get("th") or ["0"])[0])
                if 100 < tw < 3000 and 100 < th < 3000 and [tw, th] != _board_tile_size.get("v"):
                    _board_tile_size["v"] = [tw, th]
                    with _board_lock:
                        cc = _read_json(BOARD_FILE, {})
                        cc["tile_size"] = [tw, th]
                        _write_json(BOARD_FILE, cc)
            except Exception:
                pass
            js(200, {"ok": True, "rev": c.get("rev") or 0})
        elif u.path == "/board/data" and method == "GET":
            # 同时最多 3 个在算,多的直接回「忙」,防止请求越堆越多把路由器内存吃光(6.5 以前就这么卡死过)
            if not _board_sem.acquire(blocking=False):
                js(503, {"ok": False, "msg": "忙,稍后再取"})
            else:
                try:
                    js(200, _board_data())
                finally:
                    _board_sem.release()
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
_SAID_FROM_KEYS = ("from", "sender", "source", "frm", "who", "name", "title", "app")


def _said_text(fn, a, kw):
    """从 enqueue 的参数里找出「念的那句话」。
    speak.py 的 enqueue 一般是 (来源/发件人, 内容, …),只拿第一个字符串会拿到「周周」「家庭看板」这种来源名。"""
    args = {}
    while getattr(fn, "_rk_orig", None) is not None:   # 总开关那层包装没有参数名,往里找原函数
        fn = fn._rk_orig
    try:
        import inspect
        args = dict(inspect.signature(fn).bind_partial(*a, **kw).arguments)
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
                frm = next((x for x in strs if x != text and len(x) <= 12), "")
    return text, frm


def _said_record(text, frm=""):
    text = str(text or "").strip()
    if not text:
        return
    try:
        with _board_lock:
            lst = _read_json(SAID_RECENT_FILE, [])
            if lst and lst[-1].get("text") == text and time.time() - lst[-1].get("t", 0) < 10:
                return                                    # 同一句话同时走了两层,只记一次
            lst.append({"t": int(time.time()), "text": text[:300], "from": str(frm or "")[:20]})
            _write_json(SAID_RECENT_FILE, lst[-20:])
    except Exception:
        pass


def _said_patch(sp):
    if sp is None or getattr(sp, "_rk_said_patched", False):
        return

    def wrap(fn, voice):
        def inner(*a, **kw):
            r = fn(*a, **kw)
            if not (isinstance(r, dict) and r.get("muted")):
                if voice:
                    _said_record("（一段语音喊话）")
                else:
                    _said_record(*_said_text(fn, a, kw))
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


# ---------------- 相册 ----------------
# App 在手机上把照片缩到长边 1280、再做一张 300 的缩略图，走内网通道传上来。
# 路由器闪存很小，存满了整个路由管家都会出问题（6.3~6.6 就因为这个停过）：
# 最多 40 张、总共 15 MB，而且存完以后闪存至少还要剩 25 MB，不够就不收。

PHOTO_DIR = os.path.join(BASE_DIR, "board_photos")
PHOTO_MAX_N = 40
PHOTO_MAX_BYTES = 15 * 1024 * 1024
PHOTO_KEEP_FREE = 25 * 1024 * 1024


def _disk_free():
    try:
        st = os.statvfs(BASE_DIR)
        return st.f_bavail * st.f_frsize
    except Exception:
        return 0


def board_photo_space(data):
    return {"used": _photo_bytes(), "max": PHOTO_MAX_BYTES, "free": _disk_free(), "keep": PHOTO_KEEP_FREE,
            "n": len(_read_json(BOARD_FILE, {}).get("photos") or []), "max_n": PHOTO_MAX_N}


def _photo_bytes():
    try:
        return sum(os.path.getsize(os.path.join(PHOTO_DIR, f)) for f in os.listdir(PHOTO_DIR))
    except Exception:
        return 0


def board_photo_add(data):
    import base64, random
    try:
        jpg = base64.b64decode(data.get("jpg") or "")
        thumb = base64.b64decode(data.get("thumb") or "")
    except Exception:
        raise ApiError("照片数据坏了")
    if jpg[:2] != b"\xff\xd8" or thumb[:2] != b"\xff\xd8":
        raise ApiError("只收 JPEG")
    if len(jpg) > 1200 * 1024:
        raise ApiError("这张照片太大了，请更新 App 后再加")
    with _board_lock:
        c = _read_json(BOARD_FILE, {})
        ps = c.get("photos") or []
        if len(ps) >= PHOTO_MAX_N:
            raise ApiError(f"最多 {PHOTO_MAX_N} 张，先删几张")
        need = len(jpg) + len(thumb)
        if _photo_bytes() + need > PHOTO_MAX_BYTES:
            raise ApiError("照片已经占满 15 MB 了，先删几张再加")
        if _disk_free() - need < PHOTO_KEEP_FREE:
            raise ApiError(f"路由器闪存只剩 {_disk_free() // 1048576} MB，再放照片会影响路由管家运行，不收了")
        os.makedirs(PHOTO_DIR, exist_ok=True)
        pid = "%x%04x" % (int(time.time()), random.randint(0, 0xFFFF))
        with open(os.path.join(PHOTO_DIR, pid + ".jpg"), "wb") as f:
            f.write(jpg)
        with open(os.path.join(PHOTO_DIR, pid + "_t.jpg"), "wb") as f:
            f.write(thumb)
        w, h = int(data.get("w") or 0), int(data.get("h") or 0)
        ps.append({"id": pid, "w": w, "h": h, "fit": "contain" if h > w else "cover", "z": 1, "x": 50, "y": 50})
        c["photos"] = ps
        c["rev"] = int(c.get("rev") or 0) + 1
        _write_json(BOARD_FILE, c)
    return {"id": pid, "n": len(ps)}


def board_photo_del(data):
    pid = re.sub(r"[^0-9a-z]", "", str(data.get("id") or ""))[:16]
    with _board_lock:
        c = _read_json(BOARD_FILE, {})
        c["photos"] = [p for p in (c.get("photos") or []) if p.get("id") != pid]
        c["rev"] = int(c.get("rev") or 0) + 1
        _write_json(BOARD_FILE, c)
    for suf in ("", "_t"):
        try:
            os.remove(os.path.join(PHOTO_DIR, pid + suf + ".jpg"))
        except Exception:
            pass
    return {"n": len(c["photos"])}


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
