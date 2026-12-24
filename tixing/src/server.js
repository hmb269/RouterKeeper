// 定时提醒 — Cloudflare Worker
// 部署：KV 绑定变量名 DB；机密 ADMIN_PASSWORD；Cron 触发器 "* * * * *"
// 管理页 /admin ；每个用户的页面 /u/<随机码>

const VERSION = "8.7";
const MAX_REM = 60, MAX_TIMES = 12, MAX_DATES = 120, MAX_TEXT = 1500, MAX_LOG = 200;

export default {
  async fetch(req, env, ctx) {
    try {
      if (!env.DB) return text("还没绑定 KV：到 Worker 的「设置 → 绑定」添加 KV 命名空间，变量名填 DB", 500);
      try { CHOST = new URL(req.url).host; } catch {}
      return await route(req, env, ctx);
    } catch (e) {
      return json({ error: errText(e) }, 500);
    }
  },
  async scheduled(ev, env, ctx) {
    ctx.waitUntil(Promise.all([
      runMinute(env, ev.scheduledTime).catch(e => console.log("cron", errText(e))),
      maybeCheck(env, ev.scheduledTime).catch(e => console.log("check", errText(e))),
    ]));
  },
};

/* ---------- 前后端共用的函数（会原样放进网页） ---------- */
function localParts(ms) {
  const t = new Date(ms + 8 * 3600e3);
  const y = t.getUTCFullYear(), m = t.getUTCMonth() + 1, d = t.getUTCDate();
  const dow = t.getUTCDay() || 7, hh = t.getUTCHours(), mi = t.getUTCMinutes();
  const p2 = n => String(n).padStart(2, "0");
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { y, m, d, dow, last, ymd: `${y}-${p2(m)}-${p2(d)}`, hm: `${p2(hh)}:${p2(mi)}` };
}
function dayMatch(r, p) {
  switch (r.mode) {
    case "daily": return true;
    case "workday": return p.dow <= 5;
    case "weekly": return (r.days || []).includes(p.dow);
    case "monthly": { const md = r.mdays || []; return md.includes(p.d) || (p.d === p.last && md.some(x => x > p.last)); }
    case "dates": return (r.dates || []).includes(p.ymd);
    case "plan": return !!planVal(r.plan, p.ymd);
    case "every": {
      const n = r.every | 0, f = String(r.from || "");
      if (n < 1 || !/^\d{4}-\d\d-\d\d$/.test(f)) return false;
      const k = Math.round((Date.UTC(p.y, p.m - 1, p.d) - Date.UTC(+f.slice(0, 4), +f.slice(5, 7) - 1, +f.slice(8, 10))) / 864e5);
      return k >= 0 && k % n === 0;
    }
    case "yearly": {
      if (r.ycal === "lunar") { const L = lunarOf(p.y, p.m, p.d); return !!L && !L.leap && L.m === r.ym && (L.d === r.yd || (L.d === L.len && r.yd > L.len)); }
      return p.m === r.ym && (p.d === r.yd || (p.d === p.last && r.yd > p.last));
    }
  }
  return false;
}
// AI 规律提醒：算出某一天要提醒的内容（比如「1.5 颗」）；空的就是这天不提醒
// plan = { from: 第1天, steps: [{ n: 几天, v: 内容 }], after: loop 循环 / last 最后一段一直用 / stop 停, until: 到哪天, wk: 按星期的 7 个内容 }
function planVal(pl, ymd) {
  if (!pl || !/^\d{4}-\d\d-\d\d$/.test(pl.from || "") || ymd < pl.from || (pl.until && ymd > pl.until)) return "";
  const D = s => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10));
  if (Array.isArray(pl.wk) && pl.wk.length === 7) return String(pl.wk[(new Date(D(ymd)).getUTCDay() + 6) % 7] || "");
  if (Array.isArray(pl.mon) && pl.mon.length) {
    // 按每月：days 是几号（-1 月底最后一天，-2 倒数第二天；31 号在小月就是月底）；nth+dow 是第几个星期几（nth -1 = 最后一个）
    const y = +ymd.slice(0, 4), m = +ymd.slice(5, 7), d = +ymd.slice(8, 10), last = new Date(Date.UTC(y, m, 0)).getUTCDate(), dow = (new Date(D(ymd)).getUTCDay() + 6) % 7 + 1;
    for (const x of pl.mon) {
      if (Array.isArray(x.days) && x.days.some(n => n === d || (n < 0 && d === last + 1 + n) || (n > last && d === last && !x.days.includes(last)))) return String(x.v || "");
      if (x.dow === dow && (x.nth === Math.ceil(d / 7) || (x.nth === -1 && d + 7 > last))) return String(x.v || "");
    }
    return "";
  }
  const st = Array.isArray(pl.steps) ? pl.steps : [], total = st.reduce((a, x) => a + (x.n | 0), 0);
  if (!total) return "";
  let i = Math.round((D(ymd) - D(pl.from)) / 864e5);
  if (i >= total) { if (pl.after === "loop") i %= total; else if (pl.after === "last") return String(st[st.length - 1].v || ""); else return ""; }
  for (const x of st) { if (i < (x.n | 0)) return String(x.v || ""); i -= x.n | 0; }
  return "";
}
function planDesc(pl) {
  if (!pl) return "";
  const md = s => `${+s.slice(5, 7)}月${+s.slice(8, 10)}日`;
  let s;
  if (Array.isArray(pl.wk) && pl.wk.length === 7) s = "按星期：" + pl.wk.map((v, i) => v ? "周" + "一二三四五六日"[i] + " " + v : "").filter(Boolean).join("，");
  else if (Array.isArray(pl.mon) && pl.mon.length) s = "每月：" + pl.mon.map(x => (Array.isArray(x.days) ? x.days.map(n => n === -1 ? "最后一天" : n < -1 ? `倒数第${-n}天` : n + "号").join("、") : (x.nth === -1 ? "最后一个" : `第${x.nth}个`) + "周" + "一二三四五六日"[x.dow - 1]) + " " + (x.v || "")).join("；");
  else {
    const st = pl.steps || [], part = x => (x.v || "不提醒") + ((x.n | 0) > 1 ? ` ${x.n}天` : "");
    if (pl.after === "loop") s = "轮流：" + st.map(part).join(" → ") + " → 再从头";
    else if (pl.after === "last" && st.length > 1) s = "分段：" + st.slice(0, -1).map(part).join(" → ") + " → 之后一直 " + (st[st.length - 1].v || "");
    else s = st.map(part).join(" → ") + " → 停";
  }
  return s + ` · ${md(pl.from)}起` + (pl.until ? `，到${md(pl.until)}` : "");
}
// 提前提醒：p 这天是不是要发；是的话返回 { k: 提前几天, q: 正日子那天 }
function leadOf(r, p) {
  const pre = ["monthly", "yearly", "dates"].includes(r.mode) ? Math.max(0, Math.min(30, r.pre | 0)) : 0;
  const base = Date.UTC(p.y, p.m - 1, p.d) - 8 * 3600e3;
  for (let k = 0; k <= pre; k++) {
    const q = k ? localParts(base + k * 864e5) : p;
    if (dayMatch(r, q)) return { k, q };
  }
  return null;
}
// 提前几天每天发的：内容里写死的「明天/后天/今天/3天后」换成 {倒数}，没有就在前面加
function leadText(t) {
  t = String(t || "");
  if (/\{倒数\}|\{还有几天\}/.test(t)) return t;
  const re = /大后天|后天|明天|今天|[0-9一二两三四五六七八九十]+天(?:以)?后/;
  return re.test(t) ? t.replace(re, "{倒数}") : (t ? "{倒数}：" + t : "{倒数}");
}
function renderText(s, p, hm, k, r) {
  const W = "一二三四五六日";
  k = k | 0;
  return String(s || "")
    .replace(/\{倒数\}/g, k === 0 ? "今天" : k === 1 ? "明天" : k === 2 ? "后天" : k + "天后")
    .replace(/\{还有几天\}/g, String(k))
    .replace(/\{谁\}/g, (r && r.who) || "")
    .replace(/\{明天量\}/g, () => planVal(r && r.plan, localParts(Date.UTC(p.y, p.m - 1, p.d) + 864e5).ymd) || "不用")
    .replace(/\{量\}/g, () => planVal(r && r.plan, p.ymd))
    .replace(/\{第几天\}/g, () => r && r.plan && r.plan.from ? "第" + (Math.round((Date.UTC(p.y, p.m - 1, p.d) - Date.UTC(+r.plan.from.slice(0, 4), +r.plan.from.slice(5, 7) - 1, +r.plan.from.slice(8, 10))) / 864e5) + 1) + "天" : "")
    .replace(/\{几岁\}/g, () => {
      if (!r || !r.byear) return "";
      const L = r.mode === "yearly" && r.ycal === "lunar" ? lunarOf(p.y, p.m, p.d) : null;
      return ((L ? L.y : p.y) - r.byear) + "岁";
    })
    .replace(/\{几号\}/g, String(p.d))
    .replace(/\{月日\}/g, `${p.m}月${p.d}日`)
    .replace(/\{星期\}/g, "星期" + W[p.dow - 1])
    .replace(/\{时间\}/g, hm || p.hm)
    .replace(/\{日期\}/g, p.ymd)
    .replace(/\{农历\}/g, () => { const L = lunarOf(p.y, p.m, p.d); if (!L) return ""; const n = lunarName(L); return n.m + n.d; });
}

/* ---------- 路由 ---------- */
async function route(req, env, ctx) {
  const url = new URL(req.url);
  if (url.protocol === "http:" && !["localhost", "127.0.0.1"].includes(url.hostname)) {
    url.protocol = "https:";
    return Response.redirect(url.toString(), 301);
  }
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const method = req.method;

  if (method === "GET") {
    if (path === "/") return html(`<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width"><title>定时提醒</title><body style="font-family:system-ui;padding:40px;color:#667">这是一个私人提醒工具。请打开别人发给你的专属链接。</body>`);
    if (path === "/admin") return page("admin", "", "定时提醒 · 管理");
    if (path === "/sw.js") return new Response(swScript("tx-shell"), { headers: { "content-type": "application/javascript;charset=utf-8", "cache-control": "no-cache" } });
    if (path === "/icon180.png") return png(ICON180);
    if (path === "/icon512.png") return png(ICON512);
    let m = path.match(/^\/u\/([A-Za-z0-9]{6,20})$/);
    if (m) return page("user", m[1], "定时提醒");
    m = path.match(/^\/m\/([A-Za-z0-9]{6,20})\.json$/);
    if (m) return new Response(JSON.stringify({
      name: "定时提醒", short_name: "定时提醒", start_url: `/u/${m[1]}`, scope: `/u/${m[1]}`, display: "standalone",
      background_color: "#CCD7FB", theme_color: "#CCD7FB",
      icons: [{ src: "/icon180.png", sizes: "180x180", type: "image/png" }, { src: "/icon512.png", sizes: "512x512", type: "image/png" }],
    }), { headers: { "content-type": "application/manifest+json" } });
  }

  if (!path.startsWith("/api/")) return text("找不到这个页面", 404);
  // 快捷指令 / Siri 用的接口：/api/s/<链接码>，带 key 和 say，回一句话（纯文字，快捷指令直接朗读或显示）
  {
    const sm = path.match(/^\/api\/s\/([A-Za-z0-9]{6,20})$/);
    if (sm) return shortcutApi(req, env, sm[1], url).catch(e => text("出错了：" + errText(e), 500));
  }
  if (method !== "GET" && method !== "POST") return json({ error: "不支持" }, 405);
  let body = {};
  if (method === "POST") {
    if (!(req.headers.get("content-type") || "").includes("application/json")) return json({ error: "格式不对" }, 400);
    body = await req.json().catch(() => ({}));
  }
  const ip = req.headers.get("CF-Connecting-IP") || "?";

  if (path === "/api/ulogout") return json({ ok: true }, 200, [clearCookie("tx_u")]);
  if (path === "/api/logout") {
    return json({ ok: true }, 200, [clearCookie("tx_a"), clearCookie("tx_u")]);
  }

  /* ----- 管理员 ----- */
  if (path === "/api/admin/login") {
    if (!env.ADMIN_PASSWORD) return json({ error: "还没设置管理密码：到 Worker 的「设置 → 变量和机密」添加机密 ADMIN_PASSWORD" }, 400);
    const lock = await checkLock(env, ip);
    if (lock) return json({ error: lock }, 429);
    if (!safeEq(String(body.pass || ""), env.ADMIN_PASSWORD)) return json({ error: await addFail(env, ip) }, 401);
    await clearFail(env, ip);
    const tok = await sign(env, { k: "a", exp: Date.now() + 30 * 864e5 });
    return json({ ok: true }, 200, [cookie("tx_a", tok, 30 * 86400)]);
  }
  if (path.startsWith("/api/admin/")) {
    if (!(await isAdmin(env, req))) return json({ error: "login" }, 401);
    return adminApi(path.slice(11), body, env, ip);
  }

  /* ----- 用户 ----- */
  const m = path.match(/^\/api\/u\/([A-Za-z0-9]{6,20})(?:\/(\w+))?$/);
  if (m) {
    const users = await getUsers(env);
    const u = users.find(x => x.code === m[1]);
    if (!u) return json({ error: "链接无效，可能已经换了新链接，问问帮你设置的人" }, 404);
    const act = m[2] || "";
    // 模拟：你用管理员身份打开别人的页面时，完全按他们自己打开处理（要输密码、没有管理功能），只是不记打开记录
    const realAdmin = await isAdmin(env, req);
    const sim = realAdmin && !u.sync && users.some(x => x.sync) && req.headers.get("x-tx-sim") === "1";
    if (act === "login") {
      const lock = await checkLock(env, ip);
      if (lock) return json({ error: lock }, 429);
      if (u.ph && (await hashPass(u.salt, String(body.pass || ""))) !== u.ph) {
        if (!sim) await track(env, u, req, ip, "fail").catch(() => {});
        return json({ error: await addFail(env, ip) }, 401);
      }
      await clearFail(env, ip);
      if (!sim) await track(env, u, req, ip, "login").catch(() => {});
      const tok = await sign(env, { k: "u", uid: u.id, v: u.ver, exp: Date.now() + 400 * 864e5 });
      return json({ ok: true }, 200, [cookie("tx_u", tok, 400 * 86400)]);
    }
    const admin = realAdmin && !sim;
    if (!admin && u.ph) {
      const s = await verify(env, getCookie(req, "tx_u"));
      if (!s || s.k !== "u" || s.uid !== u.id || s.v !== u.ver) return json({ error: "login" }, 401);
    }
    // 记一下谁、用什么设备打开的（你自己用管理员身份打开不记）
    if (!realAdmin && act === "" && !url.searchParams.has("poll")) await track(env, u, req, ip, "open").catch(() => {});
    return userApi(act, body, env, u, admin);
  }
  return json({ error: "找不到" }, 404);
}

/* ---------- 登录设备：什么设备、在哪、什么网络；陌生设备打开就推送给你 ---------- */
function devOf(req) {
  const ua = String(req.headers.get("user-agent") || "");
  let hint = {};
  try { hint = JSON.parse(decodeURIComponent(req.headers.get(DEV_HDR) || "{}")) || {}; } catch {}
  let os = "未知设备", m;
  if ((m = ua.match(/iPhone OS (\d+)_?(\d+)?/))) {
    // 按屏幕大小猜大概是哪款 iPhone
    const IP = { "320x568@2": "SE 一代/5s", "375x667@2": "6/7/8/SE", "414x736@3": "6/7/8 Plus", "375x812@3": "X/XS/11 Pro/12 mini/13 mini", "414x896@2": "XR/11", "414x896@3": "XS Max/11 Pro Max",
      "390x844@3": "12/13/14/16e", "428x926@3": "12/13 Pro Max/14 Plus", "393x852@3": "14 Pro/15/15 Pro/16", "430x932@3": "14 Pro Max/15 Plus/15 Pro Max/16 Plus", "402x874@3": "16 Pro/17/17 Pro", "440x956@3": "16 Pro Max/17 Pro Max", "420x912@3": "Air" };
    const sc = String(hint.s || "").replace(/^(\d+)x(\d+)@(\d).*$/, (_, w, h, r) => `${Math.min(w, h)}x${Math.max(w, h)}@${r}`);
    os = `iPhone${IP[sc] ? " " + IP[sc] : ""} · iOS ${m[1]}${m[2] && m[2] !== "0" ? "." + m[2] : ""}`;
  }
  else if ((m = ua.match(/iPad.*? OS (\d+)_?(\d+)?/))) os = `iPad · iPadOS ${m[1]}`;
  else if (/Android/.test(ua)) {
    m = ua.match(/Android ([\d.]+)/);
    let model = String(hint.model || "");
    if (!model) { const mm = ua.match(/Android [\d.]+;(?:\s*[^;)]*;)*?\s*([^;)]+?)(?:\s+Build\/|\))/); if (mm && mm[1] !== "K" && !/^wv$|^[a-z]{2}[-_][A-Za-z]{2}$/.test(mm[1])) model = mm[1]; }
    os = `安卓${model ? " · " + model : ""}${m ? " · Android " + m[1].split(".")[0] : ""}`;
  } else if (/Macintosh/.test(ua)) os = hint.tp > 1 ? "iPad（桌面模式）" : "Mac 电脑";
  else if (/Windows/.test(ua)) os = "Windows 电脑";
  else if (/Linux/.test(ua)) os = "Linux";
  const br = /MicroMessenger/.test(ua) ? "微信里打开" : /wxwork/.test(ua) ? "企业微信里打开" : /\bQQ\//.test(ua) ? "QQ 里打开" : /MQQBrowser/.test(ua) ? "QQ 浏览器"
    : /UCBrowser/.test(ua) ? "UC 浏览器" : /Quark/.test(ua) ? "夸克" : /baiduboxapp/.test(ua) ? "百度 App" : /HuaweiBrowser/.test(ua) ? "华为浏览器"
    : /MiuiBrowser/.test(ua) ? "小米浏览器" : /HeyTapBrowser/.test(ua) ? "OPPO 浏览器" : /VivoBrowser/.test(ua) ? "vivo 浏览器" : /EdgiOS|EdgA|Edg\//.test(ua) ? "Edge"
    : /CriOS|Chrome\//.test(ua) ? "Chrome" : /FxiOS|Firefox/.test(ua) ? "Firefox" : /Safari/.test(ua) ? (hint.pwa ? "主屏幕图标" : "Safari") : hint.pwa ? "主屏幕图标" : "浏览器";
  const cf = req.cf || {};
  const where = [cf.country && cf.country !== "CN" ? cf.country : "", cf.region || "", cf.city && cf.city !== cf.region ? cf.city : ""].filter(Boolean).join(" ");
  return { os, br, scr: String(hint.s || "").slice(0, 20), where: where || "未知地区", net: String(cf.asOrganization || "").slice(0, 40) };
}
// 可信设备按「哪种设备 + 屏幕大小」认：系统升级、换浏览器（Safari / 主屏幕图标）、换网络都还算同一台
function devKey(d) { return String(d.os || "").replace(/\s·\s(iOS|iPadOS|Android)\s[\d.]+$/, "") + "|" + String(d.scr || "").replace(/@.*$/, ""); }
// 旧的记录里没有「可信设备」：只把最常用的那台（和用过 3 次以上的）当可信，偶尔冒出来的设备不算，到管理页自己决定
function accFix(A) {
  A = A && typeof A === "object" ? A : {};
  if (!Array.isArray(A.list)) A.list = [];
  if (!A.nt || typeof A.nt !== "object") A.nt = {};
  if (!A.trust || typeof A.trust !== "object") {
    A.trust = {};
    const n = {}, info = {};
    for (const x of A.list) if (x.kind !== "fail") { const k = devKey(x); n[k] = (n[k] || 0) + 1; info[k] = info[k] ? { ...info[k], t: x.t } : { t: x.t, os: x.os, last: x.t }; }
    const ks = Object.keys(n).sort((a, b) => n[b] - n[a]);
    ks.forEach((k, i) => { if (i === 0 || n[k] >= 3) A.trust[k] = { ...info[k], auto: 1 }; });
  }
  delete A.devs;
  return A;
}
const accSeen = new Map();
async function track(env, u, req, ip, kind) {
  const d = devOf(req), dk = devKey(d), now = Date.now();
  // 同一台设备、同一个浏览器、同一个网络，6 小时内只记一次（KV 每天免费写入有限）
  const mk = u.id + "|" + dk + "|" + d.br + "|" + ip;
  if (kind === "open" && now - (accSeen.get(mk) || 0) < 6 * 3600e3) return;
  const A = accFix(await getJ(env, "acc:" + u.id, null));
  const last = A.list.find(x => x.kind !== "fail" && devKey(x) === dk && x.br === d.br && x.ip === ip);
  if (kind === "open" && last && now - last.t < 6 * 3600e3) { accSeen.set(mk, last.t); return; }
  accSeen.set(mk, now);
  // 第一次有人用：那台就是他自己的，直接当可信
  if (kind !== "fail" && !Object.keys(A.trust).length && !A.list.some(x => x.kind !== "fail")) A.trust[dk] = { t: now, os: d.os, auto: 1 };
  const ok = !!A.trust[dk];
  if (ok && kind !== "fail") Object.assign(A.trust[dk], { last: now, os: d.os });
  A.list.unshift({ t: now, kind, ip, ...d, ...(ok ? {} : { neu: 1 }) });
  A.list = A.list.slice(0, 40);
  const tk = Object.keys(A.trust);
  if (tk.length > 30) for (const k of tk.sort((a, b) => (A.trust[a].last || A.trust[a].t) - (A.trust[b].last || A.trust[b].t)).slice(0, tk.length - 30)) delete A.trust[k];
  for (const k of Object.keys(A.nt)) if (now - A.nt[k] > 7 * 864e5) delete A.nt[k];
  const desc = `${d.os} · ${d.br}${d.scr ? " · 屏幕 " + d.scr : ""}\n地点：${d.where}${d.net ? "（" + d.net + "）" : ""}\nIP：${ip}`;
  let msg = "";
  // 陌生设备：同一台一天最多推一次，直到你把它设成可信
  if (!ok && kind !== "fail" && now - (A.nt[dk] || 0) > 20 * 3600e3) {
    A.nt[dk] = now;
    msg = `🔔 「${u.name}」的${APP_NAME}在一台陌生设备上${kind === "login" ? "登录了" : "打开了"}\n${desc}\n\n是他们自己的：到管理页点名字下面的「📱」那一栏，把这台设成可信设备，以后就不推了。\n不是的话：${accFixHint(u)}`;
  }
  if (kind === "fail") {
    const n = A.list.filter(x => x.kind === "fail" && now - x.t < 3600e3).length;
    if (n === 3) msg = `⚠️ 「${u.name}」的${APP_NAME} 1 小时内输错密码 ${n} 次\n${desc}`;
  }
  await putJ(env, "acc:" + u.id, A);
  if (msg) await accNotify(env, msg).catch(() => {});
}
// 管理页用：打开记录 + 可信设备
function accView(A) {
  A = accFix(A);
  return {
    list: A.list.map(x => ({ ...x, dk: devKey(x), ok: !!A.trust[devKey(x)] })),
    trust: Object.entries(A.trust).map(([dk, v]) => ({ dk, os: v.os, t: v.t, last: v.last || 0, auto: !!v.auto })).sort((a, b) => (b.last || b.t) - (a.last || a.t)),
  };
}
async function accTrust(env, uid, dk, on) {
  const A = accFix(await getJ(env, "acc:" + uid, null));
  dk = String(dk || "").slice(0, 120);
  if (!dk) throw new Error("没选设备");
  if (on) { const x = A.list.find(y => devKey(y) === dk); A.trust[dk] = { t: Date.now(), os: x ? x.os : dk.split("|")[0], last: x ? x.t : 0 }; delete A.nt[dk]; }
  else delete A.trust[dk];
  await putJ(env, "acc:" + uid, A);
}
function accLast(A) {
  if (!A) return null;
  A = accFix(A);
  const l = A.list.find(x => x.kind !== "fail");
  const bad = A.list.filter(x => x.neu && Date.now() - x.t < 7 * 864e5 && !A.trust[devKey(x)]).length;
  return l ? { t: l.t, os: l.os, br: l.br, where: l.where, neu: !A.trust[devKey(l)], bad } : bad ? { bad } : null;
}
const DEV_HDR = "x-tx-dev", APP_NAME = "提醒页面";
const accFixHint = u => `到管理页给 TA 换个新链接${u.ph ? "、改密码" : ""}。`;
// 推给你：管理页「有新设备打开…通知我」关了就不推
async function accNotify(env, text) {
  const cfg = await getCfg(env);
  if (cfg.watch === false) return;
  await notifyAdmin(env, cfg, text);
}

