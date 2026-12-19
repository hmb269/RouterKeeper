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
                    _air_rules_eval(d)
        except Exception as e:
            log(f"[空气] 出错: {e}")
        time.sleep(AIR_EVERY)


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


def _air_send(title, text, force=False, ids=None):
    ids = _air_channels() if ids is None else [str(x) for x in ids]
    if not ids:
        if force:
            raise ApiError("还没选推送渠道")
        return []

    def go():
        try:
            res = send_to(ids, title, text)
            bad = [r for r in res if not r.get("ok")]
            if bad:
                log(f"[空气] 推送失败: {bad[0].get('msg')}")
        except Exception as e:
            log(f"[空气] 推送出错: {e}")
    if force:
        return send_to(ids, title, text)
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
        _air_send(*_air_alert_msg(r, True, v), ids=ids)
    else:
        if not p["recover"] or not last.get("on") or last.get("skipped") or last.get("off"):
            return
        last["off"] = now
        mins = int((now - last["on"]) / 60)
        _air_send(*_air_alert_msg(r, False, v, mins, last.get("max"), last.get("min")), ids=ids)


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
            _air_send("⚠️ 大金空气传感器断线了",
                      f"\n已经 {_dur_cn(int(gone // 60))}取不到数据\n👉 灯常亮：卡在启动了，拔电再插上\n👉 灯全黑：等 1 分钟再看看")
        elif gone < 60 and _air["offline_sent"]:
            mins = int((mono - _air["offline_sent"]) / 60)
            _air["offline_sent"] = False
            _air_send("✅ 大金空气传感器连上了", f"\n断了大约 {_dur_cn(max(1, mins))}，数据已经恢复")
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
                    _air_send(*r)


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
BOARD_ICON180 = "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"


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