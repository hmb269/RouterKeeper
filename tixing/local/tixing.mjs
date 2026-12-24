// 定时提醒 · 路由器版（由 tixing/local/build.py 从线上 worker.js 8.7 生成，不要手改）
// 路由器上用 node host.mjs 运行
const CF_CONNECT = null;   // 路由器版：MQTT 直连由 host.mjs 提供（globalThis.__sockets）
// 定时提醒 — Cloudflare Worker
// 部署：KV 绑定变量名 DB；机密 ADMIN_PASSWORD；Cron 触发器 "* * * * *"
// 管理页 /admin ；每个用户的页面 /u/<随机码>

const VERSION = "8.7";
const LOCAL_BUILD = true;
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
  if (!env.LOCAL && url.protocol === "http:" && !["localhost", "127.0.0.1"].includes(url.hostname)) {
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
  if (env.TRUST && safeEq(req.headers.get("x-rk-admin") || "", env.TRUST)) return true;   // 路由管家 App 转过来的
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
  if (rk && rk.local && globalThis.__rkLocal) return globalThis.__rkLocal(action, data);   // 路由器版：直接问本机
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
  if (u.origin !== (window.PUB_ORIGIN||location.origin) || !PAGE.test(u.pathname)) return;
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

/* ---------- 农历（1950–2100，按 ICU 数据生成） ---------- */
const LUNAR = {"firstYear": 1950, "base": -7258, "data": "0.112.0,9u.23x.0,9v.4a2.5,ao.2pe.0,9v.2p0.0,9u.5s9.3,ao.2mi.0,9u.239.8,an.23b.0,9v.11y.0,9u.245.6,ao.251.0,9v.1ci.0,9u.2w5.4,ao.2w5.0,9v.18q.0,9t.2hj.3,ao.23f.0,9v.47u.7,ao.12i.0,9u.295.0,9v.4lu.5,ao.28i.0,9u.279.0,9u.4ej.4,ao.217.0,9u.42z.8,ao.j1.0,9u.12l.0,9v.295.6,ao.2p5.0,9v.2oi.0,9u.5r9.4,ao.2lh.0,9u.571.a,ao.21i.0,9u.ja.0,9u.14l.7,ao.1cl.0,9v.2w9.0,9v.61e.5,ao.2vm.0,9u.2li.0,9u.21i.3,an.21j.0,9v.446.8,ao.nu.0,9u.1cl.0,9v.2x5.5,ao.1ft.0,9u.1ar.0,9u.46j.4,ao.10r.0,9u.21n.0,9v.47u.2,ao.12i.0,9u.5ed.7,ap.2as.0,9u.289.0,9u.58z.5,ao.239.0,9u.10t.0,9u.225.4,ao.245.0,9v.4a2.9,ao.15e.0,9u.2p1.0,9v.5sa.6,ao.2tm.0,9u.2hh.0,9u.46m.4,ao.11y.0,9u.245.0,9v.4aa.2,ao.1ci.0,9u.2w5.6,ao.2zp.0,9v.18q.0,9t.2hj.5,ao.x7.0,9u.123.0,9v.252.3,ao.295.0,9v.4lu.b,ao.28i.0,9u.279.0,9u.56z.6,ao.217.0,9u.x7.0,9u.123.5,ao.14d.0,9v.296.0,9v.5ea.2,ao.2oi.0,9u.5r9.7,ao.2lh.0,9u.21h.0,9u.431.5,ao.xi.0,9u.14l.0,9v.2p6.3,ao.2x5.0,9v.61e.8,ao.2vm.0,9u.2li.0,9u.21i.6,an.21j.0,9v.ye.0,9u.1cl.4,ao.1g5.0,9v.1ft.0,9u.2vn.3,ao.1ar.0,9u.46j.7,ao.10r.0,9u.21n.0,9v.47u.5,ao.12i.0,9u.291.0,9v.4lm.4,ao.289.0,9u.591.8,ao.239.0,9u.10t.0,9u.23x.6,ao.245.0,9v.14a.0,9u.2at.4,ao.2p1.0,9v.2mi.0,9u.5n9.3,ao.2hi.0,9u.4zy.7,ao.11y.0,9u.245.0,9v.4aa.5,ao.1ci.0,9u.2w5.0,9v.2tm.4,an.1aj.0,9u.2hj.8,ao.x7.0,9u.123.0,9v.252.6,ao.296.0,9v.1g2.0,9u.4kl.4,ao.285.0,9u.22z.0,9u.42j.2,ao.x7.0"};
function lunarOf(y, m, d) {
  const T = lunarOf.t || (lunarOf.t = (() => {
    let s = LUNAR.base;
    return LUNAR.data.split(",").map((e, i) => { const [a, b, c] = e.split(".").map(x => parseInt(x, 36)); s += a; return { y: LUNAR.firstYear + i, s, bits: b, leap: c }; });
  })());
  const day = Math.floor(Date.UTC(y, m - 1, d) / 864e5);
  let lo = 0, hi = T.length - 1;
  if (day < T[0].s) return null;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (T[mid].s <= day) lo = mid; else hi = mid - 1; }
  const Y = T[lo], n = Y.leap ? 13 : 12;
  let off = day - Y.s;
  for (let i = 0; i < n; i++) {
    const len = Y.bits & (1 << i) ? 30 : 29;
    if (off < len) {
      const leap = !!Y.leap && i === Y.leap;
      const mon = !Y.leap || i < Y.leap ? i + 1 : leap ? Y.leap : i;
      return { y: Y.y, m: mon, d: off + 1, leap, len };
    }
    off -= len;
  }
  return null;
}
function lunarName(L) {
  const M = ["正", "二", "三", "四", "五", "六", "七", "八", "九", "十", "冬", "腊"];
  const D = ["初一","初二","初三","初四","初五","初六","初七","初八","初九","初十","十一","十二","十三","十四","十五","十六","十七","十八","十九","二十","廿一","廿二","廿三","廿四","廿五","廿六","廿七","廿八","廿九","三十"];
  return { m: (L.leap ? "闰" : "") + M[L.m - 1] + "月", d: D[L.d - 1] };
}