/* ---------- 快捷指令 / Siri ---------- */
function remDesc(r) {
  const W = "一二三四五六日", md = x => `${+x.slice(5, 7)}月${+x.slice(8, 10)}日`;
  const when = {
    daily: "每天", workday: "工作日", weekly: "每周" + (r.days || []).map(x => W[x - 1]).join("、"),
    every: r.every === 2 ? "隔一天" : `每 ${r.every} 天`, monthly: "每月 " + (r.mdays || []).join("、") + " 号",
    yearly: `每年${r.ycal === "lunar" ? "农历" : ""}${r.ym}月${r.yd}日`,
    dates: (r.dates || []).slice(0, 3).map(md).join("、") + ((r.dates || []).length > 3 ? " 等" : ""),
    plan: "每天按规律（" + planDesc(r.plan) + "）",
  }[r.mode] || "";
  if (r.kind === "bday") return `${r.who || r.name}的生日，${when}，${r.pre ? `提前 ${r.pre} 天开始` : "当天"}每天 ${(r.times || []).join("、")} 提醒`;
  return `${when} ${(r.times || []).join("、")}「${r.name}」`;
}
async function shortcutApi(req, env, code, url) {
  let b = {};
  if (req.method === "POST") {
    const ct = req.headers.get("content-type") || "";
    if (ct.includes("json")) b = await req.json().catch(() => ({}));
    else if (ct.includes("form")) b = Object.fromEntries(await req.formData().catch(() => new FormData()));
  }
  const key = String(b.key || url.searchParams.get("key") || ""), say = String(b.say || url.searchParams.get("say") || "").trim().slice(0, 300);
  const users = await getUsers(env), u = users.find(x => x.code === code);
  if (!u || !u.sk || !safeEq(key, u.sk)) return text("❌ 快捷指令的地址或密钥不对，问问帮你设置的人要新的", 401);
  const rkey = "r:" + u.id, rs = await getJ(env, rkey, []);
  const now = Date.now();
  // 问「今天/明天有什么提醒」「下一条」
  if (!say || /^(今天|明天|今明两天)?(都)?(有什么|有啥|有哪些)?(提醒|安排)[吗呢？?]*$|下一条|接下来/.test(say)) {
    const out = [];
    for (let d = 0; d < 2; d++) {
      const p = localParts(now + d * 864e5), cur = localParts(now).hm;
      const items = [];
      for (const r of rs) {
        if (r.on === false) continue;
        const L = leadOf(r, p);
        if (!L) continue;
        for (const t of r.times || []) if (d > 0 || t >= cur) items.push(`${t} ${r.kind === "bday" ? renderText(r.text || "", L.q, t, L.k, r) : r.name}`);
      }
      items.sort();
      out.push(`${d ? "明天" : "今天"}：${items.length ? "\n" + items.join("\n") : "没有了"}`);
    }
    return text(out.join("\n\n"));
  }
  const cfg = await getCfg(env);
  const quick = !cfg.aiAll && quickParse(say, u);
  if (!quick && !aiOk("s" + u.id, 2500)) return text("太快了，等两秒再说一次", 429);
  if (!quick && !env.AI && !cfg.zhipuKey && !cfg.dsKey) return text(cfg.aiAll ? "管理页设了「全部交给 AI」，但 AI 一个都没开（没填 Key）" : "没听懂这句。AI 没开，换个简单点的说法，比如：明天早上 8 点吃药");
  const isPlan = planOK(u) && isPlanSay(say);
  if (!planOK(u) && isPlanSay(say)) return text("没加上：这句话是「规律提醒」（今天几颗、明天几颗轮着来这种），普通提醒做不了。要先让管理员在管理页 → 这个用户的「更多」里勾上「可以用 ✨ AI 规律提醒」");
  const { draft: draft0, model } = isPlan ? await planParse(env, cfg, say) : await aiParse(env, cfg, say, u);
  const draft = byTag(draft0, model);
  // 推给谁：话里说了就用说的；没说就用上次在网页上选的；再没有就第一个
  const ok = id => u.ch.some(c => c.id === id);
  let to = (draft.to || []).filter(ok);
  if (!to.length) to = (u.lastTo || []).filter(ok);
  if (!to.length && u.ch[0]) to = [u.ch[0].id];
  let r, extra = [];
  try { r = cleanRem({ ...draft, to }, u); extra = (draft.more || []).slice(0, 6).map(x => cleanRem({ ...x, id: "", to }, u)); } catch (e) { return text(`没加上：${errText(e)}\n听到的是：${say}`); }
  if (rs.length + 1 + extra.length > MAX_REM) return text(`没加上：最多 ${MAX_REM} 条提醒，先删掉几条`);
  rs.push(r, ...extra);
  await putJ(env, rkey, rs);
  const chn = to.map(id => (u.ch.find(c => c.id === id) || {}).name).filter(Boolean).join("、");
  let more = "";
  if (r.mode === "plan") {
    const ds = [];
    for (let d = 0; d < 6; d++) { const p = localParts(now + d * 864e5), v = planVal(r.plan, p.ymd); if (v) ds.push(`${d === 0 ? "今天" : d === 1 ? "明天" : p.m + "月" + p.d + "日"} ${v}`); }
    more = "\n接下来：" + ds.join("，");
  }
  if (extra.length) return text(`✅ 加好了 ${extra.length + 1} 条：${[r, ...extra].map(remDesc).join("；")}${chn ? "，推给" + chn : ""}`);
  return text(`✅ 加好了：${remDesc(r)}${chn ? "，推给" + chn : ""}${more}`);
}

/* ---------- App 原生提醒页用的数据：每条提醒算好下次时间和要显示的字（和网页上一模一样的算法） ---------- */
const TXVIEW = (() => {
  const WK = "一二三四五六日";
  const DAY = 864e5;
  const LM = ["正", "二", "三", "四", "五", "六", "七", "八", "九", "十", "冬", "腊"];
  const LD = ["初一","初二","初三","初四","初五","初六","初七","初八","初九","初十","十一","十二","十三","十四","十五","十六","十七","十八","十九","二十","廿一","廿二","廿三","廿四","廿五","廿六","廿七","廿八","廿九","三十"];
  const everyName = n => n === 2 ? "隔一天" : `每 ${n} 天`;
  const ICONS = [
    [/眼药|喝水|补水/, "💧", "blue"], [/药|降压|血糖|胰岛素/, "💊", "orange"], [/费|缴|还款|房租|账单/, "⚡", "yellow"],
    [/生日|寿/, "🎂", "pink"], [/电话|视频|打给/, "📞", "green"], [/医院|复查|体检|看病|医生|挂号/, "🏥", "purple"],
    [/饭|做菜|煮/, "🍚", "orange"], [/睡|午休/, "🌙", "purple"], [/走路|运动|锻炼|散步|跑步/, "🚶", "green"],
    [/接|送|孩子|学校|放学/, "🎒", "blue"], [/祭|拜|烧香|上坟|清明/, "🕯️", "yellow"], [/节|过年|春节|中秋|端午/, "🏮", "pink"],
  ];
  function midnight(ms) { return ms - ((ms + 8 * 3600e3) % DAY); }
  function nextRun(r, from) {
    from = from || Date.now();
    if (!r.times || !r.times.length) return null;
    const base = midnight(from);
    const times = [...r.times].sort();
    for (let i = 0; i < 800; i++) {
      const dm = base + i * DAY, p = localParts(dm);
      if (!leadOf(r, p)) continue;
      for (const t of times) {
        const ms = dm + (+t.slice(0, 2)) * 3600e3 + (+t.slice(3)) * 60e3;
        if (ms > from) return ms;
      }
    }
    return null;
  }
  function nextRun(r, from) {
    from = from || Date.now();
    if (!r.times || !r.times.length) return null;
    const base = midnight(from);
    const times = [...r.times].sort();
    for (let i = 0; i < 800; i++) {
      const dm = base + i * DAY, p = localParts(dm);
      if (!leadOf(r, p)) continue;
      for (const t of times) {
        const ms = dm + (+t.slice(0, 2)) * 3600e3 + (+t.slice(3)) * 60e3;
        if (ms > from) return ms;
      }
    }
    return null;
  }
  function relDay(ms) {
    const d = Math.round((midnight(ms) - midnight(Date.now())) / DAY), p = localParts(ms);
    if (d === 0) return "今天";
    if (d === 1) return "明天";
    if (d === 2) return "后天";
    return `${p.m}月${p.d}日 周${WK[p.dow - 1]}`;
  }
  function leftText(ms) {
    const m = Math.round((ms - Date.now()) / 60e3);
    if (m < 60) return `还有 ${Math.max(1, m)} 分钟`;
    if (m < 48 * 60) return `还有 ${Math.round(m / 60)} 小时`;
    return `还有 ${Math.round(m / 1440)} 天`;
  }
  function datesText(dates) {
    const now = localParts(Date.now());
    const out = [];
    let lastYM = "";
    for (const s of [...dates].sort()) {
      const [y, m, d] = s.split("-").map(Number), ym = y + "-" + m;
      out.push(ym === lastYM ? `${d}日` : `${y !== now.y ? y + "年" : ""}${m}月${d}日`);
      lastYM = ym;
    }
    return out.join("、");
  }
  function modeText(r) {
    const pre = ["monthly", "yearly", "dates"].includes(r.mode) && r.pre > 0 ? ` · 提前${r.pre}天` : "";
    return modeText0(r) + pre;
  }
  function modeText0(r) {
    switch (r.mode) {
      case "daily": return "每天";
      case "workday": return "工作日（周一到周五）";
      case "weekly": return r.days.length === 7 ? "每天" : "每周" + r.days.map(d => WK[d - 1]).join("、");
      case "monthly": return "每月 " + r.mdays.join("、") + " 号";
      case "every": return everyName(r.every | 0);
      case "dates": return r.dcal === "lunar" ? lunarDatesText(r.dates) : datesText(r.dates);
      case "yearly": return r.ycal === "lunar" ? `每年农历${LM[r.ym - 1]}月${LD[r.yd - 1]}` : `每年 ${r.ym}月${r.yd}日`;
      case "plan": {
        const a = planVal(r.plan, localParts(Date.now()).ymd), b = planVal(r.plan, localParts(Date.now() + DAY).ymd);
        if (a || b) return `✨ 规律 · 今天 ${a || "不提醒"} · 明天 ${b || "不提醒"}`;
        for (let d = 2; d < 400; d++) { const p = localParts(Date.now() + d * DAY), v = planVal(r.plan, p.ymd); if (v) return `✨ 规律 · 下次 ${p.m}月${p.d}日 ${v}`; }
        return "✨ 规律 · 已经没有要提醒的了";
      }
    }
    return "";
  }
  function lunarDatesText(dates) {
    const out = [];
    let lastM = "";
    for (const s of [...dates].sort()) {
      const [y, m, d] = s.split("-").map(Number), L = lunarOf(y, m, d);
      if (!L) continue;
      const n = lunarName(L), key = L.y + n.m;
      out.push(key === lastM ? n.d : n.m + n.d);
      lastM = key;
    }
    return out.length ? "农历" + out.join("、") : "";
  }
  function relNext(ms) {
    const d = Math.round((midnight(ms) - midnight(Date.now())) / DAY), p = localParts(ms);
    if (d === 0) return `今天 · ${leftText(ms).replace("还有 ", "")}后`;
    if (d === 1) return `明天 ${p.hm}`;
    if (d === 2) return `后天 ${p.hm}`;
    return d < 60 ? `${p.m}月${p.d}日 · ${d} 天后` : `${p.y !== localParts(Date.now()).y ? p.y + "年" : ""}${p.m}月${p.d}日`;
  }
  function nextDay(r, from) {
    const base = midnight(from || Date.now());
    for (let i = 0; i < 800; i++) { const p = localParts(base + i * DAY); if (dayMatch(r, p)) return { i, p }; }
    return null;
  }
  function ageAt(r, p) {
    if (!r.byear) return 0;
    const L = r.ycal === "lunar" ? lunarOf(p.y, p.m, p.d) : null;
    return (L ? L.y : p.y) - r.byear;
  }
  function bdayDate(r) { return r.ycal === "lunar" ? `农历${LM[r.ym - 1]}月${LD[r.yd - 1]}` : `${r.ym}月${r.yd}日`; }

  const KEYS = ["blue", "orange", "yellow", "pink", "green", "purple"];
  function look(r, i) {
    const t = (r.name || "") + " " + (r.text || "");
    for (const [re, e, c] of ICONS) if (re.test(t)) return { e, c };
    return { e: "🔔", c: KEYS[i % KEYS.length] };
  }
  // 编辑时的预览：照网页版的「收到的是」算好给 App 显示；规律提醒再给接下来几天的内容
  function preview(E, now) {
    const rr = { ...E, pre: E.pre | 0, times: Array.isArray(E.times) ? E.times : [] };
    const thisY = localParts(now).y;
    const md = p => `${p.y !== thisY ? p.y + "年" : ""}${p.m}月${p.d}日`;
    const head = p => `${p.ymd} ${p.hm}:00 星期${WK[p.dow - 1]}`;
    const txt = E.text || E.name || "";
    const res = { title: "", lines: [], same: false, lead: "", at: 0 };
    const out = [];
    let from = now, ev = null;
    const cap = Math.min(31, (rr.pre | 0) + 1) * Math.max(1, rr.times.length);
    for (let n = 0; n < cap; n++) {
      const nx = nextRun(rr, from);
      if (!nx) break;
      const p = localParts(nx), L = leadOf(rr, p) || { k: 0, q: p };
      if (ev && L.q.ymd !== ev) break;
      ev = L.q.ymd;
      out.push({ nx, p, L, body: renderText(txt, L.q, p.hm, L.k, rr) });
      if (!(rr.pre > 0)) break;
      from = nx;
    }
    if (out.length) res.at = out[0].nx;
    if (!out.length) {
      const p = localParts(now);
      res.title = "收到的是";
      res.lines = [{ head: "", body: renderText(txt, p, p.hm, 0, rr) || "（还没写内容）" }];
    } else if (out.length === 1 && !(rr.pre > 0)) {
      const x = out[0];
      res.title = E.mode === "dates" ? `${x.p.d} 号那天收到的是` : `${relDay(x.nx).replace(/^(\d+月\d+日)/, (x.p.y !== thisY ? x.p.y + "年" : "") + "$1")} ${x.p.hm} 收到的是`;
      res.lines = [{ head: x.body ? head(x.p) : "", body: x.body || "（还没写内容）" }];
    } else {
      const q = out[0].L.q, Lq = lunarOf(q.y, q.m, q.d), ln = Lq ? lunarName(Lq) : null;
      const skipped = out[0].L.k < (rr.pre | 0) ? "（今天已经在提前的日子里了，前面几天的不会补发）" : "";
      res.title = `下一次正日子：${md(q)}${ln ? "（农历" + ln.m + ln.d + "）" : ""}，会收到 ${out.length} 条${skipped}`;
      res.lines = out.map(x => ({ head: `${md(x.p)} ${x.p.hm}`, body: x.body || "（还没写内容）" }));
      res.same = out.length > 1 && out.every(x => x.body === out[0].body);
      if (res.same) res.lead = leadText(txt);
    }
    if (E.mode === "plan" && E.plan) {
      const pl = E.plan, p0 = localParts(now), days = [];
      const byMon = Array.isArray(pl.mon) && pl.mon.length && !(Array.isArray(pl.wk) && pl.wk.length === 7);
      if (byMon) { for (let d = 0; d < 400 && days.length < 8; d++) { const p = localParts(now + d * DAY), v = planVal(pl, p.ymd); if (v) days.push({ p, v }); } }
      else for (let d = 0; d < 14; d++) { const p = localParts(now + d * DAY); days.push({ p, v: planVal(pl, p.ymd) }); }
      const lab = p => p.ymd === p0.ymd ? "今天" : `${p.y !== p0.y ? p.y + "/" : ""}${p.m}/${p.d} 周${WK[p.dow - 1]}`;
      res.planDesc = planDesc(pl);
      res.planDays = days.map(x => ({ label: lab(x.p), v: x.v || "" }));
      res.planEmpty = !days.some(x => x.v);
    }
    return res;
  }
  function view(rs, now) {
    const tp = localParts(now), L = lunarOf(tp.y, tp.m, tp.d), ln = L ? lunarName(L) : null;
    const all = rs.map(r => ({ r, nx: r.on !== false ? nextRun(r, now) : null }));
    const nxt = all.filter(x => x.nx).sort((a, b) => a.nx - b.nx)[0];
    let next = "";
    if (nxt) {
      const r = nxt.r, p = localParts(nxt.nx), ld = leadOf(r, p);
      const what = r.kind === "bday" ? (r.who || "") + "生日" : r.name || (r.text || "").slice(0, 12);
      if (ld && ld.k > 0) {
        const q = ld.q, day = `${q.y !== tp.y ? q.y + "年" : ""}${q.m}月${q.d}日`, when = p.m === q.m && p.y === q.y ? `${p.d}日` : `${p.m}月${p.d}日`;
        next = `${what} ${day} · ${when} ${p.hm} ${ld.k === (r.pre | 0) ? "开始提醒" : "提醒"}`;
      } else next = `${relDay(nxt.nx)} ${p.hm} ${what} · ${leftText(nxt.nx).replace("还有 ", "")}后`;
    }
    const items = all.map(({ r, nx }, i) => {
      const off = r.on === false;
      if (r.kind === "bday") {
        const nd = nextDay(r, now), age = nd ? ageAt(r, nd.p) : 0;
        return { id: r.id, bday: true, off, past: false, nx: nx || 0, emoji: "🎂", color: "pink",
          title: (r.who || r.name) + (r.who ? "的生日" : ""),
          when: [bdayDate(r), age > 0 ? `${age}岁` : "", r.pre > 0 ? `提前${r.pre}天` : ""].filter(Boolean).join(" · ") + (off ? " · 已暂停" : ""),
          big: !nd ? "" : nd.i === 0 ? "就是今天 🎉" : nd.i === 1 ? "明天" : nd.i === 2 ? "后天" : `还有 ${nd.i} 天`,
          small: nd ? `${nd.p.y !== tp.y ? nd.p.y + "年" : ""}${nd.p.m}月${nd.p.d}日` : "", soon: !!nd && nd.i < 3, order: nd ? nd.i : 9e9, by: r.by || "", byM: r.byM || "" };
      }
      const past = !off && !nx, lk = look(r, i);
      const dd = nx ? Math.round((midnight(nx) - midnight(now)) / DAY) : 0;
      const rel = !nx ? "" : dd <= 2 ? relNext(nx) : r.mode === "yearly" ? relNext(nx) + (dd < 100 ? ` · ${dd} 天后` : "") : `${dd} 天后`;
      const when = modeText(r) + (off ? " · 已暂停" : past ? " · 已过期" : ["dates", "yearly", "monthly", "weekly", "every"].includes(r.mode) || dd === 0 ? " · " + rel : "");
      const t0 = nx ? localParts(nx).hm : r.times[0], others = r.times.filter(t => t !== t0);
      return { id: r.id, bday: false, off, past, nx: nx || 0, emoji: lk.e, color: lk.c, title: r.name || (r.text || "").slice(0, 40), when,
        big: t0, small: others.length ? (others.length === 1 ? "+" + others[0] : "+" + others.length + " 个时间") : "", soon: false, order: nx || 9e15, by: r.by || "", byM: r.byM || "" };
    });
    return { today: `${tp.m}月${tp.d}日 星期${WK[tp.dow - 1]}${ln ? ` · 农历${ln.m}${ln.d}` : ""}`, next, nextId: nxt ? nxt.r.id : "", items };
  }
  view.preview = preview;
  return view;
})();

/* ---------- 用户接口 ---------- */
async function userApi(act, b, env, u, admin) {
  const key = "r:" + u.id;
  if (act === "") {
    const rs = await getJ(env, key, []);
    const cfg = await getCfg(env);
    // 管理员打开时，附上其他用户，用来把生日同步过去
    // 只有「同步来源」那一页（你自己的）才能同步；还没定过的话，第一次同步的那一页就是
    const all = admin ? await getUsers(env) : [];
    const canSync = admin && (u.sync || !all.some(x => x.sync));
    const others = canSync ? all.filter(x => x.id !== u.id).map(x => ({ id: x.id, name: x.name, ch: x.ch.map(c => ({ id: c.id, name: c.name })) })) : undefined;
    return json({ name: u.name, admin, now: Date.now(), channels: u.ch.map(pubCh), reminders: rs, air: !!u.air, plan: planOK(u), asr: cfg.zhipuKey ? "zhipu" : "", others, v: VERSION, me: !!u.sync });
  }
  // App 原生提醒页：原始数据 + 算好的显示（下次时间、说明文字、图标）
  if (act === "view") {
    const rs = await getJ(env, key, []);
    return json({ name: u.name, admin, channels: u.ch.map(pubCh), reminders: rs, air: !!u.air, plan: planOK(u), lastTo: u.lastTo || [], v: VERSION, ...TXVIEW(rs, Date.now()) });
  }
  // App 编辑页的预览（不保存）
  if (act === "preview") {
    const E = b.r && typeof b.r === "object" ? b.r : {};
    try { return json({ ok: true, ...TXVIEW.preview(E, Date.now()) }); }
    catch (e) { return json({ ok: true, title: "收到的是", lines: [{ head: "", body: String(E.text || E.name || "（还没写内容）") }] }); }
  }
  if (act === "save") {
    const rs = await getJ(env, key, []);
    const r = cleanRem(b.r || {}, u);
    const i = rs.findIndex(x => x.id === r.id);
    if (i < 0 && !r.by) r.by = "hand";
    if (i >= 0) {
      rs[i] = { ...r, at: rs[i].at, ...(rs[i].synced ? { synced: rs[i].synced } : {}), ...(rs[i].src ? { src: rs[i].src } : {}),
        ...(!r.by && rs[i].by ? { by: rs[i].by, ...(rs[i].byM ? { byM: rs[i].byM } : {}) } : {}) };   // 改过的也保留原来是谁认的
    } else {
      // 一句话拆成了几条（每天时间不一样）：几条一起加
      const extra = Array.isArray(b.r && b.r.more) ? b.r.more.slice(0, 6).map(x => { try { return cleanRem({ ...x, id: "", to: r.to, on: r.on }, u); } catch { return null; } }).filter(Boolean) : [];
      if (rs.length + 1 + extra.length > MAX_REM) return json({ error: `最多 ${MAX_REM} 条提醒` }, 400);
      rs.push(r, ...extra);
    }
    await putJ(env, key, rs);
    // 记住这次推给谁，快捷指令加提醒时默认用这个
    if (JSON.stringify(r.to) !== JSON.stringify(u.lastTo || [])) {
      const us = await getUsers(env), x = us.find(y => y.id === u.id);
      if (x) { x.lastTo = r.to; await putJ(env, "users", us); }
    }
    // 同步过的生日：改了这边，对方那边也跟着改（对方删掉的不会再加回去）
    if (i >= 0 && rs[i].synced && rs[i].synced.length) {
      const users = await getUsers(env);
      for (const uid of rs[i].synced) {
        const tu = users.find(x => x.id === uid);
        if (!tu) continue;
        const tk = "r:" + uid, trs = await getJ(env, tk, []);
        const j = trs.findIndex(x => x.src === u.id + ":" + rs[i].id);
        if (j < 0) continue;
        trs[j] = { ...syncFields(rs[i]), id: trs[j].id, to: trs[j].to, on: trs[j].on, at: trs[j].at, src: trs[j].src };
        await putJ(env, tk, trs);
      }
    }
    return json({ ok: true, reminders: rs });
  }
  if (act === "sync") {
    if (!admin) return json({ error: "只有管理员能同步" }, 403);
    {
      const all = await getUsers(env);
      if (all.some(x => x.sync) && !u.sync) return json({ error: "只能从你自己的页面同步生日" }, 403);
      if (!u.sync) { all.forEach(x => { x.sync = x.id === u.id; if (!x.sync) delete x.sync; }); await putJ(env, "users", all); }
    }
    const ids = new Set((Array.isArray(b.ids) ? b.ids : []).map(String));
    const rs = await getJ(env, key, []);
    const src = rs.filter(x => ids.has(x.id) && x.kind === "bday");
    if (!src.length) return json({ error: "先点选要同步的生日" }, 400);
    const users = await getUsers(env), report = [];
    for (const t of Array.isArray(b.targets) ? b.targets : []) {
      const tu = users.find(x => x.id === t.uid && x.id !== u.id);
      if (!tu) continue;
      if (!tu.ch.length) { report.push(`${tu.name}：还没有推送方式，先在管理页给 TA 加一个`); continue; }
      const ch = tu.ch.some(c => c.id === t.ch) ? t.ch : tu.ch[0].id;
      const tk = "r:" + tu.id, trs = await getJ(env, tk, []);
      let add = 0, upd = 0, full = 0;
      for (const r of src) {
        const tag = u.id + ":" + r.id, j = trs.findIndex(x => x.src === tag);
        if (j >= 0) { trs[j] = { ...syncFields(r), id: trs[j].id, to: [ch], on: trs[j].on, at: trs[j].at, src: tag }; upd++; }
        else if (trs.length >= MAX_REM) { full++; continue; }
        else { trs.push({ ...syncFields(r), id: rid(10), to: [ch], on: true, at: Date.now(), src: tag }); add++; }
        r.synced = [...new Set([...(r.synced || []), tu.id])];
      }
      await putJ(env, tk, trs);
      report.push(`${tu.name}：${add ? `新加 ${add} 个` : ""}${add && upd ? "，" : ""}${upd ? `更新 ${upd} 个` : ""}${full ? `，${full} 个没加（TA 已经满 ${MAX_REM} 条）` : ""}` || `${tu.name}：没有变化`);
    }
    if (!report.length) return json({ error: "先勾选同步给谁" }, 400);
    await putJ(env, key, rs);
    return json({ ok: true, reminders: rs, report });
  }
  /* 一键搬家：把这一页的提醒和生日导出成一段码，到另一边（线上 ⇄ 路由器）导入 */
  if (act === "export") {
    if (!admin) return json({ error: "只有管理员能导出" }, 403);
    const rs = await getJ(env, key, []);
    const o = { v: 1, from: u.name, at: Date.now(), air: !!u.air, plan: !!u.plan, me: !!u.sync, ch: u.ch.map(c => ({ id: c.id, name: c.name })),
      rs: rs.map(r => { const x = { ...r }; delete x.synced; delete x.src; delete x.at; return x; }) };
    const nb = rs.filter(r => r.kind === "bday").length;
    return json({ ok: true, code: "ABOTX1:" + btoa(unescape(encodeURIComponent(JSON.stringify(o)))), rem: rs.length - nb, bday: nb });
  }
  if (act === "import") {
    if (!admin) return json({ error: "只有管理员能导入" }, 403);
    const m = String(b.code || "").replace(/\s/g, "").match(/ABOTX1:([A-Za-z0-9+/=]+)/);
    if (!m) return json({ error: "这不是提醒的导出码（应该以 ABOTX1: 开头），回去重新复制一遍" }, 400);
    let o;
    try { o = JSON.parse(decodeURIComponent(escape(atob(m[1])))); } catch { return json({ error: "导出码不完整，回去重新复制一遍" }, 400); }
    if (!Array.isArray(o.rs)) return json({ error: "导出码里没有提醒" }, 400);
    if (!u.ch.length) return json({ error: "这个用户还没有推送方式，先在管理页给 TA 加一个再导入" }, 400);
    const report = [];
    // 管理员导入时，顺便把「家里空气」「AI 规律」「这是我自己的页面」也带过来
    const users = await getUsers(env), me = users.find(x => x.id === u.id);
    if (me) {
      let ch = false;
      if (o.air && !me.air) { me.air = u.air = true; ch = true; report.push("打开了「家里空气」"); }
      if (o.plan && !me.plan && !me.sync) { me.plan = u.plan = true; ch = true; report.push("打开了「AI 规律提醒」"); }
      if (o.me && !me.sync && !users.some(x => x.sync)) { me.sync = u.sync = true; ch = true; report.push("标成了「这是我自己的页面」"); }
      if (ch) await putJ(env, "users", users);
    }
    const chName = new Map((o.ch || []).map(c => [c.id, c.name]));
    const mapTo = to => {
      const out = [];
      for (const id of Array.isArray(to) ? to : []) { const c = u.ch.find(x => x.name === chName.get(id)); if (c) out.push(c.id); }
      return out.length ? [...new Set(out)] : [u.ch[0].id];
    };
    const sig = r => JSON.stringify([r.kind || "", r.who || "", r.name, r.text, r.times, r.mode, r.days, r.mdays, r.dates, r.dcal || "", r.ycal || "", r.ym || 0, r.yd || 0, r.every || 0, r.from || "", r.pre || 0, r.byear || 0, r.plan || null]);
    const rs = await getJ(env, key, []), have = new Set(rs.map(sig));
    let add = 0, dup = 0, full = 0, bad = 0;
    for (const r0 of o.rs.slice(0, 200)) {
      let r;
      try { r = cleanRem({ ...r0, id: "", to: mapTo(r0.to) }, u); } catch { bad++; continue; }
      if (have.has(sig(r))) { dup++; continue; }
      if (rs.length >= MAX_REM) { full++; continue; }
      r.on = r0.on !== false;
      rs.push(r); have.add(sig(r)); add++;
    }
    if (add) await putJ(env, key, rs);
    report.unshift(`新加了 ${add} 条` + (dup ? `，${dup} 条这边已经有了，跳过` : "") + (full ? `，${full} 条没加（已经满 ${MAX_REM} 条）` : "") + (bad ? `，${bad} 条格式不对没加` : ""));
    return json({ ok: true, reminders: rs, report, air: !!u.air });
  }
  if (act === "air") {
    if (!u.air) return json({ error: "没开家里空气" }, 403);
    const cfg = await getCfg(env);
    if (!cfg.rk || !cfg.rk.host) return json({ error: "管理页还没填路由管家的连接设置" }, 400);
    const now = Date.now();
    if (airCache && now - airCache.t < 8000 && !b.force) return json({ ok: true, ...airCache.v, cached: true });
    const d = await rkCall(cfg.rk, "air.status", {});
    const v = { now: d.now || null, host: d.host || "", at: now };
    airCache = { t: now, v };
    return json({ ok: true, ...v });
  }
  if (act === "delmany") {
    const ids = new Set((Array.isArray(b.ids) ? b.ids : []).map(String));
    if (!ids.size) return json({ error: "先选要删的" }, 400);
    const rs = (await getJ(env, key, [])).filter(x => !ids.has(x.id));
    await putJ(env, key, rs);
    return json({ ok: true, reminders: rs });
  }
  if (act === "onmany") {
    const ids = new Set((Array.isArray(b.ids) ? b.ids : []).map(String));
    if (!ids.size) return json({ error: "先选要改的" }, 400);
    const on = !!b.on, rs = await getJ(env, key, []);
    let n = 0;
    for (const r of rs) if (ids.has(r.id) && (r.on !== false) !== on) { r.on = on; n++; }
    if (n) await putJ(env, key, rs);
    return json({ ok: true, n, reminders: rs });
  }
  if (act === "del" || act === "toggle") {
    const rs = await getJ(env, key, []);
    const i = rs.findIndex(x => x.id === b.id);
    if (i < 0) return json({ error: "这条提醒不存在了，刷新一下" }, 404);
    if (act === "del") rs.splice(i, 1); else rs[i].on = !!b.on;
    await putJ(env, key, rs);
    return json({ ok: true, reminders: rs });
  }
  if (act === "ai") {
    const say = String(b.say || "").trim().slice(0, 300);
    const cfg = await getCfg(env);
    if ((cfg.aiAll || !quickParse(say, u)) && !aiOk(u.id, 2500)) return json({ error: "太快了，等两秒再试" }, 429);
    if (!say) return json({ error: "先说一句话，比如：每天早上 8 点提醒吃药" }, 400);
    if (!planOK(u) && isPlanSay(say)) return json({ error: "这句话是「规律提醒」（今天几颗、明天几颗轮着来这种），普通提醒做不了。要先让管理员在管理页 → 这个用户的「更多」里勾上「可以用 ✨ AI 规律提醒」" }, 403);
    if (planOK(u) && (b.plan || isPlanSay(say))) {
      if (!aiOk("p" + u.id, 2500)) return json({ error: "太快了，等两秒再试" }, 429);
      const { draft, model } = await planParse(env, cfg, say);
      return json({ ok: true, draft: byTag(draft, model), model });
    }
    const { draft, model } = await aiParse(env, cfg, say, u);
    return json({ ok: true, draft: byTag(draft, model), model });
  }
  if (act === "voice") {
    if (!aiOk("v" + u.id, 2500)) return json({ error: "太快了，等两秒再说" }, 429);
    const audio = String(b.audio || "");
    if (audio.length < 1000) return json({ error: "没录到声音，再说一次" }, 400);
    if (audio.length > 3e6) return json({ error: "说得太长了，30 秒以内就好" }, 400);
    const cfg = await getCfg(env);
    const { text, by } = await transcribe(env, cfg, audio);
    if (!text) return json({ error: "没听清，靠近手机、大声一点再说一次" }, 400);
    return json({ ok: true, text, by });
  }
  if (act === "test") {
    if (!testOk(u.id)) return json({ error: "发得太快了，等十秒再试" }, 429);
    const to = (b.to || []).filter(id => u.ch.some(c => c.id === id));
    if (!to.length) return json({ error: "先勾选推给谁" }, 400);
    const at = Number(b.at) > 0 ? Number(b.at) : Date.now();
    const p = localParts(at);
    const name = String(b.name || "").slice(0, 60);
    const rr = b.r && typeof b.r === "object" ? b.r : {};
    const L = (rr.mode && leadOf(rr, p)) || { k: 0, q: p };
    const body = renderText(String(b.text || "").slice(0, MAX_TEXT) || name, L.q, p.hm, L.k, rr) + "\n（这是试发的一条）";
    const cfg = await getCfg(env);
    const res = await sendTo(env, cfg, u, to, name || "定时提醒", body);
    await appendLog(env, res.map(x => ({ t: Date.now(), uid: u.id, u: u.name, r: name || "试发", ...x, test: 1 })));
    return json({ ok: res.every(x => x.ok), results: res });
  }
  return json({ error: "找不到" }, 404);
}

const aiSeen = new Map();
function aiOk(id, gap = 4000) {
  const now = Date.now(), last = aiSeen.get(id) || 0;
  if (now - last < gap) return false;
  aiSeen.set(id, now);
  return true;
}
const testSeen = new Map();
function testOk(id) {
  const now = Date.now(), last = testSeen.get(id) || 0;
  if (now - last < 10000) return false;
  testSeen.set(id, now);
  return true;
}

// 同步时要带过去的内容（不含 id、推给谁、开关这些各人自己的设置）
function syncFields(r) {
  const { id, to, on, at, synced, src, ...rest } = r;
  return rest;
}
function cleanRem(r, u) {
  const t = v => String(v ?? "").trim();
  const times = [...new Set((r.times || []).map(t).filter(x => /^([01]\d|2[0-3]):[0-5]\d$/.test(x)))].sort().slice(0, MAX_TIMES);
  if (!times.length) throw new Error("至少要有一个时间");
  const bday = r.kind === "bday";
  if (bday) r.mode = "yearly";
  const mode = ["daily", "workday", "weekly", "every", "monthly", "dates", "yearly", "plan"].includes(r.mode) ? r.mode : "daily";
  if (mode === "plan" && !planOK(u)) throw new Error("管理员还没给你开「AI 规律提醒」");
  const plan = mode === "plan" ? cleanPlan(r.plan) : null;
  const every = Math.floor(Number(r.every)), from = t(r.from);
  if (mode === "every" && !(every >= 2 && every <= 365)) throw new Error("选一下每几天一次");
  if (mode === "every" && !/^\d{4}-\d\d-\d\d$/.test(from)) throw new Error("选一下从哪天开始");
  const ycal = r.ycal === "solar" ? "solar" : "lunar", ym = Number(r.ym), yd = Number(r.yd);
  if (mode === "yearly" && !(ym >= 1 && ym <= 12 && yd >= 1 && yd <= (ycal === "lunar" ? 30 : 31))) throw new Error("选一下每年几月几号");
  const days = [...new Set((r.days || []).map(Number).filter(n => n >= 1 && n <= 7))].sort();
  const mdays = [...new Set((r.mdays || []).map(Number).filter(n => n >= 1 && n <= 31))].sort((a, b) => a - b);
  const dates = [...new Set((r.dates || []).map(t).filter(x => /^\d{4}-\d\d-\d\d$/.test(x)))].sort().slice(-MAX_DATES);
  if (mode === "weekly" && !days.length) throw new Error("选一下每周哪几天");
  if (mode === "monthly" && !mdays.length) throw new Error("选一下每月几号");
  if (mode === "dates" && !dates.length) throw new Error("在日历上点选日期");
  const to = [...new Set((r.to || []).filter(id => u.ch.some(c => c.id === id)))];
  if (!to.length) throw new Error("至少勾选一个推给谁");
  const name = t(r.name).slice(0, 60), body = String(r.text ?? "").slice(0, MAX_TEXT);
  if (!name && !body.trim()) throw new Error("写一下名字或者内容");
  if (bday && !t(r.who)) throw new Error("写一下是谁的生日");
  return {
    id: /^[a-z0-9]{6,16}$/.test(r.id || "") ? r.id : rid(10),
    name, text: body, times, mode,
    days: mode === "weekly" ? days : [], mdays: mode === "monthly" ? mdays : [], dates: mode === "dates" ? dates : [],
    ...(mode === "dates" && r.dcal === "lunar" ? { dcal: "lunar" } : {}),
    ...(mode === "yearly" ? { ycal, ym, yd } : {}),
    ...(mode === "every" ? { every, from } : {}),
    ...(mode === "plan" ? { plan } : {}),
    ...(["monthly", "yearly", "dates"].includes(mode) && (r.pre | 0) > 0 ? { pre: Math.min(30, r.pre | 0) } : {}),
    ...(Number(r.byear) >= 1900 && Number(r.byear) <= 2100 ? { byear: Number(r.byear) } : {}),
    ...(bday ? { kind: "bday", who: t(r.who).slice(0, 20) } : {}),
    // 这条是谁认出来的：ai = AI，quick = 程序快速识别，hand = 手动填的（列表上显示个小标志，方便排查）
    ...(["ai", "quick", "hand"].includes(r.by) ? { by: r.by, ...(r.by === "ai" && t(r.byM) ? { byM: t(r.byM).slice(0, 50) } : {}) } : {}),
    to, on: r.on !== false, at: Date.now(),
  };
}

function cleanPlan(p) {
  p = p && typeof p === "object" ? p : {};
  const re = /^\d{4}-\d\d-\d\d$/, v = x => String(x ?? "").trim().slice(0, 30);
  const from = re.test(p.from || "") ? p.from : localParts(Date.now()).ymd;
  const out = { from };
  if (Array.isArray(p.wk) && p.wk.length === 7 && p.wk.some(x => v(x))) out.wk = p.wk.map(v);
  else if (Array.isArray(p.mon) && p.mon.length) {
    const mon = [];
    for (const x of p.mon.slice(0, 20)) {
      if (!x || !v(x.v)) continue;
      if (Array.isArray(x.days)) {
        const days = [...new Set(x.days.map(n => Math.trunc(Number(n))).filter(n => (n >= 1 && n <= 31) || (n <= -1 && n >= -3)))].slice(0, 31);
        if (days.length) mon.push({ days, v: v(x.v) });
      } else if ((x.nth === -1 || (x.nth >= 1 && x.nth <= 5)) && x.dow >= 1 && x.dow <= 7) mon.push({ nth: Math.trunc(x.nth), dow: Math.trunc(x.dow), v: v(x.v) });
    }
    if (!mon.length) throw new Error("每月的规律里至少要有一条写上日子和内容");
    out.mon = mon;
  }
  else {
    const steps = (Array.isArray(p.steps) ? p.steps : []).slice(0, 20).map(x => ({ n: Math.max(1, Math.min(365, Math.floor(Number(x && x.n) || 1))), v: v(x && x.v) }));
    if (!steps.some(x => x.v)) throw new Error("规律里至少要有一段写上提醒的内容（比如 1.5 颗）");
    out.steps = steps;
    out.after = ["loop", "last", "stop"].includes(p.after) ? p.after : "loop";
  }
  if (re.test(p.until || "") && p.until >= from) out.until = p.until;
  return out;
}