/* ---------- 网页（自动生成，别改这里） ---------- */
const PAGE_HTML = "<!doctype html>\n<html lang=\"zh-CN\">\n<head>\n<meta charset=\"utf-8\">\n<meta name=\"viewport\" content=\"width=device-width,initial-scale=1,viewport-fit=cover\">\n<meta name=\"apple-mobile-web-app-capable\" content=\"yes\">\n<meta name=\"mobile-web-app-capable\" content=\"yes\">\n<meta name=\"apple-mobile-web-app-title\" content=\"定时提醒\">\n<meta name=\"apple-mobile-web-app-status-bar-style\" content=\"default\">\n<meta name=\"theme-color\" content=\"#CCD7FB\">\n<meta name=\"format-detection\" content=\"telephone=no\">\n<link rel=\"apple-touch-icon\" href=\"/icon180.png\">\n__MANIFEST__\n<title>__TITLE__</title>\n__CSS__\n</head>\n<body>\n<div id=\"app\"><div class=\"boot\">加载中…</div></div>\n<div id=\"toast\"></div>\n__BOOT__\n__APP__\n</body>\n</html>\n";
const APP_CSS = ":root{--bg:#F3F5F8;--card:#fff;--ink:#14202E;--sub:#6B7584;--faint:#98A1AD;--line:#E6E9EE;--acc:#2F5BD3;--acc2:#E8EEFC;--ok:#1E9E62;--bad:#D6453D;--chip:#EEF1F5}\nhtml.dark_unused{--bg:#14202E;--card:#1C2B3C;--ink:#F1F4F8;--sub:#A3AFBF;--faint:#7D8A9B;--line:#2A3B4F;--acc:#5B86F0;--acc2:#24375A;--chip:#24354A;--ok:#4CC98A;--bad:#F06A60}\n*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}\nhtml,body{margin:0;background:var(--bg);color:var(--ink);font-family:-apple-system,BlinkMacSystemFont,\"PingFang SC\",\"Noto Sans SC\",\"Microsoft YaHei\",sans-serif;font-size:17px;line-height:1.45}\nbutton,input,textarea,select{font:inherit;color:inherit}\n#app{max-width:540px;margin:0 auto;padding:calc(env(safe-area-inset-top) + 18px) 16px calc(env(safe-area-inset-bottom) + 130px)}\n.boot{padding:80px 0;text-align:center;color:var(--sub)}\n.kicker{font-size:13px;color:var(--sub)}\nh1{font-size:32px;margin:2px 0 16px;letter-spacing:.5px}\nh2{font-size:15px;color:var(--sub);font-weight:500;margin:22px 4px 8px;display:flex;align-items:center;justify-content:space-between}\n.card{background:var(--card);border-radius:18px;padding:16px;margin-bottom:12px}\n.hero{background:var(--acc);color:#fff;border-radius:20px;padding:18px 20px;margin-bottom:8px}\n.hero .s{font-size:13px;opacity:.85}\n.hero .t{font-size:32px;font-weight:700;letter-spacing:.5px;margin:4px 0}\n.hero .t small{font-size:14px;font-weight:400;opacity:.85;margin-left:8px}\n.hero .n{font-size:17px}\n.rem{border-radius:24px;padding:16px 18px 14px;margin-bottom:12px;cursor:pointer;position:relative}\n.rem.off{filter:grayscale(1);opacity:.55}\n.rem .rtop{display:flex;justify-content:space-between;align-items:flex-start;gap:10px}\n.rem .when{font-size:15px;font-weight:500;padding-top:2px}\n.rem .emo{font-size:30px;line-height:1}\n.rem .time{font-size:42px;font-weight:700;line-height:1.1;letter-spacing:.5px;margin-top:4px;word-break:break-all}\n.rem .title{font-size:21px;font-weight:700;margin-top:2px}\n.rem .rbot{display:flex;justify-content:space-between;align-items:center;gap:10px;margin-top:8px}\n.rem .to{font-size:14px;color:var(--sub);flex:1;min-width:0}\n.rem .rdel{flex:none;border:0;background:rgba(255,255,255,.75);color:var(--bad);border-radius:16px;padding:6px 14px;font-size:14px;cursor:pointer}\n.rem.off .rdel{filter:none}\n.sw{flex:none;width:52px;height:32px;border-radius:16px;background:#C9CFD8;position:relative;border:0;padding:0;cursor:pointer;transition:.2s}\n.sw:after{content:\"\";position:absolute;top:3px;left:3px;width:26px;height:26px;border-radius:50%;background:#fff;transition:.2s;box-shadow:0 1px 3px rgba(0,0,0,.2)}\n.sw.on{background:var(--acc)}.sw.on:after{left:23px}\n.fab{position:fixed;left:50%;transform:translateX(-50%);bottom:calc(env(safe-area-inset-bottom) + 16px);width:min(508px,calc(100% - 32px));height:58px;border:0;border-radius:29px;background:var(--ink);color:var(--bg);font-size:19px;font-weight:600;cursor:pointer;box-shadow:0 6px 20px rgba(20,32,46,.25)}\n.empty{text-align:center;color:var(--sub);padding:40px 10px}\n.bar{display:flex;align-items:center;justify-content:space-between;margin:-4px 0 14px}\n.bar .ttl{font-size:19px;font-weight:600}\n.link{background:none;border:0;color:var(--acc);font-size:17px;padding:6px 0;cursor:pointer}\n.lbl{font-size:13px;color:var(--sub);margin-bottom:6px}\n.field{width:100%;border:1px solid var(--line);background:var(--card);border-radius:12px;padding:11px 12px;font-size:17px;outline:none}\n.field:focus{border-color:var(--acc)}\n.plain{border:0;padding:4px 0;font-size:18px;width:100%;background:transparent;outline:none}\ntextarea.field{min-height:96px;resize:vertical;line-height:1.5}\n.times{display:flex;flex-wrap:wrap;gap:10px;align-items:center}\n.tchip{position:relative;background:var(--acc2);border-radius:14px;padding:0 4px}\n.tchip span{display:block;font-size:26px;font-weight:700;padding:8px 16px;min-width:100px;text-align:center}\n.tchip input{position:absolute;inset:0;width:100%;height:100%;opacity:0;border:0;padding:0;margin:0;cursor:pointer;font-size:16px}\n.tchip .x{z-index:2;position:absolute;top:-7px;right:-7px;width:22px;height:22px;border-radius:50%;border:0;background:var(--faint);color:#fff;font-size:13px;line-height:22px;padding:0;cursor:pointer}\n.addt{border:1.5px dashed var(--acc);color:var(--acc);background:transparent;border-radius:14px;padding:10px 14px;font-size:16px;cursor:pointer}\n.seg{display:grid;grid-template-columns:repeat(3,1fr);background:var(--chip);border-radius:12px;padding:3px;gap:2px}\n.seg button{flex:1;border:0;background:transparent;padding:9px 0;border-radius:10px;font-size:15px;color:var(--sub);cursor:pointer;white-space:nowrap}\n.seg button.on{background:var(--card);color:var(--ink);font-weight:600;box-shadow:0 1px 3px rgba(0,0,0,.08)}\n.chips{display:flex;flex-wrap:wrap;gap:8px;margin-top:12px}\n.chips button{min-width:44px;height:44px;border-radius:22px;border:0;background:var(--chip);font-size:17px;cursor:pointer;padding:0 10px}\n.chips button.on{background:var(--acc);color:#fff;font-weight:600}\n.mdays{display:grid;grid-template-columns:repeat(7,1fr);gap:6px;margin-top:12px}\n.mdays button{height:42px;border-radius:21px;border:0;background:var(--chip);font-size:16px;cursor:pointer;padding:0}\n.mdays button.on{background:var(--acc);color:#fff;font-weight:600}\n.cal{margin-top:12px}\n.cal .hd{display:flex;align-items:center;justify-content:space-between;margin-bottom:6px}\n.cal .hd b{font-size:17px}\n.cal .hd button{border:0;background:transparent;font-size:24px;width:44px;height:40px;color:var(--sub);cursor:pointer}\n.cal .g{display:grid;grid-template-columns:repeat(7,1fr);gap:4px 0;text-align:center}\n.cal .wk{font-size:12px;color:var(--faint);padding:4px 0}\n.cal .d{height:50px;display:flex;align-items:center;justify-content:center}\n.cal .d button{width:44px;height:46px;border-radius:14px;display:flex;flex-direction:column;align-items:center;justify-content:center;line-height:1.1;border:0;background:transparent;font-size:16px;cursor:pointer;padding:0}\n.cal .d button.today{box-shadow:inset 0 0 0 1.5px var(--ink);font-weight:600}\n.cal .d button small{font-size:10px;color:var(--faint);font-weight:400}\n.cal .d button.on small{color:#fff;opacity:.85}\n.cal .d button.on{background:var(--acc);color:#fff;font-weight:700;box-shadow:none}\n.cal .d button:disabled{color:var(--faint);opacity:.7;cursor:default}\n.note{font-size:14px;color:var(--acc);margin-top:10px}\n.note.gray{color:var(--sub)}\n.ins{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:10px}\n.ins span{font-size:14px;color:var(--sub)}\n.ins button{border:1px solid var(--line);background:var(--card);border-radius:16px;padding:5px 12px;font-size:15px;color:var(--acc);cursor:pointer}\n.prev{background:var(--chip);border-radius:12px;padding:10px 12px;margin-top:10px}\n.prev .k{font-size:12px;color:var(--sub)}\n.prev .v{font-size:16px;white-space:pre-wrap;word-break:break-word}\n.who{display:flex;align-items:center;gap:12px;padding:10px 0;border-bottom:1px solid var(--line);cursor:pointer}\n.who:last-child{border-bottom:0}\n.ck{flex:none;width:26px;height:26px;border-radius:50%;border:2px solid #C9CFD8;display:flex;align-items:center;justify-content:center;color:#fff;font-size:15px}\n.ck.on{background:var(--acc);border-color:var(--acc)}\n.who .n{font-size:17px}.who .h{font-size:12px;color:var(--sub)}\n.btn{display:block;width:100%;height:52px;border-radius:26px;border:0;font-size:17px;font-weight:600;cursor:pointer;margin-top:12px}\n.btn.pri{background:var(--ink);color:var(--bg)}\n.btn.out{background:transparent;border:1.5px solid var(--acc);color:var(--acc);font-weight:500}\n.btn.del{background:transparent;color:var(--bad);font-weight:500}\n.btn:disabled{opacity:.5}\n.tip{background:#FFF7E0;color:#7A5B00;border-radius:14px;padding:12px 14px;font-size:15px;margin-bottom:12px;display:flex;gap:10px;align-items:flex-start}\n.tip button{border:0;background:transparent;color:#7A5B00;font-size:18px;padding:0 4px;cursor:pointer}\n.adm{background:var(--acc2);color:var(--acc);border-radius:12px;padding:10px 14px;font-size:14px;margin-bottom:12px;display:flex;justify-content:space-between;align-items:center}\n.adm a{color:var(--acc);font-weight:600;text-decoration:none}\n#toast{opacity:0;pointer-events:none;position:fixed;left:50%;top:calc(env(safe-area-inset-top) + 14px);transform:translateX(-50%) translateY(-120px);background:var(--ink);color:var(--bg);padding:11px 18px;border-radius:14px;font-size:15px;transition:.25s;z-index:99;max-width:calc(100% - 40px);text-align:center;white-space:pre-wrap}\n#toast.show{opacity:1;transform:translateX(-50%) translateY(0)}\n#toast.bad{background:var(--bad);color:#fff}\n.login{max-width:360px;margin:12vh auto 0;text-align:center}\n.login .ic{width:72px;height:72px;border-radius:18px;margin:0 auto 14px;display:block}\n.login .field{text-align:center;font-size:20px;margin-top:18px}\n/* 管理页 */\n.stats{display:grid;grid-template-columns:repeat(3,1fr);gap:10px}\n.stat{background:var(--card);border-radius:16px;padding:12px 14px}\n.stat .k{font-size:12px;color:var(--sub)}.stat .v{font-size:26px;font-weight:700}\n.stat .v.g{color:var(--ok)}\n.pill{border:0;background:var(--acc);color:#fff;border-radius:18px;padding:6px 14px;font-size:14px;font-weight:600;cursor:pointer}\n.uhd{display:flex;justify-content:space-between;align-items:baseline;margin-bottom:10px}\n.uhd b{font-size:20px}.uhd span{font-size:13px;color:var(--sub)}\n.lk{display:flex;align-items:center;gap:8px;background:var(--bg);border-radius:12px;padding:8px 8px 8px 12px}\n.lk code{flex:1;font-size:13px;word-break:break-all;font-family:ui-monospace,Menlo,monospace}\n.lk button{border:0;background:var(--chip);border-radius:10px;padding:6px 12px;font-size:13px;cursor:pointer;flex:none}\n.sm{font-size:12px;color:var(--sub);margin:8px 0 10px}\n.chl{border-top:1px solid var(--line);padding-top:8px}\n.chrow{display:flex;justify-content:space-between;align-items:center;padding:7px 0;cursor:pointer;gap:10px}\n.chrow .n{display:flex;align-items:center;gap:8px;font-size:15px}\n.chrow .n:before{content:\"\";width:7px;height:7px;border-radius:50%;background:var(--ok);flex:none}\n.chrow .t{font-size:12px;color:var(--sub);text-align:right}\n.acts{display:flex;flex-wrap:wrap;gap:8px;margin-top:10px}\n.acts button{border:1px solid var(--line);background:transparent;border-radius:16px;padding:6px 12px;font-size:13px;cursor:pointer}\n.log{display:flex;gap:12px;padding:9px 0;border-bottom:1px solid var(--line)}\n.log:last-child{border-bottom:0}\n.log .s{font-size:13px;font-weight:700;color:var(--ok);flex:none;width:34px}\n.log .s.bad{color:var(--bad)}.log .s.tst{color:var(--sub)}\n.log .a{font-size:15px}.log .b{font-size:12px;color:var(--sub);word-break:break-all}\n/* 弹窗 */\n.mask{position:fixed;inset:0;background:rgba(10,16,24,.45);z-index:50;display:flex;align-items:flex-end;justify-content:center}\n.sheet{background:var(--bg);width:100%;max-width:540px;border-radius:22px 22px 0 0;padding:18px 16px calc(env(safe-area-inset-bottom) + 18px);max-height:92vh;overflow:auto}\n.sheet h3{margin:0 0 12px;font-size:19px;display:flex;justify-content:space-between;align-items:center}\n.sheet .f{margin-bottom:12px}\n.sheet .help{font-size:13px;color:var(--sub);margin-top:6px;line-height:1.5}\n.sheet select.field{appearance:none;-webkit-appearance:none}\n.row2{display:flex;gap:10px}.row2>*{flex:1}\n\n/* 管理页：多彩 */\nhtml.admin .ucard{padding:16px}\nhtml.admin .uhd{display:flex;align-items:center;gap:10px;margin-bottom:12px}\nhtml.admin .uhd b{flex:1;font-size:21px}\nhtml.admin .av{width:40px;height:40px;border-radius:14px;color:#fff;font-size:19px;font-weight:700;display:flex;align-items:center;justify-content:center;flex:none}\nhtml.admin .ucard .lk{background:rgba(255,255,255,.75)}\nhtml.admin .ucard .lk button{background:#fff}\nhtml.admin .ucard .chl{border-top:1px solid rgba(20,32,46,.08)}\nhtml.admin .ucard .acts button{background:rgba(255,255,255,.8);border:0;font-size:14px;padding:7px 13px}\nhtml.admin .stat:nth-child(1){background:#E8EFFF}.stat:nth-child(1) .v{color:#2F5BD3}\nhtml.admin .stat:nth-child(2){background:#FFF1E6}.stat:nth-child(2) .v{color:#C25E14}\nhtml.admin .stat:nth-child(3){background:#E5F6EE}\nhtml.admin h1{margin-bottom:14px}\n.cal .d button.lun{font-size:14px;font-weight:500}\n.cal .d button.lun small{font-size:10px}\n\n/* ===== 毛玻璃渐变主题 ===== */\n:root{--bg:#F1F0FF;--ink:#1E2440;--sub:#5A6080;--faint:#9097B0;--line:rgba(30,36,64,.08);--acc:#6C5CE7;--acc2:#ECEAFE;--chip:rgba(255,255,255,.6);--card:rgba(255,255,255,.7)}\nhtml{background:#CCD7FB}body{background:transparent!important}\nbody::before{content:\"\";position:fixed;inset:0;z-index:-1;pointer-events:none;background:linear-gradient(180deg,#CCD7FB 0,#CCD7FB env(safe-area-inset-top),rgba(204,215,251,0) calc(env(safe-area-inset-top) + 180px)),radial-gradient(circle at 12% 6%,#9CC3FF 0,rgba(156,195,255,0) 42%),radial-gradient(circle at 95% 22%,#F7A8D8 0,rgba(247,168,216,0) 45%),radial-gradient(circle at 15% 68%,#B8F0D8 0,rgba(184,240,216,0) 45%),radial-gradient(circle at 92% 96%,#C9B8FF 0,rgba(201,184,255,0) 45%),#EEF0FF}\n.card,.stat,.rem,.adm,html.admin .ucard{background:rgba(255,255,255,.6);-webkit-backdrop-filter:blur(18px);backdrop-filter:blur(18px);border:1px solid rgba(255,255,255,.85);box-shadow:0 6px 18px rgba(80,60,160,.10)}\nhtml.admin .stat:nth-child(n){background:rgba(255,255,255,.6)}\n.stat:nth-child(1) .v{color:#2F6BEA}.stat:nth-child(2) .v{color:#E0601F}\nh1{margin-bottom:10px}\n.nextpill{display:inline-block;background:rgba(255,255,255,.6);border:1px solid rgba(255,255,255,.85);border-radius:16px;padding:6px 12px;font-size:14px;color:var(--sub);margin-bottom:6px;-webkit-backdrop-filter:blur(12px);backdrop-filter:blur(12px)}\n.nextpill b{color:var(--ink)}\n.lhd{font-size:13px;color:var(--sub);margin:14px 4px 8px}\n.rw{position:relative;margin-bottom:10px;border-radius:20px}\n.rw.open,.rw.drag{overflow:hidden}\n.rw .rdel{position:absolute;right:0;top:0;bottom:0;width:100px;border:0;border-radius:20px;background:#EF4444;color:#fff;font-size:16px;font-weight:600;padding-left:18px;cursor:pointer;opacity:0;transition:opacity .15s}\n.rw.open .rdel,.rw.drag .rdel{opacity:1}\n.rem{display:flex;align-items:center;gap:12px;padding:12px 14px;margin:0;border-radius:20px;cursor:pointer;position:relative;z-index:1;touch-action:pan-y;transition:transform .2s;user-select:none;-webkit-user-select:none}\n.rw.drag .rem{transition:none}\n.rw.open .rem{transform:translateX(-88px)}\n.rem.nx{box-shadow:0 0 0 2px rgba(255,255,255,.95),0 10px 30px rgba(80,60,160,.18)}\n.rem.off{filter:grayscale(1);opacity:.55}\n.rem .ico{width:44px;height:44px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:22px;flex:none;box-shadow:inset 0 0 0 1px rgba(255,255,255,.9)}\n.rem .mid{flex:1;min-width:0}\n.rem .title{font-size:17px;font-weight:600;margin:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}\n.rem .title{display:flex;align-items:center;gap:6px}\n.rem .title .tt{min-width:0;overflow:hidden;text-overflow:ellipsis}\n.byb{flex:none;display:inline-block;font-size:11px;font-weight:700;line-height:1;padding:3px 6px;border-radius:6px;letter-spacing:.5px}\n.byb.ai{background:linear-gradient(135deg,#7B5CFA,#C056E0);color:#fff}\n.byb.qk{background:#E4E8F2;color:#4A5370}\n.byb.hd{background:#FFF1DC;color:#9A6200}\n.bysrc{font-size:13px;color:#6B7290;margin:-4px 4px 10px;display:flex;align-items:center;gap:6px}\n.rem .when{font-size:12.5px;font-weight:400;padding:0;margin-top:1px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;line-height:1.35}\n.rem .tm{text-align:right;flex:none}\n.rem .time{font-size:22px;font-weight:700;letter-spacing:.3px;margin:0;line-height:1.2}\n.rem .more{font-size:11px;color:var(--sub)}\n.sw{width:46px;height:28px;border-radius:14px;background:rgba(120,120,140,.35)}\n.sw:after{width:22px;height:22px;top:3px;left:3px}\n.sw.on{background:var(--acc)}.sw.on:after{left:21px}\n.fab,.btn.pri{background:#1E2440;color:#fff}\n.fab{box-shadow:0 10px 24px rgba(30,36,64,.3)}\n.btn.out{background:rgba(255,255,255,.5)}\n.field{background:rgba(255,255,255,.75);border-color:rgba(30,36,64,.08)}\n.seg{background:rgba(255,255,255,.45)}\n.seg button.on{background:#fff}\n.tchip{background:var(--acc2)}\n.prev{background:rgba(255,255,255,.55)}\n.sheet{background:rgba(246,245,255,.96);-webkit-backdrop-filter:blur(20px);backdrop-filter:blur(20px)}\n.lk{background:rgba(255,255,255,.7)}\n.empty.card{padding:36px 10px}\n#toast{background:#1E2440;color:#fff}\n.adm a{color:var(--acc)}\n\n.aibox{display:flex;gap:8px;align-items:stretch;margin:10px 0 4px;background:rgba(255,255,255,.6);border:1px solid rgba(255,255,255,.85);border-radius:18px;padding:8px;-webkit-backdrop-filter:blur(18px);backdrop-filter:blur(18px);box-shadow:0 6px 18px rgba(80,60,160,.10)}\n.aibox textarea{flex:1;border:0;background:transparent;resize:none;font-size:15px;line-height:1.4;padding:4px 6px;outline:none;min-height:44px}\n.aibox button{flex:none;border:0;border-radius:14px;padding:0 12px;font-size:14px;font-weight:600;color:#fff;background:linear-gradient(135deg,#6C5CE7,#C056E0);cursor:pointer;white-space:nowrap}\n.aibox button:disabled{opacity:.6}\n\n.aibox .mic{flex:none;width:46px;border-radius:14px;background:linear-gradient(135deg,#34D399,#3B82F6);font-size:20px;padding:0}\n.aibox .mic.on{background:#EF4444;animation:pulse 1s infinite}\n@keyframes pulse{0%,100%{box-shadow:0 0 0 0 rgba(239,68,68,.5)}50%{box-shadow:0 0 0 8px rgba(239,68,68,0)}}\n\n.prerow{display:flex;align-items:center;gap:10px;margin-top:12px}\n.prerow span{flex:none;font-size:15px;color:var(--sub);width:72px}\n.prerow .field{flex:1;padding:9px 12px}\n.prev .v.pl{font-size:15px;padding:3px 0;border-top:1px dashed rgba(30,36,64,.08)}\n.prev .v.pl:first-of-type{border-top:0}\n.prev .v.pl b{color:var(--acc);font-weight:600}\n\n.tabs{display:grid;grid-template-columns:1fr 1fr;gap:4px;margin:12px 0 2px;background:rgba(255,255,255,.45);border:1px solid rgba(255,255,255,.8);border-radius:14px;padding:4px}\n.tabs button{border:0;background:transparent;border-radius:11px;padding:9px 0;font-size:15px;color:var(--sub);cursor:pointer}\n.tabs button.on{background:#fff;color:var(--ink);font-weight:600;box-shadow:0 1px 4px rgba(30,36,64,.08)}\n.rem.hl{animation:hl 1.6s ease 2}\n@keyframes hl{0%,100%{box-shadow:0 6px 18px rgba(80,60,160,.10)}50%{box-shadow:0 0 0 3px #6C5CE7,0 10px 30px rgba(108,92,231,.35)}}\n\n.fab,.selbar{z-index:30}\nbody::after{content:\"\";position:fixed;left:0;right:0;bottom:0;height:calc(env(safe-area-inset-bottom) + 96px);z-index:25;pointer-events:none;background:linear-gradient(rgba(238,240,255,0),rgba(238,240,255,.92) 45%)}\n.lhd{display:flex;justify-content:space-between;align-items:center}\n.lhd .link{font-size:14px;padding:2px 0}\n.selbar{position:fixed;left:50%;transform:translateX(-50%);bottom:calc(env(safe-area-inset-bottom) + 16px);width:min(508px,calc(100% - 24px));display:flex;flex-wrap:wrap;gap:8px}\n.selbar button{flex:1;min-width:0;padding:0 6px;white-space:nowrap;height:54px;border:0;border-radius:28px;font-size:17px;font-weight:600;cursor:pointer;background:#fff;color:var(--ink);box-shadow:0 8px 20px rgba(30,36,64,.15)}\n.selbar button.danger{flex:1.6;background:#EF4444;color:#fff}\n.selbar button.onb{background:#E5F6EE;color:#1E7F50}\n.selbar button.sync{flex:1 0 100%;background:linear-gradient(135deg,#6C5CE7,#A855F7);color:#fff}\n.selbar:has(.sync) button.danger{flex:1.6}\n.syrow{padding:12px 0;border-top:1px solid rgba(30,36,64,.08)}\n.syrow:first-of-type{border-top:0}\n.sychk{display:flex;align-items:center;gap:8px;font-size:17px;margin-bottom:8px}\n.sychk input{width:22px;height:22px;accent-color:#6C5CE7}\n.sytag{font-size:12px;font-weight:500;color:#6C5CE7;background:rgba(108,92,231,.1);padding:2px 8px;border-radius:10px}\n.sysel{height:44px}\n.rem.picked{box-shadow:0 0 0 3px #EF4444,0 8px 22px rgba(239,68,68,.25)}\n.rem.picked .ico{background:#EF4444!important;font-size:0}\n.rem.picked .ico:after{content:\"✓\";font-size:22px;color:#fff;font-weight:700}\n\n.krow{display:flex;justify-content:space-between;align-items:center}\n.admlink{font-size:18px;color:var(--sub);text-decoration:none;opacity:.55;padding:0 2px;line-height:1}\n\n.aircard{background:rgba(255,255,255,.6);-webkit-backdrop-filter:blur(18px);backdrop-filter:blur(18px);border:1px solid rgba(255,255,255,.85);box-shadow:0 6px 18px rgba(80,60,160,.10);border-radius:20px;padding:12px 14px;margin:2px 0 10px;cursor:pointer}\n.ahd{display:flex;justify-content:space-between;align-items:center;font-size:14px;font-weight:600;margin-bottom:8px}\n.ahd .ast{font-size:12px;color:var(--sub);font-weight:400}\n.agrid{display:grid;grid-template-columns:repeat(5,1fr);gap:4px;text-align:center}\n.agrid b{display:block;font-size:20px;font-weight:700;line-height:1.2}\n.agrid b small{font-size:11px;font-weight:500;margin-left:1px}\n.agrid i{display:block;font-style:normal;font-size:11px;color:var(--sub);margin-top:2px;white-space:nowrap}\n.agrid.dim b{color:var(--faint)}\n.aerr{font-size:13px;color:var(--sub);padding:4px 0}\n\n.nextcard{font-size:14px;color:var(--sub);background:rgba(255,255,255,.6);-webkit-backdrop-filter:blur(18px);backdrop-filter:blur(18px);border:1px solid rgba(255,255,255,.85);box-shadow:0 6px 18px rgba(80,60,160,.10);border-radius:20px;padding:12px 14px;margin:0 0 10px}\n.nextcard .nl{flex:none;font-size:12px;color:var(--sub);background:rgba(108,92,231,.1);color:var(--acc);border-radius:10px;padding:3px 8px;font-weight:600}\n.nextcard .nm{flex:1;min-width:0}\n.nextcard .nm b{display:block;font-size:16px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}\n.nextcard .nm span{display:block;font-size:12.5px;color:var(--sub)}\n.nextcard .nr{flex:none;font-size:13px;color:var(--sub)}\n.dock{position:fixed;z-index:30;left:50%;transform:translateX(-50%);bottom:calc(env(safe-area-inset-bottom) + 14px);width:min(508px,calc(100% - 32px));display:flex;align-items:flex-end;gap:8px;padding:8px;border-radius:28px;background:rgba(255,255,255,.78);-webkit-backdrop-filter:blur(20px);backdrop-filter:blur(20px);border:1px solid rgba(255,255,255,.9);box-shadow:0 10px 28px rgba(30,36,64,.18)}\n.dock .mic{flex:none;width:46px;height:46px;border:0;border-radius:23px;background:linear-gradient(135deg,#34D399,#3B82F6);font-size:20px;padding:0;cursor:pointer}\n.dock .mic.on{background:#EF4444;animation:pulse 1s infinite;color:#fff}\n.dock textarea{flex:1;border:0;background:transparent;resize:none;font-size:16px;line-height:1.4;padding:12px 4px;outline:none;max-height:96px;min-height:46px}\n.dock #aigo{flex:none;height:46px;border:0;border-radius:23px;padding:0 16px;font-size:15px;font-weight:600;color:#fff;cursor:pointer;white-space:nowrap}\n.dock #aigo.plus{background:#1E2440}\n.dock #aigo.go{background:linear-gradient(135deg,#6C5CE7,#C056E0)}\n.dock #aigo:disabled{opacity:.6}\n\n.nextcard b{color:var(--ink)}\n.dock textarea::placeholder{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}\n.nextcard{background:rgba(255,255,255,.45)!important;border:1px solid rgba(255,255,255,.8)!important;border-radius:14px!important;box-shadow:none!important;padding:12px 14px!important;margin:12px 0 2px!important}\n.nextcard+.tabs{margin-top:10px}\n.nextcard{min-height:50px;display:flex!important;align-items:center;white-space:nowrap;overflow:hidden}\n.nextcard b{margin:0 2px;overflow:hidden;text-overflow:ellipsis}\n\n#ptr{position:fixed;left:50%;top:calc(env(safe-area-inset-top) + 4px);transform:translateX(-50%);z-index:60;background:rgba(255,255,255,.92);color:#4B4FB8;font-size:14px;font-weight:600;padding:8px 16px;border-radius:18px;box-shadow:0 6px 18px rgba(30,36,64,.15);pointer-events:none;opacity:0;transition:opacity .15s}\nhtml,body{overscroll-behavior-y:contain}\n.ckbox{margin:10px 0 12px;padding:12px 14px;border-radius:14px;background:rgba(30,36,64,.05);font-size:14px;line-height:1.5}\n.ckbox.ok{background:rgba(34,197,94,.1)}.ckbox.bad{background:rgba(239,68,68,.1)}\n.ckh{font-weight:600}.ckl{margin-top:6px;white-space:pre-wrap;word-break:break-all}.ckl.ckg{color:#6b7280}\n.accrow{display:flex;justify-content:space-between;align-items:center;gap:8px;width:100%;margin-top:8px;padding:10px 12px;border:0;border-radius:12px;background:rgba(30,36,64,.05);color:var(--sub);font-size:14px;text-align:left;cursor:pointer}\n.accrow span{font-size:18px;opacity:.5}\n.acci{padding:10px 0;border-top:1px solid rgba(30,36,64,.08);font-size:14px;line-height:1.5}\n.acci:first-of-type{border-top:0}.acci.bad .acct{color:#DC2626}\n.acct{font-weight:600}.accd{color:var(--ink)}.accw{color:#6b7280;font-size:13px;word-break:break-all}\n.simtog{margin:-4px 0 12px;background:rgba(255,255,255,.5);border-radius:14px;padding:10px 12px}\n.scsteps{margin:14px 0;padding:12px 14px;border-radius:14px;background:rgba(30,36,64,.05);font-size:14px;line-height:1.65}\n.scsteps ol{margin:6px 0 10px;padding-left:20px}.scsteps ul{margin:4px 0;padding-left:18px}.scsteps li{margin:3px 0}\n.usetb{width:100%;border-collapse:collapse;margin-top:6px;font-size:13px;table-layout:fixed}\n.usetb th{text-align:left;font-weight:500;padding:5px 4px 5px 0;width:38%}\n.usetb td{padding:5px 2px;text-align:right;vertical-align:top}.usetb td span{color:#6b7280;font-size:12px}\n.usetb tr+tr{border-top:1px solid rgba(30,36,64,.07)}\n.row2>.f{min-width:0}.row2 input[type=time].field{min-width:0;width:100%;-webkit-appearance:none;appearance:none;box-sizing:border-box;display:block}\n.row2 input[type=time].field,.row2 select.field{height:50px;text-align:left}\n.plrows{display:flex;flex-direction:column;gap:8px;margin-top:10px}\n.plrow{display:flex;gap:8px;align-items:center}\n.plrow .field{min-width:0}\n.plrow .pld{flex:0 0 92px;height:46px}\n.plrow input.field{flex:1}\n.plrow .pln{flex:0 0 40px;font-size:14px;color:var(--sub,#667)}\n.plrow .x{flex:none;width:32px;height:32px;border-radius:16px;border:0;background:rgba(0,0,0,.06);cursor:pointer}\n.pldays{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px;margin-top:6px}\n.pldays>div{display:flex;justify-content:space-between;gap:6px;background:rgba(255,255,255,.7);border-radius:10px;padding:7px 10px;font-size:13px}\n.pldays>div span{color:#6B7090;white-space:nowrap}\n.pldays>div b{font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}\n.pldays>div.off b{color:#A0A4B8;font-weight:400}\n.acctx{min-width:0}\n.accbad{display:inline-block;margin-left:6px;color:#DC2626;font-weight:600}\n.acctag{font-size:12px;font-weight:500;color:#DC2626;background:rgba(220,38,38,.1);padding:2px 8px;border-radius:10px}\n.acclink{display:block;background:none;border:0;padding:4px 0 0;color:#6C5CE7;font-size:14px;cursor:pointer;flex:none}\n.accrw{display:flex;justify-content:space-between;align-items:flex-start;gap:10px}\n.krr{display:flex;align-items:center;gap:12px}\n.xflink{font-size:13px;color:var(--acc);text-decoration:none;opacity:.85;white-space:nowrap}\n\n.row3{display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px}\n.row3 .field{padding-left:8px;padding-right:4px;font-size:14px;width:100%}\n.sub3{font-size:12px;color:#6B7290;margin:0 0 4px 4px}\n.chk{display:flex;align-items:center;gap:8px;font-size:16px}\n.chk input{width:20px;height:20px}\n\n/* 新加的提醒：红框闪 6 下，之后保持红框 */\n.rem.newb{box-shadow:0 0 0 3px #F04438,0 10px 30px rgba(240,68,56,.25);animation:newb 1s ease-in-out 6}\n@keyframes newb{0%,100%{box-shadow:0 0 0 3px #F04438,0 10px 30px rgba(240,68,56,.3)}50%{box-shadow:0 0 0 3px rgba(240,68,56,.3),0 10px 30px rgba(240,68,56,0)}}\n.plb{margin-top:2px;white-space:pre-wrap}\n";
const APP_JS = "\"use strict\";\nconst $ = s => document.querySelector(s);\nconst app = $(\"#app\");\nconst esc = s => String(s ?? \"\").replace(/[&<>\"']/g, c => ({ \"&\": \"&amp;\", \"<\": \"&lt;\", \">\": \"&gt;\", '\"': \"&quot;\", \"'\": \"&#39;\" })[c]);\nconst WK = \"一二三四五六日\";\nconst DAY = 864e5;\nconst TOKENS = [[\"几号\", \"{几号}\"], [\"几月几日\", \"{月日}\"], [\"星期几\", \"{星期}\"], [\"几点\", \"{时间}\"], [\"农历日期\", \"{农历}\"], [\"还有几天\", \"{倒数}\"], [\"几岁\", \"{几岁}\"]];\nconst MODES = [[\"daily\", \"每天\"], [\"workday\", \"工作日\"], [\"weekly\", \"每周几\"], [\"every\", \"每隔几天\"], [\"monthly\", \"每月\"], [\"yearly\", \"每年\"], [\"dates\", \"指定日期\"]];\nconst everyName = n => n === 2 ? \"隔一天\" : `每 ${n} 天`;\nconst LM = [\"正\", \"二\", \"三\", \"四\", \"五\", \"六\", \"七\", \"八\", \"九\", \"十\", \"冬\", \"腊\"];\nconst LD = [\"初一\",\"初二\",\"初三\",\"初四\",\"初五\",\"初六\",\"初七\",\"初八\",\"初九\",\"初十\",\"十一\",\"十二\",\"十三\",\"十四\",\"十五\",\"十六\",\"十七\",\"十八\",\"十九\",\"二十\",\"廿一\",\"廿二\",\"廿三\",\"廿四\",\"廿五\",\"廿六\",\"廿七\",\"廿八\",\"廿九\",\"三十\"];\nconst PAL = { blue: [\"#E8EFFF\", \"#2F5BD3\"], orange: [\"#FFF1E6\", \"#C25E14\"], yellow: [\"#FFF8DB\", \"#8A6A00\"], pink: [\"#FDE7F3\", \"#B0306E\"], green: [\"#E5F6EE\", \"#1E7F50\"], purple: [\"#EFEAFF\", \"#6440C8\"] };\nconst ICONS = [\n  [/眼药|喝水|补水/, \"💧\", \"blue\"], [/药|降压|血糖|胰岛素/, \"💊\", \"orange\"], [/费|缴|还款|房租|账单/, \"⚡\", \"yellow\"],\n  [/生日|寿/, \"🎂\", \"pink\"], [/电话|视频|打给/, \"📞\", \"green\"], [/医院|复查|体检|看病|医生|挂号/, \"🏥\", \"purple\"],\n  [/饭|做菜|煮/, \"🍚\", \"orange\"], [/睡|午休/, \"🌙\", \"purple\"], [/走路|运动|锻炼|散步|跑步/, \"🚶\", \"green\"],\n  [/接|送|孩子|学校|放学/, \"🎒\", \"blue\"], [/祭|拜|烧香|上坟|清明/, \"🕯️\", \"yellow\"], [/节|过年|春节|中秋|端午/, \"🏮\", \"pink\"],\n];\nfunction lookOf(r, i) {\n  const t = (r.name || \"\") + \" \" + (r.text || \"\");\n  for (const [re, e, c] of ICONS) if (re.test(t)) return { e, c: PAL[c] };\n  const keys = Object.keys(PAL);\n  return { e: \"🔔\", c: PAL[keys[i % keys.length]] };\n}\nlet S = null, E = null, A = null, SEL = null;\nlet CURTAB = \"rem\";   // 每次打开页面都先显示「提醒」，切到生日只在这次有效\n\nfunction toast(msg, bad) {\n  const t = $(\"#toast\");\n  t.textContent = msg;\n  t.className = \"show\" + (bad ? \" bad\" : \"\");\n  clearTimeout(t._h);\n  t._h = setTimeout(() => (t.className = bad ? \"bad\" : \"\"), bad ? 4000 : 2200);\n}\n// 告诉服务器这是什么设备（屏幕大小、是不是从主屏幕图标打开、安卓型号），用来记打开记录\nlet DEVH = null;\nasync function devHeader() {\n  if (DEVH) return DEVH;\n  const h = { s: `${screen.width}x${screen.height}@${Math.round((devicePixelRatio || 1) * 10) / 10}`, pwa: (navigator.standalone || matchMedia(\"(display-mode: standalone)\").matches) ? 1 : 0, tp: navigator.maxTouchPoints || 0 };\n  try { if (navigator.userAgentData && navigator.userAgentData.getHighEntropyValues) { const v = await Promise.race([navigator.userAgentData.getHighEntropyValues([\"model\"]), new Promise(r => setTimeout(r, 300))]); if (v && v.model) h.model = v.model; } } catch {}\n  return (DEVH = encodeURIComponent(JSON.stringify(h)));\n}\nasync function api(path, data) {\n  const h = { \"x-tx-dev\": await devHeader() };\n  // 模拟开关（管理页里设）：看别人的页面时，服务器完全按他们本人处理\n  if (MODE === \"user\" && store(\"tx_sim\") !== \"0\") h[\"x-tx-sim\"] = \"1\";\n  const opt = data === undefined ? { headers: h } : { method: \"POST\", headers: { \"content-type\": \"application/json\", ...h }, body: JSON.stringify(data) };\n  let res, j;\n  try { res = await fetch(path, opt); j = await res.json(); } catch { throw new Error(\"网络不通，稍后再试\"); }\n  if (res.status === 401 && j.error === \"login\") { const e = new Error(\"login\"); e.login = true; throw e; }\n  if (!res.ok || j.error) throw new Error(j.error || \"出错了\");\n  return j;\n}\nfunction fail(e) { if (e.login) return (MODE === \"admin\" ? adminLogin() : userLogin()); toast(e.message, true); }\nfunction store(k, v) { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch { return null; } }\n\n/* ---------- 时间计算 ---------- */\nfunction midnight(ms) { return ms - ((ms + 8 * 3600e3) % DAY); }\nfunction nextRun(r, from) {\n  from = from || Date.now();\n  if (!r.times || !r.times.length) return null;\n  const base = midnight(from);\n  const times = [...r.times].sort();\n  for (let i = 0; i < 800; i++) {\n    const dm = base + i * DAY, p = localParts(dm);\n    if (!leadOf(r, p)) continue;\n    for (const t of times) {\n      const ms = dm + (+t.slice(0, 2)) * 3600e3 + (+t.slice(3)) * 60e3;\n      if (ms > from) return ms;\n    }\n  }\n  return null;\n}\nfunction relDay(ms) {\n  const d = Math.round((midnight(ms) - midnight(Date.now())) / DAY), p = localParts(ms);\n  if (d === 0) return \"今天\";\n  if (d === 1) return \"明天\";\n  if (d === 2) return \"后天\";\n  return `${p.m}月${p.d}日 周${WK[p.dow - 1]}`;\n}\nfunction leftText(ms) {\n  const m = Math.round((ms - Date.now()) / 60e3);\n  if (m < 60) return `还有 ${Math.max(1, m)} 分钟`;\n  if (m < 48 * 60) return `还有 ${Math.round(m / 60)} 小时`;\n  return `还有 ${Math.round(m / 1440)} 天`;\n}\nfunction datesText(dates) {\n  const now = localParts(Date.now());\n  const out = [];\n  let lastYM = \"\";\n  for (const s of [...dates].sort()) {\n    const [y, m, d] = s.split(\"-\").map(Number), ym = y + \"-\" + m;\n    out.push(ym === lastYM ? `${d}日` : `${y !== now.y ? y + \"年\" : \"\"}${m}月${d}日`);\n    lastYM = ym;\n  }\n  return out.join(\"、\");\n}\nfunction modeText(r) {\n  const pre = [\"monthly\", \"yearly\", \"dates\"].includes(r.mode) && r.pre > 0 ? ` · 提前${r.pre}天` : \"\";\n  return modeText0(r) + pre;\n}\nfunction modeText0(r) {\n  switch (r.mode) {\n    case \"daily\": return \"每天\";\n    case \"workday\": return \"工作日（周一到周五）\";\n    case \"weekly\": return r.days.length === 7 ? \"每天\" : \"每周\" + r.days.map(d => WK[d - 1]).join(\"、\");\n    case \"monthly\": return \"每月 \" + r.mdays.join(\"、\") + \" 号\";\n    case \"every\": return everyName(r.every | 0);\n    case \"dates\": return r.dcal === \"lunar\" ? lunarDatesText(r.dates) : datesText(r.dates);\n    case \"yearly\": return r.ycal === \"lunar\" ? `每年农历${LM[r.ym - 1]}月${LD[r.yd - 1]}` : `每年 ${r.ym}月${r.yd}日`;\n    case \"plan\": {\n      const a = planVal(r.plan, localParts(Date.now()).ymd), b = planVal(r.plan, localParts(Date.now() + DAY).ymd);\n      if (a || b) return `✨ 规律 · 今天 ${a || \"不提醒\"} · 明天 ${b || \"不提醒\"}`;\n      for (let d = 2; d < 400; d++) { const p = localParts(Date.now() + d * DAY), v = planVal(r.plan, p.ymd); if (v) return `✨ 规律 · 下次 ${p.m}月${p.d}日 ${v}`; }\n      return \"✨ 规律 · 已经没有要提醒的了\";\n    }\n  }\n  return \"\";\n}\n\n/* ======================= 用户页 ======================= */\nconst UB = \"/api/u/\" + CODE;\n/* ---------- 页面存在手机里（Service Worker），下次打开更快 ---------- */\nasync function dropShell() { try { if (window.caches) for (const k of await caches.keys()) if (/-shell$/.test(k)) await caches.delete(k); } catch {} }\n// 服务器换了新版本：先扔掉手机里存的旧页面再刷新（15 秒内只刷一次，免得来回刷）\nfunction freshReload() {\n  try { const t = Number(sessionStorage.getItem(\"fr\") || 0); if (Date.now() - t < 15000) return false; sessionStorage.setItem(\"fr\", String(Date.now())); } catch {}\n  dropShell().finally(() => location.reload());\n  return true;\n}\nif (MODE === \"user\" && \"serviceWorker\" in navigator) {\n  if (window.SWON) navigator.serviceWorker.register(\"/sw.js\", { scope: \"/u/\" }).catch(() => {});\n  else { navigator.serviceWorker.getRegistrations().then(rs => rs.forEach(r => r.unregister())).catch(() => {}); dropShell(); }\n}\nconst LAST_KEY = \"tx_last_\" + (window.CODE || \"\");\nfunction saveLast(j) { try { localStorage.setItem(LAST_KEY, JSON.stringify(j)); } catch {} }\nfunction readLast() { try { const c = JSON.parse(localStorage.getItem(LAST_KEY) || \"null\"); return c && c.v === window.APPV ? c : null; } catch { return null; } }\nfunction dropLast() { try { localStorage.removeItem(LAST_KEY); } catch {} }\nasync function userLoad(quiet, noAir) {\n  let j, fromLast = false;\n  // 刚打开：先画出上次的提醒（存在手机里的），新的拿回来再换上\n  if (!quiet && !S) { const c = readLast(); if (c && Array.isArray(c.reminders)) { try { S = c; fromLast = true; route(); } catch { S = null; fromLast = false; } } }\n  try { j = await api(UB); } catch (e) {\n    if (e.login) dropLast();\n    if (fromLast && !e.login) { toast(\"网络不通，先显示上次的提醒\", true); return; }\n    return quiet ? null : fail(e);\n  }\n  // 服务器上换了新版本，页面自动换成新的\n  if (j.v && window.APPV && j.v !== window.APPV && freshReload()) return;\n  S = j;\n  saveLast(j);\n  if ((quiet || fromLast) && (E || SEL || REC || document.querySelector(\".mask\"))) return;   // 正在编辑就先不动页面\n  const keepAir = noAir && AIR && !AIR.err;\n  route();\n  if (S.air && !keepAir) loadAir(quiet);\n}\n// 从后台切回来：刷新一下（超过 1 分钟才刷，免得来回切太频繁）\n// 每次回到这个页面（从快捷指令、别的 App 切回来）都马上刷新提醒；空气 1 分钟内不重复取\nlet LASTLOAD = Date.now(), LASTAIR = Date.now();\nfunction backRefresh() {\n  if (document.hidden || MODE !== \"user\" || Date.now() - LASTLOAD < 2000) return;\n  LASTLOAD = Date.now();\n  const air = Date.now() - LASTAIR > 60000;\n  if (air) LASTAIR = Date.now();\n  userLoad(true, !air);\n}\ndocument.addEventListener(\"visibilitychange\", backRefresh);\n// 页面一直开着的时候（比如在这个页面上叫 Siri 加了一条），每 15 秒看一眼，有变化才重画\nasync function pollOnce() {\n  const busy = () => E || SEL || REC || document.querySelector(\".mask\") || document.activeElement?.id === \"say\";\n  if (MODE !== \"user\" || document.hidden || !S || busy()) return;\n  let j;\n  try { j = await api(UB + \"?poll=1\"); } catch { return; }\n  if (j.v && window.APPV && j.v !== window.APPV && freshReload()) return;\n  if (busy() || JSON.stringify(j.reminders) === JSON.stringify(S.reminders)) return;\n  const old = new Set(S.reminders.map(r => r.id)), added = j.reminders.find(r => !old.has(r.id));\n  S = j;\n  if (added) { CURTAB = added.kind === \"bday\" ? \"bday\" : \"rem\"; window.__hl = added.id; }\n  renderList();\n  if (added) toast(`✅ 新加了一条：${added.kind === \"bday\" ? added.who + \"的生日\" : added.name}`);\n}\nsetInterval(pollOnce, 15000);\n// 页面开着时运行快捷指令/叫 Siri：页面会短暂失去焦点或被遮住，回来后提醒往往还在加，\n// 所以接下来 2、5、9、14 秒各再看一眼，加好就马上出现\nlet BURST = [];\nfunction burst() {\n  BURST.forEach(clearTimeout);\n  BURST = [2000, 5000, 9000, 14000, 22000, 35000, 50000, 70000].map(t => setTimeout(pollOnce, t));\n}\naddEventListener(\"blur\", burst);\naddEventListener(\"focus\", burst);\ndocument.addEventListener(\"visibilitychange\", () => { if (!document.hidden) burst(); });\naddEventListener(\"pageshow\", e => { if (e.persisted) backRefresh(); });\n// 快捷指令最后「打开 URL」时在链接后面加 #refresh：页面马上刷新（加完把 #refresh 去掉，下次还能再触发）\nfunction hashRefresh() {\n  if (!/^#refresh/i.test(location.hash)) return;\n  history.replaceState(null, \"\", location.pathname + location.search);\n  if (MODE === \"user\" && S) {\n    // 从快捷指令跳回来：不管停在哪个页面（改提醒、多选、弹窗），都回到列表看刚加的\n    E = null; SEL = null; document.querySelectorAll(\".mask\").forEach(m => m.remove());\n    LASTLOAD = Date.now(); userLoad(false, true); burst();\n  }\n}\naddEventListener(\"hashchange\", hashRefresh);\naddEventListener(\"load\", () => { if (/^#refresh/i.test(location.hash)) history.replaceState(null, \"\", location.pathname + location.search); });\naddEventListener(\"focus\", backRefresh);\n// 下拉刷新：在页面最上面往下拉，松手就重新载入\n(function pullToRefresh() {\n  let y0 = null, dy = 0, el = null;\n  const ok = e => !(E || SEL || REC || document.querySelector(\".mask\")) && (document.scrollingElement || document.documentElement).scrollTop <= 0 && !e.target.closest(\"textarea,input,select,.dock,.selbar\");\n  addEventListener(\"touchstart\", e => { if (e.touches.length === 1 && ok(e)) { y0 = e.touches[0].clientY; dy = 0; } else y0 = null; }, { passive: true });\n  addEventListener(\"touchmove\", e => {\n    if (y0 == null) return;\n    dy = e.touches[0].clientY - y0;\n    if (dy <= 0) { if (el) el.style.opacity = 0; return; }\n    if (!el) { el = document.createElement(\"div\"); el.id = \"ptr\"; document.body.appendChild(el); }\n    const d = Math.min(dy * 0.5, 90);\n    el.style.opacity = Math.min(1, d / 40);\n    el.style.transform = `translateX(-50%) translateY(${d}px)`;\n    el.textContent = d >= 60 ? \"↻ 松手刷新\" : \"↓ 下拉刷新\";\n  }, { passive: true });\n  addEventListener(\"touchend\", () => {\n    if (y0 == null) return;\n    const go = Math.min(dy * 0.5, 90) >= 60;\n    y0 = null;\n    if (!el) return;\n    if (go) { el.textContent = \"刷新中…\"; setTimeout(() => location.reload(), 150); }\n    else { el.style.opacity = 0; el.style.transform = \"translateX(-50%) translateY(0)\"; }\n  });\n})();\nlet AIR = null, AIRBUSY = false;\nconst AIRK = [[\"co2\", \"CO₂\", \"ppm\"], [\"pm25\", \"PM2.5\", \"\"], [\"temp\", \"温度\", \"°\"], [\"hum\", \"湿度\", \"%\"], [\"tvoc\", \"TVOC\", \"\"]];\nfunction airLv(k, v) {\n  if (v == null) return [\"--\", \"#9097B0\"];\n  const G = \"#1E9E62\", Y = \"#C98A00\", O = \"#E0601F\", R = \"#D6453D\", B = \"#2F6BEA\";\n  if (k === \"co2\") return v <= 800 ? [\"清新\", G] : v <= 1000 ? [\"正常\", G] : v <= 1500 ? [\"该通风了\", O] : [\"很闷\", R];\n  if (k === \"pm25\") return v <= 35 ? [\"优\", G] : v <= 75 ? [\"良\", Y] : v <= 115 ? [\"轻度污染\", O] : [\"污染\", R];\n  if (k === \"tvoc\") return v <= 300 ? [\"优\", G] : v <= 600 ? [\"良\", Y] : v <= 1000 ? [\"偏高\", O] : [\"超标\", R];\n  if (k === \"hum\") return v < 35 ? [\"偏干\", O] : v <= 70 ? [\"舒适\", G] : [\"潮湿\", B];\n  if (k === \"temp\") return v < 16 ? [\"偏冷\", B] : v <= 28 ? [\"舒适\", G] : [\"偏热\", O];\n  return [\"\", \"#9097B0\"];\n}\nfunction airHtml() {\n  const head = t => `<div class=\"ahd\"><span>🏠 家里空气</span><span class=\"ast\">${t}</span></div>`;\n  if (!AIR) return head(AIRBUSY ? \"正在取…\" : \"点一下取数据\") + `<div class=\"agrid dim\">${AIRK.map(([, n]) => `<div><b>--</b><i>${n}</i></div>`).join(\"\")}</div>`;\n  if (AIR.err) return head(AIRBUSY ? \"正在取…\" : \"取不到 · 点一下重试\") + `<div class=\"aerr\">${esc(AIR.err)}</div>`;\n  const n = AIR.now || {};\n  if (!n.online) return head(AIRBUSY ? \"正在取…\" : \"点一下刷新\") + `<div class=\"aerr\">传感器连不上，看看大金有没有通电</div>`;\n  const ago = Math.max(0, Math.round((Date.now() - (n.at ? n.at * 1000 : AIR.at)) / 1000));\n  const t = AIRBUSY ? \"正在取…\" : (ago < 60 ? `${ago} 秒前` : `${Math.round(ago / 60)} 分钟前`) + \" · 点一下刷新\";\n  return head(t) + `<div class=\"agrid\">${AIRK.map(([k, nm, u]) => { const v = n[k], [lv, c] = airLv(k, v);\n    return `<div><b style=\"color:${c}\">${v == null ? \"--\" : (k === \"temp\" || k === \"hum\" ? v : Math.round(v))}<small>${u}</small></b><i>${nm} · ${lv}</i></div>`; }).join(\"\")}</div>`;\n}\nasync function loadAir(force) {\n  if (AIRBUSY) return;\n  AIRBUSY = true;\n  const el = () => $(\"#air\");\n  if (el()) el().innerHTML = airHtml();\n  try { AIR = await api(UB + \"/air\", { force: !!force }); } catch (e) { if (e.login) return fail(e); AIR = { err: e.message }; }\n  AIRBUSY = false;\n  if (el()) el().innerHTML = airHtml();\n}\nfunction userLogin() {\n  app.innerHTML = `<div class=\"login\"><img class=\"ic\" src=\"/icon180.png\" alt=\"\"><h1>定时提醒</h1>\n    <div class=\"kicker\">第一次打开要输一次密码，以后就不用了</div>\n    <input id=\"pw\" class=\"field\" type=\"password\" placeholder=\"输入密码\" autocomplete=\"current-password\">\n    <button class=\"btn pri\" id=\"go\">进入</button></div>`;\n  const go = async () => {\n    try { await api(UB + \"/login\", { pass: $(\"#pw\").value }); } catch (e) { return toast(e.message, true); }\n    try { S = await api(UB); route(); }\n    catch (e) { toast(e.login ? \"密码对了，但浏览器没保存登录状态。请确认地址是 https:// 开头，并允许这个网站的 Cookie\" : e.message, true); }\n  };\n  $(\"#go\").onclick = go;\n  $(\"#pw\").addEventListener(\"keydown\", e => { if (e.key === \"Enter\" && !e.isComposing) go(); });\n}\nfunction route() {\n  if (!S) return;\n  if (location.hash === \"#edit\" && E) renderEdit(); else { E = null; renderList(); }\n}\nwindow.addEventListener(\"hashchange\", route);\n\nfunction chNames(r) {\n  const n = r.to.map(id => S.channels.find(c => c.id === id)?.name).filter(Boolean);\n  return n.length ? n.join(\"、\") : \"（没有推送对象）\";\n}\nfunction homeTip() {\n  if (S.admin || store(\"tx_tip\") || matchMedia(\"(display-mode: standalone)\").matches || navigator.standalone) return \"\";\n  const ua = navigator.userAgent;\n  let t;\n  if (/MicroMessenger/i.test(ua)) t = \"在微信里打开的：点右上角「···」→「在浏览器打开」，再把它添加到主屏幕，以后点图标就能用。\";\n  else if (/iPhone|iPad/i.test(ua)) t = \"加到主屏幕更方便：点 Safari 底部的「分享」按钮 →「添加到主屏幕」。\";\n  else t = \"加到主屏幕更方便：点浏览器菜单 →「添加到主屏幕」。\";\n  return `<div class=\"tip\"><div style=\"flex:1\">${t}</div><button id=\"tipx\" aria-label=\"关闭\">✕</button></div>`;\n}\nfunction relNext(ms) {\n  const d = Math.round((midnight(ms) - midnight(Date.now())) / DAY), p = localParts(ms);\n  if (d === 0) return `今天 · ${leftText(ms).replace(\"还有 \", \"\")}后`;\n  if (d === 1) return `明天 ${p.hm}`;\n  if (d === 2) return `后天 ${p.hm}`;\n  return d < 60 ? `${p.m}月${p.d}日 · ${d} 天后` : `${p.y !== localParts(Date.now()).y ? p.y + \"年\" : \"\"}${p.m}月${p.d}日`;\n}\n// 列表上的小标志：这条是 AI 认的、程序认的，还是手动填的（方便排查）\nfunction byBadge(r) {\n  if (r.by === \"ai\") return `<span class=\"byb ai\">AI</span>`;\n  if (r.by === \"quick\") return `<span class=\"byb qk\">程序</span>`;\n  if (r.by === \"hand\") return `<span class=\"byb hd\">手填</span>`;\n  return \"\";\n}\nfunction byText(r) {\n  if (r.by === \"ai\") return `这条是 AI 理解加的${r.byM ? \"（\" + r.byM + \"）\" : \"\"}`;\n  if (r.by === \"quick\") return \"这条是程序直接认的，没用 AI\";\n  if (r.by === \"hand\") return \"这条是手动填的\";\n  return \"\";\n}\n// 新加的提醒：这次打开排在最上面、红框闪烁；离开页面再进来，就按时间排回原位\n// （「新」= 这台手机上次离开页面时还没有的，网页加的、快捷指令加的、别的手机加的都算）\nconst FRESH = new Set(), KNOWN_KEY = \"tx_known_\" + (window.CODE || \"\");\nfunction readKnown() { try { const a = JSON.parse(localStorage.getItem(KNOWN_KEY) || \"null\"); return Array.isArray(a) ? new Set(a) : null; } catch { return null; } }\nfunction saveKnown() { if (!S || !Array.isArray(S.reminders)) return; try { localStorage.setItem(KNOWN_KEY, JSON.stringify(S.reminders.map(r => r.id))); } catch {} }\nfunction settleFresh() { if (MODE !== \"user\" || !S || !Array.isArray(S.reminders)) return; saveKnown(); FRESH.clear(); }\ndocument.addEventListener(\"visibilitychange\", () => { if (document.hidden) settleFresh(); });\naddEventListener(\"pagehide\", settleFresh);\nfunction renderList() {\n  const now = Date.now(), tp = localParts(now), L = lunarOf(tp.y, tp.m, tp.d), ln = L ? lunarName(L) : null;\n  const TAB = CURTAB;\n  const known = readKnown();\n  if (!known) saveKnown();   // 第一次用：现有的都不算新\n  else for (const r of S.reminders) if (!known.has(r.id)) FRESH.add(r.id);\n  // 只框最新加的那一条（加了好几条时，其他的照常按时间排）\n  const NEWEST = S.reminders.filter(r => FRESH.has(r.id)).reduce((a, r) => !a || (r.at || 0) >= (a.at || 0) ? r : a, null)?.id;\n  const all = S.reminders.map(r => ({ r, nx: r.on !== false ? nextRun(r, now) : null }));\n  const rs = all.filter(x => (x.r.kind === \"bday\") === (TAB === \"bday\"));\n  rs.sort((a, b) => (b.r.id === NEWEST) - (a.r.id === NEWEST) || (a.r.on === false) - (b.r.on === false) || (a.nx ?? 9e15) - (b.nx ?? 9e15));\n  const next = [...all].filter(x => x.nx).sort((a, b) => a.nx - b.nx)[0];\n  const MARK = next && next.r.id;   // 白框：下一条要发的\n  const nb = all.filter(x => x.r.kind === \"bday\").length, nr = all.length - nb;\n  app.innerHTML = `\n    ${homeTip()}\n    <div class=\"kicker krow\"><span>${tp.m}月${tp.d}日 星期${WK[tp.dow - 1]}${ln ? ` · 农历${ln.m}${ln.d}` : \"\"}</span>${S.admin ? `<span class=\"krr\"><a class=\"xflink\" id=\"xfer\" href=\"#\">⇅ 导出导入</a><a class=\"admlink\" href=\"/admin\" title=\"管理页\">⚙︎</a></span>` : \"\"}</div>\n    <h1>${esc(S.name)}的提醒</h1>\n    ${S.air ? `<div class=\"aircard\" id=\"air\">${airHtml()}</div>` : \"\"}\n    ${next ? nextCard(next) : \"\"}\n    <div class=\"tabs\"><button data-tab=\"rem\" class=\"${TAB === \"rem\" ? \"on\" : \"\"}\">⏰ 提醒 ${nr}</button><button data-tab=\"bday\" class=\"${TAB === \"bday\" ? \"on\" : \"\"}\">🎂 生日 ${nb}</button></div>\n    ${rs.length ? (SEL ? `<div class=\"lhd\"><span>已选 ${[...SEL].filter(id => rs.some(x => x.r.id === id)).length} 条</span><button class=\"link\" id=\"selall\">${rs.every(x => SEL.has(x.r.id)) ? \"全不选\" : \"全选\"}</button></div>`\n      : `<div class=\"lhd\"><span>向左滑可以删除，点开可以修改</span><button class=\"link\" id=\"selm\">${canSync() && TAB === \"bday\" ? \"多选 · 同步\" : \"多选\"}</button></div>`) : \"\"}\n    ${TAB === \"bday\" ? (rs.length ? rs.map(x => bdayCard(x, now)).join(\"\") : `<div class=\"empty card\"><div style=\"font-size:44px\">🎂</div>还没有生日<br>加上后，到日子前几天会每天提醒</div>`) :\n    rs.length ? rs.map(({ r, nx }, i) => {\n      const off = r.on === false, past = !off && !nx, lk = lookOf(r, i);\n      const dd = nx ? Math.round((midnight(nx) - midnight(now)) / DAY) : 0;\n      const rel = !nx ? \"\" : dd <= 2 ? relNext(nx) : r.mode === \"yearly\" ? relNext(nx) + (dd < 100 ? ` · ${dd} 天后` : \"\") : `${dd} 天后`;\n      const when = esc(modeText(r)) + (off ? \" · 已暂停\" : past ? \" · 已过期\" : [\"dates\", \"yearly\", \"monthly\", \"weekly\", \"every\"].includes(r.mode) || dd === 0 ? \" · \" + rel : \"\");\n      const t0 = nx ? localParts(nx).hm : r.times[0], others = r.times.filter(t => t !== t0);\n      const isNext = r.id === MARK;\n      return `<div class=\"rw\" data-id=\"${r.id}\"><button class=\"rdel\" data-del=\"${r.id}\">删除</button>\n        <div class=\"rem ${off || past ? \"off\" : \"\"} ${isNext ? \"nx\" : \"\"} ${r.id === NEWEST ? \"newb\" : \"\"}\">\n          <div class=\"ico\" style=\"background:linear-gradient(135deg,#fff,${lk.c[0]})\">${lk.e}</div>\n          <div class=\"mid\"><div class=\"title\"><span class=\"tt\">${esc(r.name || r.text.slice(0, 40))}</span>${byBadge(r)}</div><div class=\"when\" style=\"color:${lk.c[1]}\">${when}</div></div>\n          <div class=\"tm\"><div class=\"time\">${t0}</div>${others.length ? `<div class=\"more\">${others.length === 1 ? \"+\" + others[0] : \"+\" + others.length + \" 个时间\"}</div>` : \"\"}</div>\n          <button class=\"sw ${!off ? \"on\" : \"\"}\" data-sw=\"${r.id}\" aria-label=\"开关\"></button></div></div>`;\n    }).join(\"\") : `<div class=\"empty card\"><div style=\"font-size:44px\">🔔</div>还没有提醒<br>点下面的按钮加一条</div>`}\n    ${SEL ? `<div class=\"selbar\">${canSync() && TAB === \"bday\" ? `<button id=\"sels\" class=\"sync\">同步给…</button>` : \"\"}<button id=\"selx\">取消</button><button id=\"selon\" class=\"onb\">打开</button><button id=\"seloff\">关闭</button><button id=\"seld\" class=\"danger\">删除（${[...SEL].filter(id => rs.some(x => x.r.id === id)).length}）</button></div>`\n      : `<div class=\"dock\"><button id=\"mic\" class=\"mic\" aria-label=\"说话\">🎤</button><textarea id=\"say\" rows=\"1\" maxlength=\"300\" placeholder=\"${TAB === \"bday\" ? \"说一句，加个生日\" : \"说一句，或打字加提醒\"}\"></textarea><button id=\"aigo\"></button></div>`}`;\n  const ac = $(\"#air\");\n  if (ac) ac.onclick = () => loadAir(true);\n\n\n  if ($(\"#selm\")) $(\"#selm\").onclick = () => { SEL = new Set(); renderList(); };\n  if ($(\"#selx\")) $(\"#selx\").onclick = () => { SEL = null; renderList(); };\n  if ($(\"#selall\")) $(\"#selall\").onclick = () => { const all = rs.every(x => SEL.has(x.r.id)); rs.forEach(x => all ? SEL.delete(x.r.id) : SEL.add(x.r.id)); renderList(); };\n  if ($(\"#seld\")) $(\"#seld\").onclick = async () => {\n    const ids = [...SEL].filter(id => rs.some(x => x.r.id === id));\n    if (!ids.length) return toast(\"先点选要删的\");\n    if (!confirm(`删除选中的 ${ids.length} 条？删了找不回来。`)) return;\n    try { const j = await api(UB + \"/delmany\", { ids }); S.reminders = j.reminders; SEL = null; renderList(); toast(`已删除 ${ids.length} 条`); } catch (e) { fail(e); }\n  };\n  const setMany = async on => {\n    const ids = [...SEL].filter(id => rs.some(x => x.r.id === id));\n    if (!ids.length) return toast(on ? \"先点选要打开的\" : \"先点选要关闭的\");\n    try {\n      const j = await api(UB + \"/onmany\", { ids, on });\n      S.reminders = j.reminders; SEL = null; renderList();\n      toast(j.n ? (on ? `已打开 ${j.n} 条` : `已关闭 ${j.n} 条`) : (on ? \"选中的本来就都开着\" : \"选中的本来就都关着\"));\n    } catch (e) { fail(e); }\n  };\n  if ($(\"#selon\")) $(\"#selon\").onclick = () => setMany(true);\n  if ($(\"#seloff\")) $(\"#seloff\").onclick = () => setMany(false);\n  if ($(\"#sels\")) $(\"#sels\").onclick = () => {\n    const ids = [...SEL].filter(id => rs.some(x => x.r.id === id));\n    if (!ids.length) return toast(\"先点选要同步的生日\");\n    syncSheet(ids);\n  };\n  if (SEL) app.querySelectorAll(\".rw\").forEach(rw => { if (SEL.has(rw.dataset.id)) rw.querySelector(\".rem\").classList.add(\"picked\"); });\n  app.querySelectorAll(\"[data-tab]\").forEach(b => (b.onclick = () => { CURTAB = b.dataset.tab === \"bday\" ? \"bday\" : \"rem\"; if (SEL) SEL = new Set(); renderList(); }));\n  if (window.__hl) { const el = app.querySelector(`.rw[data-id=\"${window.__hl}\"] .rem`); if (el) el.scrollIntoView({ block: \"center\" }); window.__hl = null; }\n  const say = $(\"#say\");\n  if (say) {\n    say.value = store(\"tx_say\") || \"\";\n    const grow = () => { say.style.height = \"auto\"; say.style.height = Math.min(say.scrollHeight, 96) + \"px\"; };\n    say.oninput = () => { store(\"tx_say\", say.value); grow(); aigoLabel(); };\n    grow(); aigoLabel();\n    $(\"#aigo\").onclick = () => (REC || say.value.trim() ? runAI() : TAB === \"bday\" ? openBday(null) : openEdit(null));\n    $(\"#mic\").onclick = () => (REC ? stopRec() : startRec());\n  }\n  const xf = $(\"#xfer\");\n  if (xf) xf.onclick = e => { e.preventDefault(); xferSheet(); };\n  const tx = $(\"#tipx\");\n  if (tx) tx.onclick = () => { store(\"tx_tip\", \"1\"); renderList(); };\n  app.querySelectorAll(\".rw\").forEach(rw => {\n    const el = rw.querySelector(\".rem\");\n    let sx = null, sy = 0, base = 0, dx = 0, moved = false, skip = false;\n    el.addEventListener(\"pointerdown\", e => { if (SEL || e.target.closest(\"[data-sw]\")) return; sx = e.clientX; sy = e.clientY; dx = 0; moved = false; base = rw.classList.contains(\"open\") ? -88 : 0; });\n    el.addEventListener(\"pointermove\", e => {\n      if (sx === null) return;\n      dx = e.clientX - sx;\n      if (!moved && Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(e.clientY - sy)) {\n        moved = true; rw.classList.add(\"drag\");\n        try { el.setPointerCapture(e.pointerId); } catch {}\n        app.querySelectorAll(\".rw.open\").forEach(o => o !== rw && o.classList.remove(\"open\"));\n      }\n      if (moved) el.style.transform = `translateX(${Math.max(-110, Math.min(0, base + dx))}px)`;\n    });\n    const up = () => {\n      if (sx === null) return;\n      sx = null;\n      if (moved) { skip = true; rw.classList.remove(\"drag\"); el.style.transform = \"\"; rw.classList.toggle(\"open\", base + dx < -44); }\n    };\n    el.addEventListener(\"pointerup\", up);\n    el.addEventListener(\"pointercancel\", up);\n    el.addEventListener(\"click\", e => {\n      if (skip) { skip = false; return; }\n      if (SEL) { const id = rw.dataset.id; SEL.has(id) ? SEL.delete(id) : SEL.add(id); renderList(); return; }\n      const sw = e.target.closest(\"[data-sw]\");\n      if (sw) return toggle(sw.dataset.sw, !sw.classList.contains(\"on\"));\n      if (rw.classList.contains(\"open\")) return rw.classList.remove(\"open\");\n      if (app.querySelector(\".rw.open\")) { app.querySelectorAll(\".rw.open\").forEach(o => o.classList.remove(\"open\")); return; }\n      const r0 = S.reminders.find(r => r.id === rw.dataset.id);\n      r0 && r0.kind === \"bday\" ? openBday(r0) : openEdit(r0);\n    });\n    rw.querySelector(\"[data-del]\").onclick = () => delRem(S.reminders.find(r => r.id === rw.dataset.id));\n  });\n}\nfunction aigoLabel(busy) {\n  const b = $(\"#aigo\"), say = $(\"#say\");\n  if (!b) return;\n  const tab = CURTAB;\n  const has = REC || (say && say.value.trim());\n  b.disabled = !!busy;\n  b.className = has || busy ? \"go\" : \"plus\";\n  b.textContent = busy ? \"理解中…\" : has ? \"✨ 加好\" : tab === \"bday\" ? \"＋ 生日\" : \"＋ 提醒\";\n}\nasync function runAI(heard) {\n  if (REC) { stopRec(); return; }   // 正在听：先停下，听完会自动接着加\n  const say = $(\"#say\"), b = $(\"#aigo\");\n  const v = (say ? say.value : \"\").trim();\n  if (!v) { if (say) say.focus(); return toast(\"先说一句话或打字，比如：每天早上 8 点提醒吃药\"); }\n  aigoLabel(true);\n  let d = null;\n  try {\n    const jj = await api(UB + \"/ai\", { say: v });\n    d = jj.draft;\n    const by = /快速/.test(jj.model || \"\") ? \"程序直接认的，没用 AI\" : \"AI：\" + String(jj.model || \"\").replace(\"@cf/\", \"\");\n    if (!d.to || !d.to.length) {\n      const last = (store(\"tx_to_\" + CODE) || \"\").split(\",\").filter(id => S.channels.some(c => c.id === id));\n      d.to = last.length ? last : S.channels.length ? [S.channels[0].id] : [];\n    }\n    if (d.kind === \"bday\") { d.mode = \"yearly\"; d.name = (d.who || \"\") + \"生日\"; if (!d.text) d.text = \"{倒数}是{谁}{几岁}生日啵 🎂\"; }\n    if (d.mode === \"plan\") {\n      store(\"tx_say\", \"\"); if (say) say.value = \"\";\n      aigoLabel(false);\n      openEdit(null, d);\n      setTimeout(() => toast(`✨ ${by} 写好了规律，看下面「接下来会这样提醒」，没问题就点保存`), 300);\n      return;\n    }\n    const before = new Set(S.reminders.map(r => r.id));\n    const j = await api(UB + \"/save\", { r: d });\n    S.reminders = j.reminders;\n    const added = j.reminders.find(r => !before.has(r.id));\n    store(\"tx_say\", \"\");\n    if (say) say.value = \"\";\n    CURTAB = d.kind === \"bday\" ? \"bday\" : \"rem\";\n    window.__hl = added && added.id;\n    renderList();\n    const what = added ? (added.kind === \"bday\" ? `${added.who}的生日 · ${bdayDate(added)}${added.pre ? \" · 提前\" + added.pre + \"天\" : \"\"}` : `${added.name || \"\"} · ${modeText(added)} ${added.times.join(\" \")}`) : \"\";\n    toast((heard ? `听到：「${v}」\\n` : \"\") + `✅ 加好了：${what}\\n（${by}）不对的话点它修改，或向左滑删除`);\n  } catch (err) {\n    if (d) { openEdit(null, d); setTimeout(() => toast(\"AI 填的不完整：\" + err.message + \"\\n补一下再保存\", true), 300); }\n    else fail(err);\n  }\n  aigoLabel(false);\n}\n/* ---------- 语音：iPhone 先用系统自带听写，不行再录音上传 ---------- */\nlet REC = null, NOSR = false;\nconst MIC = { stream: null, idle: 0 };\nfunction stopMic() { clearTimeout(MIC.idle); if (MIC.stream) { MIC.stream.getTracks().forEach(t => t.stop()); MIC.stream = null; } }\ndocument.addEventListener(\"visibilitychange\", () => { if (document.hidden && !REC) stopMic(); });\nfunction micUI(on, busy) {\n  const m = $(\"#mic\"), say = $(\"#say\");\n  if (m) { m.classList.toggle(\"on\", !!on); m.textContent = busy ? \"⏳\" : on ? \"■\" : \"🎤\"; m.disabled = !!busy; }\n  if (say) say.placeholder = on ? (REC && REC.mr ? \"🔴 正在录音 0 秒…\" : \"正在听…说完点加好\") : busy ? \"⏳ 正在转成文字…\" : CURTAB === \"bday\" ? \"说一句，加个生日\" : \"说一句，或打字加提醒\";\n  aigoLabel(busy);\n}\nfunction startRec() {\n  if (REC && REC.mr && REC.mr.state === \"inactive\") REC = null;\n  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;\n  // 填了智谱：直接录音交给智谱听写（iPhone 自带听写在网页里经常只能用一次）\n  if (SR && !NOSR && S.asr !== \"zhipu\") return startSR(SR);\n  return startMR();\n}\nlet LASTSR = null;\nfunction startSR(SR) {\n  if (LASTSR) { try { LASTSR.abort(); } catch {} LASTSR = null; }\n  const say = $(\"#say\"), r = new SR();\n  LASTSR = r;\n  let fin = \"\", got = false, fellBack = false, started = false, done = false;\n  r.lang = \"zh-CN\"; r.interimResults = true; r.continuous = true;\n  r.onstart = r.onaudiostart = r.onsoundstart = () => { started = true; };\n  r.onresult = e => {\n    let mid = \"\";\n    for (let i = e.resultIndex; i < e.results.length; i++) { const t = e.results[i][0].transcript; if (e.results[i].isFinal) fin += t; else mid += t; }\n    got = true; started = true;\n    if (say) say.value = (fin + mid).trim();\n  };\n  r.onerror = e => {\n    if (e.error === \"not-allowed\") { done = true; cleanup(); toast(\"没有麦克风或语音识别权限：到 设置 → Safari（或这个 App）里允许麦克风和语音识别\", true); return; }\n    if (!got && [\"network\", \"service-not-allowed\", \"audio-capture\", \"language-not-supported\"].includes(e.error)) { NOSR = true; fellBack = true; }\n  };\n  const cleanup = () => {\n    if (REC && REC.sr === r) { clearTimeout(REC.timer); clearTimeout(REC.watch); clearTimeout(REC.kill); REC = null; }\n    if (LASTSR === r) LASTSR = null;\n    micUI(false);\n  };\n  const finish = () => {\n    if (done) return;\n    done = true;\n    cleanup();\n    if (fellBack) return startMR();\n    const v = say ? say.value.trim() : \"\";\n    if (v) runAI(true); else toast(\"没听到声音，再点 🎤 说一次\", true);\n  };\n  r.onend = finish;\n  try { r.start(); } catch { NOSR = true; LASTSR = null; return startMR(); }\n  if (say) say.value = \"\";\n  REC = {\n    sr: r, finish,\n    timer: setTimeout(stopRec, 30000),\n    // iPhone 有时第二次点没反应：3 秒还没开始就换成录音上传\n    watch: setTimeout(() => { if (!started && !got && !done) { NOSR = true; fellBack = true; try { r.abort(); } catch {} finish(); } }, 3000),\n  };\n  micUI(true);\n}\nasync function startMR() {\n  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.MediaRecorder) return toast(\"这个浏览器不能录音，可以点输入框，用键盘上的话筒说\", true);\n  if (REC) return;\n  stopMic();\n  // 每次都重新开麦克风、用完马上关：iPhone 上同一个麦克风录第二次会录不到声音\n  let stream;\n  try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }); }\n  catch { return toast(\"没有麦克风权限。点地址栏左边的「大小」或设置，允许这个网站用麦克风\", true); }\n  MIC.stream = stream;\n  let mr;\n  try { mr = new MediaRecorder(stream); }\n  catch { stopMic(); return toast(\"录音没开起来，再点一次 🎤\", true); }\n  const chunks = [];\n  mr.ondataavailable = e => e.data && e.data.size && chunks.push(e.data);\n  mr.onstop = () => {\n    stopMic();   // 马上关麦克风，灵动岛的话筒也会消失\n    sendVoice(new Blob(chunks, { type: mr.mimeType || \"audio/mp4\" }));\n  };\n  mr.onerror = () => { stopMic(); };\n  try { mr.start(); } catch { stopMic(); return toast(\"录音没开起来，再点一次 🎤\", true); }\n  REC = { mr, t0: Date.now(), timer: setTimeout(stopRec, 30000) };\n  // 录音时没法边说边出字：输入框里显示已经录了几秒\n  REC.tick = setInterval(() => {\n    const say = $(\"#say\"), sec = Math.floor((Date.now() - REC.t0) / 1000);\n    if (say && REC && REC.mr === mr) say.placeholder = `🔴 正在录音 ${sec} 秒…`;\n  }, 250);\n  const say = $(\"#say\");\n  if (say) say.value = \"\";\n  micUI(true);\n}\nfunction stopRec() {\n  if (!REC) return;\n  clearTimeout(REC.timer);\n  const r = REC;\n  if (r.sr) {\n    try { r.sr.stop(); } catch {}\n    // 有的手机停了也不回调：1.5 秒后自己收尾\n    clearTimeout(r.kill);\n    r.kill = setTimeout(() => { try { r.sr.abort(); } catch {} r.finish(); }, 1500);\n    return;\n  }\n  REC = null;\n  clearInterval(r.tick);\n  if (r.mr.state !== \"inactive\") r.mr.stop(); else stopMic();\n  micUI(false, true);\n}\nasync function toWav16k(blob) {\n  const AC = window.AudioContext || window.webkitAudioContext, ctx = new AC();\n  const ab = await blob.arrayBuffer();\n  const buf = await new Promise((res, rej) => { const p = ctx.decodeAudioData(ab, res, rej); if (p && p.then) p.then(res, rej); });\n  try { ctx.close(); } catch {}\n  const len = Math.max(1, Math.ceil(buf.duration * 16000));\n  const OC = window.OfflineAudioContext || window.webkitOfflineAudioContext, off = new OC(1, len, 16000);\n  const src = off.createBufferSource(); src.buffer = buf; src.connect(off.destination); src.start(0);\n  const out = await off.startRendering(), pcm = out.getChannelData(0);\n  const dv = new DataView(new ArrayBuffer(44 + pcm.length * 2)), w = (o, str) => [...str].forEach((c, i) => dv.setUint8(o + i, c.charCodeAt(0)));\n  w(0, \"RIFF\"); dv.setUint32(4, 36 + pcm.length * 2, true); w(8, \"WAVE\"); w(12, \"fmt \"); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);\n  dv.setUint32(24, 16000, true); dv.setUint32(28, 32000, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true); w(36, \"data\"); dv.setUint32(40, pcm.length * 2, true);\n  for (let i = 0; i < pcm.length; i++) { const v = Math.max(-1, Math.min(1, pcm[i])); dv.setInt16(44 + i * 2, v < 0 ? v * 0x8000 : v * 0x7fff, true); }\n  const u8 = new Uint8Array(dv.buffer);\n  let bin = \"\";\n  for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));\n  return btoa(bin);\n}\nasync function sendVoice(blob) {\n  const say = $(\"#say\");\n  let ok = false;\n  try {\n    if (blob.size < 1500) throw new Error(\"没录到声音，再说一次\");\n    const audio = await toWav16k(blob);\n    const j = await api(UB + \"/voice\", { audio });\n    if (say) { say.value = j.text; store(\"tx_say\", j.text); }\n    ok = true;\n  } catch (e) { fail(e); }\n  micUI(false);\n  if (ok) runAI(true);\n}\nasync function delRem(r) {\n  if (!r || !confirm(`删除「${r.name || r.text.slice(0, 20)}」？删了就不会再发，也找不回来。`)) return;\n  try { const j = await api(UB + \"/del\", { id: r.id }); S.reminders = j.reminders; renderList(); toast(\"已删除\"); } catch (e) { fail(e); }\n}\nfunction nextDay(r, from) {\n  const base = midnight(from || Date.now());\n  for (let i = 0; i < 800; i++) { const p = localParts(base + i * DAY); if (dayMatch(r, p)) return { i, p }; }\n  return null;\n}\nfunction ageAt(r, p) {\n  if (!r.byear) return 0;\n  const L = r.ycal === \"lunar\" ? lunarOf(p.y, p.m, p.d) : null;\n  return (L ? L.y : p.y) - r.byear;\n}\nfunction bdayDate(r) { return r.ycal === \"lunar\" ? `农历${LM[r.ym - 1]}月${LD[r.yd - 1]}` : `${r.ym}月${r.yd}日`; }\nfunction bdayCard({ r }, now) {\n  const off = r.on === false, nd = nextDay(r, now), age = nd ? ageAt(r, nd.p) : 0;\n  const left = !nd ? \"\" : nd.i === 0 ? \"就是今天 🎉\" : nd.i === 1 ? \"明天\" : nd.i === 2 ? \"后天\" : `还有 ${nd.i} 天`;\n  const syn = S.admin && S.others && r.synced ? r.synced.map(id => (S.others.find(o => o.id === id) || {}).name).filter(Boolean) : [];\n  const sub = [bdayDate(r), age > 0 ? `${age}岁` : \"\", r.pre > 0 ? `提前${r.pre}天` : \"\", syn.length ? \"↗ \" + syn.join(\"、\") : \"\"].filter(Boolean).join(\" · \");\n  const c = PAL.pink;\n  return `<div class=\"rw\" data-id=\"${r.id}\"><button class=\"rdel\" data-del=\"${r.id}\">删除</button>\n    <div class=\"rem ${off ? \"off\" : \"\"}\">\n      <div class=\"ico\" style=\"background:linear-gradient(135deg,#fff,${c[0]})\">🎂</div>\n      <div class=\"mid\"><div class=\"title\"><span class=\"tt\">${esc(r.who || r.name)}${r.who ? \"的生日\" : \"\"}</span>${byBadge(r)}</div><div class=\"when\" style=\"color:${c[1]}\">${esc(sub)}${off ? \" · 已暂停\" : \"\"}</div></div>\n      <div class=\"tm\"><div class=\"time\" style=\"font-size:${nd && nd.i < 3 ? 20 : 18}px\">${left}</div>${nd ? `<div class=\"more\">${nd.p.y !== localParts(now).y ? nd.p.y + \"年\" : \"\"}${nd.p.m}月${nd.p.d}日</div>` : \"\"}</div>\n      <button class=\"sw ${!off ? \"on\" : \"\"}\" data-sw=\"${r.id}\" aria-label=\"开关\"></button></div></div>`;\n}\n// 「下一条」：如果是提前几天的提醒，以正日子为主（刘宇轩生日 12月23日 · 21日 09:00 开始提醒），免得以为那天就是生日\nfunction nextCard(next) {\n  const r = next.r, p = localParts(next.nx), L = leadOf(r, p);\n  const what = esc(r.kind === \"bday\" ? (r.who || \"\") + \"生日\" : r.name || (r.text || \"\").slice(0, 12));\n  if (L && L.k > 0) {\n    const q = L.q, thisY = localParts(Date.now()).y;\n    const day = `${q.y !== thisY ? q.y + \"年\" : \"\"}${q.m}月${q.d}日`;\n    const when = p.m === q.m && p.y === q.y ? `${p.d}日` : `${p.m}月${p.d}日`;\n    return `<div class=\"nextcard\">下一条：<b>${what} ${day}</b> · ${when} ${p.hm} ${L.k === (r.pre | 0) ? \"开始提醒\" : \"提醒\"}</div>`;\n  }\n  return `<div class=\"nextcard\">下一条：<b>${relDay(next.nx)} ${p.hm} ${what}</b> · ${leftText(next.nx).replace(\"还有 \", \"\")}后</div>`;\n}\nfunction canSync() { return !!(S && S.admin && S.others && S.others.length); }\n// 一键搬家：线上 ⇄ 路由器（路由管家里的提醒页）互相导出导入\nasync function xferSheet() {\n  let ex;\n  try { ex = await api(UB + \"/export\", {}); } catch (e) { return fail(e); }\n  sheet(\"导出 / 导入\", `<div class=\"f\"><div class=\"lbl\">① 导出这一页</div>\n      <div class=\"help\" style=\"margin:0 0 8px\">共 ${ex.rem} 条提醒、${ex.bday} 个生日。复制下面这段码，到另一边（线上网页或路由管家里的提醒）的同一个按钮里导入。</div>\n      <textarea class=\"field\" id=\"xcode\" readonly style=\"min-height:70px;font-size:12px;font-family:ui-monospace,Menlo,monospace\">${esc(ex.code)}</textarea>\n      <button class=\"btn pri\" id=\"xcopy\">复制导出码</button></div>\n    <div class=\"f\" style=\"margin-top:22px\"><div class=\"lbl\">② 导入到这一页</div>\n      <div class=\"help\" style=\"margin:0 0 8px\">把另一边复制的导出码粘贴进来。已经有的会跳过，不会重复；推给谁按名字对上，对不上的推给这一页的第一个推送方式。</div>\n      <textarea class=\"field\" id=\"xin\" placeholder=\"在这里长按粘贴，以 ABOTX1: 开头\" style=\"min-height:70px;font-size:12px\"></textarea>\n      <div class=\"row2\"><button class=\"btn out\" id=\"xpaste\">从剪贴板粘贴</button><button class=\"btn pri\" id=\"ximp\">导入</button></div></div>`, (m, close) => {\n    const q = s => m.querySelector(s);\n    q(\"#xcopy\").onclick = () => copy(ex.code, \"导出码\");\n    q(\"#xpaste\").onclick = async () => {\n      try { const t = await navigator.clipboard.readText(); if (t) q(\"#xin\").value = t; else toast(\"剪贴板是空的\", true); }\n      catch { toast(\"读不到剪贴板，在框里长按粘贴\", true); }\n    };\n    q(\"#ximp\").onclick = async () => {\n      const code = q(\"#xin\").value.trim();\n      if (!code) return toast(\"先粘贴导出码\", true);\n      q(\"#ximp\").disabled = true;\n      try {\n        const j = await api(UB + \"/import\", { code });\n        S.reminders = j.reminders; S.air = j.air; close(); renderList();\n        if (S.air && !AIR) loadAir(true);\n        toast(\"✅ 导入好了\\n\" + j.report.join(\"\\n\"));\n      } catch (e) { fail(e); q(\"#ximp\").disabled = false; }\n    };\n  });\n}\nfunction syncSheet(ids) {\n  const picked = S.reminders.filter(r => ids.includes(r.id));\n  const names = picked.map(r => (r.who || r.name) + \"的生日\").join(\"、\");\n  const rows = S.others.map(o => {\n    const had = picked.some(r => (r.synced || []).includes(o.id));\n    return `<div class=\"syrow\">\n      <label class=\"sychk\"><input type=\"checkbox\" data-uid=\"${o.id}\" ${o.ch.length ? \"\" : \"disabled\"}> <b>${esc(o.name)}</b>${had ? ` <span class=\"sytag\">同步过</span>` : \"\"}</label>\n      ${o.ch.length ? `<select class=\"field sysel\" data-ch=\"${o.id}\">${o.ch.map(c => `<option value=\"${c.id}\">推给：${esc(c.name)}</option>`).join(\"\")}</select>`\n        : `<div class=\"help\">TA 还没有推送方式，先在管理页给 TA 加一个</div>`}\n    </div>`;\n  }).join(\"\");\n  sheet(\"同步生日\", `<div class=\"help\" style=\"margin:-4px 0 12px\">把 <b>${esc(names)}</b> 复制到下面勾选的人那里。<br>以后在这里改了这些生日，对方那边会跟着改；对方自己删掉的不会再加回去。</div>\n    ${rows}<button class=\"btn pri\" id=\"syok\">同步 ${picked.length} 个生日</button>`, (m, close) => {\n    m.querySelector(\"#syok\").onclick = async () => {\n      const targets = [...m.querySelectorAll(\"[data-uid]:checked\")].map(x => ({ uid: x.dataset.uid, ch: (m.querySelector(`[data-ch=\"${x.dataset.uid}\"]`) || {}).value }));\n      if (!targets.length) return toast(\"先勾选同步给谁\");\n      try {\n        const j = await api(UB + \"/sync\", { ids, targets });\n        S.reminders = j.reminders; SEL = null; close(); renderList();\n        toast(\"✅ 同步好了\\n\" + j.report.join(\"\\n\"));\n      } catch (e) { fail(e); }\n    };\n  });\n}\nfunction openBday(r) {\n  const p = localParts(Date.now()), L = lunarOf(p.y, p.m, p.d);\n  const last = (store(\"tx_to_\" + CODE) || \"\").split(\",\").filter(id => S.channels.some(c => c.id === id));\n  E = r ? JSON.parse(JSON.stringify(r)) : {\n    kind: \"bday\", who: \"\", name: \"\", mode: \"yearly\", ycal: \"lunar\", ym: L ? L.m : p.m, yd: L ? L.d : p.d, pre: 2,\n    times: [\"09:00\"], text: \"{倒数}是{谁}{几岁}生日啵 🎂\", days: [], mdays: [], dates: [], on: true,\n    to: last.length ? last : S.channels.length ? [S.channels[0].id] : [],\n  };\n  E.isNew = !r; E.cal = { y: p.y, m: p.m }; E.lcal = Math.floor(Date.parse(p.ymd + \"T00:00:00Z\") / DAY); E.sel = (E.text || \"\").length;\n  location.hash = \"edit\";\n}\nasync function toggle(id, on) {\n  try { const j = await api(UB + \"/toggle\", { id, on }); S.reminders = j.reminders; renderList(); toast(on ? \"已打开\" : \"已关闭，不会再发\"); } catch (e) { fail(e); }\n}\nfunction openEdit(r, draft) {\n  SEL = null;\n  const p = localParts(Date.now());\n  E = r ? JSON.parse(JSON.stringify(r)) : {\n    name: \"\", text: \"\", times: [\"08:00\"], mode: \"daily\", days: [], mdays: [], dates: [], ycal: \"lunar\",\n    to: [], on: true,\n  };\n  if (!r) {\n    const last = (store(\"tx_to_\" + CODE) || \"\").split(\",\").filter(id => S.channels.some(c => c.id === id));\n    E.to = last.length ? last : S.channels.length ? [S.channels[0].id] : [];\n  }\n  if (draft) { const to = E.to; Object.assign(E, draft); if (!draft.to || !draft.to.length) E.to = to; E.fromAi = true; }\n  E.isNew = !r;\n  if (!E.ym) { const L = lunarOf(p.y, p.m, p.d); E.ycal = E.ycal || \"lunar\"; E.ym = E.ycal === \"lunar\" && L ? L.m : p.m; E.yd = E.ycal === \"lunar\" && L ? L.d : p.d; }\n  const first = E.dates && E.dates.length ? E.dates.find(d => d >= p.ymd) || E.dates[0] : null;\n  const first2 = E.dates && E.dates.length ? E.dates.find(d => d >= p.ymd) || E.dates[0] : null;\n  E.cal = first2 ? { y: +first2.slice(0, 4), m: +first2.slice(5, 7) } : { y: p.y, m: p.m };\n  E.lcal = Math.floor(Date.parse((first2 || p.ymd) + \"T00:00:00Z\") / DAY);\n  E.sel = (E.text || \"\").length;\n  location.hash = \"edit\";\n}\nfunction preview() {\n  const rr = { ...E, pre: E.pre | 0 };\n  const out = [];\n  let from = Date.now(), ev = null;\n  // 选了几个日期、或者一天几个时间（又没设提前）：接下来每一次都列出来，最多 12 条\n  const nT = Math.max(1, (E.times || []).length);\n  const multi = !(rr.pre > 0) && (E.mode === \"dates\" || nT > 1);\n  const want = E.mode === \"dates\" ? Math.max(1, (E.dates || []).length) * nT : nT;\n  if (multi) {\n    for (let n = 0; n < Math.min(12, want); n++) {\n      const nx = nextRun(rr, from);\n      if (!nx) break;\n      const p = localParts(nx);\n      out.push({ nx, p, L: { k: 0, q: p }, body: renderText(E.text || E.name, p, p.hm, 0, rr) });\n      from = nx;\n    }\n  }\n  const cap = multi ? 0 : Math.min(31, (rr.pre | 0) + 1) * nT;\n  for (let n = 0; n < cap; n++) {\n    const nx = nextRun(rr, from);\n    if (!nx) break;\n    const p = localParts(nx), L = leadOf(rr, p) || { k: 0, q: p };\n    if (ev && L.q.ymd !== ev) break;          // 只列这一次正日子前后的\n    ev = L.q.ymd;\n    out.push({ nx, p, L, body: renderText(E.text || E.name, L.q, p.hm, L.k, rr) });\n    if (!(rr.pre > 0)) break;\n    from = nx;\n  }\n  if (!out.length) {\n    const p = localParts(Date.now());\n    const body = renderText(E.text || E.name, p, p.hm, 0, rr);\n    return `<div class=\"k\">收到的是</div><div class=\"v\">${esc(body || \"（还没写内容）\")}</div>`;\n  }\n  const thisY = localParts(Date.now()).y;\n  const md = p => `${p.y !== thisY ? p.y + \"年\" : \"\"}${p.m}月${p.d}日`;\n  const head = x => `${x.p.ymd} ${x.p.hm}:00 星期${WK[x.p.dow - 1]}`;\n  if (out.length === 1 && !(rr.pre > 0)) {\n    const x = out[0];\n    const k = E.mode === \"dates\" ? `${x.p.d} 号那天收到的是` : `${relDay(x.nx).replace(/^(\\d+月\\d+日)/, (x.p.y !== thisY ? x.p.y + \"年\" : \"\") + \"$1\")} ${x.p.hm} 收到的是`;\n    return `<div class=\"k\">${esc(k)}</div><div class=\"v\">${esc(x.body ? head(x) + \"\\n\" + x.body : \"（还没写内容）\")}</div>`;\n  }\n  if (multi) {\n    const more = want > out.length && out.length === 12 ? \"（只列前 12 条）\" : \"\";\n    return `<div class=\"k\">接下来会收到 ${out.length} 条${more}</div>` +\n      out.map(x => `<div class=\"v pl\"><b>${md(x.p)} ${x.p.hm} 星期${WK[x.p.dow - 1]}</b><div class=\"plb\">${esc(x.body || \"（还没写内容）\")}</div></div>`).join(\"\");\n  }\n  const q = out[0].L.q, Lq = lunarOf(q.y, q.m, q.d), ln = Lq ? lunarName(Lq) : null;\n  const skipped = out[0].L.k < (rr.pre | 0) ? `（今天已经在提前的日子里了，前面几天的不会补发）` : \"\";\n  const same = out.length > 1 && out.every(x => x.body === out[0].body);\n  return `<div class=\"k\">下一次正日子：${md(q)}${ln ? \"（农历\" + ln.m + ln.d + \"）\" : \"\"}，会收到 ${out.length} 条${skipped}</div>` +\n    (same ? `<div class=\"note\" style=\"margin:6px 0\">⚠️ 这几天发的内容一模一样。<button class=\"link\" id=\"fixlead\">帮我改成自动变「3天后/后天/明天/今天」</button></div>` : \"\") +\n    out.map(x => `<div class=\"v pl\"><b>${md(x.p)} ${x.p.hm}</b>　${esc(x.body || \"（还没写内容）\")}</div>`).join(\"\");\n}\nfunction lunarDatesText(dates) {\n  const out = [];\n  let lastM = \"\";\n  for (const s of [...dates].sort()) {\n    const [y, m, d] = s.split(\"-\").map(Number), L = lunarOf(y, m, d);\n    if (!L) continue;\n    const n = lunarName(L), key = L.y + n.m;\n    out.push(key === lastM ? n.d : n.m + n.d);\n    lastM = key;\n  }\n  return out.length ? \"农历\" + out.join(\"、\") : \"\";\n}\nfunction ymdOf(day) { const t = new Date(day * DAY); return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, \"0\")}-${String(t.getUTCDate()).padStart(2, \"0\")}`; }\nfunction lunarMonthStart(day) { const t = new Date(day * DAY), L = lunarOf(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate()); return { s: day - (L.d - 1), L }; }\nfunction lcalHtml() {\n  const today = localParts(Date.now()).ymd;\n  const { s: start, L } = lunarMonthStart(E.lcal);\n  const n = lunarName(L), len = L.len;\n  const first = new Date(start * DAY).getUTCDay() || 7;\n  let g = [...WK].map(w => `<div class=\"wk\">${w}</div>`).join(\"\");\n  for (let i = 1; i < first; i++) g += `<div class=\"d\"></div>`;\n  for (let i = 0; i < len; i++) {\n    const s = ymdOf(start + i), t = new Date((start + i) * DAY), on = E.dates.includes(s);\n    g += `<div class=\"d\"><button data-date=\"${s}\" class=\"lun ${on ? \"on\" : \"\"} ${s === today ? \"today\" : \"\"}\" ${s < today && !on ? \"disabled\" : \"\"}>${LD[i]}<small>${t.getUTCMonth() + 1}/${t.getUTCDate()}</small></button></div>`;\n  }\n  const fut = E.dates.filter(d => d >= today), cnt = fut.length * E.times.length;\n  return `<div class=\"cal\"><div class=\"hd\"><button data-lcal=\"-1\" aria-label=\"上个月\">‹</button><b>${L.y} 年 农历${n.m}</b><button data-lcal=\"1\" aria-label=\"下个月\">›</button></div>\n    <div class=\"g\">${g}</div></div>\n    <div class=\"note ${E.dates.length ? \"\" : \"gray\"}\">${E.dates.length ? `已选：${esc(lunarDatesText(E.dates))}${cnt ? ` · 一共发 ${cnt} 次` : \" · 都过去了\"}` : \"按农历点选日期，可以选好几天，再点一下取消\"}</div>`;\n}\nfunction calHtml() {\n  const { y, m } = E.cal, today = localParts(Date.now()).ymd;\n  const first = new Date(Date.UTC(y, m - 1, 1)).getUTCDay() || 7, days = new Date(Date.UTC(y, m, 0)).getUTCDate();\n  let g = [...WK].map(w => `<div class=\"wk\">${w}</div>`).join(\"\");\n  for (let i = 1; i < first; i++) g += `<div class=\"d\"></div>`;\n  for (let d = 1; d <= days; d++) {\n    const s = `${y}-${String(m).padStart(2, \"0\")}-${String(d).padStart(2, \"0\")}`;\n    const on = E.dates.includes(s);\n    const L = lunarOf(y, m, d), lt = L ? (L.d === 1 ? lunarName(L).m : LD[L.d - 1]) : \"\";\n    g += `<div class=\"d\"><button data-date=\"${s}\" class=\"${on ? \"on\" : \"\"} ${s === today ? \"today\" : \"\"}\" ${s < today && !on ? \"disabled\" : \"\"}>${d}<small>${lt}</small></button></div>`;\n  }\n  const fut = E.dates.filter(d => d >= today);\n  const cnt = fut.length * E.times.length;\n  return `<div class=\"cal\"><div class=\"hd\"><button data-cal=\"-1\" aria-label=\"上个月\">‹</button><b>${y} 年 ${m} 月</b><button data-cal=\"1\" aria-label=\"下个月\">›</button></div>\n    <div class=\"g\">${g}</div></div>\n    <div class=\"note ${E.dates.length ? \"\" : \"gray\"}\">${E.dates.length ? `已选：${esc(datesText(E.dates))}${cnt ? ` · 一共发 ${cnt} 次` : \" · 都过去了\"}` : \"点日期选择，可以选好几天，再点一下取消\"}</div>`;\n}\nfunction preHtml() {\n  const opts = [0, 1, 2, 3, 4, 5, 6, 7, 10, 15, 30];\n  return `<div class=\"prerow\"><span>提前提醒</span><select class=\"field\" id=\"pre\">${opts.map(n => `<option value=\"${n}\" ${(E.pre | 0) === n ? \"selected\" : \"\"}>${n ? \"提前 \" + n + \" 天开始，每天都发\" : \"不提前，当天发\"}</option>`).join(\"\")}</select></div>\n    ${E.mode === \"yearly\" ? `<div class=\"prerow\"><span>出生年份</span><input class=\"field\" id=\"byear\" inputmode=\"numeric\" maxlength=\"4\" placeholder=\"算「几岁」用，可不填\" value=\"${E.byear || \"\"}\"></div>\n      <div class=\"note gray\">${E.ycal === \"lunar\" ? \"农历生日填农历的出生年。\" : \"\"}内容里插入「几岁」「还有几天」，会自动变成「60岁」「3天后 / 后天 / 明天 / 今天」</div>` : `<div class=\"note gray\">内容里插入「还有几天」，会自动变成「3天后 / 后天 / 明天 / 今天」</div>`}`;\n}\nfunction dayPart() {\n  switch (E.mode) {\n    case \"weekly\": return `<div class=\"chips\">${[1, 2, 3, 4, 5, 6, 7].map(d => `<button data-wd=\"${d}\" class=\"${E.days.includes(d) ? \"on\" : \"\"}\">${WK[d - 1]}</button>`).join(\"\")}</div>`;\n    case \"monthly\": return `<div class=\"mdays\">${Array.from({ length: 31 }, (_, i) => i + 1).map(d => `<button data-md=\"${d}\" class=\"${E.mdays.includes(d) ? \"on\" : \"\"}\">${d}</button>`).join(\"\")}</div>\n      <div class=\"note gray\">选 29、30、31 号时，没有这一天的月份会在月底最后一天发</div>`;\n    case \"dates\": return `<div class=\"seg\" style=\"margin-top:12px;grid-template-columns:1fr 1fr\"><button data-dcal=\"solar\" class=\"${E.dcal === \"lunar\" ? \"\" : \"on\"}\">按公历选</button><button data-dcal=\"lunar\" class=\"${E.dcal === \"lunar\" ? \"on\" : \"\"}\">按农历选</button></div>` + (E.dcal === \"lunar\" ? lcalHtml() : calHtml());\n    case \"yearly\": {\n      const lunar = E.ycal === \"lunar\";\n      return `<div class=\"seg\" style=\"margin-top:12px;grid-template-columns:1fr 1fr\"><button data-ycal=\"lunar\" class=\"${lunar ? \"on\" : \"\"}\">农历</button><button data-ycal=\"solar\" class=\"${lunar ? \"\" : \"on\"}\">公历</button></div>\n        <div class=\"row2\" style=\"margin-top:10px\">\n          <select class=\"field\" id=\"ym\">${Array.from({ length: 12 }, (_, i) => `<option value=\"${i + 1}\" ${E.ym === i + 1 ? \"selected\" : \"\"}>${lunar ? LM[i] + \"月\" : i + 1 + \" 月\"}</option>`).join(\"\")}</select>\n          <select class=\"field\" id=\"yd\">${Array.from({ length: lunar ? 30 : 31 }, (_, i) => `<option value=\"${i + 1}\" ${E.yd === i + 1 ? \"selected\" : \"\"}>${lunar ? LD[i] : i + 1 + \" 日\"}</option>`).join(\"\")}</select></div>\n        <div class=\"note gray\">${lunar ? \"比如生日、忌日、节日。闰月不会重复发；碰上小月没有三十，就在廿九发\" : \"公历 2 月 29 日这种，平年会在 2 月 28 日发\"}</div>`;\n    }\n    case \"workday\": return `<div class=\"note gray\">周一到周五发，节假日调休不会自动跳过</div>`;\n    case \"plan\": return planPart();\n    case \"every\": {\n      const n = E.every | 0, opts = [2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 14, 15, 20, 21, 28, 30, 45, 60, 90];\n      if (!opts.includes(n)) opts.push(n), opts.sort((a, b) => a - b);\n      const nxt = [];\n      let from = Date.now();\n      for (let k = 0; k < 4; k++) { const ms = nextRun({ ...E, times: E.times.slice(0, 1) }, from); if (!ms) break; nxt.push(localParts(ms)); from = ms; }\n      const gap = x => x - 1 <= 10 ? [\"\", \"一\", \"两\", \"三\", \"四\", \"五\", \"六\", \"七\", \"八\", \"九\", \"十\"][x - 1] : ` ${x - 1} `;\n      return `<div class=\"f\" style=\"margin-top:12px\"><div class=\"lbl\">多久一次</div><select class=\"field\" id=\"every\">${opts.map(x => `<option value=\"${x}\" ${x === n ? \"selected\" : \"\"}>每 ${x} 天一次（中间隔${gap(x)}天）</option>`).join(\"\")}</select></div>\n        <div class=\"f\" style=\"margin-top:10px\"><div class=\"lbl\">从哪天开始</div><input class=\"field\" type=\"date\" id=\"efrom\" value=\"${E.from}\"></div>\n        <div class=\"note gray\">接下来：${nxt.map(p => `${p.m}月${p.d}日`).join(\"、\")}…</div>`;\n    }\n  }\n  return \"\";\n}\n// AI 规律：一句话让 AI 写，也能自己改每一段\nfunction planPart() {\n  const pl = E.plan, wk = Array.isArray(pl.wk) && pl.wk.length === 7, mon = !wk && Array.isArray(pl.mon) && pl.mon.length > 0;\n  const p0 = localParts(Date.now()), days = [];\n  if (Array.isArray(pl.mon) && pl.mon.length && !(Array.isArray(pl.wk) && pl.wk.length === 7)) {\n    for (let d = 0; d < 400 && days.length < 8; d++) { const p = localParts(Date.now() + d * DAY), v = planVal(pl, p.ymd); if (v) days.push({ p, v }); }\n  } else for (let d = 0; d < 14; d++) { const p = localParts(Date.now() + d * DAY); days.push({ p, v: planVal(pl, p.ymd) }); }\n  const lab = p => p.ymd === p0.ymd ? \"今天\" : `${p.y !== p0.y ? p.y + \"/\" : \"\"}${p.m}/${p.d} 周${WK[p.dow - 1]}`;\n  return `<div class=\"f\" style=\"margin-top:12px\"><div class=\"lbl\">说一句，让 AI 写规律</div>\n      <div style=\"display:flex;gap:8px;align-items:center\"><input class=\"field\" id=\"plansay\" style=\"flex:1;min-width:0\" placeholder=\"比如：今天 1.5 颗明天 1 颗，一直轮着来\" value=\"${esc(E.planSay || \"\")}\"><button class=\"btn pri\" id=\"plango\" style=\"margin:0;width:auto;flex:none;padding:0 16px;height:46px\">✨ 写</button></div></div>\n    <div class=\"note gray\" style=\"margin-top:6px\">现在是：${esc(planDesc(pl))}</div>\n    <div class=\"seg\" style=\"margin-top:12px;grid-template-columns:1fr 1fr 1fr\"><button data-pk=\"seq\" class=\"${wk || mon ? \"\" : \"on\"}\">按天数</button><button data-pk=\"wk\" class=\"${wk ? \"on\" : \"\"}\">按星期几</button><button data-pk=\"mon\" class=\"${mon ? \"on\" : \"\"}\">按每月</button></div>\n    ${mon ? `<div class=\"plrows\">${pl.mon.map((x, i) => `<div class=\"plrow\">${Array.isArray(x.days)\n        ? `<select class=\"field pld\" data-mt=\"${i}\"><option value=\"d\" selected>几号</option><option value=\"n\">第几个周几</option></select><input class=\"field\" data-md2=\"${i}\" style=\"flex:0 0 92px\" value=\"${esc(x.days.map(n => n === -1 ? \"最后\" : n < -1 ? \"倒\" + -n : n).join(\",\"))}\" placeholder=\"1,15,最后\">`\n        : `<select class=\"field pld\" data-mt=\"${i}\"><option value=\"d\">几号</option><option value=\"n\" selected>第几个周几</option></select><select class=\"field\" data-mn=\"${i}\" style=\"flex:0 0 64px\">${[[1, \"第1个\"], [2, \"第2个\"], [3, \"第3个\"], [4, \"第4个\"], [-1, \"最后\"]].map(([n, t]) => `<option value=\"${n}\" ${x.nth === n ? \"selected\" : \"\"}>${t}</option>`).join(\"\")}</select><select class=\"field\" data-mw=\"${i}\" style=\"flex:0 0 64px\">${[1, 2, 3, 4, 5, 6, 7].map(n => `<option value=\"${n}\" ${x.dow === n ? \"selected\" : \"\"}>周${WK[n - 1]}</option>`).join(\"\")}</select>`}\n        <input class=\"field\" data-mv=\"${i}\" value=\"${esc(x.v)}\" placeholder=\"提醒什么\">${pl.mon.length > 1 ? `<button class=\"x\" data-mdel=\"${i}\" aria-label=\"删掉\">✕</button>` : \"\"}</div>`).join(\"\")}\n        ${pl.mon.length < 20 ? `<button class=\"addt\" id=\"madd\">＋ 再加一条</button>` : \"\"}</div>\n        <div class=\"note gray\">几号可以填几个，用逗号隔开；「最后」= 每月最后一天，「倒2」= 倒数第二天。填 31 号的话，小月在月底那天发</div>`\n    : wk ? `<div class=\"plrows\">${pl.wk.map((v, i) => `<div class=\"plrow\"><span class=\"pln\">周${WK[i]}</span><input class=\"field\" data-pw=\"${i}\" value=\"${esc(v)}\" placeholder=\"不提醒就空着\"></div>`).join(\"\")}</div>`\n      : `<div class=\"plrows\">${pl.steps.map((x, i) => `<div class=\"plrow\"><select class=\"field pld\" data-pn=\"${i}\">${[1, 2, 3, 4, 5, 6, 7, 10, 14, 15, 21, 28, 30, 60, 90].concat(x.n).filter((n, j, a) => a.indexOf(n) === j).sort((a, b) => a - b).map(n => `<option value=\"${n}\" ${n === x.n ? \"selected\" : \"\"}>${n} 天</option>`).join(\"\")}</select><input class=\"field\" data-pv=\"${i}\" value=\"${esc(x.v)}\" placeholder=\"这几天提醒什么，空着=不提醒\">${pl.steps.length > 1 ? `<button class=\"x\" data-pdel=\"${i}\" aria-label=\"删掉这一段\">✕</button>` : \"\"}</div>`).join(\"\")}\n        ${pl.steps.length < 20 ? `<button class=\"addt\" id=\"padd\">＋ 加一段</button>` : \"\"}</div>\n        <div class=\"f\" style=\"margin-top:10px\"><div class=\"lbl\">这几段都过完以后</div><select class=\"field\" id=\"pafter\">${[[\"loop\", \"再从第一段开始，一直轮着\"], [\"last\", \"一直按最后一段\"], [\"stop\", \"就不提醒了\"]].map(([k, v]) => `<option value=\"${k}\" ${pl.after === k ? \"selected\" : \"\"}>${v}</option>`).join(\"\")}</select></div>`}\n    <div class=\"row2\" style=\"margin-top:10px\"><div class=\"f\"><div class=\"lbl\">第一天</div><input class=\"field\" type=\"date\" id=\"pfrom\" value=\"${pl.from}\"></div><div class=\"f\"><div class=\"lbl\">到哪天为止（可空）</div><input class=\"field\" type=\"date\" id=\"puntil\" value=\"${pl.until || \"\"}\"></div></div>\n    <div class=\"lbl\" style=\"margin-top:12px\">接下来会这样提醒</div>\n    ${days.length ? \"\" : `<div class=\"note\">⚠️ 按现在的规律，一年内一次都不会提醒，检查一下上面的设置</div>`}\n    <div class=\"pldays\">${days.map(x => `<div class=\"${x.v ? \"\" : \"off\"}\"><span>${lab(x.p)}</span><b>${esc(x.v || \"不提醒\")}</b></div>`).join(\"\")}</div>\n    <div class=\"note gray\">内容里的「当天的量」会换成上面这一天的内容。程序每天照着规律算，不会每次都问 AI。</div>`;\n}\nfunction bindPlan() {\n  if (E.mode !== \"plan\") return;\n  const pl = E.plan, re = () => renderEdit();\n  const ps = $(\"#plansay\"), pg = $(\"#plango\");\n  ps.oninput = () => (E.planSay = ps.value);\n  ps.onkeydown = e => { if (e.key === \"Enter\") { e.preventDefault(); pg.click(); } };\n  pg.onclick = async () => {\n    const v = ps.value.trim();\n    if (!v) return toast(\"先说一下规律，比如：今天 1.5 颗明天 1 颗，一直轮着来\", true);\n    pg.disabled = true; pg.textContent = \"写…\";\n    try {\n      const d = (await api(UB + \"/ai\", { say: v, plan: 1 })).draft;\n      E.plan = d.plan; E.times = d.times; if (!E.name) E.name = d.name;\n      if (!E.text || !/\\{量\\}/.test(E.text)) E.text = d.text;\n      toast(\"✨ 写好了，看下面的预览\");\n      re();\n    } catch (e) { fail(e); pg.disabled = false; pg.textContent = \"✨ 写\"; }\n  };\n  app.querySelectorAll(\"[data-pk]\").forEach(b => (b.onclick = () => {\n    const k = b.dataset.pk, first = (pl.steps || []).find(x => x.v)?.v || \"\";\n    if (k === \"wk\") { if (!pl.wk) pl.wk = Array(7).fill(first); delete pl.mon; }\n    else if (k === \"mon\") { delete pl.wk; if (!pl.mon || !pl.mon.length) pl.mon = [{ days: [-1], v: first }]; }\n    else { delete pl.wk; delete pl.mon; }\n    if (!pl.steps || !pl.steps.length) { pl.steps = [{ n: 1, v: \"\" }]; pl.after = pl.after || \"loop\"; }\n    re();\n  }));\n  app.querySelectorAll(\"[data-pw]\").forEach(i => (i.onchange = () => { pl.wk[+i.dataset.pw] = i.value.trim(); re(); }));\n  app.querySelectorAll(\"[data-pv]\").forEach(i => (i.onchange = () => { pl.steps[+i.dataset.pv].v = i.value.trim(); re(); }));\n  app.querySelectorAll(\"[data-pn]\").forEach(i => (i.onchange = () => { pl.steps[+i.dataset.pn].n = +i.value; re(); }));\n  app.querySelectorAll(\"[data-pdel]\").forEach(b => (b.onclick = () => { pl.steps.splice(+b.dataset.pdel, 1); re(); }));\n  const daysOf = t => [...new Set(String(t).split(/[,，、\\s]+/).map(x => /最后|月底/.test(x) ? -1 : /倒/.test(x) ? -Math.max(1, Math.min(3, parseInt(x.replace(/\\D/g, \"\")) || 1)) : parseInt(x)).filter(n => (n >= 1 && n <= 31) || (n <= -1 && n >= -3)))];\n  app.querySelectorAll(\"[data-mt]\").forEach(i => (i.onchange = () => { const x = pl.mon[+i.dataset.mt]; pl.mon[+i.dataset.mt] = i.value === \"n\" ? { nth: 1, dow: 1, v: x.v } : { days: [1], v: x.v }; re(); }));\n  app.querySelectorAll(\"[data-md2]\").forEach(i => (i.onchange = () => { const d = daysOf(i.value); if (d.length) pl.mon[+i.dataset.md2].days = d; else toast(\"几号没看懂，比如：1,15,最后\", true); re(); }));\n  app.querySelectorAll(\"[data-mn]\").forEach(i => (i.onchange = () => { pl.mon[+i.dataset.mn].nth = +i.value; re(); }));\n  app.querySelectorAll(\"[data-mw]\").forEach(i => (i.onchange = () => { pl.mon[+i.dataset.mw].dow = +i.value; re(); }));\n  app.querySelectorAll(\"[data-mv]\").forEach(i => (i.onchange = () => { pl.mon[+i.dataset.mv].v = i.value.trim(); re(); }));\n  app.querySelectorAll(\"[data-mdel]\").forEach(b => (b.onclick = () => { pl.mon.splice(+b.dataset.mdel, 1); re(); }));\n  const ma = $(\"#madd\"); if (ma) ma.onclick = () => { pl.mon.push({ days: [1], v: \"\" }); re(); };\n  const pa = $(\"#padd\"); if (pa) pa.onclick = () => { pl.steps.push({ n: 1, v: \"\" }); re(); };\n  const af = $(\"#pafter\"); if (af) af.onchange = () => { pl.after = af.value; re(); };\n  const pf = $(\"#pfrom\"); pf.onchange = () => { if (/^\\d{4}-\\d\\d-\\d\\d$/.test(pf.value)) pl.from = pf.value; re(); };\n  const pu = $(\"#puntil\"); pu.onchange = () => { if (pu.value) pl.until = pu.value; else delete pl.until; re(); };\n}\nfunction renderEdit() {\n  const y = window.scrollY, BD = E.kind === \"bday\";\n  app.innerHTML = `\n    <div class=\"bar\"><button class=\"link\" id=\"cancel\">取消</button><div class=\"ttl\">${E.fromAi ? (E.by === \"quick\" ? \"程序帮你填好了\" : \"✨ AI 帮你填好了\") : BD ? (E.isNew ? \"加一个生日\" : \"改生日\") : E.isNew ? \"加一条提醒\" : \"改提醒\"}</div><span style=\"width:34px\"></span></div>\n    ${byText(E) ? `<div class=\"bysrc\">${byBadge(E)} ${esc(byText(E))}</div>` : \"\"}\n    ${BD ? `<div class=\"card\"><div class=\"lbl\">谁的生日</div><input id=\"who\" class=\"plain\" maxlength=\"20\" placeholder=\"比如：妈妈\" value=\"${esc(E.who || \"\")}\"></div>`\n      : `<div class=\"card\"><div class=\"lbl\">名字</div><input id=\"nm\" class=\"plain\" maxlength=\"60\" placeholder=\"比如：早上吃药\" value=\"${esc(E.name)}\"></div>`}\n    <div class=\"card\"><div class=\"lbl\">几点发</div>\n      <div class=\"times\">${E.times.map((t, i) => `<div class=\"tchip\"><span>${t}</span><input type=\"time\" value=\"${t}\" data-ti=\"${i}\" aria-label=\"改时间\">${E.times.length > 1 ? `<button class=\"x\" data-tx=\"${i}\" aria-label=\"删掉\">✕</button>` : \"\"}</div>`).join(\"\")}\n      ${E.times.length < 12 ? `<button class=\"addt\" id=\"addt\">＋ 加时间</button>` : \"\"}</div></div>\n    ${BD ? `<div class=\"card\"><div class=\"lbl\">生日是哪天</div>${dayPart()}${preHtml()}</div>` : `<div class=\"card\"><div class=\"lbl\">哪几天</div>\n      <div class=\"seg\" style=\"grid-template-columns:repeat(4,1fr)\">${(S.plan || E.mode === \"plan\" ? [...MODES, [\"plan\", \"✨ AI 规律\"]] : MODES).map(([k, v]) => `<button data-mode=\"${k}\" class=\"${E.mode === k ? \"on\" : \"\"}\">${v}</button>`).join(\"\")}</div>\n      ${dayPart()}${[\"monthly\", \"yearly\", \"dates\"].includes(E.mode) ? preHtml() : \"\"}</div>`}\n    <div class=\"card\"><div class=\"lbl\">发什么</div>\n      <textarea id=\"tx\" class=\"field\" maxlength=\"1500\" placeholder=\"比如：记得吃降压药，饭后吃\">${esc(E.text)}</textarea>\n      <div class=\"ins\"><span>插入：</span>${(BD ? [[\"还有几天\", \"{倒数}\"], [\"谁\", \"{谁}\"], [\"几岁\", \"{几岁}\"], [\"农历日期\", \"{农历}\"], [\"几月几日\", \"{月日}\"]] : E.mode === \"plan\" ? [[\"当天的量\", \"{量}\"], [\"明天的量\", \"{明天量}\"], [\"第几天\", \"{第几天}\"], ...TOKENS.slice(0, 4)] : TOKENS).map(([k, v]) => `<button data-tok=\"${v}\">${k}</button>`).join(\"\")}</div>\n      <div class=\"prev\" id=\"pv\">${preview()}</div></div>\n    <div class=\"card\"><div class=\"lbl\">推给谁</div>\n      ${S.channels.length ? S.channels.map(c => `<div class=\"who\" data-ch=\"${c.id}\"><div class=\"ck ${E.to.includes(c.id) ? \"on\" : \"\"}\">${E.to.includes(c.id) ? \"✓\" : \"\"}</div><div><div class=\"n\">${esc(c.name)}</div><div class=\"h\">${esc(c.hint)}</div></div></div>`).join(\"\")\n        : `<div class=\"note gray\">还没有可以推送的对象，请让帮你设置的人先加上</div>`}</div>\n    <button class=\"btn out\" id=\"test\">先发一条试试</button>\n    <button class=\"btn pri\" id=\"save\">保存</button>\n    ${E.isNew ? \"\" : `<button class=\"btn del\" id=\"del\">${BD ? \"删除这个生日\" : \"删除这条提醒\"}</button>`}`;\n  window.scrollTo(0, y);\n  const whoI = $(\"#who\");\n  if (whoI) whoI.oninput = () => { E.who = whoI.value.trim(); E.name = (E.who || \"\") + \"生日\"; $(\"#pv\").innerHTML = preview(); };\n\n  $(\"#cancel\").onclick = () => history.back();\n  const nmI = $(\"#nm\");\n  if (nmI) nmI.oninput = e => { E.name = e.target.value; $(\"#pv\").innerHTML = preview(); };\n  const tx = $(\"#tx\");\n  const keep = () => (E.sel = tx.selectionStart);\n  tx.oninput = () => { E.text = tx.value; keep(); $(\"#pv\").innerHTML = preview(); };\n  [\"click\", \"keyup\", \"select\", \"blur\"].forEach(ev => tx.addEventListener(ev, keep));\n  app.querySelectorAll(\"[data-tok]\").forEach(b => {\n    b.onmousedown = e => e.preventDefault();\n    b.onclick = () => {\n      const t = b.dataset.tok, at = Math.min(E.sel ?? E.text.length, E.text.length);\n      E.text = E.text.slice(0, at) + t + E.text.slice(at);\n      E.sel = at + t.length;\n      tx.value = E.text;\n      tx.focus();\n      tx.setSelectionRange(E.sel, E.sel);\n      $(\"#pv\").innerHTML = preview();\n    };\n  });\n  app.querySelectorAll(\"[data-ti]\").forEach(inp => (inp.onclick = () => { try { inp.showPicker && inp.showPicker(); } catch {} }));\n  app.querySelectorAll(\"[data-ti]\").forEach(inp => (inp.onchange = () => {\n    if (!inp.value) return;\n    E.times[+inp.dataset.ti] = inp.value;\n    renderEdit();\n  }));\n  app.querySelectorAll(\"[data-tx]\").forEach(b => (b.onclick = () => { E.times.splice(+b.dataset.tx, 1); renderEdit(); }));\n  const at = $(\"#addt\");\n  if (at) at.onclick = () => {\n    const last = E.times[E.times.length - 1] || \"07:00\";\n    let h = (+last.slice(0, 2) + 4) % 24, t;\n    do { t = String(h).padStart(2, \"0\") + last.slice(2); h = (h + 1) % 24; } while (E.times.includes(t));\n    E.times.push(t);\n    renderEdit();\n    const inps = app.querySelectorAll(\"[data-ti]\"), el = inps[inps.length - 1];\n    try { el.focus(); el.showPicker && el.showPicker(); } catch {}\n  };\n  bindPlan();\n  app.querySelectorAll(\"[data-mode]\").forEach(b => (b.onclick = () => {\n    E.mode = b.dataset.mode;\n    if (E.mode === \"plan\" && !E.plan) { E.plan = { from: localParts(Date.now()).ymd, steps: [{ n: 1, v: \"\" }, { n: 1, v: \"\" }], after: \"loop\" }; if (!/\\{量\\}/.test(E.text || \"\")) E.text = (E.text ? E.text + \"：\" : \"今天 \") + \"{量}\"; }\n    if (E.mode === \"every\") { if (!((E.every | 0) >= 2)) E.every = 2; if (!E.from) E.from = localParts(Date.now()).ymd; }\n    renderEdit();\n  }));\n  const evS = $(\"#every\"); if (evS) evS.onchange = () => { E.every = +evS.value; renderEdit(); };\n  const efI = $(\"#efrom\"); if (efI) efI.onchange = () => { if (/^\\d{4}-\\d\\d-\\d\\d$/.test(efI.value)) E.from = efI.value; renderEdit(); };\n  app.querySelectorAll(\"[data-ycal]\").forEach(b => (b.onclick = () => {\n    if (E.ycal === b.dataset.ycal) return;\n    const p = localParts(Date.now()), L = lunarOf(p.y, p.m, p.d);\n    E.ycal = b.dataset.ycal;\n    if (E.ycal === \"lunar\" && L) { E.ym = L.m; E.yd = L.d; } else { E.ym = p.m; E.yd = p.d; }\n    renderEdit();\n  }));\n  const pre = $(\"#pre\"), by = $(\"#byear\");\n  if (pre) pre.onchange = () => {\n    E.pre = +pre.value;\n    // 选了提前几天：内容里写死的「明天」等自动换成 {倒数}，不然每天发的都一样\n    const t0 = E.text || \"\";\n    if (E.pre > 0 && t0 && !/\\{倒数\\}|\\{还有几天\\}/.test(t0)) { E.text = leadText(t0); if ($(\"#tx\")) $(\"#tx\").value = E.text; toast(\"内容里加了「还有几天」，每天发的会自动变成 3天后/后天/明天/今天\"); }\n    $(\"#pv\").innerHTML = preview();\n  };\n  const pv = $(\"#pv\");\n  if (pv) pv.onclick = e => {\n    if (e.target.id !== \"fixlead\") return;\n    E.text = leadText(E.text || E.name || \"\");\n    if ($(\"#tx\")) $(\"#tx\").value = E.text;\n    pv.innerHTML = preview();\n  };\n  if (by) by.oninput = () => { const v = +by.value; E.byear = v >= 1900 && v <= 2100 ? v : undefined; $(\"#pv\").innerHTML = preview(); };\n  const ym = $(\"#ym\"), yd = $(\"#yd\");\n  if (ym) ym.onchange = () => { E.ym = +ym.value; $(\"#pv\").innerHTML = preview(); };\n  if (yd) yd.onchange = () => { E.yd = +yd.value; $(\"#pv\").innerHTML = preview(); };\n  app.querySelectorAll(\"[data-wd]\").forEach(b => (b.onclick = () => { const d = +b.dataset.wd; E.days = E.days.includes(d) ? E.days.filter(x => x !== d) : [...E.days, d].sort(); renderEdit(); }));\n  app.querySelectorAll(\"[data-md]\").forEach(b => (b.onclick = () => { const d = +b.dataset.md; E.mdays = E.mdays.includes(d) ? E.mdays.filter(x => x !== d) : [...E.mdays, d].sort((a, b) => a - b); renderEdit(); }));\n  app.querySelectorAll(\"[data-date]\").forEach(b => (b.onclick = () => { const s = b.dataset.date; E.dates = E.dates.includes(s) ? E.dates.filter(x => x !== s) : [...E.dates, s].sort(); renderEdit(); }));\n  app.querySelectorAll(\"[data-dcal]\").forEach(b => (b.onclick = () => { E.dcal = b.dataset.dcal; renderEdit(); }));\n  app.querySelectorAll(\"[data-lcal]\").forEach(b => (b.onclick = () => {\n    const { s, L } = lunarMonthStart(E.lcal);\n    E.lcal = +b.dataset.lcal > 0 ? s + L.len : lunarMonthStart(s - 1).s;\n    renderEdit();\n  }));\n  app.querySelectorAll(\"[data-cal]\").forEach(b => (b.onclick = () => { let { y, m } = E.cal; m += +b.dataset.cal; if (m < 1) { m = 12; y--; } if (m > 12) { m = 1; y++; } E.cal = { y, m }; renderEdit(); }));\n  app.querySelectorAll(\"[data-ch]\").forEach(el => (el.onclick = () => { const id = el.dataset.ch; E.to = E.to.includes(id) ? E.to.filter(x => x !== id) : [...E.to, id]; renderEdit(); }));\n  $(\"#test\").onclick = async e => {\n    const b = e.target; b.disabled = true; b.textContent = \"发送中…\";\n    try {\n      const { isNew, cal, lcal, sel, fromAi, planSay, ...rr } = E;\n      const j = await api(UB + \"/test\", { name: E.name, text: E.text, to: E.to, at: nextRun(E) || 0, r: rr });\n      const bad = j.results.filter(x => !x.ok);\n      toast(bad.length ? bad.map(x => `${x.ch}：${x.err}`).join(\"\\n\") : \"发出去了，看看手机收到没有\", bad.length > 0);\n    } catch (e) { fail(e); }\n    b.disabled = false; b.textContent = \"先发一条试试\";\n  };\n  $(\"#save\").onclick = async e => {\n    const b = e.target; b.disabled = true;\n    try {\n      const { isNew, cal, lcal, sel, fromAi, planSay, ...r } = E;\n      if (r.kind === \"bday\") { if (!r.who) { b.disabled = false; return toast(\"写一下是谁的生日\", true); } r.name = r.who + \"生日\"; r.mode = \"yearly\"; }\n      const j = await api(UB + \"/save\", { r });\n      store(\"tx_to_\" + CODE, r.to.join(\",\"));\n      S.reminders = j.reminders;\n      E = null;\n      history.back();\n      toast(\"保存好了\");\n    } catch (err) { fail(err); b.disabled = false; }\n  };\n  const d = $(\"#del\");\n  if (d) d.onclick = async () => {\n    if (!confirm(\"确定删除这条提醒？\")) return;\n    try { const j = await api(UB + \"/del\", { id: E.id }); S.reminders = j.reminders; E = null; history.back(); toast(\"已删除\"); } catch (e) { fail(e); }\n  };\n}\n\n/* ======================= 管理页 ======================= */\nasync function adminLoad() {\n  try { A = await api(\"/api/admin/state\"); } catch (e) { return fail(e); }\n  renderAdmin();\n}\nfunction adminLogin() {\n  app.innerHTML = `<div class=\"login\"><img class=\"ic\" src=\"/icon180.png\" alt=\"\"><h1>管理页</h1>\n    <input id=\"pw\" class=\"field\" type=\"password\" placeholder=\"管理密码\" autocomplete=\"current-password\">\n    <button class=\"btn pri\" id=\"go\">登录</button></div>`;\n  const go = async () => {\n    try { await api(\"/api/admin/login\", { pass: $(\"#pw\").value }); } catch (e) { return toast(e.message, true); }\n    try { A = await api(\"/api/admin/state\"); renderAdmin(); }\n    catch (e) { toast(e.login ? \"密码对了，但浏览器没保存登录状态。请确认地址是 https:// 开头，并允许这个网站的 Cookie\" : e.message, true); }\n  };\n  $(\"#go\").onclick = go;\n  $(\"#pw\").addEventListener(\"keydown\", e => { if (e.key === \"Enter\" && !e.isComposing) go(); });\n}\nconst linkOf = u => `${(window.PUB_ORIGIN||location.origin)}/u/${u.code}`;\nfunction fmtT(t) { const p = localParts(t); return `${relDay(t).replace(/ 周.$/, \"\")} ${p.hm}`; }\nfunction renderAdmin() {\n  app.innerHTML = `\n    <div class=\"kicker\">只有你能进 · 管理页 · ${(() => { const t = localParts(Date.now()), L = lunarOf(t.y, t.m, t.d), n = L && lunarName(L); return `${t.m}月${t.d}日 星期${WK[t.dow - 1]}${n ? \" · 农历\" + n.m + n.d : \"\"}`; })()}</div>\n    <h1>定时提醒</h1>\n    <div class=\"stats\"><div class=\"stat\"><div class=\"k\">用户</div><div class=\"v\">${A.users.length}</div></div>\n      <div class=\"stat\"><div class=\"k\">提醒</div><div class=\"v\">${A.total}</div></div>\n      <div class=\"stat\"><div class=\"k\">今天已发</div><div class=\"v g\">${A.sentToday}</div></div></div>\n    ${!A.apps.length ? `<div class=\"tip\" style=\"margin-top:12px\"><div>还没加企业微信应用，推到微信会发不出去。先到最下面加一个。</div></div>` : \"\"}\n    <h2>用户 <button class=\"pill\" id=\"addu\">＋ 加用户</button></h2>\n    <label class=\"who simtog\"><input type=\"checkbox\" id=\"simon\" ${store(\"tx_sim\") !== \"0\" ? \"checked\" : \"\"} style=\"width:22px;height:22px\"><div><div class=\"n\">看别人的页面时，完全模拟他们自己打开</div><div class=\"h\">没有 ⚙︎、没有同步；设了密码要先输密码，输错进不去（输错多了你这个网络也会被锁一会儿，和真的一样）。你自己的页面不受影响</div></div></label>\n    ${A.users.some(u => u.sync) ? `<button class=\"link\" id=\"simlo\" style=\"margin:-6px 0 12px\">模拟时输过的密码作废，下次重新输</button>` : `<div class=\"note\" style=\"margin:-4px 0 12px\">⚠️ 还没标记哪个是你自己的页面，模拟不会生效：在你自己那个用户的「更多」里勾「这是我自己的页面」</div>`}\n    ${A.users.length ? A.users.map((u, i) => { const c = Object.values(PAL)[i % 6]; return `<div class=\"card ucard\">\n      <div class=\"uhd\"><div class=\"av\" style=\"background:${c[1]}\">${esc([...u.name][0] || \"?\")}</div><b>${esc(u.name)}</b><span style=\"color:${c[1]}\">${u.count} 条提醒</span></div>\n      <div class=\"lk\"><code>${esc(linkOf(u))}</code><button data-copy=\"${u.id}\">复制</button></div>\n      <div class=\"sm\">${u.hasPass ? \"密码已设置\" : \"<b style='color:var(--bad)'>没设密码，知道链接就能打开</b>\"} · 把链接发给他们，添加到主屏幕就像个 App</div>\n      <button class=\"accrow\" data-acc=\"${u.id}\"><span class=\"acctx\">📱 ${u.last && u.last.t ? `最近打开：${esc(u.last.os.split(\" · \")[0])} · ${esc(u.last.br)} · ${esc(u.last.where)} · ${agoText(u.last.t)}` : \"还没有打开记录\"}${u.last && u.last.bad ? `<span class=\"accbad\">⚠️ ${u.last.bad} 次陌生设备</span>` : \"\"}</span><span>›</span></button>\n      <div class=\"chl\"><div class=\"lbl\" style=\"margin-top:4px\">他们能推给</div>\n        ${u.ch.length ? u.ch.map(ch => `<div class=\"chrow\" data-u=\"${u.id}\" data-c=\"${ch.id}\"><div class=\"n\">${esc(ch.name)}</div><div class=\"t\">${esc(ch.label)}</div></div>`).join(\"\") : `<div class=\"sm\">还没有，点「加推送对象」</div>`}</div>\n      <div class=\"acts\"><button data-addch=\"${u.id}\">加推送对象</button><button data-view=\"${u.id}\">看他们的提醒</button><button data-pass=\"${u.id}\">${u.hasPass ? \"换密码\" : \"设密码\"}</button><button data-more=\"${u.id}\">更多</button></div>\n    </div>`; }).join(\"\") : `<div class=\"card empty\">还没有用户，点右上角「加用户」</div>`}\n    <h2>最近发送 ${A.log.length ? `<button class=\"link\" id=\"clr\" style=\"font-size:14px\">清空</button>` : \"\"}</h2>\n    <div class=\"card\">${A.log.length ? A.log.map(l => `<div class=\"log\"><div class=\"s ${l.ok ? (l.test ? \"tst\" : \"\") : \"bad\"}\">${l.ok ? (l.test ? \"试发\" : \"成功\") : \"失败\"}</div>\n      <div><div class=\"a\">${esc(l.r)}</div><div class=\"b\">${fmtT(l.t)} · ${esc(l.u)} → ${esc(l.ch)}${l.re ? (l.ok ? \" · 重试后成功\" : \" · 重试也失败\") : \"\"}${l.ok ? \"\" : `<br>${esc(l.err)}`}</div></div></div>`).join(\"\") : `<div class=\"sm\">还没有发送记录</div>`}</div>\n    <h2>企业微信应用 <button class=\"pill\" id=\"addapp\">＋ 加应用</button></h2>\n    <div class=\"card\">\n      <div class=\"sm\" style=\"margin-top:0\">推到微信用的。可以加好几个，给用户加「企业微信成员」推送对象时选用哪个。</div>\n      ${A.apps.length ? A.apps.map(a => `<div class=\"chrow\" data-app=\"${a.id}\"><div class=\"n\">${esc(a.name)}</div><div class=\"t\">${esc(a.corpid)} · ${esc(a.agentid)}${a.hasSecret ? \"\" : \" · <b style='color:var(--bad)'>没填 Secret</b>\"}${a.used.length ? `<br>${esc(a.used.join(\"、\"))} 在用` : \"\"}</div></div>`).join(\"\") : `<div class=\"sm\">还没有，点右上角「加应用」</div>`}\n    </div>\n    <h2>企业微信群机器人 <button class=\"pill\" id=\"addbot\">＋ 加机器人</button></h2>\n    <div class=\"card\">\n      <div class=\"sm\" style=\"margin-top:0\">往企业微信群里发消息用的。加在这里，给用户加「企业微信群机器人」推送对象时直接选，不用每次贴地址。</div>\n      ${A.bots.length ? A.bots.map(x => `<div class=\"chrow\" data-bot=\"${x.id}\"><div class=\"n\">${esc(x.name)}</div><div class=\"t\">key ${esc(x.key)}${x.used.length ? `<br>${esc(x.used.join(\"、\"))} 在用` : \"\"}</div></div>`).join(\"\") : `<div class=\"sm\">还没有，点右上角「加机器人」</div>`}\n    </div>\n    <h2>家里空气（路由管家）</h2>\n    <div class=\"card\">\n      <div class=\"sm\" style=\"margin-top:0\">${A.rk ? `✅ 已填：${esc(A.rk.host)}:${A.rk.port}。打开页面时问一次路由器，点空气卡片再问一次。` : \"填了以后，可以在某个用户的「更多」里打开「显示家里空气」，他们页面顶上就会显示大金传感器的读数。\"}</div>\n      <div class=\"f\"><div class=\"lbl\">路由管家的连接设置</div><textarea class=\"field\" id=\"rkt\" rows=\"2\" placeholder=\"${A.rk ? \"已填写，要换就粘贴新的\" : \"路由管家 App → 设置 → 只复制连接设置，整串粘贴到这里\"}\"></textarea>\n        <div class=\"help\">只用来问路由器要空气读数，不会做别的。</div></div>\n      <div class=\"row2\"><button class=\"btn out\" id=\"rkg\">取一次试试</button><button class=\"btn pri\" id=\"rks\">保存</button></div>\n      ${A.rk ? `<button class=\"btn del\" id=\"rkc\">删掉连接设置</button>` : \"\"}\n    </div>\n    <h2>AI 一句话加提醒</h2>\n    <div class=\"card\">\n      <div class=\"sm\" style=\"margin-top:0\">简单的说法（明天 8 点开会、每周三看球…）程序自己就认了，不用 AI。认不准的才交给下面的 AI。<br>\n        ${A.ai.bound ? \"✅\" : \"⚪\"} Cloudflare Workers AI${A.ai.bound ? \" 已开启（免费，也负责听写语音兜底）\" : \" 没开：到 Worker 的「设置 → 绑定 → 添加 → Workers AI」，变量名填 <b>AI</b>\"}<br>\n        ${A.ai.hasZhipu ? \"✅\" : \"⚪\"} 智谱${A.ai.hasZhipu ? \" 已填（glm-4-flash 免费；语音转文字也用它，按分钟收费）\" : \" 没填\"}<br>\n        ${A.ai.hasDs ? \"✅\" : \"⚪\"} DeepSeek${A.ai.hasDs ? ` 已填 <span id=\"dsbal\">· 余额查询中…</span>` : \" 没填（要充值才能用，很便宜）\"}</div>\n      ${aiUseHtml(A.usage)}\n      <div class=\"f\"><label class=\"chk\"><input type=\"checkbox\" id=\"aiall\" ${A.ai.all ? \"checked\" : \"\"}> <b>全部交给 AI</b></label>\n        <div class=\"sm\">打开：每句话都让 AI 理解，不用程序快速识别。会慢一两秒，每句都用一点 AI 额度。<br>关掉：简单的话程序直接认（不到 1 秒、不花钱），认不准的才交给 AI。<br>每条提醒后面有小标志：<span class=\"byb ai\">AI</span> AI 认的　<span class=\"byb qk\">程序</span> 程序认的　<span class=\"byb hd\">手填</span> 手动填的</div></div>\n      <div class=\"f\"><div class=\"lbl\">AI 先用哪个，再用哪个</div>\n        <div class=\"row3\">${[0, 1, 2].map(i => `<div><div class=\"sub3\">${[\"第一\", \"第二\", \"第三\"][i]}</div><select class=\"field\" id=\"aio${i}\">${[[\"\", \"不用\"], [\"deepseek\", \"DeepSeek\"], [\"zhipu\", \"智谱\"], [\"cf\", \"Cloudflare\"]].map(([v, t]) => `<option value=\"${v}\" ${(A.ai.order || [])[i] === v ? \"selected\" : \"\"}>${t}</option>`).join(\"\")}</select></div>`).join(\"\")}</div>\n        <div class=\"sm\">按第一、第二、第三的顺序试，前一个出错或超时就换下一个；选「不用」的不会用到。没填 Key 的会跳过。规律提醒也按这个顺序。</div></div>\n      <div class=\"f\"><div class=\"lbl\">智谱 API Key</div><input class=\"field\" id=\"zk\" type=\"password\" placeholder=\"${A.ai.hasZhipu ? \"已填写，不改就留空\" : \"open.bigmodel.cn 控制台 → API Keys\"}\" autocomplete=\"new-password\">\n        ${A.ai.hasZhipu ? `<label class=\"help\"><input type=\"checkbox\" id=\"zclr\"> 删掉智谱 Key</label>` : \"\"}</div>\n      <div class=\"f\"><div class=\"lbl\">DeepSeek API Key</div><input class=\"field\" id=\"dk\" type=\"password\" placeholder=\"${A.ai.hasDs ? \"已填写，不改就留空\" : \"platform.deepseek.com → API Keys\"}\" autocomplete=\"new-password\">\n        ${A.ai.hasDs ? `<label class=\"help\"><input type=\"checkbox\" id=\"dclr\"> 删掉 DeepSeek Key</label>` : \"\"}</div>\n      <div class=\"row2\"><div class=\"f\"><div class=\"lbl\">智谱模型</div><input class=\"field\" id=\"zm\" value=\"${esc(A.ai.zhipuModel)}\" placeholder=\"glm-4-flash\" autocomplete=\"off\"></div>\n        <div class=\"f\"><div class=\"lbl\">DeepSeek 模型</div><input class=\"field\" id=\"dm\" value=\"${esc(A.ai.dsModel)}\" placeholder=\"deepseek-flash\" autocomplete=\"off\"></div></div>\n      <div class=\"f\"><div class=\"lbl\">Cloudflare 模型</div><input class=\"field\" id=\"aim\" value=\"${esc(A.ai.model)}\" placeholder=\"留空 = 自动\" autocomplete=\"off\"></div>\n      <div class=\"row2\"><button class=\"btn out\" id=\"ait\">试一句</button><button class=\"btn pri\" id=\"ais\">保存</button></div>\n    </div>\n<h2>设置搬家</h2>\n    <div class=\"card\"><div class=\"help\" style=\"margin-top:0\">企业微信应用、群机器人和 AI Key（DeepSeek、智谱）在「定时提醒」和「记账本」之间一键搬过去，不用再填一遍。</div>\n      <div class=\"row2\"><button class=\"btn out\" id=\"mvx\">导出设置</button><button class=\"btn pri\" id=\"mvm\">导入设置</button></div></div>\n    <h2>发送失败通知你</h2>\n    <div class=\"card\">\n      <div class=\"sm\" style=\"margin-top:0\">有提醒没发出去、或者自检发现问题时，用这个应用发一条给你。${A.notifyMe ? `账号不填，就发到「${esc(A.notifyMe)}」页面的推送方式。` : \"账号不填就不通知。\"}</div>\n      <div class=\"row2\"><div class=\"f\"><div class=\"lbl\">用哪个应用</div><select class=\"field\" id=\"nfa\">${A.apps.map(a => `<option value=\"${a.id}\" ${a.id === A.notify.app ? \"selected\" : \"\"}>${esc(a.name)}</option>`).join(\"\") || `<option value=\"\">（先加应用）</option>`}</select></div>\n        <div class=\"f\"><div class=\"lbl\">你的成员账号</div><input class=\"field\" id=\"nfu\" value=\"${esc(A.notify.user)}\" placeholder=\"可不填\" autocomplete=\"off\"></div></div>\n      <button class=\"btn pri\" id=\"nfs\" disabled>已保存</button>\n    </div>\n    <h2>每天自检</h2>\n    <div class=\"card\">\n      <div class=\"sm\" style=\"margin-top:0\">每天检查一遍：企业微信应用能不能连上、推送对象有没有失效、最近有没有发不出去的${A.rk ? \"、家里空气\" : \"\"}${A.ai.hasZhipu ? \"、智谱\" : \"\"}${A.ai.hasDs ? \"、DeepSeek 余额\" : \"\"}。发现问题就通知你。</div>\n      ${checkHtml(A.check)}\n      <div class=\"row2\"><div class=\"f\"><div class=\"lbl\">每天几点检查</div><input class=\"field\" type=\"time\" id=\"ckt\" value=\"${A.checkCfg.time}\"></div>\n        <div class=\"f\"><div class=\"lbl\">开关</div><select class=\"field\" id=\"cko\"><option value=\"1\">开</option><option value=\"0\" ${A.checkCfg.off ? \"selected\" : \"\"}>关</option></select></div></div>\n      <label class=\"who\" style=\"cursor:pointer;margin-top:4px\"><input type=\"checkbox\" id=\"ckw\" ${A.checkCfg.weekly ? \"checked\" : \"\"} style=\"width:22px;height:22px\"><div><div class=\"n\">每周一没问题也发一条「一切正常」</div><div class=\"h\">收到了就说明自检还在正常跑</div></div></label>\n      <div class=\"row2\"><button class=\"btn out\" id=\"ckn\">现在检查一次</button><button class=\"btn pri\" id=\"cks\">保存</button></div>\n    </div>\n    <button class=\"btn del\" id=\"out\">退出登录</button>\n    <div class=\"sm\" style=\"text-align:center\">定时提醒 ${esc(A.version)}</div>`;\n\n  $(\"#addu\").onclick = () => userSheet();\n  $(\"#mvx\").onclick = moveExport;\n  $(\"#mvm\").onclick = moveImport;\n  if ($(\"#simlo\")) $(\"#simlo\").onclick = async () => { await api(\"/api/ulogout\", {}).catch(() => {}); dropLast(); toast(\"好了，再打开设了密码的页面会要你重新输\"); };\n  $(\"#simon\").onchange = e => { store(\"tx_sim\", e.target.checked ? \"1\" : \"0\"); toast(e.target.checked ? \"已打开模拟\" : \"已关闭模拟：看别人页面时会带管理按钮\"); };\n  $(\"#cks\").onclick = () => act(\"checkcfg\", { time: $(\"#ckt\").value, weekly: $(\"#ckw\").checked, off: $(\"#cko\").value === \"0\" }, $(\"#cko\").value === \"0\" ? \"已关闭每天自检\" : `保存好了，每天 ${$(\"#ckt\").value} 自检`);\n  $(\"#ckn\").onclick = async () => {\n    const b = $(\"#ckn\"); b.disabled = true; b.textContent = \"检查中…\";\n    try { const j = await api(\"/api/admin/checknow\", {}); toast(j.check.bad.length ? `发现 ${j.check.bad.length} 个问题` : \"✅ 一切正常\"); await adminLoad(); }\n    catch (e) { fail(e); b.disabled = false; b.textContent = \"现在检查一次\"; }\n  };\n  $(\"#out\").onclick = async () => { await api(\"/api/logout\", {}).catch(() => {}); adminLogin(); };\n  const clr = $(\"#clr\");\n  if (clr) clr.onclick = async () => { if (confirm(\"清空发送记录？\")) { await api(\"/api/admin/clearlog\", {}).catch(fail); adminLoad(); } };\n  const U = id => A.users.find(u => u.id === id);\n  app.querySelectorAll(\"[data-copy]\").forEach(b => (b.onclick = () => copy(linkOf(U(b.dataset.copy)))));\n  app.querySelectorAll(\"[data-view]\").forEach(b => (b.onclick = () => (location.href = \"/u/\" + U(b.dataset.view).code)));\n  app.querySelectorAll(\"[data-pass]\").forEach(b => (b.onclick = () => passSheet(U(b.dataset.pass))));\n  app.querySelectorAll(\"[data-more]\").forEach(b => (b.onclick = () => moreSheet(U(b.dataset.more))));\n  app.querySelectorAll(\"[data-acc]\").forEach(b => (b.onclick = () => accSheet(U(b.dataset.acc))));\n  app.querySelectorAll(\"[data-addch]\").forEach(b => (b.onclick = () => chSheet(U(b.dataset.addch), null)));\n  app.querySelectorAll(\".chrow\").forEach(el => (el.onclick = () => { const u = U(el.dataset.u); chSheet(u, u.ch.find(x => x.id === el.dataset.c)); }));\n  $(\"#addapp\").onclick = () => appSheet(null);\n  $(\"#addbot\").onclick = () => botSheet(null);\n  app.querySelectorAll(\"[data-bot]\").forEach(el => (el.onclick = () => botSheet(A.bots.find(x => x.id === el.dataset.bot))));\n  $(\"#rks\").onclick = () => { const t = $(\"#rkt\").value.trim(); if (!t) return toast(\"先粘贴连接设置\", true); act(\"rk\", { text: t }, \"保存好了\"); };\n  if ($(\"#rkc\")) $(\"#rkc\").onclick = () => confirm(\"删掉路由管家的连接设置？\") && act(\"rk\", { clear: true }, \"已删除\");\n  $(\"#rkg\").onclick = async e => {\n    e.target.disabled = true; e.target.textContent = \"正在问路由器…\";\n    try { const j = await api(\"/api/admin/rktest\", {}); const n = j.now || {}; alert(n.online ? `取到了：CO₂ ${n.co2}  PM2.5 ${n.pm25}  温度 ${n.temp}°  湿度 ${n.hum}%  TVOC ${n.tvoc}` : j.host ? \"路由器回应了，但大金传感器连不上\" : \"路由器回应了，但路由管家里没填空气传感器\"); } catch (err) { fail(err); }\n    e.target.disabled = false; e.target.textContent = \"取一次试试\";\n  };\n  const aiForm = () => ({ model: $(\"#aim\").value, zhipuKey: $(\"#zk\").value, zhipuModel: $(\"#zm\").value, clearZhipu: $(\"#zclr\")?.checked, dsKey: $(\"#dk\").value, dsModel: $(\"#dm\").value, clearDs: $(\"#dclr\")?.checked,\n    all: $(\"#aiall\").checked, order: [0, 1, 2].map(i => $(\"#aio\" + i).value).filter(Boolean) });\n  $(\"#ais\").onclick = () => { const f = aiForm(); if (!f.order.length) return toast(\"至少选一个 AI，三个不能全是「不用」\", true); act(\"ai\", f, \"保存好了\"); };\n  if ($(\"#dsbal\")) api(\"/api/admin/dsbal\", {}).then(j => { $(\"#dsbal\").textContent = `· 余额 ${j.bal.total} 元${Number(j.bal.granted) > 0 ? `（含赠送 ${j.bal.granted}）` : \"\"}${j.bal.ok ? \"\" : \" · 不能用了，要充值\"}`; }).catch(e => { $(\"#dsbal\").textContent = \"· 余额查不到：\" + e.message; });\n  $(\"#ait\").onclick = async e => {\n    const say = prompt(\"说一句话试试（简单的句子程序自己就认了，不会用到 AI，所以默认是一句带农历的）：\", \"明年农历三月二十早上8点提醒我吃蛋糕\");\n    if (!say) return;\n    e.target.disabled = true; e.target.textContent = \"AI 正在理解…\";\n    try {\n      // 先把这里填的 Key、优先顺序存起来，再试（以前要先点保存才会用新填的 Key）\n      await api(\"/api/admin/ai\", aiForm());\n      const j = await api(\"/api/admin/aitest\", { say });\n      const d = j.draft;\n      alert((j.trace || []).join(\"\\n\") + `\\n\\n理解成：${d.kind === \"bday\" ? (d.who || \"\") + \"的生日\" : d.name}，${d.mode}${d.dates && d.dates.length ? \" \" + d.dates.join(\"、\") : \"\"}${d.ym ? ` ${d.ycal === \"lunar\" ? \"农历\" : \"\"}${d.ym}月${d.yd}日` : \"\"} ${(d.times || []).join(\" \")}`);\n      adminLoad();\n    } catch (err) { alert(\"没成功：\\n\" + err.message); }\n    e.target.disabled = false; e.target.textContent = \"试一句\";\n  };\n  app.querySelectorAll(\"[data-app]\").forEach(el => (el.onclick = () => appSheet(A.apps.find(a => a.id === el.dataset.app))));\n  const nfDirty = () => { const d = $(\"#nfa\").value !== (A.notify.app || $(\"#nfa\").value) || $(\"#nfu\").value.trim() !== (A.notify.user || \"\"); $(\"#nfs\").disabled = !d; $(\"#nfs\").textContent = d ? \"保存\" : \"已保存\"; };\n  $(\"#nfa\").onchange = nfDirty; $(\"#nfu\").oninput = nfDirty;\n  $(\"#nfs\").onclick = () => act(\"notify\", { app: $(\"#nfa\").value, user: $(\"#nfu\").value }, $(\"#nfu\").value.trim() ? \"保存好了，发不出去时会通知你\" : \"保存好了（没填账号，发不出去时不通知）\");\n}\nfunction appSheet(a) {\n  sheet(a ? esc(a.name) : \"加企业微信应用\", `\n    <div class=\"f\"><div class=\"lbl\">名字（自己认得就行）</div><input class=\"field\" id=\"an\" value=\"${esc(a?.name || \"\")}\" placeholder=\"比如：家里提醒\"></div>\n    <div class=\"f\"><div class=\"lbl\">企业ID（corpid）</div><input class=\"field\" id=\"ac\" value=\"${esc(a?.corpid || \"\")}\" placeholder=\"ww 开头\" autocomplete=\"off\">\n      <div class=\"help\">企业微信管理后台 → 我的企业 → 最下面「企业ID」。</div></div>\n    <div class=\"f\"><div class=\"lbl\">AgentId</div><input class=\"field\" id=\"ag\" inputmode=\"numeric\" value=\"${esc(a?.agentid || \"\")}\" autocomplete=\"off\"></div>\n    <div class=\"f\"><div class=\"lbl\">Secret</div><input class=\"field\" id=\"as\" type=\"password\" placeholder=\"${a?.hasSecret ? \"已填写，不改就留空\" : \"应用详情页里的 Secret\"}\" autocomplete=\"new-password\">\n      <div class=\"help\">应用管理 → 点开这个应用 → AgentId 和 Secret 都在这页。</div></div>\n    ${a ? `<div class=\"f\"><div class=\"lbl\">发条测试给（成员账号）</div><input class=\"field\" id=\"at\" value=\"${esc(A.notify.user)}\" autocomplete=\"off\"></div><button class=\"btn out\" id=\"tst\">发条测试</button>` : \"\"}\n    <button class=\"btn pri\" id=\"ok\">保存</button>\n    ${a ? `<button class=\"btn del\" id=\"dl\">删除这个应用</button>` : \"\"}`, (m, close) => {\n    const q = s => m.querySelector(s);\n    q(\"#ok\").onclick = () => act(\"app\", { id: a?.id, name: q(\"#an\").value, corpid: q(\"#ac\").value, agentid: q(\"#ag\").value, secret: q(\"#as\").value }, \"保存好了\", close);\n    if (a) {\n      q(\"#tst\").onclick = async e => {\n        e.target.disabled = true;\n        try { await api(\"/api/admin/apptest\", { id: a.id, touser: q(\"#at\").value }); toast(\"发出去了，看看微信收到没有\"); } catch (err) { fail(err); }\n        e.target.disabled = false;\n      };\n      q(\"#dl\").onclick = () => confirm(`删除应用「${a.name}」？`) && act(\"delapp\", { id: a.id }, \"已删除\", close);\n    }\n  });\n}\nfunction botSheet(x) {\n  sheet(x ? esc(x.name) : \"加企业微信群机器人\", `\n    <div class=\"f\"><div class=\"lbl\">名字（自己认得就行）</div><input class=\"field\" id=\"bn\" value=\"${esc(x?.name || \"\")}\" placeholder=\"比如：家里人的群\"></div>\n    <div class=\"f\"><div class=\"lbl\">Webhook 地址</div><input class=\"field\" id=\"bu\" placeholder=\"${x ? `已填写（key ${esc(x.key)}），不改就留空` : \"https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=…\"}\" autocomplete=\"off\">\n      <div class=\"help\">企业微信群 → 右上角 ··· → 消息推送（或「群机器人」）→ 添加 → 复制 Webhook 地址。这个地址谁拿到都能往群里发消息，别外传。</div></div>\n    ${x ? `<button class=\"btn out\" id=\"tst\">往群里发条测试</button>` : \"\"}\n    <button class=\"btn pri\" id=\"ok\">保存</button>\n    ${x ? `<button class=\"btn del\" id=\"dl\">删除这个机器人</button>` : \"\"}`, (m, close) => {\n    const q = s => m.querySelector(s);\n    q(\"#ok\").onclick = () => act(\"bot\", { id: x?.id, name: q(\"#bn\").value, url: q(\"#bu\").value }, \"保存好了\", close);\n    if (x) {\n      q(\"#tst\").onclick = async e => {\n        e.target.disabled = true;\n        try { await api(\"/api/admin/bottest\", { id: x.id }); toast(\"发出去了，看看群里收到没有\"); } catch (err) { fail(err); }\n        e.target.disabled = false;\n      };\n      q(\"#dl\").onclick = () => confirm(`删除机器人「${x.name}」？`) && act(\"delbot\", { id: x.id }, \"已删除\", close);\n    }\n  });\n}\nasync function copy(s, what) {\n  try { await navigator.clipboard.writeText(s); toast((what || \"链接\") + \"已复制\"); }\n  catch { prompt(\"复制这个：\", s); }\n}\nasync function shortcutSheet(u, reset) {\n  let j;\n  try { j = await api(\"/api/admin/shortcut\", { id: u.id, reset: !!reset }); } catch (e) { return fail(e); }\n  const url = (window.PUB_ORIGIN||location.origin) + \"/api/s/\" + j.code, back = `webapp://${(window.PUB_HOST||location.host)}/u/${j.code}#refresh`;   // webapp:// 后面直接接域名，不能带 https://\n  sheet(`${esc(u.name)} 的快捷指令 / Siri`, `<div class=\"help\" style=\"margin:-4px 0 10px\">在 iPhone「快捷指令」App 里建一个，以后说「嘿 Siri，加提醒」，说一句话就加好；问「今天有什么提醒」也会念给你听。</div>\n    <div class=\"lbl\">地址</div><div class=\"lk\"><code>${esc(url)}</code><button id=\"cpu\">复制</button></div>\n    <div class=\"lbl\" style=\"margin-top:10px\">密钥（相当于密码，别发到群里）</div><div class=\"lk\"><code>${esc(j.key)}</code><button id=\"cpk\">复制</button></div>\n    <div class=\"lbl\" style=\"margin-top:10px\">打开链接（加完跳回提醒页面并刷新）</div><div class=\"lk\"><code>${esc(back)}</code><button id=\"cpb\">复制</button></div>\n    <div class=\"help\" style=\"margin-top:6px\">要先在 Safari 里把这个人的提醒页面「添加到主屏幕」，打开链接才会跳到桌面上的那个图标。自己手打的话注意：<b>webapp://</b> 后面直接接域名，<b>不要再写 https://</b>，不然 iPhone 会打开别的主屏幕网页（比如记账本）。</div>\n    <div class=\"scsteps\">\n      <b>在 iPhone 上这样建：</b>\n      <ol>\n        <li>打开「快捷指令」App → 右上角 <b>＋</b> → 名字改成「<b>加提醒</b>」（以后对 Siri 说的就是这个名字）。</li>\n        <li>点「添加操作」，搜「<b>听写文本</b>」加进来，语言选「中文（中国大陆）」。</li>\n        <li>再搜「<b>获取 URL 内容</b>」加进来：\n          <ul><li>URL 粘贴上面的<b>地址</b></li>\n          <li>点「显示更多」：方法选 <b>POST</b>，请求体选 <b>JSON</b></li>\n          <li>点「添加新字段」→「文本」，键填 <b>key</b>，值粘贴上面的<b>密钥</b></li>\n          <li>再加一个「文本」字段，键填 <b>say</b>，值点一下，选上面的「<b>听写的文本</b>」</li></ul></li>\n        <li>再搜「<b>显示结果</b>」加进来（想让 Siri 念出来就换成「<b>朗读文本</b>」）。</li>\n        <li>想加完自动打开提醒页面：最后搜「<b>打开 URL</b>」加进来，粘贴上面的<b>打开链接</b>（带 #refresh 的那个），新加的提醒会马上出现。不想跳过去就不加这步。</li>\n      </ol>\n      <b>想问今天有什么提醒：</b>再建一个叫「今天的提醒」的快捷指令，不要「听写文本」，say 字段直接填「今天有什么提醒」，其余一样。\n    </div>\n    <button class=\"btn out\" id=\"scr\">换一个新密钥（旧的快捷指令会失效）</button>`, (m, close) => {\n    m.querySelector(\"#cpu\").onclick = () => copy(url, \"地址\");\n    m.querySelector(\"#cpk\").onclick = () => copy(j.key, \"密钥\");\n    m.querySelector(\"#cpb\").onclick = () => copy(back, \"打开链接\");\n    m.querySelector(\"#scr\").onclick = () => confirm(\"换了以后，之前建的快捷指令要把密钥改成新的才能用。确定？\") && (close(), shortcutSheet(u, true));\n  });\n}\nfunction sheet(title, body, mount) {\n  const m = document.createElement(\"div\");\n  m.className = \"mask\";\n  m.innerHTML = `<div class=\"sheet\"><h3><span>${title}</span><button class=\"link\" data-close>关闭</button></h3>${body}</div>`;\n  document.body.appendChild(m);\n  const close = () => m.remove();\n  m.onclick = e => { if (e.target === m || e.target.hasAttribute(\"data-close\")) close(); };\n  mount && mount(m, close);\n  const f = m.querySelector(\"input,textarea\");\n  if (f && !(\"ontouchstart\" in window)) f.focus();\n  return m;\n}\nasync function act(path, data, okMsg, close) {\n  try { const j = await api(\"/api/admin/\" + path, data); okMsg && toast(okMsg); close && close(); await adminLoad(); return j; } catch (e) { fail(e); }\n}\nfunction userSheet(u) {\n  sheet(u ? \"改名字\" : \"加用户\", `<div class=\"f\"><div class=\"lbl\">名字（他们页面上会显示「XX的提醒」）</div><input class=\"field\" id=\"un\" value=\"${esc(u?.name || \"\")}\" placeholder=\"比如：爸妈\"></div>\n    <button class=\"btn pri\" id=\"ok\">${u ? \"保存\" : \"加上\"}</button>`, (m, close) => {\n    m.querySelector(\"#ok\").onclick = () => act(\"user\", { id: u?.id, name: m.querySelector(\"#un\").value }, u ? \"改好了\" : \"加好了，接着给他们加推送对象和密码\", close);\n  });\n}\nfunction passSheet(u) {\n  sheet(`${esc(u.name)} 的密码`, `<div class=\"f\"><div class=\"lbl\">新密码</div><input class=\"field\" id=\"pw\" autocomplete=\"off\" placeholder=\"比如 6 位数字，方便老人记\"></div>\n    <div class=\"help\">他们第一次打开链接时输一次，以后同一台手机就不用再输。改了密码，之前登录过的手机要重新输。<br>留空保存 = 不要密码（知道链接就能打开，不建议）。</div>\n    <button class=\"btn pri\" id=\"ok\">保存</button>`, (m, close) => {\n    m.querySelector(\"#ok\").onclick = () => {\n      const pw = m.querySelector(\"#pw\").value.trim();\n      if (!pw && !confirm(\"不设密码，知道链接的人都能打开。确定？\")) return;\n      act(\"pass\", { id: u.id, pass: pw }, pw ? `密码改好了：${pw}（记得告诉他们）` : \"已取消密码\", close);\n    };\n  });\n}\nfunction aiUseHtml(U) {\n  if (!U) return \"\";\n  const K = [[\"quick\", \"程序直接认（不用 AI）\"], [\"zhipu\", \"智谱\"], [\"deepseek\", \"DeepSeek\"], [\"cf\", \"Cloudflare AI\"], [\"asr_zhipu\", \"智谱语音转文字\"], [\"asr_cf\", \"Cloudflare 语音转文字\"]];\n  const cell = (w, k) => { const e = U[w][k]; if (!e || !e.n) return \"<td>-</td>\"; return `<td>${e.n} 次${e.tok ? `<br><span>${e.tok >= 10000 ? (e.tok / 10000).toFixed(1) + \" 万\" : e.tok} token</span>` : \"\"}${e.sec ? `<br><span>${e.sec >= 60 ? (e.sec / 60).toFixed(1) + \" 分钟\" : Math.round(e.sec) + \" 秒\"}</span>` : \"\"}</td>`; };\n  const rows = K.filter(([k]) => U.d30[k]).map(([k, t]) => `<tr><th>${t}</th>${cell(\"today\", k)}${cell(\"d7\", k)}${cell(\"d30\", k)}</tr>`).join(\"\");\n  const asr = U.d30.asr_zhipu && U.d30.asr_zhipu.sec ? `<div class=\"ckl ckg\">智谱语音转文字按 0.06 元/分钟算，这 30 天大约 ${(U.d30.asr_zhipu.sec / 60 * 0.06).toFixed(2)} 元</div>` : \"\";\n  const last = U.last ? `<div class=\"ckl ckg\">最近一次用的：${esc(U.last.model)}${U.last.ms ? `，用了 ${(U.last.ms / 1000).toFixed(1)} 秒` : \"\"}（${agoText(U.last.at)}）</div>` : \"\";\n  return `<div class=\"ckbox\"><div class=\"ckh\">用量</div>${rows ? `<table class=\"usetb\"><tr><th></th><td>今天</td><td>7 天</td><td>30 天</td></tr>${rows}</table>` : `<div class=\"ckl ckg\">还没用过</div>`}${last}${asr}</div>`;\n}\nfunction checkHtml(c) {\n  if (!c) return `<div class=\"ckbox\">还没检查过</div>`;\n  const q = localParts(c.at);\n  const head = `上次检查：${q.m}月${q.d}日 ${q.hm}${c.why === \"manual\" ? \"（手动）\" : \"\"}`;\n  return `<div class=\"ckbox ${c.bad.length ? \"bad\" : \"ok\"}\"><div class=\"ckh\">${head} · ${c.bad.length ? `⚠️ ${c.bad.length} 个问题` : \"✅ 一切正常\"}</div>\n    ${c.bad.map(x => `<div class=\"ckl\">• ${esc(x)}</div>`).join(\"\")}${(c.tip || []).map(x => `<div class=\"ckl ckg\">提示：${esc(x)}</div>`).join(\"\")}\n    ${c.notifyErr ? `<div class=\"ckl\">⚠️ 通知没发出去：${esc(c.notifyErr)}</div>` : c.sent ? `<div class=\"ckl ckg\">已经发通知给你</div>` : \"\"}</div>`;\n}\nfunction agoText(t) {\n  const m = Math.floor((Date.now() - t) / 60000);\n  if (m < 1) return \"刚刚\";\n  if (m < 60) return m + \" 分钟前\";\n  if (m < 1440) return Math.floor(m / 60) + \" 小时前\";\n  const q = localParts(t);\n  return m < 7 * 1440 ? Math.floor(m / 1440) + \" 天前\" : `${q.m}月${q.d}日`;\n}\nasync function accSheet(u) {\n  let j;\n  try { j = await api(\"/api/admin/access\", { id: u.id }); } catch (e) { return fail(e); }\n  const K = { open: \"打开\", login: \"登录\", fail: \"❌ 密码错\" };\n  const rows = j.list.map((x, i) => { const q = localParts(x.t); return `<div class=\"acci ${x.kind === \"fail\" ? \"bad\" : \"\"}\">\n      <div class=\"acct\">${q.m}月${q.d}日 ${q.hm} · ${K[x.kind] || x.kind}${x.ok ? \"\" : ' <span class=\"acctag\">陌生设备</span>'}</div>\n      <div class=\"accd\">${esc(x.os)} · ${esc(x.br)}${x.scr ? \" · 屏幕 \" + esc(x.scr) : \"\"}</div>\n      <div class=\"accw\">${esc(x.where)}${x.net ? \" · \" + esc(x.net) : \"\"} · ${esc(x.ip)}</div>\n      ${x.ok || j.list.findIndex(y => y.dk === x.dk) !== i ? \"\" : `<button class=\"acclink\" data-tr=\"${i}\">是他们的，设为可信设备</button>`}</div>`; }).join(\"\");\n  const trs = j.trust.map((x, i) => `<div class=\"acci accrw\"><div><div class=\"accd\">${esc(x.os)}</div><div class=\"accw\">屏幕 ${esc(x.dk.split(\"|\")[1] || \"不知道\")}${x.last ? \" · 最近 \" + agoText(x.last) : \"\"}${x.auto ? \" · 自动加的（他们最常用的）\" : \"\"}</div></div><button class=\"acclink\" data-un=\"${i}\">移除</button></div>`).join(\"\");\n  sheet(`${esc(u.name)} 的登录设备`, `\n    <div class=\"help\" style=\"margin:-4px 0 6px\"><b>可信设备（${j.trust.length}）</b>：这些设备打开不推送。按「哪种设备 + 屏幕大小」认，系统升级、换浏览器、换网络都还算同一台；同型号的两台手机分不出来。</div>\n    ${trs || '<div class=\"ckbox\">还没有。他们下次打开时，那台会自动当成可信设备。</div>'}\n    <div class=\"help\" style=\"margin:14px 0 6px\"><b>最近打开</b>：不在可信设备里的会标「陌生设备」并推送给你，同一台一天最多推一次。同一台设备、同一个网络 6 小时内只记一次；你用管理员身份打开不算。</div>\n    ${rows || `<div class=\"ckbox\">还没有记录。新版本部署之后，他们再打开时才会开始记。</div>`}\n    <label class=\"who\" style=\"cursor:pointer;margin-top:12px\"><input type=\"checkbox\" id=\"watch\" ${A.watch ? \"checked\" : \"\"} style=\"width:22px;height:22px\"><div><div class=\"n\">陌生设备打开、或连续输错密码时通知我</div><div class=\"h\">所有用户通用</div></div></label>\n    ${j.list.length ? `<button class=\"btn out\" id=\"accc\">清空 ${esc(u.name)} 的打开记录（可信设备留着）</button>` : \"\"}`, (m, close) => {\n    const again = () => { close(); accSheet(u); };\n    m.querySelector(\"#watch\").onchange = e => act(\"watch\", { on: e.target.checked }, e.target.checked ? \"已打开：陌生设备会通知你\" : \"已关闭陌生设备通知\");\n    m.querySelectorAll(\"[data-tr]\").forEach(b => b.onclick = async () => { const x = j.list[+b.dataset.tr]; if (await act(\"trust\", { id: u.id, dk: x.dk, on: true }, \"已设为可信，这台以后不推了\")) again(); });\n    m.querySelectorAll(\"[data-un]\").forEach(b => b.onclick = async () => { const x = j.trust[+b.dataset.un]; if (!confirm(`把「${x.os}」从可信设备里移除？以后它再打开会通知你。`)) return; if (await act(\"trust\", { id: u.id, dk: x.dk, on: false }, \"已移除\")) again(); });\n    const c = m.querySelector(\"#accc\");\n    if (c) c.onclick = () => confirm(\"清空打开记录？可信设备不会删。\") && act(\"accclear\", { id: u.id }, \"已清空\", close);\n  });\n}\nfunction moreSheet(u) {\n  sheet(esc(u.name), `<label class=\"who\" style=\"cursor:pointer\"><input type=\"checkbox\" id=\"uair\" ${u.air ? \"checked\" : \"\"} style=\"width:22px;height:22px\"><div><div class=\"n\">在他们页面上显示「家里空气」</div><div class=\"h\">大金传感器的读数，要先在管理页填路由管家的连接设置</div></div></label>\n    <label class=\"who\" style=\"cursor:pointer\"><input type=\"checkbox\" id=\"uplan\" ${u.plan ? \"checked\" : \"\"} ${u.sync ? \"disabled\" : \"\"} style=\"width:22px;height:22px\"><div><div class=\"n\">可以用「✨ AI 规律提醒」${u.sync ? \"（我自己的页面一直能用）\" : \"\"}</div><div class=\"h\">比如今天 1.5 颗明天 1 颗轮着来、前 7 天 2 颗之后 1 颗。用 DeepSeek 写规律，每条不到一分钱</div></div></label>\n    <label class=\"who\" style=\"cursor:pointer\"><input type=\"checkbox\" id=\"usync\" ${u.sync ? \"checked\" : \"\"} style=\"width:22px;height:22px\"><div><div class=\"n\">这是我自己的页面（能把生日同步给别人）</div><div class=\"h\">只能有一个，勾了这个，其他人的页面就不能同步</div></div></label>\n    <button class=\"btn out\" id=\"sc\">📲 快捷指令 / Siri 加提醒</button>\n    <button class=\"btn out\" id=\"rn\">改名字</button><button class=\"btn out\" id=\"rl\">换一个新链接</button>\n    <div class=\"help\">换链接后，旧链接马上失效，要把新链接重新发给他们。</div>\n    <button class=\"btn del\" id=\"du\">删除这个用户（连同他们的提醒）</button>`, (m, close) => {\n    m.querySelector(\"#uair\").onchange = e => act(\"useropt\", { id: u.id, air: e.target.checked }, e.target.checked ? \"已打开：他们页面上会显示家里空气\" : \"已关闭家里空气\");\n    m.querySelector(\"#uplan\").onchange = e => act(\"useropt\", { id: u.id, plan: e.target.checked }, e.target.checked ? `已打开：「${u.name}」可以用 AI 规律提醒了` : \"已关闭 AI 规律提醒（已经建好的照常提醒）\");\n    m.querySelector(\"#usync\").onchange = e => act(\"useropt\", { id: u.id, sync: e.target.checked }, e.target.checked ? `已设好：只有「${u.name}」的页面能同步生日` : \"已取消\");\n    m.querySelector(\"#rn\").onclick = () => { close(); userSheet(u); };\n    m.querySelector(\"#sc\").onclick = () => { close(); shortcutSheet(u); };\n    m.querySelector(\"#rl\").onclick = () => confirm(\"旧链接会失效，确定换？\") && act(\"relink\", { id: u.id }, \"换好了，新链接复制给他们\", close);\n    m.querySelector(\"#du\").onclick = () => confirm(`删除「${u.name}」和他们的 ${u.count} 条提醒？删了找不回来。`) && act(\"deluser\", { id: u.id }, \"已删除\", close);\n  });\n}\nconst CH_TYPES = [\n  [\"wxapp\", \"企业微信成员（在微信里收）\"], [\"wxbot\", \"企业微信群机器人\"], [\"ding\", \"钉钉群机器人\"],\n  [\"feishu\", \"飞书群机器人\"], [\"bark\", \"Bark（苹果手机 App）\"], [\"pushplus\", \"PushPlus（微信公众号）\"],\n];\nfunction chFields(type, ch) {\n  const same = ch && ch.type === type;\n  const keepPh = v => (same && v ? `已填写：${v}，不改就留空` : \"\");\n  switch (type) {\n    case \"wxapp\": return `${A.apps.length > 1 ? `<div class=\"f\"><div class=\"lbl\">用哪个企业微信应用</div><select class=\"field\" id=\"f_app\">${A.apps.map(a => `<option value=\"${a.id}\" ${a.id === (same && ch.app) ? \"selected\" : \"\"}>${esc(a.name)}</option>`).join(\"\")}</select></div>` : !A.apps.length ? `<div class=\"tip\">先在管理页下面加一个企业微信应用</div>` : \"\"}\n      <label class=\"who\" style=\"cursor:pointer\"><input type=\"checkbox\" id=\"f_all\" ${same && ch.users === \"@all\" ? \"checked\" : \"\"} style=\"width:22px;height:22px\"><div><div class=\"n\">发给这个应用里的所有人</div><div class=\"h\">应用「可见范围」里的人都会收到，不用填账号</div></div></label>\n      <div class=\"f\" id=\"f_userbox\" style=\"${same && ch.users === \"@all\" ? \"display:none\" : \"\"}\"><div class=\"lbl\">成员账号</div><input class=\"field\" id=\"f_users\" value=\"${esc(same && ch.users !== \"@all\" ? ch.users : \"\")}\" placeholder=\"比如 BaBa，多个用 | 隔开\" autocomplete=\"off\">\n      <div class=\"help\">企业微信管理后台 → 通讯录 → 点开成员 → 「账号」那一栏。成员要在这个应用的「可见范围」里；家人想在普通微信里收，要先用微信扫码关注你企业的「微信插件」。</div></div>`;\n    case \"wxbot\": {\n      const cur = same ? ch.bot || \"\" : A.bots[0]?.id || \"\";\n      return `<div class=\"f\"><div class=\"lbl\">用哪个群机器人</div><select class=\"field\" id=\"f_bot\">${A.bots.map(x => `<option value=\"${x.id}\" ${x.id === cur ? \"selected\" : \"\"}>${esc(x.name)}</option>`).join(\"\")}<option value=\"\" ${cur ? \"\" : \"selected\"}>＋ 新的机器人（填地址）</option></select></div>\n      <div class=\"f\" id=\"f_urlbox\" style=\"${cur ? \"display:none\" : \"\"}\"><div class=\"lbl\">Webhook 地址</div><input class=\"field\" id=\"f_url\" placeholder=\"${keepPh(ch?.url) || \"https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=…\"}\" autocomplete=\"off\">\n      <div class=\"help\">企业微信群 → 右上角 ··· → 消息推送 / 群机器人 → 添加 → 复制 Webhook 地址。保存后会自动加到管理页的「企业微信群机器人」里，下次直接选。</div></div>`;\n    }\n    case \"ding\": case \"feishu\": return `<div class=\"f\"><div class=\"lbl\">Webhook 地址</div><input class=\"field\" id=\"f_url\" placeholder=\"${keepPh(ch?.url) || \"https://…\"}\" autocomplete=\"off\"></div>\n      <div class=\"f\"><div class=\"lbl\">加签密钥（安全设置选了「加签」才填）</div><input class=\"field\" id=\"f_secret\" placeholder=\"${same && ch.hasSecret ? \"已填写，不改就留空\" : \"没有就不填\"}\" autocomplete=\"off\">\n      ${same && ch.hasSecret ? `<label class=\"help\"><input type=\"checkbox\" id=\"f_clr\"> 去掉加签密钥</label>` : \"\"}\n      <div class=\"help\">${type === \"ding\" ? \"钉钉群 → 设置 → 机器人 → 添加自定义机器人。如果安全设置用的是「自定义关键词」，提醒内容里要带上那个词。\" : \"飞书群 → 设置 → 群机器人 → 添加自定义机器人。\"}</div></div>`;\n    case \"bark\": return `<div class=\"f\"><div class=\"lbl\">Bark 地址</div><input class=\"field\" id=\"f_url\" placeholder=\"${keepPh(ch?.url) || \"https://api.day.app/你的key\"}\" autocomplete=\"off\">\n      <div class=\"help\">对方 iPhone 装 Bark App，首页会显示一个地址（https://api.day.app/…），复制过来。</div></div>`;\n    case \"pushplus\": return `<div class=\"f\"><div class=\"lbl\">Token</div><input class=\"field\" id=\"f_token\" placeholder=\"${keepPh(ch?.token) || \"PushPlus 网站上的 token\"}\" autocomplete=\"off\">\n      <div class=\"help\">对方微信关注「pushplus 推送加」公众号，在 pushplus.plus 网站登录后复制 token。</div></div>`;\n  }\n  return \"\";\n}\nfunction chSheet(u, ch) {\n  let type = ch?.type || \"wxapp\";\n  const body = () => `<div class=\"f\"><div class=\"lbl\">名字（他们看到的）</div><input class=\"field\" id=\"f_name\" value=\"${esc(ch?.name || \"\")}\" placeholder=\"比如：妈妈的微信\"></div>\n    <div class=\"f\"><div class=\"lbl\">推送方式</div><select class=\"field\" id=\"f_type\">${CH_TYPES.map(([k, v]) => `<option value=\"${k}\" ${k === type ? \"selected\" : \"\"}>${v}</option>`).join(\"\")}</select></div>\n    <div id=\"ff\">${chFields(type, ch)}</div>\n    ${ch ? `<button class=\"btn out\" id=\"tst\">发条测试</button>` : \"\"}\n    <button class=\"btn pri\" id=\"ok\">保存</button>\n    ${ch ? `<button class=\"btn del\" id=\"dl\">删除这个推送对象</button>` : \"\"}`;\n  sheet(`${esc(u.name)} · ${ch ? \"推送对象\" : \"加推送对象\"}`, body(), (m, close) => {\n    const q = s => m.querySelector(s);\n    const bindAll = () => {\n      const a = q(\"#f_all\"); if (a) a.onchange = () => (q(\"#f_userbox\").style.display = a.checked ? \"none\" : \"\");\n      const bt = q(\"#f_bot\"); if (bt) bt.onchange = () => (q(\"#f_urlbox\").style.display = bt.value ? \"none\" : \"\");\n    };\n    bindAll();\n    q(\"#f_type\").onchange = e => { type = e.target.value; q(\"#ff\").innerHTML = chFields(type, ch); bindAll(); };\n    const val = id => (q(\"#\" + id) ? q(\"#\" + id).value : \"\");\n    const payload = () => ({ uid: u.id, ch: { id: ch?.id, name: val(\"f_name\"), type, users: val(\"f_users\"), all: !!q(\"#f_all\")?.checked, app: val(\"f_app\"), bot: val(\"f_bot\"), url: q(\"#f_bot\")?.value ? \"\" : val(\"f_url\"), secret: val(\"f_secret\"), token: val(\"f_token\"), clearSecret: q(\"#f_clr\")?.checked } });\n    q(\"#ok\").onclick = () => act(\"ch\", payload(), \"保存好了\", close);\n    if (ch) {\n      q(\"#tst\").onclick = async e => {\n        e.target.disabled = true;\n        try {\n          await api(\"/api/admin/ch\", payload());\n          const j = await api(\"/api/admin/chtest\", { uid: u.id, id: ch.id });\n          toast(j.ok ? \"已保存，测试消息发出去了，看看收到没有\" : \"已保存，但没发出去：\" + j.error, !j.ok);\n        } catch (err) { fail(err); }\n        e.target.disabled = false;\n      };\n      q(\"#dl\").onclick = () => confirm(`删除「${ch.name}」？用到它的提醒会不再推给它。`) && act(\"delch\", { uid: u.id, id: ch.id }, \"已删除\", close);\n    }\n  });\n}\n\n/* ---------- 启动 ---------- */\nif (MODE === \"admin\") { document.documentElement.classList.add(\"admin\"); adminLoad(); }\nelse { if (location.hash) history.replaceState(null, \"\", location.pathname); userLoad(); }\n/* ---------- 设置搬家：和另一个工具（定时提醒 / 记账本）互相导入导出 ---------- */\nfunction moveExport() {\n  api(\"/api/admin/export\", {}).then(j => {\n    sheet(\"导出设置\", `<div class=\"help\" style=\"margin:-4px 0 10px\">里面有 ${j.apps} 个企业微信应用、${j.bots} 个群机器人${j.ai.length ? \"，\" + j.ai.join(\"、\") + \" 的 Key\" : \"\"}。到另一个工具的管理页点「导入设置」粘贴进去就行。</div>\n      <textarea class=\"field\" id=\"mvc\" rows=\"5\" readonly style=\"font-size:12px;word-break:break-all\">${esc(j.code)}</textarea>\n      <div class=\"note\" style=\"background:#FFF3E0;color:#8A4B00;border-radius:12px;padding:10px 12px;font-size:13px;margin-top:10px\">⚠️ 这串字里有 Secret、Key 和机器人地址，相当于密码。只粘到你自己的管理页，别发到群里、别发给别人。</div>\n      <button class=\"btn pri\" id=\"mvcp\">复制</button>`, m => {\n      m.querySelector(\"#mvcp\").onclick = () => copy(j.code, \"设置码\");\n    });\n  }).catch(fail);\n}\nfunction moveImport() {\n  sheet(\"导入设置\", `<div class=\"help\" style=\"margin:-4px 0 10px\">在另一个工具（定时提醒 / 记账本）的管理页点「导出设置」→「复制」，再回来粘贴到下面。已经有的不会重复加。</div>\n    <textarea class=\"field\" id=\"mvi\" rows=\"5\" placeholder=\"ABOSET1:…\" style=\"font-size:12px;word-break:break-all\"></textarea>\n    <div class=\"row2\"><button class=\"btn out\" id=\"mvp\">从剪贴板粘贴</button><button class=\"btn pri\" id=\"mvok\">导入</button></div>`, (m, close) => {\n    m.querySelector(\"#mvp\").onclick = async () => {\n      try { m.querySelector(\"#mvi\").value = await navigator.clipboard.readText(); } catch { toast(\"读不了剪贴板，长按框里手动粘贴\", true); }\n    };\n    m.querySelector(\"#mvok\").onclick = async e => {\n      e.target.disabled = true;\n      try { const j = await api(\"/api/admin/import\", { code: m.querySelector(\"#mvi\").value }); close(); alert(\"✅ 导入好了\\n\\n\" + j.done.join(\"\\n\")); await adminLoad(); }\n      catch (err) { fail(err); e.target.disabled = false; }\n    };\n  });\n}\n";
const ICON180 = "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";
const ICON512 = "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";