/* ---------- 管理接口 ---------- */
async function adminApi(act, b, env, ip) {
  const users = await getUsers(env);
  const findU = () => {
    const u = users.find(x => x.id === b.uid || x.id === b.id);
    if (!u) throw new Error("用户不存在了，刷新一下");
    return u;
  };
  const saveUsers = () => putJ(env, "users", users);

  switch (act) {
    case "state": {
      const cfg = await getCfg(env);
      const log = await getJ(env, "log", []);
      const counts = {};
      let total = 0;
      const lastAcc = {};
      for (const u of users) {
        const n = (await getJ(env, "r:" + u.id, [])).length; counts[u.id] = n; total += n;
        const l = accLast(await getJ(env, "acc:" + u.id, null));
        if (l) lastAcc[u.id] = l;
      }
      const today = localParts(Date.now()).ymd;
      const sentToday = log.filter(x => !x.test && x.ok && localParts(x.t).ymd === today).length;
      if (await migrateBots(env, cfg, users)) await saveUsers();
      return json({
        version: VERSION,
        bots: cfg.bots.map(x => ({ id: x.id, name: x.name, key: botKey(x.url), used: users.filter(u => u.ch.some(c => c.type === "wxbot" && c.bot === x.id)).map(u => u.name) })),
        apps: cfg.apps.map(a => ({ id: a.id, name: a.name, corpid: a.corpid, agentid: a.agentid, hasSecret: !!a.secret, used: users.filter(u => u.ch.some(c => c.type === "wxapp" && appOf(cfg, c)?.id === a.id)).map(u => u.name) })),
        notify: cfg.notify,
        check: await getJ(env, "check", null),
        checkCfg: { time: cfg.check?.time || "08:30", weekly: cfg.check?.weekly !== false, off: !!cfg.check?.off },
        notifyMe: (users.find(u => u.sync) || {}).name || "",
        ai: { bound: !!env.AI, model: cfg.aiModel || "", last: aiLast, hasZhipu: !!cfg.zhipuKey, zhipuModel: cfg.zhipuModel || "", hasDs: !!cfg.dsKey, dsModel: cfg.dsModel || "", first: cfg.aiFirst || "", all: !!cfg.aiAll, order: aiOrderOf(cfg, { zhipu: 1, deepseek: 1, cf: 1 }, false) },
        usage: useSum(await getJ(env, "usage", { days: {} })),
        watch: cfg.watch !== false,
        users: users.map(u => ({ id: u.id, name: u.name, code: u.code, hasPass: !!u.ph, air: !!u.air, plan: planOK(u), sync: !!u.sync, count: counts[u.id] || 0, last: lastAcc[u.id] || null, ch: u.ch.map(c => adminCh(c, cfg)) })),
        rk: cfg.rk ? { host: cfg.rk.host, port: cfg.rk.port } : null,
        total, sentToday, log: log.slice(0, 60),
      });
    }
    case "bot": {
      const cfg = await getCfg(env);
      const name = String(b.name || "").trim().slice(0, 30);
      if (!name) return json({ error: "写个名字，比如「家里人的群」" }, 400);
      let x = cfg.bots.find(y => y.id === b.id);
      const url = String(b.url || "").trim();
      if (url || !x) {
        if (!BOT_RE.test(url)) return json({ error: "Webhook 地址不对，应该是 https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=… 这样的" }, 400);
        const dup = cfg.bots.find(y => y.url === url && y !== x);
        if (dup) return json({ error: `这个机器人已经有了，叫「${dup.name}」` }, 400);
      }
      if (!x) { if (cfg.bots.length >= 30) return json({ error: "机器人太多了" }, 400); x = { id: rid(8) }; cfg.bots.push(x); }
      x.name = name;
      if (url) x.url = url;
      await putJ(env, "cfg", cfg);
      return json({ ok: true, id: x.id });
    }
    case "delbot": {
      const cfg = await getCfg(env);
      const used = users.filter(u => u.ch.some(c => c.type === "wxbot" && c.bot === b.id));
      if (used.length) return json({ error: `还有用户在用这个机器人：${used.map(u => u.name).join("、")}。先把他们的推送对象改掉或删掉` }, 400);
      cfg.bots = cfg.bots.filter(x => x.id !== b.id);
      await putJ(env, "cfg", cfg);
      return json({ ok: true });
    }
    case "bottest": {
      const cfg = await getCfg(env);
      const x = cfg.bots.find(y => y.id === b.id);
      if (!x) return json({ error: "机器人不存在了，刷新一下" }, 404);
      await sendHook({ type: "wxbot", url: x.url }, "", `定时提醒：群机器人「${x.name}」配置正常 ✅`);
      return json({ ok: true });
    }
    case "app": {
      const cfg = await getCfg(env);
      const name = String(b.name || "").trim().slice(0, 30), corpid = String(b.corpid || "").trim(), agentid = String(b.agentid || "").trim();
      if (!name) return json({ error: "写个名字，比如「家里提醒」" }, 400);
      if (!/^ww[0-9a-z]{6,}$/i.test(corpid)) return json({ error: "企业ID 一般是 ww 开头的一串" }, 400);
      if (!/^\d{4,}$/.test(agentid)) return json({ error: "AgentId 是一串数字" }, 400);
      let a = cfg.apps.find(x => x.id === b.id);
      if (!a) {
        if (!b.secret) return json({ error: "填一下 Secret" }, 400);
        if (cfg.apps.length >= 20) return json({ error: "应用太多了" }, 400);
        a = { id: rid(8) };
        cfg.apps.push(a);
      }
      Object.assign(a, { name, corpid, agentid });
      if (b.secret) a.secret = String(b.secret).trim();
      if (!cfg.notify.app) cfg.notify.app = a.id;
      await putJ(env, "cfg", cfg);
      wxTok.delete(a.id);
      await delK(env, "tok:" + a.id);
      return json({ ok: true, id: a.id });
    }
    case "delapp": {
      const cfg = await getCfg(env);
      const used = users.filter(u => u.ch.some(c => c.type === "wxapp" && appOf(cfg, c)?.id === b.id));
      if (used.length) return json({ error: `还有用户在用这个应用：${used.map(u => u.name).join("、")}。先把他们的推送对象改成别的应用或删掉` }, 400);
      cfg.apps = cfg.apps.filter(a => a.id !== b.id);
      if (cfg.notify.app === b.id) cfg.notify.app = cfg.apps[0]?.id || "";
      await putJ(env, "cfg", cfg);
      return json({ ok: true });
    }
    case "apptest": {
      const cfg = await getCfg(env);
      const a = cfg.apps.find(x => x.id === b.id);
      if (!a) return json({ error: "应用不存在了，刷新一下" }, 404);
      const to = String(b.touser || "").trim();
      if (!to) return json({ error: "填一个成员账号来接收测试消息" }, 400);
      await sendWxApp(env, a, to, `定时提醒：企业微信应用「${a.name}」配置正常 ✅`);
      return json({ ok: true });
    }
    case "ai": {
      const cfg = await getCfg(env);
      cfg.aiModel = String(b.model || "").trim().slice(0, 100);
      if (b.clearZhipu) delete cfg.zhipuKey; else if (b.zhipuKey) cfg.zhipuKey = String(b.zhipuKey).trim().slice(0, 200);
      cfg.zhipuModel = String(b.zhipuModel || "").trim().slice(0, 60);
      if (b.clearDs) delete cfg.dsKey; else if (b.dsKey) cfg.dsKey = String(b.dsKey).trim().slice(0, 200);
      cfg.dsModel = String(b.dsModel || "").trim().slice(0, 60);
      cfg.aiFirst = ["zhipu", "deepseek", "cf"].includes(b.first) ? b.first : "";
      if (Array.isArray(b.order)) { cfg.aiOrder = [...new Set(b.order.filter(x => AI_WHO.includes(x)))]; if (cfg.aiOrder.length) cfg.aiFirst = cfg.aiOrder[0]; }
      if ("all" in b) cfg.aiAll = !!b.all;
      await putJ(env, "cfg", cfg);
      return json({ ok: true });
    }
    case "export": return json({ ok: true, ...exportSettings(await getCfg(env), "定时提醒") });
    case "import": {
      const cfg = await getCfg(env);
      const done = await importSettings(env, cfg, b.code);
      if (!cfg.notify.app) cfg.notify.app = cfg.apps[0]?.id || "";
      await putJ(env, "cfg", cfg);
      wxTok.clear();
      return json({ ok: true, done });
    }
    case "dsbal": {
      const cfg = await getCfg(env);
      if (!cfg.dsKey) return json({ error: "还没填 DeepSeek Key" }, 400);
      return json({ ok: true, bal: await dsBalance(cfg) });
    }
    case "aitest": {
      const cfg = await getCfg(env);
      const trace = [];
      try {
        const { draft, model } = await aiParse(env, cfg, String(b.say || "每年农历三月十二早上九点提醒妈妈生日"), { ch: [] }, trace);
        return json({ ok: true, draft, model, trace });
      } catch (e) { return json({ error: errText(e) + "\n\n" + trace.join("\n") }, 500); }
    }
    case "shortcut": {
      const u = findU();
      if (!u.sk || b.reset) { u.sk = rid(24, true); await saveUsers(); }
      return json({ ok: true, key: u.sk, code: u.code });
    }
    case "access": {
      const u = findU();
      return json({ ok: true, ...accView(await getJ(env, "acc:" + u.id, null)) });
    }
    case "trust": {
      const u = findU();
      await accTrust(env, u.id, b.dk, !!b.on);
      return json({ ok: true });
    }
    case "accclear": {
      const u = findU(), A = accFix(await getJ(env, "acc:" + u.id, null));
      A.list = [];
      await putJ(env, "acc:" + u.id, A);
      return json({ ok: true });
    }
    case "watch": {
      const cfg = await getCfg(env);
      cfg.watch = !!b.on;
      await putJ(env, "cfg", cfg);
      return json({ ok: true });
    }
    case "checkcfg": {
      const cfg = await getCfg(env);
      const t = String(b.time || "");
      cfg.check = { time: /^([01]\d|2[0-3]):[0-5]\d$/.test(t) ? t : "08:30", weekly: b.weekly !== false, ...(b.off ? { off: true } : {}) };
      await putJ(env, "cfg", cfg);
      return json({ ok: true });
    }
    case "checknow": {
      if (!testOk("check")) return json({ error: "太快了，等几秒再试" }, 429);
      return json({ ok: true, check: await selfCheck(env, "manual") });
    }
    case "notify": {
      const cfg = await getCfg(env);
      cfg.notify = { app: cfg.apps.some(a => a.id === b.app) ? b.app : cfg.apps[0]?.id || "", user: String(b.user || "").trim().replace(/[,，、\s]+/g, "|") };
      await putJ(env, "cfg", cfg);
      return json({ ok: true });
    }
    case "user": {
      const name = String(b.name || "").trim().slice(0, 30);
      if (!name) return json({ error: "写个名字，比如「爸妈」" }, 400);
      if (b.id) { findU().name = name; }
      else {
        if (users.length >= 50) return json({ error: "用户太多了" }, 400);
        users.push({ id: rid(8), name, code: rid(10, true), salt: rid(12), ph: "", ver: 1, ch: [], at: Date.now() });
      }
      await saveUsers();
      return json({ ok: true });
    }
    case "pass": {
      const u = findU(), pass = String(b.pass || "").trim();
      u.salt = rid(12);
      u.ph = pass ? await hashPass(u.salt, pass) : "";
      u.ver = (u.ver || 1) + 1;
      await saveUsers();
      return json({ ok: true });
    }
    case "relink": {
      const u = findU();
      u.code = rid(10, true);
      u.ver = (u.ver || 1) + 1;
      await saveUsers();
      return json({ ok: true, code: u.code });
    }
    case "useropt": {
      const u = findU();
      if ("air" in b) u.air = !!b.air;
      if ("plan" in b) u.plan = !!b.plan;
      if ("sync" in b) { for (const x of users) delete x.sync; if (b.sync) u.sync = true; }
      await saveUsers();
      return json({ ok: true });
    }
    case "rk": {
      const cfg = await getCfg(env);
      if (b.clear) { delete cfg.rk; await putJ(env, "cfg", cfg); return json({ ok: true }); }
      let t = String(b.text || "").trim();
      const i = t.indexOf("路由管家设置:");
      if (i >= 0) t = t.slice(i + 7);
      t = t.replace(/\s+/g, "");
      let o;
      try { o = JSON.parse(decodeURIComponent(escape(atob(t)))); } catch { return json({ error: "看不懂这串内容：请在路由管家「设置 → 只复制连接设置」里复制，整串粘贴过来" }, 400); }
      const c = o.conn || o;
      if (!c.host || !c.token) return json({ error: "这串里没有服务器地址或令牌" }, 400);
      cfg.rk = { host: String(c.host), port: Number(c.port) || 8883, username: String(c.username || ""), password: String(c.password || ""), token: String(c.token) };
      await putJ(env, "cfg", cfg);
      return json({ ok: true });
    }
    case "rktest": {
      const cfg = await getCfg(env);
      if (!cfg.rk) return json({ error: "还没填路由管家的连接设置" }, 400);
      const d = await rkCall(cfg.rk, "air.status", {});
      airCache = { t: Date.now(), v: { now: d.now || null, host: d.host || "", at: Date.now() } };
      return json({ ok: true, now: d.now || null, host: d.host || "" });
    }
    case "deluser": {
      const u = findU();
      users.splice(users.indexOf(u), 1);
      await saveUsers();
      await delK(env, "r:" + u.id);
      return json({ ok: true });
    }
    case "ch": {
      const u = findU(), c = b.ch || {};
      const type = ["wxapp", "wxbot", "ding", "feishu", "bark", "pushplus"].includes(c.type) ? c.type : null;
      if (!type) return json({ error: "选一个推送方式" }, 400);
      const name = String(c.name || "").trim().slice(0, 30);
      if (!name) return json({ error: "写个名字，比如「妈妈的微信」" }, 400);
      let ch = u.ch.find(x => x.id === c.id);
      if (!ch) {
        if (u.ch.length >= 30) return json({ error: "推送对象太多了" }, 400);
        ch = { id: rid(8) };
        u.ch.push(ch);
      }
      if (ch.type && ch.type !== type) for (const k of ["users", "url", "secret", "token", "app", "bot"]) delete ch[k];
      ch.type = type; ch.name = name;
      const keep = (k, v) => { v = String(v || "").trim(); if (v) ch[k] = v; };
      if (type === "wxapp") {
        const cfg = await getCfg(env);
        if (!cfg.apps.length) { if (!ch.type) u.ch.splice(u.ch.indexOf(ch), 1); return json({ error: "先在管理页下面加一个企业微信应用" }, 400); }
        ch.app = cfg.apps.some(a => a.id === c.app) ? c.app : cfg.apps[0].id;
        ch.users = c.all ? "@all" : String(c.users || "").trim().replace(/[,，、\s]+/g, "|").replace(/@all/gi, "");
      }
      else if (type === "wxbot") {
        const cfg = await getCfg(env), url = String(c.url || "").trim();
        let x = cfg.bots.find(y => y.id === c.bot);
        if (!x && url) {
          if (!BOT_RE.test(url)) { if (!ch.bot && !ch.url) u.ch.splice(u.ch.indexOf(ch), 1); return json({ error: "Webhook 地址不对，应该是 https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=… 这样的" }, 400); }
          x = cfg.bots.find(y => y.url === url);
          if (!x) { x = { id: rid(8), name, url }; cfg.bots.push(x); await putJ(env, "cfg", cfg); }
        }
        if (x) { ch.bot = x.id; delete ch.url; }
      }
      else if (type === "pushplus") keep("token", c.token);
      else { keep("url", c.url); if (type === "ding" || type === "feishu") { if (c.clearSecret) delete ch.secret; else keep("secret", c.secret); } }
      const need = type === "wxapp" ? ch.users : type === "pushplus" ? ch.token : type === "wxbot" ? ch.bot || ch.url : ch.url;
      if (!need) { u.ch.splice(u.ch.indexOf(ch), 1); return json({ error: type === "wxapp" ? "填一下成员账号" : type === "pushplus" ? "填一下 token" : type === "wxbot" ? "选一个群机器人，或者填新的 Webhook 地址" : "填一下地址" }, 400); }
      if (ch.url && !/^https:\/\//.test(ch.url)) { u.ch.splice(u.ch.indexOf(ch), 1); return json({ error: "地址要以 https:// 开头" }, 400); }
      await saveUsers();
      return json({ ok: true, id: ch.id });
    }
    case "delch": {
      const u = findU();
      u.ch = u.ch.filter(x => x.id !== b.id);
      await saveUsers();
      const key = "r:" + u.id, rs = await getJ(env, key, []);
      let changed = false;
      for (const r of rs) { const n = r.to.filter(x => x !== b.id); if (n.length !== r.to.length) { r.to = n; changed = true; } }
      if (changed) await putJ(env, key, rs);
      return json({ ok: true });
    }
    case "chtest": {
      const u = findU();
      const cfg = await getCfg(env);
      const res = await sendTo(env, cfg, u, [b.id], "定时提醒", "这是一条测试消息，能收到就说明设置好了 ✅", false);
      return json({ ok: res[0]?.ok, error: res[0]?.err });
    }
    case "clearlog": {
      await putJ(env, "log", []);
      return json({ ok: true });
    }
  }
  return json({ error: "找不到" }, 404);
}

const TYPE_LABEL = { wxapp: "企业微信成员", wxbot: "企业微信群机器人", ding: "钉钉群机器人", feishu: "飞书群机器人", bark: "Bark（苹果手机）", pushplus: "PushPlus（微信）" };
const TYPE_HINT = { wxapp: "企业微信 · 在微信里收", wxbot: "企业微信群机器人", ding: "钉钉群机器人", feishu: "飞书群机器人", bark: "Bark · 苹果手机通知", pushplus: "PushPlus · 微信公众号" };
function pubCh(c) { return { id: c.id, name: c.name, type: c.type, hint: TYPE_HINT[c.type] || "" }; }
function mask(s) { s = String(s || ""); return s.length > 12 ? s.slice(0, 8) + "…" + s.slice(-4) : s ? "已填写" : ""; }
function adminCh(c, cfg) {
  const url = c.url ? c.url.replace(/^https:\/\/([^/?]+).*(.{4})$/, "$1/…$2") : "";
  const app = c.type === "wxapp" ? appOf(cfg, c) : null;
  const bot = c.type === "wxbot" && c.bot ? cfg.bots.find(x => x.id === c.bot) : null;
  return { id: c.id, name: c.name, type: c.type, label: (TYPE_LABEL[c.type] || c.type) + (c.users === "@all" ? "（所有人）" : "") + (app && cfg.apps.length > 1 ? " · " + app.name : app ? "" : c.type === "wxapp" ? " · 应用已删" : "") + (bot ? " · " + bot.name : c.bot ? " · 机器人已删" : ""), app: app?.id || "", bot: c.bot || "", users: c.users || "", url, hasSecret: !!c.secret, token: c.token ? mask(c.token) : "" };
}

/* ---------- 每分钟检查 ---------- */
async function runMinute(env, sched) {
  const ms = Math.floor((sched || Date.now()) / 60000) * 60000;
  const p = localParts(ms);
  const users = await getUsers(env);
  const jobs = [];
  for (const u of users) {
    const rs = await getJ(env, "r:" + u.id, []);
    for (const r of rs) {
      if (r.on === false || !(r.times || []).includes(p.hm)) continue;
      const L = leadOf(r, p);
      if (L) jobs.push({ u, r, L });
    }
  }
  if (!jobs.length) return 0;
  const cfg = await getCfg(env);
  const logs = [], fails = [];
  await Promise.all(jobs.map(async ({ u, r, L }) => {
    const body = renderText(r.text || r.name, L.q, p.hm, L.k, r) || r.name;
    const res = await sendTo(env, cfg, u, r.to || [], r.name || "定时提醒", body);
    for (const x of res) {
      logs.push({ t: ms, uid: u.id, u: u.name, r: r.name || body.slice(0, 20), ...x });
      if (!x.ok) fails.push(`${u.name} · ${r.name || body.slice(0, 20)} → ${x.ch}\n原因：${x.err}`);
    }
  }));
  await appendLog(env, logs);
  if (fails.length) await notifyAdmin(env, cfg, `⚠️ 定时提醒有 ${fails.length} 条没发出去\n\n${fails.join("\n\n")}`).catch(() => {});
  return jobs.length;
}

// 通知你：先用管理页填的成员账号；没填就发到「我自己」那一页的推送方式
async function notifyAdmin(env, cfg, text) {
  const na = cfg.apps.find(a => a.id === cfg.notify.app);
  if (na && cfg.notify.user) { await sendWxApp(env, na, cfg.notify.user, text); return; }
  const me = (await getUsers(env)).find(u => u.sync);
  const ch = me && (me.ch.find(c => c.type === "wxapp") || me.ch[0]);
  if (!ch) throw new Error("没地方通知你：在管理页「发送失败通知你」里填你的成员账号");
  const r = await sendTo(env, cfg, me, [ch.id], "定时提醒", text, false);
  if (!r.some(x => x.ok)) throw new Error(r.map(x => x.err).join("；"));
}

/* ---------- 每天自检 ---------- */
async function maybeCheck(env, sched) {
  const p = localParts(Math.floor((sched || Date.now()) / 60000) * 60000);
  const cfg = await getCfg(env);
  const ck = cfg.check || {};
  if (ck.off || p.hm !== (ck.time || "08:30")) return;
  await selfCheck(env, "cron");
}
async function selfCheck(env, why) {
  const cfg = await getCfg(env), users = await getUsers(env);
  const now = Date.now(), p = localParts(now), bad = [], tip = [];
  const when = ms => { const q = localParts(ms); return `${q.m}月${q.d}日 ${q.hm}`; };
  const prev = await getJ(env, "check", null);
  // 1. 定时任务有没有停过：自动自检应该每天一次
  if (why === "cron" && prev && prev.why === "cron" && now - prev.at > 26 * 3600e3) bad.push(`上次自动自检是 ${when(prev.at)}，中间漏了，定时任务（Cron）可能停过，那段时间的提醒可能没发`);
  // 2. 企业微信应用能不能连上
  const used = new Set(users.flatMap(u => u.ch.filter(c => c.type === "wxapp").map(c => appOf(cfg, c)?.id)));
  if (cfg.notify.user) used.add(cfg.notify.app);
  for (const a of cfg.apps.filter(a => used.has(a.id))) {
    try { await wxToken(env, a, true); } catch (e) { bad.push(`企业微信应用「${a.name}」连不上：${errText(e)}`); }
  }
  // 3. 推送对象、提醒有没有失效的
  let expired = 0;
  for (const u of users) {
    for (const c of u.ch) if (c.type === "wxapp" && !appOf(cfg, c)) bad.push(`${u.name} 的推送对象「${c.name}」用的企业微信应用已经删了`);
    const rs = await getJ(env, "r:" + u.id, []);
    for (const r of rs) {
      if (r.on === false) continue;
      if (!(r.to || []).some(id => u.ch.some(c => c.id === id))) bad.push(`${u.name} 的「${r.kind === "bday" ? (r.who || "") + "生日" : r.name || "提醒"}」没有能用的推送对象，到时候发不出去`);
      if (r.mode === "dates" && !(r.dates || []).some(d => d >= p.ymd)) expired++;
    }
  }
  if (expired) tip.push(`有 ${expired} 条指定日期的提醒已经过期，可以删掉`);
  // 4. 最近 24 小时有没有没发出去的
  const log = await getJ(env, "log", []);
  const fl = log.filter(x => !x.test && !x.ok && x.t > now - 864e5);
  if (fl.length) bad.push(`最近 24 小时有 ${fl.length} 条没发出去，比如：\n${fl.slice(0, 3).map(x => `   ${x.u} · ${x.r} → ${x.ch}：${x.err}`).join("\n")}`);
  // 5. 家里空气（路由管家）
  if (users.some(u => u.air) && cfg.rk && cfg.rk.host) {
    try {
      const d = await rkCall(cfg.rk, "air.status", {});
      if (!d.now) bad.push("路由管家连上了，但没有大金传感器的数据");
      else if (d.now.online === false) bad.push("大金传感器离线了（路由管家那边显示不在线）");
    } catch (e) { bad.push(`连不上路由管家（家里空气）：${errText(e)}`); }
  }
  // 6. 智谱
  if (cfg.zhipuKey) {
    try {
      const res = await fetch("https://open.bigmodel.cn/api/paas/v4/chat/completions", {
        method: "POST", signal: AbortSignal.timeout(20000),
        headers: { "content-type": "application/json", authorization: "Bearer " + cfg.zhipuKey },
        body: JSON.stringify({ model: cfg.zhipuModel || "glm-4-flash", max_tokens: 5, messages: [{ role: "user", content: "回复OK" }] }),
      });
      if (!res.ok) { const j = await res.json().catch(() => ({})); throw new Error(`${res.status} ${j.error?.message || j.msg || ""}`); }
    } catch (e) { bad.push(`智谱用不了（${errText(e)}），AI 加提醒会改用 Cloudflare，语音转文字可能不行`); }
  }
  if (cfg.dsKey) {
    try {
      const bal = await dsBalance(cfg);
      if (!bal.ok || Number(bal.total) <= 0) bad.push(`DeepSeek 余额不够了（${bal.total} 元），AI 加提醒会改用别的`);
      else if (Number(bal.total) < 1) tip.push(`DeepSeek 余额只剩 ${bal.total} 元`);
    } catch (e) { bad.push(`DeepSeek 用不了（${errText(e)}），AI 加提醒会改用别的`); }
  }
  if (!env.AI && !cfg.zhipuKey && !cfg.dsKey) tip.push("AI 一句话加提醒没开（没绑定 Workers AI，也没填智谱 Key）");
  // 7. 发通知
  const res = { at: now, why, bad, tip };
  const weekly = cfg.check?.weekly !== false && p.dow === 1;
  if (bad.length || why === "manual" || weekly) {
    const text = bad.length
      ? `🩺 定时提醒自检发现 ${bad.length} 个问题\n\n${bad.map((x, i) => `${i + 1}. ${x}`).join("\n\n")}${tip.length ? "\n\n另外：" + tip.join("；") : ""}`
      : `✅ 定时提醒自检正常${why === "manual" ? "（手动）" : "（每周一报个平安）"}\n企业微信、推送对象、发送记录${cfg.rk?.host ? "、家里空气" : ""}${cfg.zhipuKey ? "、智谱" : ""}都没问题${tip.length ? "\n提示：" + tip.join("；") : ""}`;
    try { await notifyAdmin(env, cfg, text); res.sent = 1; } catch (e) { res.notifyErr = errText(e); }
  }
  // 存一下结果，顺便试一下 KV 能不能写
  try { await putJ(env, "check", res); } catch (e) { res.bad.push("KV 写不进去：" + errText(e) + "（可能是今天的免费写入次数用完了）"); }
  return res;
}

async function appendLog(env, entries) {
  if (!entries.length) return;
  const log = await getJ(env, "log", []);
  log.unshift(...entries);
  await putJ(env, "log", log.slice(0, MAX_LOG));
}

/* ---------- 发送 ---------- */
// 返回每个推送对象的结果 [{ch, ok, err, re}]
async function sendTo(env, cfg, u, ids, title, body, retry = true) {
  const chs = ids.map(id => u.ch.find(c => c.id === id)).filter(Boolean);
  const out = [];
  const wx = chs.filter(c => c.type === "wxapp");
  const tasks = [];
  const groups = new Map();
  for (const c of wx) {
    const a = appOf(cfg, c);
    if (!a) { out.push({ ch: c.name, ok: false, err: "它用的企业微信应用已经删掉了，到管理页改一下这个推送对象" }); continue; }
    if (!groups.has(a.id)) groups.set(a.id, { a, chs: [] });
    groups.get(a.id).chs.push(c);
  }
  for (const { a, chs } of groups.values()) {
    const ids = [...new Set(chs.flatMap(c => c.users.split("|")).filter(Boolean))];
    const to = ids.includes("@all") ? "@all" : ids.join("|");
    tasks.push(attempt(() => sendWxApp(env, a, to, body || title), retry).then(r => chs.forEach(c => out.push({ ch: c.name, ...r }))));
  }
  for (const c of chs.filter(c => c.type !== "wxapp")) {
    if (c.type === "wxbot" && c.bot) {
      const x = cfg.bots.find(y => y.id === c.bot);
      if (!x) { out.push({ ch: c.name, ok: false, err: "它用的群机器人已经删掉了，到管理页改一下这个推送对象" }); continue; }
      tasks.push(attempt(() => sendHook({ ...c, url: x.url }, title, body), retry).then(r => out.push({ ch: c.name, ...r })));
      continue;
    }
    tasks.push(attempt(() => sendHook(c, title, body), retry).then(r => out.push({ ch: c.name, ...r })));
  }
  await Promise.all(tasks);
  if (ids.length > chs.length) out.push({ ch: "（已删除的推送对象）", ok: false, err: "这个推送对象已经被删掉了" });
  return out;
}

async function attempt(fn, retry) {
  try { await fn(); return { ok: true }; } catch (e) {
    if (!retry) return { ok: false, err: errText(e) };
    await new Promise(r => setTimeout(r, 3000));
    try { await fn(); return { ok: true, re: 1 }; } catch (e2) { return { ok: false, err: errText(e2), re: 1 }; }
  }
}

const wxTok = new Map();
async function wxToken(env, app, fresh) {
  if (!app.corpid || !app.secret || !app.agentid) throw new Error(`企业微信应用「${app.name}」没填完整（企业ID、AgentId、Secret）`);
  const now = Date.now(), sig = app.corpid + "/" + app.agentid, key = "tok:" + app.id;
  if (!fresh) {
    const m = wxTok.get(app.id);
    if (m && m.exp > now && m.c === sig) return m.t;
    const k = await getJ(env, key, null);
    if (k && k.exp > now && k.c === sig) { wxTok.set(app.id, k); return k.t; }
  }
  const r = await getJSON(`https://qyapi.weixin.qq.com/cgi-bin/gettoken?corpid=${encodeURIComponent(app.corpid)}&corpsecret=${encodeURIComponent(app.secret)}`);
  if (!r.access_token) throw new Error(`「${app.name}」取 token 失败：${wxErr(r)}`);
  const t = { t: r.access_token, exp: now + (r.expires_in || 7200) * 1000 - 300e3, c: sig };
  wxTok.set(app.id, t);
  await putJ(env, key, t, { expirationTtl: Math.max(60, (r.expires_in || 7200) - 300) });
  return t.t;
}
async function sendWxApp(env, app, touser, content) {
  for (let i = 0; i < 2; i++) {
    const t = await wxToken(env, app, i > 0);
    const r = await postJSON(`https://qyapi.weixin.qq.com/cgi-bin/message/send?access_token=${t}`, {
      touser, msgtype: "text", agentid: Number(app.agentid) || app.agentid, text: { content: stamp() + "\n" + content },
    });
    if (r.errcode === 0) {
      if (r.invaliduser) throw new Error(`成员账号不存在或不在「${app.name}」的可见范围：${r.invaliduser}`);
      return;
    }
    if (i === 0 && [40014, 42001, 40001].includes(r.errcode)) continue;
    throw new Error(wxErr(r));
  }
}
function wxErr(r) {
  const m = { 60020: "企业微信限制了这个IP（可信IP），需要在应用里设置", 81013: "没有能收的人：账号不对、不在应用可见范围里，或者可见范围是空的", 301002: "成员不在应用可见范围里", 40056: "AgentId 不对", 40001: "Secret 不对", 40013: "企业ID 不对" };
  return `${m[r.errcode] || "企业微信报错"}（${r.errcode} ${String(r.errmsg || "").split(",")[0]}）`;
}

function stamp() {
  const p = localParts(Date.now()), sec = String(new Date().getUTCSeconds()).padStart(2, "0");
  return `${p.ymd} ${p.hm}:${sec} 星期${"一二三四五六日"[p.dow - 1]}`;
}
function joinTitle(title, body) {
  return title && body && !body.startsWith(title) ? `${title}\n${body}` : body || title;
}
async function sendHook(c, title, body) {
  const full = stamp() + "\n" + (body || title);
  const head = String(body || title).split("\n")[0].slice(0, 30) || "定时提醒";
  switch (c.type) {
    case "wxbot": {
      const r = await postJSON(c.url, { msgtype: "text", text: { content: full } });
      if (r.errcode !== 0) throw new Error(`群机器人报错：${r.errcode} ${r.errmsg || ""}`);
      return;
    }
    case "ding": {
      let url = c.url;
      if (c.secret) {
        const ts = String(Date.now());
        url += (url.includes("?") ? "&" : "?") + `timestamp=${ts}&sign=${encodeURIComponent(await hmacB64(c.secret, `${ts}\n${c.secret}`))}`;
      }
      const r = await postJSON(url, { msgtype: "text", text: { content: full } });
      if (r.errcode !== 0) throw new Error(`钉钉报错：${r.errcode} ${r.errmsg || ""}（如果设了关键词，内容里要带上它）`);
      return;
    }
    case "feishu": {
      const b = { msg_type: "text", content: { text: full } };
      if (c.secret) { const ts = Math.floor(Date.now() / 1000); b.timestamp = String(ts); b.sign = await hmacB64(`${ts}\n${c.secret}`, ""); }
      const r = await postJSON(c.url, b);
      const code = r.code ?? r.StatusCode ?? 0;
      if (code !== 0) throw new Error(`飞书报错：${code} ${r.msg || ""}`);
      return;
    }
    case "bark": {
      const r = await postJSON(c.url.replace(/\/+$/, ""), { title: head, body: stamp() + "\n" + (body || title), group: "定时提醒", level: "timeSensitive" });
      if (r.code !== 200) throw new Error(`Bark 报错：${r.code} ${r.message || ""}`);
      return;
    }
    case "pushplus": {
      const r = await postJSON("https://www.pushplus.plus/send", { token: c.token, title: head, content: (stamp() + "\n" + (body || title)).replace(/\n/g, "<br>"), template: "html" });
      if (r.code !== 200) throw new Error(`PushPlus 报错：${r.code} ${r.msg || ""}`);
      return;
    }
  }
  throw new Error("不认识的推送方式");
}

async function postJSON(url, data) {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data), signal: AbortSignal.timeout(12000) });
  const t = await res.text();
  try { return JSON.parse(t); } catch { throw new Error(`HTTP ${res.status} ${t.slice(0, 80)}`); }
}
async function getJSON(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(12000) });
  const t = await res.text();
  try { return JSON.parse(t); } catch { throw new Error(`HTTP ${res.status} ${t.slice(0, 80)}`); }
}

/* ---------- 登录、加密 ---------- */
let keyCache = null;
async function getKey(env) {
  if (keyCache) return keyCache;
  let k = await env.DB.get("key");
  if (!k) { k = rid(40); await env.DB.put("key", k); }
  keyCache = k;
  return k;
}
async function hmacB64(key, msg) {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const s = await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(msg));
  return btoa(String.fromCharCode(...new Uint8Array(s)));
}
const b64u = s => s.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
async function sign(env, obj) {
  const p = b64u(btoa(unescape(encodeURIComponent(JSON.stringify(obj)))));
  return p + "." + b64u(await hmacB64(await getKey(env), p));
}
async function verify(env, tok) {
  if (!tok || !tok.includes(".")) return null;
  const [p, s] = tok.split(".");
  if (!safeEq(s, b64u(await hmacB64(await getKey(env), p)))) return null;
  try {
    const o = JSON.parse(decodeURIComponent(escape(atob(p.replace(/-/g, "+").replace(/_/g, "/")))));
    return o.exp > Date.now() ? o : null;
  } catch { return null; }
}
async function isAdmin(env, req) {
  const s = await verify(env, getCookie(req, "tx_a"));
  return !!(s && s.k === "a");
}
async function hashPass(salt, pass) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(salt + ":" + pass));
  return [...new Uint8Array(d)].map(x => x.toString(16).padStart(2, "0")).join("");
}
function safeEq(a, b) {
  a = String(a); b = String(b);
  let r = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) r |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return r === 0;
}
async function checkLock(env, ip) {
  const f = await getJ(env, "fail:" + ip, null);
  if (f && f.until > Date.now()) return `密码错太多次了，${Math.ceil((f.until - Date.now()) / 60000)} 分钟后再试`;
  return null;
}
async function addFail(env, ip) {
  const f = (await getJ(env, "fail:" + ip, null)) || { n: 0 };
  f.n++;
  if (f.n >= 5) { f.until = Date.now() + 15 * 60e3; f.n = 0; }
  await putJ(env, "fail:" + ip, f, { expirationTtl: 3600 });
  return f.until ? "密码错了 5 次，锁定 15 分钟" : `密码不对（还能试 ${5 - f.n} 次）`;
}
async function clearFail(env, ip) {
  if (await env.DB.get("fail:" + ip)) await delK(env, "fail:" + ip);
}
function getCookie(req, name) {
  const m = (req.headers.get("cookie") || "").match(new RegExp("(?:^|;\\s*)" + name + "=([^;]+)"));
  return m ? m[1] : "";
}
const cookie = (n, v, age) => `${n}=${v}; Path=/; Max-Age=${age}; HttpOnly; Secure; SameSite=Lax`;
const clearCookie = n => `${n}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;

/* ---------- 工具 ---------- */
/* ---------- 路由管家：通过 MQTT 问一次路由器（只问空气，不做别的） ---------- */
let airCache = null;
async function rkCall(rk, action, data) {
  let connect;
  try { ({ connect } = globalThis.__sockets || { connect: CF_CONNECT }); } catch { throw new Error("这里不支持直连 MQTT"); }
  const cid = "tixing-" + rid(10), reply = "home/app/resp/" + cid, id = rid(12);
  const enc = new TextEncoder(), dec = new TextDecoder();
  const str = t => { const b = enc.encode(t); return [b.length >> 8, b.length & 255, ...b]; };
  const pkt = (h, body) => { const len = []; let n = body.length; do { let x = n % 128; n = Math.floor(n / 128); if (n) x |= 128; len.push(x); } while (n); return new Uint8Array([h, ...len, ...body]); };
  const flags = 0x02 | (rk.username ? 0x80 : 0) | (rk.password ? 0x40 : 0);
  const conn = pkt(0x10, [...str("MQTT"), 4, flags, 0, 30, ...str(cid), ...(rk.username ? str(rk.username) : []), ...(rk.password ? str(rk.password) : [])]);
  const sub = pkt(0x82, [0, 1, ...str(reply), 0]);
  const body = JSON.stringify({ id, token: rk.token, action, data, reply });
  const pub = pkt(0x30, [...str("home/app/req"), ...enc.encode(body)]);
  const sock = connect({ hostname: rk.host, port: Number(rk.port) || 8883 }, { secureTransport: Number(rk.port) === 1883 ? "off" : "on" });
  const w = sock.writable.getWriter(), r = sock.readable.getReader();
  let buf = new Uint8Array(0);
  const need = async n => { while (buf.length < n) { const { value, done } = await r.read(); if (done) throw new Error("路由管家的服务器断开了"); const nb = new Uint8Array(buf.length + value.length); nb.set(buf); nb.set(value, buf.length); buf = nb; } };
  const next = async () => {
    await need(2);
    let mul = 1, len = 0, i = 1, b;
    do { await need(i + 1); b = buf[i++]; len += (b & 127) * mul; mul *= 128; } while (b & 128);
    await need(i + len);
    const p = { type: buf[0] >> 4, body: buf.slice(i, i + len) };
    buf = buf.slice(i + len);
    return p;
  };
  const work = (async () => {
    await w.write(conn);
    let p = await next();
    if (p.type !== 2) throw new Error("MQTT 没回应");
    if (p.body[1] !== 0) throw new Error("MQTT 登录失败（账号或密码不对，代码 " + p.body[1] + "）");
    await w.write(sub);
    do { p = await next(); } while (p.type !== 9);
    await w.write(pub);
    for (;;) {
      p = await next();
      if (p.type !== 3) continue;
      const tl = (p.body[0] << 8) | p.body[1], topic = dec.decode(p.body.slice(2, 2 + tl));
      const payload = dec.decode(p.body.slice(2 + tl));
      if (topic !== reply) continue;
      let j; try { j = JSON.parse(payload); } catch { continue; }
      if (j.id !== id) continue;
      if (!j.ok) throw new Error("路由器说：" + (j.msg || "出错了"));
      return j.data || {};
    }
  })();
  const timeout = new Promise((_, rej) => setTimeout(() => rej(new Error("路由器 8 秒没回应（家里断网或路由管家没在运行？）")), 8000));
  try { return await Promise.race([work, timeout]); }
  finally { try { await w.write(new Uint8Array([0xe0, 0])); } catch {} try { sock.close(); } catch {} }
}

/* ---------- AI：一句话加提醒 ---------- */
// 先用不带「深度思考」的快模型；glm-4.7-flash 会先想一大段再回答，慢，放最后兜底
const AI_MODELS = ["@cf/google/gemma-4-26b-a4b-it", "@cf/meta/llama-3.3-70b-instruct-fp8-fast", "@cf/mistralai/mistral-small-3.1-24b-instruct", "@cf/zai-org/glm-4.7-flash"];
let aiGood = "", aiLast = "";
function aiPrompt(u) {
  const now = Date.now(), W = "一二三四五六日", lines = [];
  for (let i = 0; i < 40; i++) {
    const p = localParts(now + i * 864e5), L = lunarOf(p.y, p.m, p.d), n = L ? lunarName(L) : null;
    lines.push(`${p.ymd} 周${W[p.dow - 1]}${n ? " 农历" + n.m + n.d : ""}${i === 0 ? "（今天）" : i === 1 ? "（明天）" : i === 2 ? "（后天）" : ""}`);
  }
  const chs = (u.ch || []).map(c => c.name).join("、") || "（无）";
  return `你是一个帮老人设置定时提醒的助手。把用户说的一句话，转成一个 JSON 对象，只输出 JSON，不要任何解释。
现在是北京时间 ${localParts(now).ymd} ${localParts(now).hm}。
接下来 40 天的日历（公历 星期 农历）：
${lines.join("\n")}

JSON 字段：
- name：简短名字，2 到 8 个字，比如「吃药」「妈妈生日」
- text：到点推送的内容，一句亲切的提醒，可以直接用用户的话润色；不要写时间。
- times：时间数组，24 小时制 "HH:MM"。可以有多个。只说早上没说几点用 "08:00"，中午 "12:00"，下午 "15:00"，晚上 "20:00"。
- mode：下面之一
  "daily" 每天；"workday" 工作日（周一到周五）；"weekly" 每周几（填 days，必须是数字数组，1=周一…7=周日，比如每周三 → [3]，每周一三五 → [1,3,5]）；
  "monthly" 每月几号（填 mdays，数字数组）；"yearly" 每年（填 ycal："lunar" 农历/阴历，"solar" 公历；ym 月 1-12；yd 日；只有说了「每年」或者是生日、纪念日才用 yearly，「明年农历三月二十」这种只发一次，要用 dates + ldates）；
  "every" 每隔几天一次（填 every：几天一次，比如「隔一天」「隔天」= 2，「隔两天」= 3，「每三天」= 3；from：从哪天开始，"YYYY-MM-DD"，没说就是今天）；
  "dates" 指定的某几天（只发这几天，填 dates，"YYYY-MM-DD" 数组，按上面的日历算；如果用户说的是农历的某几天，改填 ldates：[{"m":月,"d":日}]）
- pre：提前几天开始提醒（0-30）。比如「提前三天每天提醒」就是 3：正日子前 3 天起每天都发，正日子当天也发。只有 monthly、yearly、dates 能用。
  有 pre 时 text 里千万不要写死「明天」「后天」「今天」，要用 {倒数}，比如「{倒数}记得去4S店年检哦」，这样每天发的会自动变成 3天后 / 后天 / 明天 / 今天。
- age：如果用户说了是几岁生日（比如 60 岁），填这个数字。
- kind / who：如果说的是某个人的生日，加 "kind":"bday" 和 "who":"谁"（比如 "妈妈"），mode 用 "yearly"，没说提前几天就 pre 填 2，text 用 "{倒数}是{谁}{几岁}生日啵 🎂"。
- text 里可以用这些占位符，发送时会自动换掉：{倒数} = 今天/明天/后天/3天后（离正日子还有几天）；{几岁} = 几岁（要填 age）；{农历} = 农历日期；{月日} = 正日子的几月几日。
- to：推给谁，从这些名字里选（可多选，没提就给空数组）：${chs}

规则：用户说话时会改口，比如「两点，不是，是下午两点」「8点，说错了，9点」「改成…」，只取改过之后的说法，被否定的时间、日子都不要；name 和 text 只写要做的事，不要把「不是」「改成」这些话写进去。
生日、忌日、节日这种每年都有的，用 yearly；说「农历」「阴历」就用 lunar。「明天」「下周三」「25号到27号」这种具体日子用 dates。
例子：
「每周三早上9点提醒我看NBA」→ {"name":"看NBA","text":"今天有NBA，记得看","times":["09:00"],"mode":"weekly","days":[3],"to":[]}
「每天早上8点和晚上8点提醒吃降压药」→ {"name":"吃降压药","text":"记得吃降压药哦","times":["08:00","20:00"],"mode":"daily","to":[]}
「每年农历三月十二早上九点提醒妈妈生日」→ {"name":"妈妈生日","text":"今天是妈妈生日，记得打电话祝福","times":["09:00"],"mode":"yearly","ycal":"lunar","ym":3,"yd":12,"to":[]}
「妈妈每年农历12月9日生日，提前三天每天早上9点提醒，是60岁生日」→ {"kind":"bday","who":"妈妈","name":"妈妈生日","text":"{倒数}是{谁}{几岁}生日啵 🎂","times":["09:00"],"mode":"yearly","ycal":"lunar","ym":12,"yd":9,"pre":3,"age":60,"to":[]}
「隔一天晚上8点提醒我泡脚」→ {"name":"泡脚","text":"该泡脚啦","times":["20:00"],"mode":"every","every":2,"from":"${localParts(now).ymd}","to":[]}
「每个月15号上午8点，上午两点，不是上午两点，是下午两点，提醒我信用卡还款」→ {"name":"信用卡还款","text":"今天记得还信用卡哦","times":["08:00","14:00"],"mode":"monthly","mdays":[15],"to":[]}
「每个月10号上午10点交电费」→ {"name":"交电费","text":"今天记得交电费","times":["10:00"],"mode":"monthly","mdays":[10],"to":[]}`;
}
function aiText(r) {
  if (r == null) return "";
  if (typeof r === "string") return r;
  if (typeof r.response === "string") return r.response;
  if (r.response && typeof r.response === "object") return JSON.stringify(r.response);
  const c = r.choices?.[0]?.message?.content;
  if (typeof c === "string") return c;
  if (Array.isArray(r.output)) return r.output.flatMap(o => o.content || []).map(x => x.text || "").join("");
  return r.output_text || "";
}
async function aiCall(env, model, sys, say) {
  const messages = [{ role: "system", content: sys }, { role: "user", content: say }];
  const opt = model.includes("glm") ? { messages, max_completion_tokens: 2000, temperature: 0.1 } : { messages, max_tokens: 800, temperature: 0.1 };
  const r = await env.AI.run(model, opt);
  let t = aiText(r).replace(/<think>[\s\S]*?<\/think>/g, "");
  const a = t.indexOf("{"), z = t.lastIndexOf("}");
  if (a < 0 || z <= a) throw new Error("AI 没给出能看懂的结果");
  return JSON.parse(t.slice(a, z + 1));
}
async function zhipuCall(cfg, sys, say) {
  const model = cfg.zhipuModel || "glm-4-flash";
  const res = await fetch("https://open.bigmodel.cn/api/paas/v4/chat/completions", {
    method: "POST", signal: AbortSignal.timeout(25000),
    headers: { "content-type": "application/json", authorization: "Bearer " + cfg.zhipuKey },
    body: JSON.stringify({ model, temperature: 0.1, max_tokens: 1200, messages: [{ role: "system", content: sys }, { role: "user", content: say }] }),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`智谱 ${res.status} ${j.error?.message || j.msg || ""}`);
  let t = aiText(j).replace(/<think>[\s\S]*?<\/think>/g, "");
  const a = t.indexOf("{"), z = t.lastIndexOf("}");
  if (a < 0 || z <= a) throw new Error("智谱没给出能看懂的结果");
  return { o: JSON.parse(t.slice(a, z + 1)), model: "智谱 " + model, tok: j.usage?.total_tokens || 0 };
}
// DeepSeek（OpenAI 一样的格式）。关掉「深度思考」，回得快
async function dsCall(cfg, sys, say) {
  const model = cfg.dsModel || "deepseek-flash";
  const res = await fetch("https://api.deepseek.com/chat/completions", {
    method: "POST", signal: AbortSignal.timeout(25000),
    headers: { "content-type": "application/json", authorization: "Bearer " + cfg.dsKey },
    body: JSON.stringify({ model, temperature: 0, max_tokens: 1200, thinking: { type: "disabled" }, messages: [{ role: "system", content: sys }, { role: "user", content: say }] }),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`DeepSeek ${res.status} ${j.error?.message || ""}`);
  let t = aiText(j).replace(/<think>[\s\S]*?<\/think>/g, "");
  const a = t.indexOf("{"), z = t.lastIndexOf("}");
  if (a < 0 || z <= a) throw new Error("DeepSeek 没给出能看懂的结果");
  return { o: JSON.parse(t.slice(a, z + 1)), model: "DeepSeek " + model, tok: j.usage?.total_tokens || 0 };
}
async function dsBalance(cfg) {
  const res = await fetch("https://api.deepseek.com/user/balance", { headers: { authorization: "Bearer " + cfg.dsKey }, signal: AbortSignal.timeout(15000) });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`DeepSeek ${res.status} ${j.error?.message || ""}`);
  const b = (j.balance_infos || []).find(x => x.currency === "CNY") || (j.balance_infos || [])[0] || {};
  return { ok: !!j.is_available, total: b.total_balance || "0", granted: b.granted_balance || "0", topped: b.topped_up_balance || "0", cur: b.currency || "CNY" };
}
/* ---------- 用量统计：每天各用了几次（存一个 KV，留最近 40 天） ---------- */
async function useAdd(env, kind, extra = {}) {
  try {
    const U = await getJ(env, "usage", { days: {}, last: null });
    const d = localParts(Date.now()).ymd, day = (U.days[d] = U.days[d] || {}), e = (day[kind] = day[kind] || { n: 0 });
    e.n++;
    if (extra.tok) e.tok = (e.tok || 0) + extra.tok;
    if (extra.sec) e.sec = Math.round(((e.sec || 0) + extra.sec) * 10) / 10;
    if (extra.model) U.last = { model: extra.model, at: Date.now(), ms: extra.ms || 0 };
    for (const k of Object.keys(U.days).sort().slice(0, -40)) delete U.days[k];
    await putJ(env, "usage", U);
  } catch (e) { console.log("usage", errText(e)); }
}
function useSum(U) {
  const t = localParts(Date.now()), out = { today: {}, d7: {}, d30: {} };
  for (const [d, day] of Object.entries(U.days || {})) {
    const age = Math.round((Date.parse(t.ymd) - Date.parse(d)) / 864e5);
    for (const [k, e] of Object.entries(day)) for (const [win, max] of [["today", 0], ["d7", 6], ["d30", 29]]) {
      if (age > max) continue;
      const o = (out[win][k] = out[win][k] || { n: 0, tok: 0, sec: 0 });
      o.n += e.n || 0; o.tok += e.tok || 0; o.sec = Math.round((o.sec + (e.sec || 0)) * 10) / 10;
    }
  }
  return { ...out, last: U.last || null };
}
// 一次性的日子：今天/明天/后天/5天后/过两周/下周二/25号/1月10日/25号到27号 → 公历日期
const CNUM = t => {
  const CN = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  if (/^\d+$/.test(t)) return +t;
  const m = t.match(/^([一二两三四五六七八九]?)十([一二三四五六七八九]?)$/);
  if (m) return (m[1] ? CN[m[1]] : 1) * 10 + (m[2] ? CN[m[2]] : 0);
  return t.length === 1 && t in CN ? CN[t] : NaN;
};
// 「明天的三月十八号」一般是语音把「明年」听成了「明天」：后面跟着几月的，今天/明天/后天 当成 今年/明年/后年
function normDay(s) {
  return String(s).replace(/(今天|明天|后天)的?(?=\s*[0-9一二两三四五六七八九十]+\s*月)/g, m => ({ 今天: "今年", 明天: "明年", 后天: "后年" })[m.replace("的", "")]);
}
function oneOffDates(s) {
  s = normDay(String(s).replace(/\s/g, ""));
  const W = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 7, 天: 7 };
  const today = localParts(Date.now()), ymdAdd = k => localParts(Date.now() + k * 864e5).ymd;
  const p2 = n => String(n).padStart(2, "0");
  const dates = new Set(), used = [];
  for (const x of s.matchAll(/([0-9一二两三四五六七八九十]+)(?:个)?(天|周|星期|礼拜)(?:以后|之后|后)|过([0-9一二两三四五六七八九十]+)(?:个)?(天|周|星期|礼拜)/g)) {
    const n = CNUM(x[1] || x[3]), unit = x[2] || x[4];
    if (!(n >= 0 && n <= 400)) return null;
    dates.add(ymdAdd(unit === "天" ? n : n * 7)); used.push(x[0]);
  }
  const s2 = used.reduce((a, u) => a.split(u).join(" "), s);
  for (const x of s2.matchAll(/大后天|后天|明天|今天/g)) { dates.add(ymdAdd({ 今天: 0, 明天: 1, 后天: 2, 大后天: 3 }[x[0]])); used.push(x[0]); }
  for (const x of s2.matchAll(/(下下|下个?|这个?|本)?(?:周|星期|礼拜)([一二三四五六日天])/g)) {
    const want = W[x[2]], base = x[1] && x[1].startsWith("下下") ? 14 : x[1] && x[1].startsWith("下") ? 7 : 0;
    let k = (want - today.dow + 7) % 7; if (!x[1] && k === 0) k = 7;
    if (x[1]) k = base + (want - today.dow);
    if (k < 0) return null;
    dates.add(ymdAdd(k)); used.push(x[0]);
  }
  const s3 = s2.replace(/[一二两三四五六七八九十]+(?=[号日月])/g, t => { const n = CNUM(t); return isNaN(n) ? t : String(n); })
    .replace(/(月)([一二三四五六七八九十]+)/g, (m, a, t) => { const n = CNUM(t); return isNaN(n) ? m : a + n; })
    // 「3月18早上」没说「号」：补上
    .replace(/(\d{1,2}月)(\d{1,2})(?![\d号日点时:：.分])/g, "$1$2号");
  for (const x of s3.matchAll(/(?:(\d{1,2})月)?(\d{1,2})[号日](?:到|至|-)(\d{1,2})[号日]/g)) {
    const mo = x[1] ? +x[1] : today.m;
    for (let dd = +x[2]; dd <= +x[3]; dd++) { const t = `${today.y}-${p2(mo)}-${p2(dd)}`; dates.add(t < today.ymd ? `${today.y + 1}${t.slice(4)}` : t); }
    used.push(x[0]);
  }
  for (const x of s3.matchAll(/(?:(今年|明年|后年)的?)?(?:(\d{1,2})月)?(\d{1,2})[号日](?![到至-])/g)) {
    if (used.some(u2 => u2.includes(x[0]))) continue;
    const yo = x[1] ? { 今年: 0, 明年: 1, 后年: 2 }[x[1]] : null;
    let y = today.y + (yo || 0), mo = x[2] ? +x[2] : today.m;
    if (+x[3] < 1 || +x[3] > 31 || mo < 1 || mo > 12) return null;
    let t = `${y}-${p2(mo)}-${p2(+x[3])}`;
    if (yo === null && t < today.ymd) { if (x[2]) y++; else { mo++; if (mo > 12) { mo = 1; y++; } } t = `${y}-${p2(mo)}-${p2(+x[3])}`; }
    dates.add(t); used.push(x[0]);
  }
  const out = [...dates].filter(x => x >= today.ymd).sort();
  return out.length ? { dates: out, used } : null;
}

// 常见说法直接用规则认，不用等 AI（零点几秒）。认不准就返回 null，交给 AI
function quickParse(say, u) {
  const CN = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  const cnNum = t => {
    if (/^\d+$/.test(t)) return +t;
    let m = t.match(/^([一二两三四五六七八九]?)十([一二三四五六七八九]?)$/);
    if (m) return (m[1] ? CN[m[1]] : 1) * 10 + (m[2] ? CN[m[2]] : 0);
    m = t.match(/^廿([一二三四五六七八九]?)$/);
    if (m) return 20 + (m[1] ? CN[m[1]] : 0);
    return t.length === 1 && t in CN ? CN[t] : NaN;
  };
  let s = String(say).replace(/[０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 65248)).replace(/[\s，。！？,.!?]+/g, " ").trim();
  // 「明早/明晚/今晚」拆成日子 + 早晚
  s = normDay(s);
  s = s.replace(/明早/g, "明天早上").replace(/明晚/g, "明天晚上").replace(/今早/g, "今天早上").replace(/今晚/g, "今天晚上");
  // 带条件、间隔、节假日、提前之类的复杂说法交给 AI
  const rel = /([0-9一二两三四五六七八九十]+)\s*(?:个)?(天|周|星期|礼拜)\s*(?:以后|之后|后)|过\s*([0-9一二两三四五六七八九十]+)\s*(?:个)?(天|周|星期|礼拜)/g;
  const ev0 = everyOf(s);
  const sb = ev0 ? ev0.used.reduce((a, x) => a.split(x).join(" "), s) : s;
  // 说话时改口（「两点，不是，是下午两点」「改成」「说错了」）：程序认不准，交给 AI
  if (/不是|不对|说错|错了|改成|改为|改到|应该是|更正|纠正|哦不|噢不|重说|我是说|我的意思是/.test(s)) return null;
  if (!s || /农历|阴历|生日|忌日|寿|如果|要是|假如|除了|除非|提前|之前|之后|以后|以前|每隔|隔[一二两三1-9]?天|单周|双周|最后一|倒数|节假|节日|周末|法定|直到|截止|过年|春节|中秋|端午|元旦|清明|重阳|冬至|腊八|元宵|七夕/.test(sb.replace(rel, ""))) return null;
  s = s.replace(/[一二两三四五六七八九十廿]+(?=[点时号日月]|个月)/g, t => { const n = cnNum(t); return isNaN(n) ? t : String(n); });
  // 「三月十八」后面没说「号」的日子也转成数字
  s = s.replace(/(月)([一二三四五六七八九十廿]+)/g, (m, a, t) => { const n = cnNum(t); return isNaN(n) ? m : a + n; });
  s = s.replace(/(\d{1,2}月)(\d{1,2})(?![\d号日点时:：.分])/g, "$1$2号");
  const used = [];
  // 时间
  const times = new Set();
  const TR = /(凌晨|早上|早晨|上午|中午|下午|傍晚|晚上|夜里|夜晚)?(\d{1,2})(?:[:：](\d{1,2})|点(?:钟)?(半|一刻|三刻|\d{1,2}分?)?)/g;
  for (const m of s.matchAll(TR)) {
    let h = +m[2], mi = m[3] ? +m[3] : m[4] === "半" ? 30 : m[4] === "一刻" ? 15 : m[4] === "三刻" ? 45 : m[4] ? parseInt(m[4]) : 0;
    const per = m[1] || "";
    if (/下午|傍晚|晚上|夜里|夜晚/.test(per) && h < 12) h += 12;
    if (per === "中午" && h < 11) h += 12;
    if (per === "凌晨" && h === 12) h = 0;
    if (h > 23 || mi > 59) return null;
    times.add(String(h).padStart(2, "0") + ":" + String(mi).padStart(2, "0"));
    used.push(m[0]);
  }
  if (!times.size) return null;
  const d = { name: "", text: "", times: [...times].sort(), mode: "", days: [], mdays: [], dates: [], on: true, to: [] };
  const W = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 7, 天: 7, 1: 1, 2: 2, 3: 3, 4: 4, 5: 5, 6: 6, 7: 7 };
  const today = localParts(Date.now());
  const ymdAdd = k => localParts(Date.now() + k * 864e5).ymd;
  let m;
  const hasRange = /\d{1,2}[号日](?:到|至|-)\d{1,2}[号日]/.test(s);
  if (hasRange) { const e = s.match(/每天|天天|每日/); if (e) used.push(e[0]); }
  if (ev0) { d.mode = "every"; d.every = ev0.n; d.from = ev0.from; used.push(...ev0.used); }
  else if (!hasRange && (m = s.match(/每天|天天|每日|每晚|每早/))) { d.mode = "daily"; used.push(m[0]); }
  else if ((m = s.match(/(?:每个?)?工作日/))) { d.mode = "workday"; used.push(m[0]); }
  else if ((m = s.match(/每(?:[1一]?个)?(?:周|星期|礼拜)的?([一二三四五六日天1-7](?:[、和跟及与]?(?:周|星期|礼拜)?[一二三四五六日天1-7])*)(?:到(?:周|星期|礼拜)?([一二三四五六日天1-7]))?/))) {
    const set = new Set([...m[1].matchAll(/[一二三四五六日天1-7]/g)].map(x => W[x[0]]));
    if (m[2]) for (let i = W[m[1].slice(-1)]; i <= W[m[2]]; i++) set.add(i);
    d.mode = "weekly"; d.days = [...set].sort((a, b) => a - b); used.push(m[0]);
  } else if ((m = s.match(/每(?:[1一]?个)?月(?:的)?((?:\d{1,2}[号日]?[、和跟及])*\d{1,2})[号日]/))) {
    d.mode = "monthly"; d.mdays = [...new Set(m[1].split(/[^\d]+/).filter(Boolean).map(Number))].filter(n => n >= 1 && n <= 31).sort((a, b) => a - b); used.push(m[0]);
  } else {
    const od = oneOffDates(s);
    if (!od) return null;
    const dates = new Set(od.dates); used.push(...od.used);
    if (!dates.size) return null;
    d.mode = "dates"; d.dates = [...dates].filter(x => x >= today.ymd).sort();
    if (!d.dates.length) return null;
  }
  if (d.mode === "weekly" && !d.days.length) return null;
  if (d.mode === "monthly" && !d.mdays.length) return null;
  // 推给谁
  let s2 = s;
  for (const c of [...(u.ch || [])].sort((a, b) => b.name.length - a.name.length)) if (c.name && s2.includes(c.name)) { d.to.push(c.id); used.push(c.name); s2 = s2.split(c.name).join(" "); }
  // 剩下的就是内容
  let rest = s;
  for (const x of used.sort((a, b) => b.length - a.length)) rest = rest.split(x).join(" ");
  rest = rest.replace(/提醒一下|提醒我|提醒|叫我|告诉我|通知我|帮我|记得|请|一下|的时候|推给|发给|发到|推送|到时候|准时/g, " ").replace(/(^|\s)(和|跟|及|与)(?=\s|$)/g, " ").replace(/\s+/g, " ").trim();
  // 「给我调一个」「帮我搞个」「定个」「来一条」这类开头的客套话去掉（语音常把「定」听成「调」）
  rest = rest.split(" ").map(w => w
    .replace(/^(给我|帮我|替我|麻烦你?|你)[\u4e00-\u9fa5]{1,2}?(一)?(个|下|条|次)(的)?/, "")
    .replace(/^(给我|帮我|替我)?(定|设置|设|订|弄|加|建|新建|创建|调|搞|整|来|安排|添|记|写|做|开)(一)?(个|条|下)(的)?/, "")
    .replace(/^(给我|帮我|替我)$/, "")
    .replace(/^的?(闹钟|闹铃)/, "")
    .replace(/的?(闹钟|提醒|闹铃)$/, "")
    .replace(/^的(?=.)/, ""))
    .filter(w => !/^(的|了|吧|啊|呀|哦)$/.test(w)).join(" ").replace(/\s+/g, " ").trim();
  // 内容用的说法（留着「去」：「去超市买菜」），标题再去掉「去」更短
  const act = rest.replace(/^(我要|我|要|在)/, "").replace(/^(我|的|了|，|、)+|(的|了|，|、|吧|啊|呀|哦)+$/g, "").replace(/\s+/g, "").trim();
  rest = rest.replace(/^(我要|我|要|在|去(?!趟|一趟))/, "").trim();
  rest = rest.replace(/^(我|的|了|，|、)+|(的|了|，|、|吧|啊|呀|哦)+$/g, "").trim();
  // 只说了时间没说做什么（比如「给我调一个明天九点钟的提醒」）：就当闹钟
  if (!rest) { d.name = "闹钟"; d.text = "⏰ 时间到啦，这是你定的 {时间} 的提醒"; return d; }
  // 剩下的话里还有时间、数字之类，说明没认全（比如「五点，是早上的」），交给 AI
  // 「每个月」「每周」这类说重复的字还剩着，说明重复规律没认出来（只当成了某一天），交给 AI
  // 还剩着「写一个」「定个」这类客套话，说明没去干净，交给 AI
  if (!rest || rest.length > 40 || /早上|早晨|上午|中午|下午|傍晚|晚上|凌晨|夜里|点|号|\d|是.*的|每|个月|星期|礼拜/.test(rest) || /(^|\s)(帮我|给我)?(写|定|设|建|加|弄|搞|来|做|调)(一)?(个|条)/.test(rest)) return null;
  d.name = rest.slice(0, 12);
  // 像人说话：重复的「到时间吃药了哦」，某一天的「今天记得去超市买菜哦」
  const what = act || rest.replace(/\s+/g, "");
  d.text = d.mode === "dates" ? `今天记得${what}哦` : `到时间${what}了哦`;
  return d;
}

// 管理页排的 AI 顺序（第一、第二、第三，选「不用」的不用）；没排过就按老规矩
const AI_WHO = ["zhipu", "deepseek", "cf"];
function aiOrderOf(cfg, have, plan) {
  const ord = Array.isArray(cfg.aiOrder) ? cfg.aiOrder.filter(x => AI_WHO.includes(x)) : [];
  let list = ord.length ? ord : plan ? ["deepseek", cfg.aiFirst, "zhipu", "cf"] : [cfg.aiFirst, "zhipu", "deepseek", "cf"];
  list = [...new Set(list.filter(x => x && have[x]))];
  return list.length ? list : AI_WHO.filter(x => have[x]);   // 排的那几家都没 Key 时，用有 Key 的
}
// 给草稿记上是谁认的
function byTag(d, model) {
  if (d && typeof d === "object") {
    const q = /快速/.test(model || ""); d.by = q ? "quick" : "ai"; if (!q) d.byM = String(model || "").replace("@cf/", "").slice(0, 50);
    if (Array.isArray(d.more)) d.more.forEach(x => { x.by = d.by; if (d.byM) x.byM = d.byM; });
  }
  return d;
}
// 「明天早上5点，后天早上8点」：每天各有各的时间 → 拆成几条（只放在第一条的 more 里），不要每天都发全部时间
const DAYTOK = /(大后天|后天|明天|今天|([0-9一二两三四五六七八九十]+)月([0-9一二两三四五六七八九十]+)[号日]?|([0-9一二两三四五六七八九十]+)[号日])/g;
function timesIn(seg) {
  const out = [];
  for (const m of seg.matchAll(/(凌晨|早上|早晨|上午|中午|下午|傍晚|晚上|夜里)?([0-9一二两三四五六七八九十]+)(?:[:：](\d{2})|点(?:钟)?(半|[0-9一二三四五六七八九十]+分?)?)/g)) {
    let h = CNUM(m[2]), mi = m[3] ? +m[3] : m[4] === "半" ? 30 : m[4] ? CNUM(String(m[4]).replace("分", "")) : 0;
    if (/下午|傍晚|晚上|夜里/.test(m[1] || "") && h < 12) h += 12;
    if (m[1] === "中午" && h < 11) h += 12;
    if (!(h >= 0 && h < 24 && mi >= 0 && mi < 60)) return null;
    out.push(String(h).padStart(2, "0") + ":" + String(mi).padStart(2, "0"));
  }
  return [...new Set(out)].sort();
}
function pairSplit(d, say) {
  if (!d || d.mode !== "dates" || !Array.isArray(d.dates) || d.dates.length < 2 || !Array.isArray(d.times) || d.times.length < 2) return d;
  const s = String(say).replace(/\s/g, "");
  const toks = [...s.matchAll(DAYTOK)];
  if (toks.length < 2) return d;
  const now = Date.now(), tp = localParts(now), p2 = n => String(n).padStart(2, "0");
  const segs = toks.map((m, i) => {
    const seg = s.slice(m.index + m[0].length, i + 1 < toks.length ? toks[i + 1].index : s.length);
    let ymd = null;
    const rel = { 今天: 0, 明天: 1, 后天: 2, 大后天: 3 }[m[1]];
    if (rel != null) ymd = localParts(now + rel * 864e5).ymd;
    else if (m[2]) { const mo = CNUM(m[2]), da = CNUM(m[3]); let y = tp.y; if (mo * 100 + da < tp.m * 100 + tp.d) y++; ymd = `${y}-${p2(mo)}-${p2(da)}`; }
    else if (m[4]) { const da = CNUM(m[4]); let y = tp.y, mo = tp.m; if (da < tp.d) { mo++; if (mo > 12) { mo = 1; y++; } } ymd = `${y}-${p2(mo)}-${p2(da)}`; }
    return { ymd, times: timesIn(seg) };
  });
  if (segs.some(x => !x.ymd || !x.times || !x.times.length)) return d;
  if (segs.every(x => x.times.join() === segs[0].times.join())) return d;   // 每天时间都一样，不用拆
  const D = new Set(d.dates), T = new Set(d.times);
  if (!segs.every(x => D.has(x.ymd) && x.times.every(t => T.has(t)))) return d;   // 对不上就别乱拆
  const by = new Map();
  for (const x of segs) by.set(x.ymd, [...new Set([...(by.get(x.ymd) || []), ...x.times])].sort());
  const parts = [...by].map(([ymd, times]) => ({ ...d, dates: [ymd], times }));
  if (parts.length < 2) return d;
  const first = parts[0];
  first.more = parts.slice(1);
  return first;
}
async function aiParse(env, cfg, say, u, trace) {
  const r = await aiParse0(env, cfg, say, u, trace);
  r.draft = pairSplit(r.draft, normDay(say));
  if (r.draft && r.draft.more && trace) trace.push(`每天时间不一样，拆成了 ${r.draft.more.length + 1} 条`);
  return r;
}
async function aiParse0(env, cfg, say, u, trace) {
  say = normDay(say);
  const q = cfg.aiAll ? null : quickParse(say, u);
  if (cfg.aiAll && trace) trace.push("管理页设了「全部交给 AI」，不用程序快速识别");
  if (q) { aiLast = "快速识别（不用 AI）"; if (trace) trace.push("这句话简单，程序自己就认了，没用 AI"); await useAdd(env, "quick", { model: "快速识别（不用 AI）" }); return { draft: q, model: "快速识别" }; }
  if (!env.AI && !cfg.zhipuKey && !cfg.dsKey) throw new Error("还没开 AI：管理员要在 Worker 的「设置 → 绑定」里添加「Workers AI」（变量名 AI），或者在管理页填智谱 / DeepSeek 的 API Key");
  const sys = aiPrompt(u);
  let lastErr;
  // 先用管理页选的那家，再试别的有 Key 的，Cloudflare 兜底
  const have = { zhipu: !!cfg.zhipuKey, deepseek: !!cfg.dsKey, cf: !!env.AI };
  const order = aiOrderOf(cfg, have, false);
  for (const who of order) {
    const t0 = Date.now();
    if (who === "zhipu" || who === "deepseek") {
      try {
        const { o, model, tok } = await (who === "zhipu" ? zhipuCall : dsCall)(cfg, sys, say);
        aiLast = model;
        await useAdd(env, who, { tok, model, ms: Date.now() - t0 });
        if (trace) trace.push(`✅ ${model}，用了 ${((Date.now() - t0) / 1000).toFixed(1)} 秒`);
        return { draft: aiHints(aiDraft(o, u), say), model };
      } catch (e) { lastErr = e; console.log(who, errText(e)); if (trace) trace.push(`❌ ${who === "zhipu" ? "智谱" : "DeepSeek"}：${errText(e).slice(0, 80)}`); }
      continue;
    }
    const list = [...new Set([cfg.aiModel, aiGood, ...AI_MODELS].filter(Boolean))];
    for (const model of list) {
      try {
        const o = await aiCall(env, model, sys, say);
        aiGood = model; aiLast = model;
        await useAdd(env, "cf", { model: "Cloudflare " + model.replace("@cf/", ""), ms: Date.now() - t0 });
        if (trace) trace.push(`✅ Cloudflare ${model.replace("@cf/", "")}，用了 ${((Date.now() - t0) / 1000).toFixed(1)} 秒`);
        return { draft: aiHints(aiDraft(o, u), say), model };
      } catch (e) { lastErr = e; console.log("ai", model, errText(e)); if (trace) trace.push(`❌ Cloudflare ${model.replace("@cf/", "")}：${errText(e).slice(0, 60)}`); }
    }
  }
  throw new Error("AI 没理解成功，换个说法再试试，或者手动填（" + errText(lastErr).slice(0, 60) + "）");
}
const JUNK = /订阅|点赞|打赏|转发|字幕|明镜|点点栏目|谢谢观看|感谢观看|請不吝|Amara|索兰娅|YoYo Television/i;
async function transcribe(env, cfg, b64) {
  let lastErr = null;
  if (cfg.zhipuKey) {
    try {
      const bin = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
      const fd = new FormData();
      fd.append("model", "glm-asr-2512");
      fd.append("stream", "false");
      fd.append("file", new Blob([bin], { type: "audio/wav" }), "say.wav");
      const res = await fetch("https://open.bigmodel.cn/api/paas/v4/audio/transcriptions", { method: "POST", headers: { authorization: "Bearer " + cfg.zhipuKey }, body: fd, signal: AbortSignal.timeout(30000) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(`智谱听写 ${res.status} ${j.error?.message || j.message || ""}`);
      const t = String(j.text || "").trim();
      if (t && !JUNK.test(t)) { await useAdd(env, "asr_zhipu", { sec: Math.max(0, (bin.length - 44) / 32000) }); return { text: t, by: "智谱 GLM-ASR" }; }
      if (t) lastErr = new Error("没听清");
    } catch (e) { lastErr = e; console.log("zhipu asr", errText(e)); }
  }
  if (!env.AI) {
    if (lastErr) throw lastErr;
    throw new Error("语音听写要开 AI：在 Worker 的「设置 → 绑定」里添加「Workers AI」（变量名 AI），或者在管理页填智谱 API Key");
  }
  let r;
  try {
    r = await env.AI.run("@cf/openai/whisper-large-v3-turbo", { audio: b64, language: "zh", initial_prompt: "以下是普通话的一句提醒，请用简体中文。" });
  } catch (e) {
    console.log("whisper turbo", errText(e));
    const bin = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
    r = await env.AI.run("@cf/openai/whisper", { audio: [...bin] });
  }
  const t = String(r?.text || "").trim();
  await useAdd(env, "asr_cf", {});
  return { text: JUNK.test(t) ? "" : t, by: "Whisper" };
}
// AI 有时把「每周三」听成每天：按原话再核对一遍
// 「隔一天」「隔天」= 每 2 天；「隔两天」「每隔两天」= 每 3 天；「每三天」「每3天」= 每 3 天。「从明天开始」定起始日
function everyOf(say) {
  const s = String(say).replace(/\s/g, "");
  let m = s.match(/(?:每)?隔天/), n = 0, used = [];
  if (m) { n = 2; used.push(m[0]); }
  else if ((m = s.match(/(?:每)?隔([0-9一二两三四五六七八九十]+)(?:个)?天/))) { n = CNUM(m[1]) + 1; used.push(m[0]); }
  else if ((m = s.match(/每([0-9一二两三四五六七八九十]+)(?:个)?天/))) { n = CNUM(m[1]); used.push(m[0]); }
  if (!(n >= 2 && n <= 365)) return null;
  let from = localParts(Date.now()).ymd;
  const f = s.match(/从(.{1,8}?)(?:开始|起)/);
  if (f) { const od = oneOffDates(f[1]); if (od) { from = od.dates[0]; used.push(f[0]); } }
  return { n, from, used };
}
// 农历某年某月某日 → 公历 YYYY-MM-DD（找不到就 null；闰月不算）
function lunarToSolar(ly, lm, ld) {
  const start = Date.UTC(ly, 0, 1);
  for (let i = 0; i < 430; i++) {
    const dt = new Date(start + i * 864e5), y = dt.getUTCFullYear(), m = dt.getUTCMonth() + 1, d = dt.getUTCDate();
    const L = lunarOf(y, m, d);
    if (L && !L.leap && L.y === ly && L.m === lm && L.d === ld) return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  }
  return null;
}
// 「不是上午两点」里被否定的时间，AI 万一留下了，去掉
function negTimes(s) {
  const out = new Set();
  for (const m of s.matchAll(/不是(凌晨|早上|早晨|上午|中午|下午|傍晚|晚上|夜里)?([0-9一二两三四五六七八九十]+)(?:[:：](\d{1,2})|点(?:钟)?(半|\d{1,2}分?)?)/g)) {
    let h = CNUM(m[2]), mi = m[3] ? +m[3] : m[4] === "半" ? 30 : m[4] ? parseInt(m[4]) : 0;
    if (/下午|傍晚|晚上|夜里/.test(m[1] || "") && h < 12) h += 12;
    if (m[1] === "中午" && h < 11) h += 12;
    if (h >= 0 && h < 24 && mi >= 0 && mi < 60) out.add(String(h).padStart(2, "0") + ":" + String(mi).padStart(2, "0"));
  }
  return out;
}
function aiHints(d, say) {
  const s = String(say).replace(/\s/g, "");
  const neg = negTimes(s);
  if (neg.size && Array.isArray(d.times)) { const t = d.times.filter(x => !neg.has(x)); if (t.length) d.times = t; }
  if (/不是|改成|说错/.test(d.name || "")) d.name = String(d.name).replace(/不是|改成|说错了?|[，,\s]+/g, "").slice(0, 12) || d.name;
  const W = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 7, 天: 7, 七: 7, 1: 1, 2: 2, 3: 3, 4: 4, 5: 5, 6: 6, 7: 7 };
  // 「隔一天」「每三天」：AI 弄错了也改回「每隔几天」
  if (d.kind !== "bday" && !/农历|阴历|每(?:个)?月|每年|每周|每星期/.test(s)) {
    const ev = everyOf(s);
    if (ev) { d.mode = "every"; d.every = ev.n; d.from = ev.from; d.days = []; d.mdays = []; d.dates = []; delete d.pre; return d; }
  }
  // 「明年农历三月二十」「今年8月1号」：没说每年，AI 却设成每年的，改成只发一次的指定日期
  if (d.kind !== "bday" && d.mode === "yearly" && !/每年|年年|每一年|生日|周年|纪念日|忌日/.test(s)) {
    const t = localParts(Date.now()), p2 = n => String(n).padStart(2, "0");
    const yo = /后年/.test(s) ? 2 : /明年/.test(s) ? 1 : /今年/.test(s) ? 0 : null;
    let ymd = null;
    if (d.ycal === "lunar") {
      const ly0 = (lunarOf(t.y, t.m, t.d) || { y: t.y }).y;
      for (const ly of yo !== null ? [t.y + yo] : [ly0, ly0 + 1]) { const x = lunarToSolar(ly, d.ym, d.yd); if (x && x >= t.ymd) { ymd = x; break; } }
    } else {
      for (const y of yo !== null ? [t.y + yo] : [t.y, t.y + 1]) {
        const x = `${y}-${p2(d.ym)}-${p2(d.yd)}`, dt = new Date(x + "T00:00:00Z");
        if (dt.getUTCMonth() + 1 === d.ym && x >= t.ymd) { ymd = x; break; }
      }
    }
    if (ymd) {
      if (d.ycal === "lunar") d.dcal = "lunar";
      d.mode = "dates"; d.dates = [ymd]; delete d.ycal; delete d.ym; delete d.yd;
      if (d.pre > 0) d.text = leadText(d.text);
      return d;
    }
  }
  // 「5天后」「明天」「下周二」这种只响一次的，AI 说成每天也改回指定日期
  if (d.kind !== "bday" && d.mode !== "yearly" && d.dcal !== "lunar" && !/每|天天|逢|工作日|农历|阴历/.test(s)) {
    const od = oneOffDates(s);
    if (od) { d.mode = "dates"; d.dates = od.dates; return d; }
  }
  if (d.kind === "bday" || ["yearly", "dates"].includes(d.mode)) return d;
  if (!/每天|天天|每日/.test(s) && /每|逢/.test(s)) {
    const set = new Set();
    const rg = s.match(/(?:周|星期|礼拜)([一二三四五六日天1-7])(?:到|至|-|~|—)(?:周|星期|礼拜)?([一二三四五六日天1-7])/);
    if (rg) for (let i = W[rg[1]]; i <= W[rg[2]]; i++) set.add(i);
    for (const m of s.matchAll(/(?:周|星期|礼拜)([一二三四五六日天1-7])/g)) set.add(W[m[1]]);
    for (const m of s.matchAll(/(?:周|星期|礼拜)[一二三四五六日天1-7]((?:[、和跟及,，与]|还有)[一二三四五六日天])+/g)) for (const c of m[0].match(/[一二三四五六日天]/g)) set.add(W[c]);
    if (set.size && set.size < 7) { d.mode = "weekly"; d.days = [...set].sort((a, b) => a - b); }
  }
  if (/工作日/.test(s) && d.mode === "daily") d.mode = "workday";
  const mm = s.match(/每(?:一?个)?月(?:的)?(\d{1,2})(?:号|日)(?![和、跟及]\d)/);
  if (mm && +mm[1] >= 1 && +mm[1] <= 31 && d.mode !== "monthly") { d.mode = "monthly"; d.mdays = [+mm[1]]; }
  return d;
}
function aiDraft(o, u) {
  const hm = t => { const m = String(t).match(/(\d{1,2})[:：点](\d{0,2})/); if (!m) return null; const h = +m[1], mi = +(m[2] || 0); return h < 24 && mi < 60 ? `${String(h).padStart(2, "0")}:${String(mi).padStart(2, "0")}` : null; };
  const nums = (a, lo, hi) => [...new Set((Array.isArray(a) ? a : []).map(Number).filter(n => n >= lo && n <= hi))].sort((x, y) => x - y);
  const d = { name: String(o.name || "").slice(0, 60), text: String(o.text || "").slice(0, MAX_TEXT), on: true };
  // AI 把「给我调一个」这种客套话当成标题时，改叫「闹钟」
  const FILL = /^(给我|帮我|替我)?(定|设置|设|订|调|搞|来|安排|弄|加|整|建)?(一)?(个|条|下)?(的)?(提醒|闹钟|闹铃)?$/;
  if (FILL.test(d.name.trim())) d.name = "闹钟";
  if (!d.text.trim() || FILL.test(d.text.trim()) || d.text.trim() === d.name && d.name === "闹钟") d.text = "⏰ 时间到啦，这是你定的 {时间} 的提醒";
  d.times = [...new Set((Array.isArray(o.times) ? o.times : [o.times]).map(hm).filter(Boolean))].sort();
  if (!d.times.length) d.times = ["08:00"];
  d.mode = ["daily", "workday", "weekly", "every", "monthly", "yearly", "dates"].includes(o.mode) ? o.mode : "daily";
  if (d.mode === "every") {
    const today = localParts(Date.now()).ymd;
    d.every = Math.floor(Number(o.every)); d.from = /^\d{4}-\d\d-\d\d$/.test(o.from || "") && o.from >= today ? o.from : today;
    if (!(d.every >= 2 && d.every <= 365)) { d.mode = "daily"; delete d.every; delete d.from; }
  }
  const WD = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 7, 天: 7, 七: 7 };
  const dayNum = x => typeof x === "number" ? x : WD[String(x).replace(/周|星期|礼拜/g, "").trim()] || Number(x);
  d.days = nums((Array.isArray(o.days) ? o.days : []).map(dayNum), 1, 7); d.mdays = nums(o.mdays, 1, 31); d.dates = [];
  if (d.mode === "weekly" && !d.days.length) d.mode = "daily";
  if (d.mode === "monthly" && !d.mdays.length) d.mode = "daily";
  if (d.mode === "yearly") {
    d.ycal = o.ycal === "solar" ? "solar" : "lunar"; d.ym = Number(o.ym); d.yd = Number(o.yd);
    if (!(d.ym >= 1 && d.ym <= 12 && d.yd >= 1 && d.yd <= 31)) d.mode = "daily";
  }
  if (d.mode === "dates") {
    const today = localParts(Date.now()).ymd;
    if (Array.isArray(o.ldates) && o.ldates.length) {
      d.dcal = "lunar";
      for (const x of o.ldates) {
        for (let i = 0; i < 400; i++) {
          const p = localParts(Date.now() + i * 864e5), L = lunarOf(p.y, p.m, p.d);
          if (L && !L.leap && L.m === Number(x.m) && L.d === Number(x.d)) { d.dates.push(p.ymd); break; }
        }
      }
    }
    for (const s of Array.isArray(o.dates) ? o.dates : []) if (/^\d{4}-\d\d-\d\d$/.test(s) && s >= today) d.dates.push(s);
    d.dates = [...new Set(d.dates)].sort();
    if (!d.dates.length) d.mode = "daily";
  }
  if (["monthly", "yearly", "dates"].includes(d.mode) && Number(o.pre) > 0) d.pre = Math.min(30, Math.floor(Number(o.pre)));
  if (Number(o.byear) >= 1900 && Number(o.byear) <= 2100) d.byear = Number(o.byear);
  else if (Number(o.age) > 0 && Number(o.age) < 130 && d.mode === "yearly") {
    for (let i = 0; i < 400; i++) {
      const p = localParts(Date.now() + i * 864e5);
      if (dayMatch(d, p)) { const L = d.ycal === "lunar" ? lunarOf(p.y, p.m, p.d) : null; d.byear = (L ? L.y : p.y) - Number(o.age); break; }
    }
  }
  if (o.kind === "bday" && d.mode === "yearly") { d.kind = "bday"; d.who = String(o.who || "").slice(0, 20) || d.name.replace(/的?生日.*$/, ""); d.name = d.who + "生日"; if (!(d.pre > 0) && o.pre === undefined) d.pre = 2; if (!/\{倒数\}/.test(d.text)) d.text = "{倒数}是{谁}{几岁}生日啵 🎂"; }
  if (d.pre > 0) d.text = leadText(d.text);
  const names = Array.isArray(o.to) ? o.to.map(String) : [];
  d.to = (u.ch || []).filter(c => names.some(n => n && (c.name.includes(n) || n.includes(c.name)))).map(c => c.id);
  return d;
}

async function getCfg(env) {
  const c = await getJ(env, "cfg", {});
  if (!Array.isArray(c.apps)) {
    c.apps = c.corpid ? [{ id: "app1", name: "企业微信应用", corpid: c.corpid, agentid: c.agentid, secret: c.secret }] : [];
    c.notify = { app: c.apps[0]?.id || "", user: typeof c.notify === "string" ? c.notify : "" };
    delete c.corpid; delete c.agentid; delete c.secret;
  }
  if (!c.notify || typeof c.notify !== "object") c.notify = { app: c.apps[0]?.id || "", user: "" };
  if (!Array.isArray(c.bots)) c.bots = [];
  return c;
}
function appOf(cfg, c) { return cfg.apps.find(a => a.id === c.app) || (!c.app ? cfg.apps[0] : null); }
async function getUsers(env) {
  const u = await getJ(env, "users", []);
  for (const x of u) x.ch = x.ch || [];
  return u;
}
// KV 写完后最多要等 60 秒各处才读得到新值；刚写过的先从内存里读，免得改完一刷新又变回旧的
const recent = new Map();
// KV 刚写进去的数据，别的节点可能要过几十秒才读得到（快捷指令刚加的，打开网页却看不到）。
// 所以写的时候同时放一份到本机房共享的缓存里，读的时候先看这里。
let CHOST = "";
const CTTL = 75;
const ckey = k => new Request(`https://${CHOST}/__kv/${encodeURIComponent(k)}`);
// 机房缓存里存的是 { t: 写入时间, s: 内容 }，读的时候和自己记的比，谁新用谁
async function cGet(k) {
  if (!CHOST || typeof caches === "undefined" || !caches.default) return undefined;
  try { const r = await caches.default.match(ckey(k)); if (!r) return undefined; const o = JSON.parse(await r.text()); return o && typeof o.t === "number" ? o : undefined; } catch { return undefined; }
}
async function cPut(k, s, t) {
  if (!CHOST || typeof caches === "undefined" || !caches.default) return;
  try { await caches.default.put(ckey(k), new Response(JSON.stringify({ t, s: s ?? null }), { headers: { "cache-control": `max-age=${CTTL}`, "content-type": "application/json" } })); } catch {}
}
let KVTTL = true;   // KV 读的时候最多用 30 秒前的（默认 60 秒）；万一不支持就退回默认
async function kvGet(env, k) {
  if (KVTTL) { try { return await env.DB.get(k, { type: "json", cacheTtl: 30 }); } catch (e) { if (/cacheTtl|cache_ttl|TTL/i.test(String(e && e.message))) KVTTL = false; else throw e; } }
  return env.DB.get(k, "json");
}
async function getJ(env, k, def) {
  // 自己（这个分身）刚写的、本机房别的分身刚写的，哪个新用哪个；都没有再读 KV
  const m = recent.get(k), mine = m && Date.now() - m.t < 65000 ? m : null;
  const c = await cGet(k);
  const best = c && (!mine || c.t >= mine.t) ? c : mine;
  if (best) { try { return best.s == null ? def : JSON.parse(best.s); } catch {} }
  const v = await kvGet(env, k);
  return v ?? def;
}
async function putJ(env, k, v, opt) {
  const s = JSON.stringify(v);
  await env.DB.put(k, s, opt);
  const t = Date.now();
  recent.set(k, { s, t });
  await cPut(k, s, t);
}
async function delK(env, k) {
  await env.DB.delete(k);
  const t = Date.now();
  recent.set(k, { s: null, t });
  await cPut(k, null, t);
}
function rid(n, mixed) {
  const a = mixed ? "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789" : "abcdefghijkmnpqrstuvwxyz23456789";
  const b = crypto.getRandomValues(new Uint8Array(n));
  return [...b].map(x => a[x % a.length]).join("");
}
function errText(e) { return e?.name === "TimeoutError" ? "超时没回应" : String(e?.message || e); }
function json(o, status = 200, cookies = []) {
  const h = new Headers({ "content-type": "application/json;charset=utf-8", "cache-control": "no-store" });
  for (const c of cookies) h.append("set-cookie", c);
  return new Response(JSON.stringify(o), { status, headers: h });
}
function text(s, status = 200) { return new Response(s, { status, headers: { "content-type": "text/plain;charset=utf-8" } }); }
function html(s) {
  return new Response(s, { headers: { "content-type": "text/html;charset=utf-8", "cache-control": "no-store", "x-frame-options": "DENY", "referrer-policy": "no-referrer" } });
}
function png(b64) {
  const bin = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
  return new Response(bin, { headers: { "content-type": "image/png", "cache-control": "public, max-age=604800" } });
}
/* ---------- 页面存在手机里（Service Worker）：打开更快，没网也能看上次的 ----------
   出问题想恢复：把 SW_ON 改成 false 再部署，手机下次打开时会自己卸掉缓存程序、清空缓存，回到每次从网上加载 */
const SW_ON = true;
function swScript(cn) {
  return `// 只管 /u/<链接码> 这种个人页面：先用手机里存的页面，同时在后台下载新的存起来；管理页、接口一律不碰
const CN = ${JSON.stringify(cn)}, OFF = ${!SW_ON};
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", e => e.waitUntil((async () => {
  if (OFF) { for (const k of await caches.keys()) await caches.delete(k); await self.registration.unregister(); return; }
  for (const k of await caches.keys()) if (k !== CN) await caches.delete(k);
  await self.clients.claim();
})()));
const PAGE = /^\\/u\\/[A-Za-z0-9]{6,20}$/;
async function fresh(path) {
  const r = await fetch(path, { cache: "no-store", credentials: "same-origin" });
  // 只存正常的页面：出错页、跳转、不是个人页面的，一律不存
  if (r.status === 200 && !r.redirected && (r.headers.get("content-type") || "").includes("text/html")) {
    const t = await r.clone().text();
    if (t.includes('window.MODE="user"')) await (await caches.open(CN)).put(path, new Response(t, { headers: { "content-type": "text/html;charset=utf-8" } }));
  }
  return r;
}
self.addEventListener("fetch", e => {
  const q = e.request;
  if (OFF || q.method !== "GET" || q.mode !== "navigate") return;
  const u = new URL(q.url);
  if (u.origin !== location.origin || !PAGE.test(u.pathname)) return;
  e.respondWith((async () => {
    let hit; try { hit = await (await caches.open(CN)).match(u.pathname); } catch {}
    const net = fresh(u.pathname);
    if (hit) { e.waitUntil(net.catch(() => {})); return hit; }
    return net;
  })());
});
`;
}

function page(mode, code, title) {
  const shared = `const LUNAR = ${JSON.stringify(LUNAR)};\n` + [localParts, planVal, planDesc, dayMatch, leadOf, renderText, leadText, lunarOf, lunarName].map(f => f.toString()).join("\n");
  return html(PAGE_HTML
    .replace("__TITLE__", title)
    .replace("__MANIFEST__", mode === "user" ? `<link rel="manifest" href="/m/${code}.json">` : "")
    .replace("__BOOT__", `<script>window.MODE=${JSON.stringify(mode)};window.CODE=${JSON.stringify(code)};window.APPV=${JSON.stringify(VERSION)};window.SWON=${SW_ON};\n${shared}<\/script>`)
    .replace("__APP__", () => `<script>${APP_JS}<\/script>`)
    .replace("__CSS__", () => `<style>${APP_CSS}</style>`));
}

/* ---------- 设置搬家：「定时提醒」和「记账本」通用的设置码（企业微信应用 + AI Key） ---------- */
const MOVE_AI = ["dsKey", "dsModel", "zhipuKey", "zhipuModel", "visionModel", "aiFirst"];
function exportSettings(cfg, from) {
  const o = { v: 1, from, at: Date.now(), apps: cfg.apps.filter(a => a.secret).map(a => ({ name: a.name, corpid: a.corpid, agentid: a.agentid, secret: a.secret })), bots: (cfg.bots || []).map(x => ({ name: x.name, url: x.url })), ai: {} };
  for (const k of MOVE_AI) if (cfg[k]) o.ai[k] = cfg[k];
  if (!o.apps.length && !o.bots.length && !Object.keys(o.ai).length) throw new Error("还没有可以导出的：企业微信应用、群机器人和 AI Key 都没填");
  return { code: "ABOSET1:" + btoa(unescape(encodeURIComponent(JSON.stringify(o)))), apps: o.apps.length, bots: o.bots.length, ai: Object.keys(o.ai).filter(k => /Key$/.test(k)).map(k => k === "dsKey" ? "DeepSeek" : "智谱") };
}
async function importSettings(env, cfg, code) {
  const m = String(code || "").replace(/\s/g, "").match(/ABOSET1:([A-Za-z0-9+/=]+)/);
  if (!m) throw new Error("这不是导出的设置码（应该以 ABOSET1: 开头），重新复制一遍");
  let o;
  try { o = JSON.parse(decodeURIComponent(escape(atob(m[1])))); } catch { throw new Error("设置码不完整，重新复制一遍"); }
  const done = [];
  for (const a of Array.isArray(o.apps) ? o.apps.slice(0, 20) : []) {
    const corpid = String(a.corpid || "").trim(), agentid = String(a.agentid || "").trim(), secret = String(a.secret || "").trim();
    if (!/^ww[0-9a-z]{6,}$/i.test(corpid) || !/^\d{4,}$/.test(agentid) || !secret) continue;
    let x = cfg.apps.find(y => y.corpid === corpid && String(y.agentid) === agentid);
    if (x) { if (x.secret !== secret) { x.secret = secret; done.push(`企业微信应用「${x.name}」更新了 Secret`); } else done.push(`企业微信应用「${x.name}」已经有了`); }
    else {
      if (cfg.apps.length >= 20) break;
      x = { id: rid(8), name: String(a.name || "企业微信应用").slice(0, 20), corpid, agentid, secret };
      cfg.apps.push(x);
      done.push(`加了企业微信应用「${x.name}」`);
    }
    await delK(env, "tok:" + x.id);
  }
  if (!Array.isArray(cfg.bots)) cfg.bots = [];
  for (const a of Array.isArray(o.bots) ? o.bots.slice(0, 30) : []) {
    const url = String(a.url || "").trim();
    if (!BOT_RE.test(url)) continue;
    const x = cfg.bots.find(y => y.url === url);
    if (x) { done.push(`群机器人「${x.name}」已经有了`); continue; }
    if (cfg.bots.length >= 30) break;
    const name = String(a.name || "群机器人").slice(0, 30);
    cfg.bots.push({ id: rid(8), name, url });
    done.push(`加了群机器人「${name}」`);
  }
  const ai = o.ai && typeof o.ai === "object" ? o.ai : {};
  for (const k of MOVE_AI) {
    let v = String(ai[k] || "").trim();
    if (!v) continue;
    if (k === "aiFirst" && !["deepseek", "zhipu", "cf"].includes(v)) continue;
    v = v.slice(0, 200);
    if (cfg[k] === v) continue;
    cfg[k] = v;
    if (k === "dsKey") done.push("填好了 DeepSeek Key");
    if (k === "zhipuKey") done.push("填好了智谱 Key");
  }
  if (!done.length) done.push("没有新的设置（这边都已经有了）");
  return done;
}

/* ---------- 企业微信群机器人：管理页一张卡片统一管，推送对象从里面选 ---------- */
const BOT_RE = /^https:\/\/qyapi\.weixin\.qq\.com\/cgi-bin\/webhook\/send\?key=[\w-]{8,}$/;
function botKey(url) { const k = (String(url).match(/key=([\w-]+)/) || [])[1] || ""; return k ? k.slice(0, 4) + "…" + k.slice(-4) : ""; }
// 以前每个推送对象自己存地址：第一次打开管理页时，把这些地址收进卡片（同一个地址只算一个）
async function migrateBots(env, cfg, users) {
  if (cfg.botsMig) return false;
  let changed = false;
  for (const u of users) for (const c of u.ch) {
    if (c.type !== "wxbot" || c.bot || !c.url || !BOT_RE.test(c.url)) continue;
    let x = cfg.bots.find(y => y.url === c.url);
    if (!x) { x = { id: rid(8), name: c.name, url: c.url }; cfg.bots.push(x); }
    c.bot = x.id; delete c.url; changed = true;
  }
  cfg.botsMig = 1;
  await putJ(env, "cfg", cfg);
  return changed;
}

/* ---------- AI 规律提醒：DeepSeek 把一句话写成「规律」，程序每天照着算，不跑 AI 写的代码 ---------- */
const NUMS = "[0-9０-９一二两三四五六七八九十半]";
function isPlanSay(say) {
  const s = String(say || "");
  return /轮流|轮着|轮换|交替|循环|规律|减量|递减|加量|单数|双数|单日|双日|奇数日|偶数日|月底|月末|倒数第/.test(s)
    || /最后\s*[一两二三四五几1-5]\s*天/.test(s)
    || /第\s*[一二三四五1-5]\s*个\s*(周|星期|礼拜)/.test(s)
    || /(今年|明年|后年|这个月|下个月|年底|本月).{0,12}每|每.{0,20}(直到|到).{0,12}(为止|结束|年底|月底)/.test(s)
    || /今天.{0,14}明天.{0,14}(重复|这样|一直|以此|轮|循环|反复)/.test(s)
    || /一天.{0,10}一天/.test(s)
    || new RegExp(`(前|头)\\s*${NUMS}+\\s*天.{0,20}(之后|以后|然后|再|后面|剩下)`).test(s)
    || new RegExp(`第\\s*${NUMS}+\\s*(到|至|-|—|~)\\s*第?\\s*${NUMS}+\\s*天`).test(s)
    || new RegExp(`(吃|用|做)\\s*${NUMS}+\\s*天\\s*(停|歇|休息)`).test(s)
    || /周[一二三四五六日天].{0,8}(颗|片|粒|次|毫升|ml|袋).{0,12}(其它|其他|别的|剩下)/.test(s);
}
function planPrompt() {
  const t = localParts(Date.now()), tm = localParts(Date.now() + 864e5), me = `${t.y}-${String(t.m).padStart(2, "0")}-${String(t.last).padStart(2, "0")}`;
  return `你帮用户把一句话写成「规律提醒」。只输出 JSON，不要别的文字。
今天 ${t.ymd}（星期${"一二三四五六日"[t.dow - 1]}），明天 ${tm.ymd}，这个月最后一天 ${me}，今年最后一天 ${t.y}-12-31，明年最后一天 ${t.y + 1}-12-31。
格式：{"name":"提醒名字，2~8 个字","times":["HH:MM"],"from":"YYYY-MM-DD","until":"YYYY-MM-DD 或 null","steps":[...],"after":"loop/last/stop","wk":null,"mon":null,"text":"推送内容"}
规律有三种写法，挑最合适的一种，其它两种写 null 或 []：
A. 按天数一段段（steps + after）：
  - 轮流（今天 A 明天 B 一直轮着）：steps=[{"n":1,"v":"A"},{"n":1,"v":"B"}]，after="loop"
  - 分段（前 7 天 2 颗，再 7 天 1.5 颗，之后 1 颗）：steps=[{"n":7,"v":"2 颗"},{"n":7,"v":"1.5 颗"},{"n":1,"v":"1 颗"}]，after="last"
  - 吃几天停几天（吃 5 天停 2 天）：steps=[{"n":5,"v":"…"},{"n":2,"v":""}]，after="loop"（v 空 = 那几天不提醒）
  - 隔几天一次（每 3 天一次）：steps=[{"n":1,"v":"…"},{"n":2,"v":""}]，after="loop"
  - 做 10 天就停：after="stop"
B. 按星期几（wk）：7 个内容，周一到周日，不提醒的写 ""。比如「周一三五 2 颗其它 1 颗」→ wk=["2 颗","1 颗","2 颗","1 颗","2 颗","1 颗","1 颗"]
C. 按每月（mon）：列表，每条是 {"days":[几号…],"v":"内容"} 或 {"nth":第几个,"dow":星期几1~7,"v":"内容"}
  - 几号：1~31；月底最后一天写 -1，倒数第二天 -2
  - 第几个星期几：nth 1~5，最后一个写 -1；dow 1=周一 … 7=周日
  - 例：「每月最后一天」→ mon=[{"days":[-1],"v":"…"}]；「每月最后两天」→ [{"days":[-2,-1],"v":"…"}]（不要写 30、31，因为有的月份只有 28、29、30 天）；「每月 1 号和 15 号」→ [{"days":[1,15],"v":"…"}]；「每月第一个周一」→ [{"nth":1,"dow":1,"v":"…"}]
  - 单数日吃 A、双数日吃 B → [{"days":[1,3,5,…,31],"v":"A"},{"days":[2,4,…,30],"v":"B"}]
其它规则：
- from：规律从哪天开始算，没说就是今天；说「明天开始」就是明天
- until：说了「今年」就到 ${t.y}-12-31；「今年明年」「到明年底」到 ${t.y + 1}-12-31；「这个月」到 ${me}；「吃到几月几号」「吃一个月」算出具体日期；没说就 null
- 时间：说了几点用几点；早上 08:00、中午 12:00、晚上 20:00、睡前 21:30；都没说 08:00；一天几次就写几个
- v 只写要做的事或量，很短，比如「1.5 颗」「吃饭」「交水费」；不要写日期
- text 用 {量} 代表当天的内容：吃药写「今天吃 {量}」；其它事情直接写「{量}」或一句话里带 {量}
例子1：「每天早上8点吃药，今天1.5颗明天1颗，一直轮着来」→ {"name":"吃药","times":["08:00"],"from":"${t.ymd}","until":null,"steps":[{"n":1,"v":"1.5 颗"},{"n":1,"v":"1 颗"}],"after":"loop","wk":null,"mon":null,"text":"今天吃 {量}"}
例子2：「今年每个月最后一天早上八点提醒我交房租」→ {"name":"交房租","times":["08:00"],"from":"${t.ymd}","until":"${t.y}-12-31","steps":[],"after":"stop","wk":null,"mon":[{"days":[-1],"v":"交房租"}],"text":"{量}"}`;
}
async function planParse(env, cfg, say) {
  const sys = planPrompt();
  const have = { deepseek: !!cfg.dsKey, zhipu: !!cfg.zhipuKey, cf: !!env.AI };
  const order = aiOrderOf(cfg, have, true);   // 没在管理页排过顺序时，规律提醒先用 DeepSeek
  if (!order.length) throw new Error("还没开 AI：管理员要在管理页填 DeepSeek 或智谱的 Key");
  let lastErr;
  for (const who of order) {
    const t0 = Date.now();
    try {
      let o, model, tok = 0;
      if (who === "cf") {
        for (const m of [...new Set([cfg.aiModel, aiGood, ...AI_MODELS].filter(Boolean))]) { try { o = await aiCall(env, m, sys, say); model = "Cloudflare " + m.replace("@cf/", ""); break; } catch (e) { lastErr = e; } }
        if (!o) continue;
      } else ({ o, model, tok } = await (who === "zhipu" ? zhipuCall : dsCall)(cfg, sys, say));
      const times = [...new Set((Array.isArray(o.times) ? o.times : []).map(x => String(x).trim()).filter(x => /^([01]\d|2[0-3]):[0-5]\d$/.test(x)))].slice(0, MAX_TIMES);
      const plan = cleanPlan({ from: o.from, steps: o.steps, after: o.after, until: o.until, wk: o.wk, mon: o.mon });
      // 写出来的规律一年内一次都不提醒，就是没写对
      let hit = false;
      for (let d = 0; d < 400 && !hit; d++) if (planVal(plan, localParts(Date.now() + d * 864e5).ymd)) hit = true;
      if (!hit) throw new Error("写出来的规律一年内一次都不会提醒，换个说法再试");
      await useAdd(env, who === "cf" ? "cf" : who, { tok, model, ms: Date.now() - t0 });
      aiLast = model;
      let txt = String(o.text || "").slice(0, 300);
      if (!/\{量\}/.test(txt)) txt = "今天 {量}" + (txt ? "：" + txt : "");
      return { draft: { name: String(o.name || "规律提醒").slice(0, 60), times: times.length ? times : ["08:00"], mode: "plan", plan, text: txt }, model };
    } catch (e) { lastErr = e; console.log("plan", who, errText(e)); }
  }
  throw new Error("AI 没写成功，换个说法再试试（" + errText(lastErr).slice(0, 60) + "）");
}

// 谁能用 AI 规律提醒：管理员勾了的人；「我自己」那一页一直能用
function planOK(u) { return !!(u && (u.plan || u.sync)); }
