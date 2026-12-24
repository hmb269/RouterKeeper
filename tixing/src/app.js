"use strict";
const $ = s => document.querySelector(s);
const app = $("#app");
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const WK = "一二三四五六日";
const DAY = 864e5;
const TOKENS = [["几号", "{几号}"], ["几月几日", "{月日}"], ["星期几", "{星期}"], ["几点", "{时间}"], ["农历日期", "{农历}"], ["还有几天", "{倒数}"], ["几岁", "{几岁}"]];
const MODES = [["daily", "每天"], ["workday", "工作日"], ["weekly", "每周几"], ["every", "每隔几天"], ["monthly", "每月"], ["yearly", "每年"], ["dates", "指定日期"]];
const everyName = n => n === 2 ? "隔一天" : `每 ${n} 天`;
const LM = ["正", "二", "三", "四", "五", "六", "七", "八", "九", "十", "冬", "腊"];
const LD = ["初一","初二","初三","初四","初五","初六","初七","初八","初九","初十","十一","十二","十三","十四","十五","十六","十七","十八","十九","二十","廿一","廿二","廿三","廿四","廿五","廿六","廿七","廿八","廿九","三十"];
const PAL = { blue: ["#E8EFFF", "#2F5BD3"], orange: ["#FFF1E6", "#C25E14"], yellow: ["#FFF8DB", "#8A6A00"], pink: ["#FDE7F3", "#B0306E"], green: ["#E5F6EE", "#1E7F50"], purple: ["#EFEAFF", "#6440C8"] };
const ICONS = [
  [/眼药|喝水|补水/, "💧", "blue"], [/药|降压|血糖|胰岛素/, "💊", "orange"], [/费|缴|还款|房租|账单/, "⚡", "yellow"],
  [/生日|寿/, "🎂", "pink"], [/电话|视频|打给/, "📞", "green"], [/医院|复查|体检|看病|医生|挂号/, "🏥", "purple"],
  [/饭|做菜|煮/, "🍚", "orange"], [/睡|午休/, "🌙", "purple"], [/走路|运动|锻炼|散步|跑步/, "🚶", "green"],
  [/接|送|孩子|学校|放学/, "🎒", "blue"], [/祭|拜|烧香|上坟|清明/, "🕯️", "yellow"], [/节|过年|春节|中秋|端午/, "🏮", "pink"],
];
function lookOf(r, i) {
  const t = (r.name || "") + " " + (r.text || "");
  for (const [re, e, c] of ICONS) if (re.test(t)) return { e, c: PAL[c] };
  const keys = Object.keys(PAL);
  return { e: "🔔", c: PAL[keys[i % keys.length]] };
}
let S = null, E = null, A = null, SEL = null;
let CURTAB = "rem";   // 每次打开页面都先显示「提醒」，切到生日只在这次有效

function toast(msg, bad) {
  const t = $("#toast");
  t.textContent = msg;
  t.className = "show" + (bad ? " bad" : "");
  clearTimeout(t._h);
  t._h = setTimeout(() => (t.className = bad ? "bad" : ""), bad ? 4000 : 2200);
}
// 告诉服务器这是什么设备（屏幕大小、是不是从主屏幕图标打开、安卓型号），用来记打开记录
let DEVH = null;
async function devHeader() {
  if (DEVH) return DEVH;
  const h = { s: `${screen.width}x${screen.height}@${Math.round((devicePixelRatio || 1) * 10) / 10}`, pwa: (navigator.standalone || matchMedia("(display-mode: standalone)").matches) ? 1 : 0, tp: navigator.maxTouchPoints || 0 };
  try { if (navigator.userAgentData && navigator.userAgentData.getHighEntropyValues) { const v = await Promise.race([navigator.userAgentData.getHighEntropyValues(["model"]), new Promise(r => setTimeout(r, 300))]); if (v && v.model) h.model = v.model; } } catch {}
  return (DEVH = encodeURIComponent(JSON.stringify(h)));
}
async function api(path, data) {
  const h = { "x-tx-dev": await devHeader() };
  // 模拟开关（管理页里设）：看别人的页面时，服务器完全按他们本人处理
  if (MODE === "user" && store("tx_sim") !== "0") h["x-tx-sim"] = "1";
  const opt = data === undefined ? { headers: h } : { method: "POST", headers: { "content-type": "application/json", ...h }, body: JSON.stringify(data) };
  let res, j;
  try { res = await fetch(path, opt); j = await res.json(); } catch { throw new Error("网络不通，稍后再试"); }
  if (res.status === 401 && j.error === "login") { const e = new Error("login"); e.login = true; throw e; }
  if (!res.ok || j.error) throw new Error(j.error || "出错了");
  return j;
}
function fail(e) { if (e.login) return (MODE === "admin" ? adminLogin() : userLogin()); toast(e.message, true); }
function store(k, v) { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch { return null; } }

/* ---------- 时间计算 ---------- */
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

/* ======================= 用户页 ======================= */
const UB = "/api/u/" + CODE;
/* ---------- 页面存在手机里（Service Worker），下次打开更快 ---------- */
async function dropShell() { try { if (window.caches) for (const k of await caches.keys()) if (/-shell$/.test(k)) await caches.delete(k); } catch {} }
// 服务器换了新版本：先扔掉手机里存的旧页面再刷新（15 秒内只刷一次，免得来回刷）
function freshReload() {
  try { const t = Number(sessionStorage.getItem("fr") || 0); if (Date.now() - t < 15000) return false; sessionStorage.setItem("fr", String(Date.now())); } catch {}
  dropShell().finally(() => location.reload());
  return true;
}
if (MODE === "user" && "serviceWorker" in navigator) {
  if (window.SWON) navigator.serviceWorker.register("/sw.js", { scope: "/u/" }).catch(() => {});
  else { navigator.serviceWorker.getRegistrations().then(rs => rs.forEach(r => r.unregister())).catch(() => {}); dropShell(); }
}
const LAST_KEY = "tx_last_" + (window.CODE || "");
function saveLast(j) { try { localStorage.setItem(LAST_KEY, JSON.stringify(j)); } catch {} }
function readLast() { try { const c = JSON.parse(localStorage.getItem(LAST_KEY) || "null"); return c && c.v === window.APPV ? c : null; } catch { return null; } }
function dropLast() { try { localStorage.removeItem(LAST_KEY); } catch {} }
async function userLoad(quiet, noAir) {
  let j, fromLast = false;
  // 刚打开：先画出上次的提醒（存在手机里的），新的拿回来再换上
  if (!quiet && !S) { const c = readLast(); if (c && Array.isArray(c.reminders)) { try { S = c; fromLast = true; route(); } catch { S = null; fromLast = false; } } }
  try { j = await api(UB); } catch (e) {
    if (e.login) dropLast();
    if (fromLast && !e.login) { toast("网络不通，先显示上次的提醒", true); return; }
    return quiet ? null : fail(e);
  }
  // 服务器上换了新版本，页面自动换成新的
  if (j.v && window.APPV && j.v !== window.APPV && freshReload()) return;
  S = j;
  saveLast(j);
  if ((quiet || fromLast) && (E || SEL || REC || document.querySelector(".mask"))) return;   // 正在编辑就先不动页面
  const keepAir = noAir && AIR && !AIR.err;
  route();
  if (S.air && !keepAir) loadAir(quiet);
}
// 从后台切回来：刷新一下（超过 1 分钟才刷，免得来回切太频繁）
// 每次回到这个页面（从快捷指令、别的 App 切回来）都马上刷新提醒；空气 1 分钟内不重复取
let LASTLOAD = Date.now(), LASTAIR = Date.now();
function backRefresh() {
  if (document.hidden || MODE !== "user" || Date.now() - LASTLOAD < 2000) return;
  LASTLOAD = Date.now();
  const air = Date.now() - LASTAIR > 60000;
  if (air) LASTAIR = Date.now();
  userLoad(true, !air);
}
document.addEventListener("visibilitychange", backRefresh);
// 页面一直开着的时候（比如在这个页面上叫 Siri 加了一条），每 15 秒看一眼，有变化才重画
async function pollOnce() {
  const busy = () => E || SEL || REC || document.querySelector(".mask") || document.activeElement?.id === "say";
  if (MODE !== "user" || document.hidden || !S || busy()) return;
  let j;
  try { j = await api(UB + "?poll=1"); } catch { return; }
  if (j.v && window.APPV && j.v !== window.APPV && freshReload()) return;
  if (busy() || JSON.stringify(j.reminders) === JSON.stringify(S.reminders)) return;
  const old = new Set(S.reminders.map(r => r.id)), added = j.reminders.find(r => !old.has(r.id));
  S = j;
  if (added) { CURTAB = added.kind === "bday" ? "bday" : "rem"; window.__hl = added.id; }
  renderList();
  if (added) toast(`✅ 新加了一条：${added.kind === "bday" ? added.who + "的生日" : added.name}`);
}
setInterval(pollOnce, 15000);
// 页面开着时运行快捷指令/叫 Siri：页面会短暂失去焦点或被遮住，回来后提醒往往还在加，
// 所以接下来 2、5、9、14 秒各再看一眼，加好就马上出现
let BURST = [];
function burst() {
  BURST.forEach(clearTimeout);
  BURST = [2000, 5000, 9000, 14000, 22000, 35000, 50000, 70000].map(t => setTimeout(pollOnce, t));
}
addEventListener("blur", burst);
addEventListener("focus", burst);
document.addEventListener("visibilitychange", () => { if (!document.hidden) burst(); });
addEventListener("pageshow", e => { if (e.persisted) backRefresh(); });
// 快捷指令最后「打开 URL」时在链接后面加 #refresh：页面马上刷新（加完把 #refresh 去掉，下次还能再触发）
function hashRefresh() {
  if (!/^#refresh/i.test(location.hash)) return;
  history.replaceState(null, "", location.pathname + location.search);
  if (MODE === "user" && S) {
    // 从快捷指令跳回来：不管停在哪个页面（改提醒、多选、弹窗），都回到列表看刚加的
    E = null; SEL = null; document.querySelectorAll(".mask").forEach(m => m.remove());
    LASTLOAD = Date.now(); userLoad(false, true); burst();
  }
}
addEventListener("hashchange", hashRefresh);
addEventListener("load", () => { if (/^#refresh/i.test(location.hash)) history.replaceState(null, "", location.pathname + location.search); });
addEventListener("focus", backRefresh);
// 下拉刷新：在页面最上面往下拉，松手就重新载入
(function pullToRefresh() {
  let y0 = null, dy = 0, el = null;
  const ok = e => !(E || SEL || REC || document.querySelector(".mask")) && (document.scrollingElement || document.documentElement).scrollTop <= 0 && !e.target.closest("textarea,input,select,.dock,.selbar");
  addEventListener("touchstart", e => { if (e.touches.length === 1 && ok(e)) { y0 = e.touches[0].clientY; dy = 0; } else y0 = null; }, { passive: true });
  addEventListener("touchmove", e => {
    if (y0 == null) return;
    dy = e.touches[0].clientY - y0;
    if (dy <= 0) { if (el) el.style.opacity = 0; return; }
    if (!el) { el = document.createElement("div"); el.id = "ptr"; document.body.appendChild(el); }
    const d = Math.min(dy * 0.5, 90);
    el.style.opacity = Math.min(1, d / 40);
    el.style.transform = `translateX(-50%) translateY(${d}px)`;
    el.textContent = d >= 60 ? "↻ 松手刷新" : "↓ 下拉刷新";
  }, { passive: true });
  addEventListener("touchend", () => {
    if (y0 == null) return;
    const go = Math.min(dy * 0.5, 90) >= 60;
    y0 = null;
    if (!el) return;
    if (go) { el.textContent = "刷新中…"; setTimeout(() => location.reload(), 150); }
    else { el.style.opacity = 0; el.style.transform = "translateX(-50%) translateY(0)"; }
  });
})();
let AIR = null, AIRBUSY = false;
const AIRK = [["co2", "CO₂", "ppm"], ["pm25", "PM2.5", ""], ["temp", "温度", "°"], ["hum", "湿度", "%"], ["tvoc", "TVOC", ""]];
function airLv(k, v) {
  if (v == null) return ["--", "#9097B0"];
  const G = "#1E9E62", Y = "#C98A00", O = "#E0601F", R = "#D6453D", B = "#2F6BEA";
  if (k === "co2") return v <= 800 ? ["清新", G] : v <= 1000 ? ["正常", G] : v <= 1500 ? ["该通风了", O] : ["很闷", R];
  if (k === "pm25") return v <= 35 ? ["优", G] : v <= 75 ? ["良", Y] : v <= 115 ? ["轻度污染", O] : ["污染", R];
  if (k === "tvoc") return v <= 300 ? ["优", G] : v <= 600 ? ["良", Y] : v <= 1000 ? ["偏高", O] : ["超标", R];
  if (k === "hum") return v < 35 ? ["偏干", O] : v <= 70 ? ["舒适", G] : ["潮湿", B];
  if (k === "temp") return v < 16 ? ["偏冷", B] : v <= 28 ? ["舒适", G] : ["偏热", O];
  return ["", "#9097B0"];
}
function airHtml() {
  const head = t => `<div class="ahd"><span>🏠 家里空气</span><span class="ast">${t}</span></div>`;
  if (!AIR) return head(AIRBUSY ? "正在取…" : "点一下取数据") + `<div class="agrid dim">${AIRK.map(([, n]) => `<div><b>--</b><i>${n}</i></div>`).join("")}</div>`;
  if (AIR.err) return head(AIRBUSY ? "正在取…" : "取不到 · 点一下重试") + `<div class="aerr">${esc(AIR.err)}</div>`;
  const n = AIR.now || {};
  if (!n.online) return head(AIRBUSY ? "正在取…" : "点一下刷新") + `<div class="aerr">传感器连不上，看看大金有没有通电</div>`;
  const ago = Math.max(0, Math.round((Date.now() - (n.at ? n.at * 1000 : AIR.at)) / 1000));
  const t = AIRBUSY ? "正在取…" : (ago < 60 ? `${ago} 秒前` : `${Math.round(ago / 60)} 分钟前`) + " · 点一下刷新";
  return head(t) + `<div class="agrid">${AIRK.map(([k, nm, u]) => { const v = n[k], [lv, c] = airLv(k, v);
    return `<div><b style="color:${c}">${v == null ? "--" : (k === "temp" || k === "hum" ? v : Math.round(v))}<small>${u}</small></b><i>${nm} · ${lv}</i></div>`; }).join("")}</div>`;
}
async function loadAir(force) {
  if (AIRBUSY) return;
  AIRBUSY = true;
  const el = () => $("#air");
  if (el()) el().innerHTML = airHtml();
  try { AIR = await api(UB + "/air", { force: !!force }); } catch (e) { if (e.login) return fail(e); AIR = { err: e.message }; }
  AIRBUSY = false;
  if (el()) el().innerHTML = airHtml();
}
function userLogin() {
  app.innerHTML = `<div class="login"><img class="ic" src="/icon180.png" alt=""><h1>定时提醒</h1>
    <div class="kicker">第一次打开要输一次密码，以后就不用了</div>
    <input id="pw" class="field" type="password" placeholder="输入密码" autocomplete="current-password">
    <button class="btn pri" id="go">进入</button></div>`;
  const go = async () => {
    try { await api(UB + "/login", { pass: $("#pw").value }); } catch (e) { return toast(e.message, true); }
    try { S = await api(UB); route(); }
    catch (e) { toast(e.login ? "密码对了，但浏览器没保存登录状态。请确认地址是 https:// 开头，并允许这个网站的 Cookie" : e.message, true); }
  };
  $("#go").onclick = go;
  $("#pw").addEventListener("keydown", e => { if (e.key === "Enter" && !e.isComposing) go(); });
}
function route() {
  if (!S) return;
  if (location.hash === "#edit" && E) renderEdit(); else { E = null; renderList(); }
}
window.addEventListener("hashchange", route);

function chNames(r) {
  const n = r.to.map(id => S.channels.find(c => c.id === id)?.name).filter(Boolean);
  return n.length ? n.join("、") : "（没有推送对象）";
}
function homeTip() {
  if (S.admin || store("tx_tip") || matchMedia("(display-mode: standalone)").matches || navigator.standalone) return "";
  const ua = navigator.userAgent;
  let t;
  if (/MicroMessenger/i.test(ua)) t = "在微信里打开的：点右上角「···」→「在浏览器打开」，再把它添加到主屏幕，以后点图标就能用。";
  else if (/iPhone|iPad/i.test(ua)) t = "加到主屏幕更方便：点 Safari 底部的「分享」按钮 →「添加到主屏幕」。";
  else t = "加到主屏幕更方便：点浏览器菜单 →「添加到主屏幕」。";
  return `<div class="tip"><div style="flex:1">${t}</div><button id="tipx" aria-label="关闭">✕</button></div>`;
}
function relNext(ms) {
  const d = Math.round((midnight(ms) - midnight(Date.now())) / DAY), p = localParts(ms);
  if (d === 0) return `今天 · ${leftText(ms).replace("还有 ", "")}后`;
  if (d === 1) return `明天 ${p.hm}`;
  if (d === 2) return `后天 ${p.hm}`;
  return d < 60 ? `${p.m}月${p.d}日 · ${d} 天后` : `${p.y !== localParts(Date.now()).y ? p.y + "年" : ""}${p.m}月${p.d}日`;
}
// 列表上的小标志：这条是 AI 认的、程序认的，还是手动填的（方便排查）
function byBadge(r) {
  if (r.by === "ai") return `<span class="byb ai">AI</span>`;
  if (r.by === "quick") return `<span class="byb qk">程序</span>`;
  if (r.by === "hand") return `<span class="byb hd">手填</span>`;
  return "";
}
function byText(r) {
  if (r.by === "ai") return `这条是 AI 理解加的${r.byM ? "（" + r.byM + "）" : ""}`;
  if (r.by === "quick") return "这条是程序直接认的，没用 AI";
  if (r.by === "hand") return "这条是手动填的";
  return "";
}
// 新加的提醒：这次打开排在最上面、红框闪烁；离开页面再进来，就按时间排回原位
// （「新」= 这台手机上次离开页面时还没有的，网页加的、快捷指令加的、别的手机加的都算）
const FRESH = new Set(), KNOWN_KEY = "tx_known_" + (window.CODE || "");
function readKnown() { try { const a = JSON.parse(localStorage.getItem(KNOWN_KEY) || "null"); return Array.isArray(a) ? new Set(a) : null; } catch { return null; } }
function saveKnown() { if (!S || !Array.isArray(S.reminders)) return; try { localStorage.setItem(KNOWN_KEY, JSON.stringify(S.reminders.map(r => r.id))); } catch {} }
function settleFresh() { if (MODE !== "user" || !S || !Array.isArray(S.reminders)) return; saveKnown(); FRESH.clear(); }
document.addEventListener("visibilitychange", () => { if (document.hidden) settleFresh(); });
addEventListener("pagehide", settleFresh);
function renderList() {
  const now = Date.now(), tp = localParts(now), L = lunarOf(tp.y, tp.m, tp.d), ln = L ? lunarName(L) : null;
  const TAB = CURTAB;
  const known = readKnown();
  if (!known) saveKnown();   // 第一次用：现有的都不算新
  else for (const r of S.reminders) if (!known.has(r.id)) FRESH.add(r.id);
  // 只框最新加的那一条（加了好几条时，其他的照常按时间排）
  const NEWEST = S.reminders.filter(r => FRESH.has(r.id)).reduce((a, r) => !a || (r.at || 0) >= (a.at || 0) ? r : a, null)?.id;
  const all = S.reminders.map(r => ({ r, nx: r.on !== false ? nextRun(r, now) : null }));
  const rs = all.filter(x => (x.r.kind === "bday") === (TAB === "bday"));
  rs.sort((a, b) => (b.r.id === NEWEST) - (a.r.id === NEWEST) || (a.r.on === false) - (b.r.on === false) || (a.nx ?? 9e15) - (b.nx ?? 9e15));
  const next = [...all].filter(x => x.nx).sort((a, b) => a.nx - b.nx)[0];
  const MARK = next && next.r.id;   // 白框：下一条要发的
  const nb = all.filter(x => x.r.kind === "bday").length, nr = all.length - nb;
  app.innerHTML = `
    ${homeTip()}
    <div class="kicker krow"><span>${tp.m}月${tp.d}日 星期${WK[tp.dow - 1]}${ln ? ` · 农历${ln.m}${ln.d}` : ""}</span>${S.admin ? `<span class="krr"><a class="xflink" id="xfer" href="#">⇅ 导出导入</a><a class="admlink" href="/admin" title="管理页">⚙︎</a></span>` : ""}</div>
    <h1>${esc(S.name)}的提醒</h1>
    ${S.air ? `<div class="aircard" id="air">${airHtml()}</div>` : ""}
    ${next ? nextCard(next) : ""}
    <div class="tabs"><button data-tab="rem" class="${TAB === "rem" ? "on" : ""}">⏰ 提醒 ${nr}</button><button data-tab="bday" class="${TAB === "bday" ? "on" : ""}">🎂 生日 ${nb}</button></div>
    ${rs.length ? (SEL ? `<div class="lhd"><span>已选 ${[...SEL].filter(id => rs.some(x => x.r.id === id)).length} 条</span><button class="link" id="selall">${rs.every(x => SEL.has(x.r.id)) ? "全不选" : "全选"}</button></div>`
      : `<div class="lhd"><span>向左滑可以删除，点开可以修改</span><button class="link" id="selm">${canSync() && TAB === "bday" ? "多选 · 同步" : "多选"}</button></div>`) : ""}
    ${TAB === "bday" ? (rs.length ? rs.map(x => bdayCard(x, now)).join("") : `<div class="empty card"><div style="font-size:44px">🎂</div>还没有生日<br>加上后，到日子前几天会每天提醒</div>`) :
    rs.length ? rs.map(({ r, nx }, i) => {
      const off = r.on === false, past = !off && !nx, lk = lookOf(r, i);
      const dd = nx ? Math.round((midnight(nx) - midnight(now)) / DAY) : 0;
      const rel = !nx ? "" : dd <= 2 ? relNext(nx) : r.mode === "yearly" ? relNext(nx) + (dd < 100 ? ` · ${dd} 天后` : "") : `${dd} 天后`;
      const when = esc(modeText(r)) + (off ? " · 已暂停" : past ? " · 已过期" : ["dates", "yearly", "monthly", "weekly", "every"].includes(r.mode) || dd === 0 ? " · " + rel : "");
      const t0 = nx ? localParts(nx).hm : r.times[0], others = r.times.filter(t => t !== t0);
      const isNext = r.id === MARK;
      return `<div class="rw" data-id="${r.id}"><button class="rdel" data-del="${r.id}">删除</button>
        <div class="rem ${off || past ? "off" : ""} ${isNext ? "nx" : ""} ${r.id === NEWEST ? "newb" : ""}">
          <div class="ico" style="background:linear-gradient(135deg,#fff,${lk.c[0]})">${lk.e}</div>
          <div class="mid"><div class="title"><span class="tt">${esc(r.name || r.text.slice(0, 40))}</span>${byBadge(r)}</div><div class="when" style="color:${lk.c[1]}">${when}</div></div>
          <div class="tm"><div class="time">${t0}</div>${others.length ? `<div class="more">${others.length === 1 ? "+" + others[0] : "+" + others.length + " 个时间"}</div>` : ""}</div>
          <button class="sw ${!off ? "on" : ""}" data-sw="${r.id}" aria-label="开关"></button></div></div>`;
    }).join("") : `<div class="empty card"><div style="font-size:44px">🔔</div>还没有提醒<br>点下面的按钮加一条</div>`}
    ${SEL ? `<div class="selbar">${canSync() && TAB === "bday" ? `<button id="sels" class="sync">同步给…</button>` : ""}<button id="selx">取消</button><button id="selon" class="onb">打开</button><button id="seloff">关闭</button><button id="seld" class="danger">删除（${[...SEL].filter(id => rs.some(x => x.r.id === id)).length}）</button></div>`
      : `<div class="dock"><button id="mic" class="mic" aria-label="说话">🎤</button><textarea id="say" rows="1" maxlength="300" placeholder="${TAB === "bday" ? "说一句，加个生日" : "说一句，或打字加提醒"}"></textarea><button id="aigo"></button></div>`}`;
  const ac = $("#air");
  if (ac) ac.onclick = () => loadAir(true);


  if ($("#selm")) $("#selm").onclick = () => { SEL = new Set(); renderList(); };
  if ($("#selx")) $("#selx").onclick = () => { SEL = null; renderList(); };
  if ($("#selall")) $("#selall").onclick = () => { const all = rs.every(x => SEL.has(x.r.id)); rs.forEach(x => all ? SEL.delete(x.r.id) : SEL.add(x.r.id)); renderList(); };
  if ($("#seld")) $("#seld").onclick = async () => {
    const ids = [...SEL].filter(id => rs.some(x => x.r.id === id));
    if (!ids.length) return toast("先点选要删的");
    if (!confirm(`删除选中的 ${ids.length} 条？删了找不回来。`)) return;
    try { const j = await api(UB + "/delmany", { ids }); S.reminders = j.reminders; SEL = null; renderList(); toast(`已删除 ${ids.length} 条`); } catch (e) { fail(e); }
  };
  const setMany = async on => {
    const ids = [...SEL].filter(id => rs.some(x => x.r.id === id));
    if (!ids.length) return toast(on ? "先点选要打开的" : "先点选要关闭的");
    try {
      const j = await api(UB + "/onmany", { ids, on });
      S.reminders = j.reminders; SEL = null; renderList();
      toast(j.n ? (on ? `已打开 ${j.n} 条` : `已关闭 ${j.n} 条`) : (on ? "选中的本来就都开着" : "选中的本来就都关着"));
    } catch (e) { fail(e); }
  };
  if ($("#selon")) $("#selon").onclick = () => setMany(true);
  if ($("#seloff")) $("#seloff").onclick = () => setMany(false);
  if ($("#sels")) $("#sels").onclick = () => {
    const ids = [...SEL].filter(id => rs.some(x => x.r.id === id));
    if (!ids.length) return toast("先点选要同步的生日");
    syncSheet(ids);
  };
  if (SEL) app.querySelectorAll(".rw").forEach(rw => { if (SEL.has(rw.dataset.id)) rw.querySelector(".rem").classList.add("picked"); });
  app.querySelectorAll("[data-tab]").forEach(b => (b.onclick = () => { CURTAB = b.dataset.tab === "bday" ? "bday" : "rem"; if (SEL) SEL = new Set(); renderList(); }));
  if (window.__hl) { const el = app.querySelector(`.rw[data-id="${window.__hl}"] .rem`); if (el) el.scrollIntoView({ block: "center" }); window.__hl = null; }
  const say = $("#say");
  if (say) {
    say.value = store("tx_say") || "";
    const grow = () => { say.style.height = "auto"; say.style.height = Math.min(say.scrollHeight, 96) + "px"; };
    say.oninput = () => { store("tx_say", say.value); grow(); aigoLabel(); };
    grow(); aigoLabel();
    $("#aigo").onclick = () => (REC || say.value.trim() ? runAI() : TAB === "bday" ? openBday(null) : openEdit(null));
    $("#mic").onclick = () => (REC ? stopRec() : startRec());
  }
  const xf = $("#xfer");
  if (xf) xf.onclick = e => { e.preventDefault(); xferSheet(); };
  const tx = $("#tipx");
  if (tx) tx.onclick = () => { store("tx_tip", "1"); renderList(); };
  app.querySelectorAll(".rw").forEach(rw => {
    const el = rw.querySelector(".rem");
    let sx = null, sy = 0, base = 0, dx = 0, moved = false, skip = false;
    el.addEventListener("pointerdown", e => { if (SEL || e.target.closest("[data-sw]")) return; sx = e.clientX; sy = e.clientY; dx = 0; moved = false; base = rw.classList.contains("open") ? -88 : 0; });
    el.addEventListener("pointermove", e => {
      if (sx === null) return;
      dx = e.clientX - sx;
      if (!moved && Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(e.clientY - sy)) {
        moved = true; rw.classList.add("drag");
        try { el.setPointerCapture(e.pointerId); } catch {}
        app.querySelectorAll(".rw.open").forEach(o => o !== rw && o.classList.remove("open"));
      }
      if (moved) el.style.transform = `translateX(${Math.max(-110, Math.min(0, base + dx))}px)`;
    });
    const up = () => {
      if (sx === null) return;
      sx = null;
      if (moved) { skip = true; rw.classList.remove("drag"); el.style.transform = ""; rw.classList.toggle("open", base + dx < -44); }
    };
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
    el.addEventListener("click", e => {
      if (skip) { skip = false; return; }
      if (SEL) { const id = rw.dataset.id; SEL.has(id) ? SEL.delete(id) : SEL.add(id); renderList(); return; }
      const sw = e.target.closest("[data-sw]");
      if (sw) return toggle(sw.dataset.sw, !sw.classList.contains("on"));
      if (rw.classList.contains("open")) return rw.classList.remove("open");
      if (app.querySelector(".rw.open")) { app.querySelectorAll(".rw.open").forEach(o => o.classList.remove("open")); return; }
      const r0 = S.reminders.find(r => r.id === rw.dataset.id);
      r0 && r0.kind === "bday" ? openBday(r0) : openEdit(r0);
    });
    rw.querySelector("[data-del]").onclick = () => delRem(S.reminders.find(r => r.id === rw.dataset.id));
  });
}
function aigoLabel(busy) {
  const b = $("#aigo"), say = $("#say");
  if (!b) return;
  const tab = CURTAB;
  const has = REC || (say && say.value.trim());
  b.disabled = !!busy;
  b.className = has || busy ? "go" : "plus";
  b.textContent = busy ? "理解中…" : has ? "✨ 加好" : tab === "bday" ? "＋ 生日" : "＋ 提醒";
}
async function runAI(heard) {
  if (REC) { stopRec(); return; }   // 正在听：先停下，听完会自动接着加
  const say = $("#say"), b = $("#aigo");
  const v = (say ? say.value : "").trim();
  if (!v) { if (say) say.focus(); return toast("先说一句话或打字，比如：每天早上 8 点提醒吃药"); }
  aigoLabel(true);
  let d = null;
  try {
    const jj = await api(UB + "/ai", { say: v });
    d = jj.draft;
    const by = /快速/.test(jj.model || "") ? "程序直接认的，没用 AI" : "AI：" + String(jj.model || "").replace("@cf/", "");
    if (!d.to || !d.to.length) {
      const last = (store("tx_to_" + CODE) || "").split(",").filter(id => S.channels.some(c => c.id === id));
      d.to = last.length ? last : S.channels.length ? [S.channels[0].id] : [];
    }
    if (d.kind === "bday") { d.mode = "yearly"; d.name = (d.who || "") + "生日"; if (!d.text) d.text = "{倒数}是{谁}{几岁}生日啵 🎂"; }
    if (d.mode === "plan") {
      store("tx_say", ""); if (say) say.value = "";
      aigoLabel(false);
      openEdit(null, d);
      setTimeout(() => toast(`✨ ${by} 写好了规律，看下面「接下来会这样提醒」，没问题就点保存`), 300);
      return;
    }
    const before = new Set(S.reminders.map(r => r.id));
    const j = await api(UB + "/save", { r: d });
    S.reminders = j.reminders;
    const added = j.reminders.find(r => !before.has(r.id));
    store("tx_say", "");
    if (say) say.value = "";
    CURTAB = d.kind === "bday" ? "bday" : "rem";
    window.__hl = added && added.id;
    renderList();
    const what = added ? (added.kind === "bday" ? `${added.who}的生日 · ${bdayDate(added)}${added.pre ? " · 提前" + added.pre + "天" : ""}` : `${added.name || ""} · ${modeText(added)} ${added.times.join(" ")}`) : "";
    toast((heard ? `听到：「${v}」\n` : "") + `✅ 加好了：${what}\n（${by}）不对的话点它修改，或向左滑删除`);
  } catch (err) {
    if (d) { openEdit(null, d); setTimeout(() => toast("AI 填的不完整：" + err.message + "\n补一下再保存", true), 300); }
    else fail(err);
  }
  aigoLabel(false);
}
/* ---------- 语音：iPhone 先用系统自带听写，不行再录音上传 ---------- */
let REC = null, NOSR = false;
const MIC = { stream: null, idle: 0 };
function stopMic() { clearTimeout(MIC.idle); if (MIC.stream) { MIC.stream.getTracks().forEach(t => t.stop()); MIC.stream = null; } }
document.addEventListener("visibilitychange", () => { if (document.hidden && !REC) stopMic(); });
function micUI(on, busy) {
  const m = $("#mic"), say = $("#say");
  if (m) { m.classList.toggle("on", !!on); m.textContent = busy ? "⏳" : on ? "■" : "🎤"; m.disabled = !!busy; }
  if (say) say.placeholder = on ? (REC && REC.mr ? "🔴 正在录音 0 秒…" : "正在听…说完点加好") : busy ? "⏳ 正在转成文字…" : CURTAB === "bday" ? "说一句，加个生日" : "说一句，或打字加提醒";
  aigoLabel(busy);
}
function startRec() {
  if (REC && REC.mr && REC.mr.state === "inactive") REC = null;
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  // 填了智谱：直接录音交给智谱听写（iPhone 自带听写在网页里经常只能用一次）
  if (SR && !NOSR && S.asr !== "zhipu") return startSR(SR);
  return startMR();
}
let LASTSR = null;
function startSR(SR) {
  if (LASTSR) { try { LASTSR.abort(); } catch {} LASTSR = null; }
  const say = $("#say"), r = new SR();
  LASTSR = r;
  let fin = "", got = false, fellBack = false, started = false, done = false;
  r.lang = "zh-CN"; r.interimResults = true; r.continuous = true;
  r.onstart = r.onaudiostart = r.onsoundstart = () => { started = true; };
  r.onresult = e => {
    let mid = "";
    for (let i = e.resultIndex; i < e.results.length; i++) { const t = e.results[i][0].transcript; if (e.results[i].isFinal) fin += t; else mid += t; }
    got = true; started = true;
    if (say) say.value = (fin + mid).trim();
  };
  r.onerror = e => {
    if (e.error === "not-allowed") { done = true; cleanup(); toast("没有麦克风或语音识别权限：到 设置 → Safari（或这个 App）里允许麦克风和语音识别", true); return; }
    if (!got && ["network", "service-not-allowed", "audio-capture", "language-not-supported"].includes(e.error)) { NOSR = true; fellBack = true; }
  };
  const cleanup = () => {
    if (REC && REC.sr === r) { clearTimeout(REC.timer); clearTimeout(REC.watch); clearTimeout(REC.kill); REC = null; }
    if (LASTSR === r) LASTSR = null;
    micUI(false);
  };
  const finish = () => {
    if (done) return;
    done = true;
    cleanup();
    if (fellBack) return startMR();
    const v = say ? say.value.trim() : "";
    if (v) runAI(true); else toast("没听到声音，再点 🎤 说一次", true);
  };
  r.onend = finish;
  try { r.start(); } catch { NOSR = true; LASTSR = null; return startMR(); }
  if (say) say.value = "";
  REC = {
    sr: r, finish,
    timer: setTimeout(stopRec, 30000),
    // iPhone 有时第二次点没反应：3 秒还没开始就换成录音上传
    watch: setTimeout(() => { if (!started && !got && !done) { NOSR = true; fellBack = true; try { r.abort(); } catch {} finish(); } }, 3000),
  };
  micUI(true);
}
async function startMR() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.MediaRecorder) return toast("这个浏览器不能录音，可以点输入框，用键盘上的话筒说", true);
  if (REC) return;
  stopMic();
  // 每次都重新开麦克风、用完马上关：iPhone 上同一个麦克风录第二次会录不到声音
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }); }
  catch { return toast("没有麦克风权限。点地址栏左边的「大小」或设置，允许这个网站用麦克风", true); }
  MIC.stream = stream;
  let mr;
  try { mr = new MediaRecorder(stream); }
  catch { stopMic(); return toast("录音没开起来，再点一次 🎤", true); }
  const chunks = [];
  mr.ondataavailable = e => e.data && e.data.size && chunks.push(e.data);
  mr.onstop = () => {
    stopMic();   // 马上关麦克风，灵动岛的话筒也会消失
    sendVoice(new Blob(chunks, { type: mr.mimeType || "audio/mp4" }));
  };
  mr.onerror = () => { stopMic(); };
  try { mr.start(); } catch { stopMic(); return toast("录音没开起来，再点一次 🎤", true); }
  REC = { mr, t0: Date.now(), timer: setTimeout(stopRec, 30000) };
  // 录音时没法边说边出字：输入框里显示已经录了几秒
  REC.tick = setInterval(() => {
    const say = $("#say"), sec = Math.floor((Date.now() - REC.t0) / 1000);
    if (say && REC && REC.mr === mr) say.placeholder = `🔴 正在录音 ${sec} 秒…`;
  }, 250);
  const say = $("#say");
  if (say) say.value = "";
  micUI(true);
}
function stopRec() {
  if (!REC) return;
  clearTimeout(REC.timer);
  const r = REC;
  if (r.sr) {
    try { r.sr.stop(); } catch {}
    // 有的手机停了也不回调：1.5 秒后自己收尾
    clearTimeout(r.kill);
    r.kill = setTimeout(() => { try { r.sr.abort(); } catch {} r.finish(); }, 1500);
    return;
  }
  REC = null;
  clearInterval(r.tick);
  if (r.mr.state !== "inactive") r.mr.stop(); else stopMic();
  micUI(false, true);
}
async function toWav16k(blob) {
  const AC = window.AudioContext || window.webkitAudioContext, ctx = new AC();
  const ab = await blob.arrayBuffer();
  const buf = await new Promise((res, rej) => { const p = ctx.decodeAudioData(ab, res, rej); if (p && p.then) p.then(res, rej); });
  try { ctx.close(); } catch {}
  const len = Math.max(1, Math.ceil(buf.duration * 16000));
  const OC = window.OfflineAudioContext || window.webkitOfflineAudioContext, off = new OC(1, len, 16000);
  const src = off.createBufferSource(); src.buffer = buf; src.connect(off.destination); src.start(0);
  const out = await off.startRendering(), pcm = out.getChannelData(0);
  const dv = new DataView(new ArrayBuffer(44 + pcm.length * 2)), w = (o, str) => [...str].forEach((c, i) => dv.setUint8(o + i, c.charCodeAt(0)));
  w(0, "RIFF"); dv.setUint32(4, 36 + pcm.length * 2, true); w(8, "WAVE"); w(12, "fmt "); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
  dv.setUint32(24, 16000, true); dv.setUint32(28, 32000, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true); w(36, "data"); dv.setUint32(40, pcm.length * 2, true);
  for (let i = 0; i < pcm.length; i++) { const v = Math.max(-1, Math.min(1, pcm[i])); dv.setInt16(44 + i * 2, v < 0 ? v * 0x8000 : v * 0x7fff, true); }
  const u8 = new Uint8Array(dv.buffer);
  let bin = "";
  for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(bin);
}
async function sendVoice(blob) {
  const say = $("#say");
  let ok = false;
  try {
    if (blob.size < 1500) throw new Error("没录到声音，再说一次");
    const audio = await toWav16k(blob);
    const j = await api(UB + "/voice", { audio });
    if (say) { say.value = j.text; store("tx_say", j.text); }
    ok = true;
  } catch (e) { fail(e); }
  micUI(false);
  if (ok) runAI(true);
}
async function delRem(r) {
  if (!r || !confirm(`删除「${r.name || r.text.slice(0, 20)}」？删了就不会再发，也找不回来。`)) return;
  try { const j = await api(UB + "/del", { id: r.id }); S.reminders = j.reminders; renderList(); toast("已删除"); } catch (e) { fail(e); }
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
function bdayCard({ r }, now) {
  const off = r.on === false, nd = nextDay(r, now), age = nd ? ageAt(r, nd.p) : 0;
  const left = !nd ? "" : nd.i === 0 ? "就是今天 🎉" : nd.i === 1 ? "明天" : nd.i === 2 ? "后天" : `还有 ${nd.i} 天`;
  const syn = S.admin && S.others && r.synced ? r.synced.map(id => (S.others.find(o => o.id === id) || {}).name).filter(Boolean) : [];
  const sub = [bdayDate(r), age > 0 ? `${age}岁` : "", r.pre > 0 ? `提前${r.pre}天` : "", syn.length ? "↗ " + syn.join("、") : ""].filter(Boolean).join(" · ");
  const c = PAL.pink;
  return `<div class="rw" data-id="${r.id}"><button class="rdel" data-del="${r.id}">删除</button>
    <div class="rem ${off ? "off" : ""}">
      <div class="ico" style="background:linear-gradient(135deg,#fff,${c[0]})">🎂</div>
      <div class="mid"><div class="title"><span class="tt">${esc(r.who || r.name)}${r.who ? "的生日" : ""}</span>${byBadge(r)}</div><div class="when" style="color:${c[1]}">${esc(sub)}${off ? " · 已暂停" : ""}</div></div>
      <div class="tm"><div class="time" style="font-size:${nd && nd.i < 3 ? 20 : 18}px">${left}</div>${nd ? `<div class="more">${nd.p.y !== localParts(now).y ? nd.p.y + "年" : ""}${nd.p.m}月${nd.p.d}日</div>` : ""}</div>
      <button class="sw ${!off ? "on" : ""}" data-sw="${r.id}" aria-label="开关"></button></div></div>`;
}
// 「下一条」：如果是提前几天的提醒，以正日子为主（刘宇轩生日 12月23日 · 21日 09:00 开始提醒），免得以为那天就是生日
function nextCard(next) {
  const r = next.r, p = localParts(next.nx), L = leadOf(r, p);
  const what = esc(r.kind === "bday" ? (r.who || "") + "生日" : r.name || (r.text || "").slice(0, 12));
  if (L && L.k > 0) {
    const q = L.q, thisY = localParts(Date.now()).y;
    const day = `${q.y !== thisY ? q.y + "年" : ""}${q.m}月${q.d}日`;
    const when = p.m === q.m && p.y === q.y ? `${p.d}日` : `${p.m}月${p.d}日`;
    return `<div class="nextcard">下一条：<b>${what} ${day}</b> · ${when} ${p.hm} ${L.k === (r.pre | 0) ? "开始提醒" : "提醒"}</div>`;
  }
  return `<div class="nextcard">下一条：<b>${relDay(next.nx)} ${p.hm} ${what}</b> · ${leftText(next.nx).replace("还有 ", "")}后</div>`;
}
function canSync() { return !!(S && S.admin && S.others && S.others.length); }
// 一键搬家：线上 ⇄ 路由器（路由管家里的提醒页）互相导出导入
async function xferSheet() {
  let ex;
  try { ex = await api(UB + "/export", {}); } catch (e) { return fail(e); }
  sheet("导出 / 导入", `<div class="f"><div class="lbl">① 导出这一页</div>
      <div class="help" style="margin:0 0 8px">共 ${ex.rem} 条提醒、${ex.bday} 个生日。复制下面这段码，到另一边（线上网页或路由管家里的提醒）的同一个按钮里导入。</div>
      <textarea class="field" id="xcode" readonly style="min-height:70px;font-size:12px;font-family:ui-monospace,Menlo,monospace">${esc(ex.code)}</textarea>
      <button class="btn pri" id="xcopy">复制导出码</button></div>
    <div class="f" style="margin-top:22px"><div class="lbl">② 导入到这一页</div>
      <div class="help" style="margin:0 0 8px">把另一边复制的导出码粘贴进来。已经有的会跳过，不会重复；推给谁按名字对上，对不上的推给这一页的第一个推送方式。</div>
      <textarea class="field" id="xin" placeholder="在这里长按粘贴，以 ABOTX1: 开头" style="min-height:70px;font-size:12px"></textarea>
      <div class="row2"><button class="btn out" id="xpaste">从剪贴板粘贴</button><button class="btn pri" id="ximp">导入</button></div></div>`, (m, close) => {
    const q = s => m.querySelector(s);
    q("#xcopy").onclick = () => copy(ex.code, "导出码");
    q("#xpaste").onclick = async () => {
      try { const t = await navigator.clipboard.readText(); if (t) q("#xin").value = t; else toast("剪贴板是空的", true); }
      catch { toast("读不到剪贴板，在框里长按粘贴", true); }
    };
    q("#ximp").onclick = async () => {
      const code = q("#xin").value.trim();
      if (!code) return toast("先粘贴导出码", true);
      q("#ximp").disabled = true;
      try {
        const j = await api(UB + "/import", { code });
        S.reminders = j.reminders; S.air = j.air; close(); renderList();
        if (S.air && !AIR) loadAir(true);
        toast("✅ 导入好了\n" + j.report.join("\n"));
      } catch (e) { fail(e); q("#ximp").disabled = false; }
    };
  });
}
function syncSheet(ids) {
  const picked = S.reminders.filter(r => ids.includes(r.id));
  const names = picked.map(r => (r.who || r.name) + "的生日").join("、");
  const rows = S.others.map(o => {
    const had = picked.some(r => (r.synced || []).includes(o.id));
    return `<div class="syrow">
      <label class="sychk"><input type="checkbox" data-uid="${o.id}" ${o.ch.length ? "" : "disabled"}> <b>${esc(o.name)}</b>${had ? ` <span class="sytag">同步过</span>` : ""}</label>
      ${o.ch.length ? `<select class="field sysel" data-ch="${o.id}">${o.ch.map(c => `<option value="${c.id}">推给：${esc(c.name)}</option>`).join("")}</select>`
        : `<div class="help">TA 还没有推送方式，先在管理页给 TA 加一个</div>`}
    </div>`;
  }).join("");
  sheet("同步生日", `<div class="help" style="margin:-4px 0 12px">把 <b>${esc(names)}</b> 复制到下面勾选的人那里。<br>以后在这里改了这些生日，对方那边会跟着改；对方自己删掉的不会再加回去。</div>
    ${rows}<button class="btn pri" id="syok">同步 ${picked.length} 个生日</button>`, (m, close) => {
    m.querySelector("#syok").onclick = async () => {
      const targets = [...m.querySelectorAll("[data-uid]:checked")].map(x => ({ uid: x.dataset.uid, ch: (m.querySelector(`[data-ch="${x.dataset.uid}"]`) || {}).value }));
      if (!targets.length) return toast("先勾选同步给谁");
      try {
        const j = await api(UB + "/sync", { ids, targets });
        S.reminders = j.reminders; SEL = null; close(); renderList();
        toast("✅ 同步好了\n" + j.report.join("\n"));
      } catch (e) { fail(e); }
    };
  });
}
function openBday(r) {
  const p = localParts(Date.now()), L = lunarOf(p.y, p.m, p.d);
  const last = (store("tx_to_" + CODE) || "").split(",").filter(id => S.channels.some(c => c.id === id));
  E = r ? JSON.parse(JSON.stringify(r)) : {
    kind: "bday", who: "", name: "", mode: "yearly", ycal: "lunar", ym: L ? L.m : p.m, yd: L ? L.d : p.d, pre: 2,
    times: ["09:00"], text: "{倒数}是{谁}{几岁}生日啵 🎂", days: [], mdays: [], dates: [], on: true,
    to: last.length ? last : S.channels.length ? [S.channels[0].id] : [],
  };
  E.isNew = !r; E.cal = { y: p.y, m: p.m }; E.lcal = Math.floor(Date.parse(p.ymd + "T00:00:00Z") / DAY); E.sel = (E.text || "").length;
  location.hash = "edit";
}
async function toggle(id, on) {
  try { const j = await api(UB + "/toggle", { id, on }); S.reminders = j.reminders; renderList(); toast(on ? "已打开" : "已关闭，不会再发"); } catch (e) { fail(e); }
}
function openEdit(r, draft) {
  SEL = null;
  const p = localParts(Date.now());
  E = r ? JSON.parse(JSON.stringify(r)) : {
    name: "", text: "", times: ["08:00"], mode: "daily", days: [], mdays: [], dates: [], ycal: "lunar",
    to: [], on: true,
  };
  if (!r) {
    const last = (store("tx_to_" + CODE) || "").split(",").filter(id => S.channels.some(c => c.id === id));
    E.to = last.length ? last : S.channels.length ? [S.channels[0].id] : [];
  }
  if (draft) { const to = E.to; Object.assign(E, draft); if (!draft.to || !draft.to.length) E.to = to; E.fromAi = true; }
  E.isNew = !r;
  if (!E.ym) { const L = lunarOf(p.y, p.m, p.d); E.ycal = E.ycal || "lunar"; E.ym = E.ycal === "lunar" && L ? L.m : p.m; E.yd = E.ycal === "lunar" && L ? L.d : p.d; }
  const first = E.dates && E.dates.length ? E.dates.find(d => d >= p.ymd) || E.dates[0] : null;
  const first2 = E.dates && E.dates.length ? E.dates.find(d => d >= p.ymd) || E.dates[0] : null;
  E.cal = first2 ? { y: +first2.slice(0, 4), m: +first2.slice(5, 7) } : { y: p.y, m: p.m };
  E.lcal = Math.floor(Date.parse((first2 || p.ymd) + "T00:00:00Z") / DAY);
  E.sel = (E.text || "").length;
  location.hash = "edit";
}
function preview() {
  const rr = { ...E, pre: E.pre | 0 };
  const out = [];
  let from = Date.now(), ev = null;
  // 选了几个日期、或者一天几个时间（又没设提前）：接下来每一次都列出来，最多 12 条
  const nT = Math.max(1, (E.times || []).length);
  const multi = !(rr.pre > 0) && (E.mode === "dates" || nT > 1);
  const want = E.mode === "dates" ? Math.max(1, (E.dates || []).length) * nT : nT;
  if (multi) {
    for (let n = 0; n < Math.min(12, want); n++) {
      const nx = nextRun(rr, from);
      if (!nx) break;
      const p = localParts(nx);
      out.push({ nx, p, L: { k: 0, q: p }, body: renderText(E.text || E.name, p, p.hm, 0, rr) });
      from = nx;
    }
  }
  const cap = multi ? 0 : Math.min(31, (rr.pre | 0) + 1) * nT;
  for (let n = 0; n < cap; n++) {
    const nx = nextRun(rr, from);
    if (!nx) break;
    const p = localParts(nx), L = leadOf(rr, p) || { k: 0, q: p };
    if (ev && L.q.ymd !== ev) break;          // 只列这一次正日子前后的
    ev = L.q.ymd;
    out.push({ nx, p, L, body: renderText(E.text || E.name, L.q, p.hm, L.k, rr) });
    if (!(rr.pre > 0)) break;
    from = nx;
  }
  if (!out.length) {
    const p = localParts(Date.now());
    const body = renderText(E.text || E.name, p, p.hm, 0, rr);
    return `<div class="k">收到的是</div><div class="v">${esc(body || "（还没写内容）")}</div>`;
  }
  const thisY = localParts(Date.now()).y;
  const md = p => `${p.y !== thisY ? p.y + "年" : ""}${p.m}月${p.d}日`;
  const head = x => `${x.p.ymd} ${x.p.hm}:00 星期${WK[x.p.dow - 1]}`;
  if (out.length === 1 && !(rr.pre > 0)) {
    const x = out[0];
    const k = E.mode === "dates" ? `${x.p.d} 号那天收到的是` : `${relDay(x.nx).replace(/^(\d+月\d+日)/, (x.p.y !== thisY ? x.p.y + "年" : "") + "$1")} ${x.p.hm} 收到的是`;
    return `<div class="k">${esc(k)}</div><div class="v">${esc(x.body ? head(x) + "\n" + x.body : "（还没写内容）")}</div>`;
  }
  if (multi) {
    const more = want > out.length && out.length === 12 ? "（只列前 12 条）" : "";
    return `<div class="k">接下来会收到 ${out.length} 条${more}</div>` +
      out.map(x => `<div class="v pl"><b>${md(x.p)} ${x.p.hm} 星期${WK[x.p.dow - 1]}</b><div class="plb">${esc(x.body || "（还没写内容）")}</div></div>`).join("");
  }
  const q = out[0].L.q, Lq = lunarOf(q.y, q.m, q.d), ln = Lq ? lunarName(Lq) : null;
  const skipped = out[0].L.k < (rr.pre | 0) ? `（今天已经在提前的日子里了，前面几天的不会补发）` : "";
  const same = out.length > 1 && out.every(x => x.body === out[0].body);
  return `<div class="k">下一次正日子：${md(q)}${ln ? "（农历" + ln.m + ln.d + "）" : ""}，会收到 ${out.length} 条${skipped}</div>` +
    (same ? `<div class="note" style="margin:6px 0">⚠️ 这几天发的内容一模一样。<button class="link" id="fixlead">帮我改成自动变「3天后/后天/明天/今天」</button></div>` : "") +
    out.map(x => `<div class="v pl"><b>${md(x.p)} ${x.p.hm}</b>　${esc(x.body || "（还没写内容）")}</div>`).join("");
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
function ymdOf(day) { const t = new Date(day * DAY); return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, "0")}-${String(t.getUTCDate()).padStart(2, "0")}`; }
function lunarMonthStart(day) { const t = new Date(day * DAY), L = lunarOf(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate()); return { s: day - (L.d - 1), L }; }
function lcalHtml() {
  const today = localParts(Date.now()).ymd;
  const { s: start, L } = lunarMonthStart(E.lcal);
  const n = lunarName(L), len = L.len;
  const first = new Date(start * DAY).getUTCDay() || 7;
  let g = [...WK].map(w => `<div class="wk">${w}</div>`).join("");
  for (let i = 1; i < first; i++) g += `<div class="d"></div>`;
  for (let i = 0; i < len; i++) {
    const s = ymdOf(start + i), t = new Date((start + i) * DAY), on = E.dates.includes(s);
    g += `<div class="d"><button data-date="${s}" class="lun ${on ? "on" : ""} ${s === today ? "today" : ""}" ${s < today && !on ? "disabled" : ""}>${LD[i]}<small>${t.getUTCMonth() + 1}/${t.getUTCDate()}</small></button></div>`;
  }
  const fut = E.dates.filter(d => d >= today), cnt = fut.length * E.times.length;
  return `<div class="cal"><div class="hd"><button data-lcal="-1" aria-label="上个月">‹</button><b>${L.y} 年 农历${n.m}</b><button data-lcal="1" aria-label="下个月">›</button></div>
    <div class="g">${g}</div></div>
    <div class="note ${E.dates.length ? "" : "gray"}">${E.dates.length ? `已选：${esc(lunarDatesText(E.dates))}${cnt ? ` · 一共发 ${cnt} 次` : " · 都过去了"}` : "按农历点选日期，可以选好几天，再点一下取消"}</div>`;
}
function calHtml() {
  const { y, m } = E.cal, today = localParts(Date.now()).ymd;
  const first = new Date(Date.UTC(y, m - 1, 1)).getUTCDay() || 7, days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  let g = [...WK].map(w => `<div class="wk">${w}</div>`).join("");
  for (let i = 1; i < first; i++) g += `<div class="d"></div>`;
  for (let d = 1; d <= days; d++) {
    const s = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    const on = E.dates.includes(s);
    const L = lunarOf(y, m, d), lt = L ? (L.d === 1 ? lunarName(L).m : LD[L.d - 1]) : "";
    g += `<div class="d"><button data-date="${s}" class="${on ? "on" : ""} ${s === today ? "today" : ""}" ${s < today && !on ? "disabled" : ""}>${d}<small>${lt}</small></button></div>`;
  }
  const fut = E.dates.filter(d => d >= today);
  const cnt = fut.length * E.times.length;
  return `<div class="cal"><div class="hd"><button data-cal="-1" aria-label="上个月">‹</button><b>${y} 年 ${m} 月</b><button data-cal="1" aria-label="下个月">›</button></div>
    <div class="g">${g}</div></div>
    <div class="note ${E.dates.length ? "" : "gray"}">${E.dates.length ? `已选：${esc(datesText(E.dates))}${cnt ? ` · 一共发 ${cnt} 次` : " · 都过去了"}` : "点日期选择，可以选好几天，再点一下取消"}</div>`;
}
function preHtml() {
  const opts = [0, 1, 2, 3, 4, 5, 6, 7, 10, 15, 30];
  return `<div class="prerow"><span>提前提醒</span><select class="field" id="pre">${opts.map(n => `<option value="${n}" ${(E.pre | 0) === n ? "selected" : ""}>${n ? "提前 " + n + " 天开始，每天都发" : "不提前，当天发"}</option>`).join("")}</select></div>
    ${E.mode === "yearly" ? `<div class="prerow"><span>出生年份</span><input class="field" id="byear" inputmode="numeric" maxlength="4" placeholder="算「几岁」用，可不填" value="${E.byear || ""}"></div>
      <div class="note gray">${E.ycal === "lunar" ? "农历生日填农历的出生年。" : ""}内容里插入「几岁」「还有几天」，会自动变成「60岁」「3天后 / 后天 / 明天 / 今天」</div>` : `<div class="note gray">内容里插入「还有几天」，会自动变成「3天后 / 后天 / 明天 / 今天」</div>`}`;
}
function dayPart() {
  switch (E.mode) {
    case "weekly": return `<div class="chips">${[1, 2, 3, 4, 5, 6, 7].map(d => `<button data-wd="${d}" class="${E.days.includes(d) ? "on" : ""}">${WK[d - 1]}</button>`).join("")}</div>`;
    case "monthly": return `<div class="mdays">${Array.from({ length: 31 }, (_, i) => i + 1).map(d => `<button data-md="${d}" class="${E.mdays.includes(d) ? "on" : ""}">${d}</button>`).join("")}</div>
      <div class="note gray">选 29、30、31 号时，没有这一天的月份会在月底最后一天发</div>`;
    case "dates": return `<div class="seg" style="margin-top:12px;grid-template-columns:1fr 1fr"><button data-dcal="solar" class="${E.dcal === "lunar" ? "" : "on"}">按公历选</button><button data-dcal="lunar" class="${E.dcal === "lunar" ? "on" : ""}">按农历选</button></div>` + (E.dcal === "lunar" ? lcalHtml() : calHtml());
    case "yearly": {
      const lunar = E.ycal === "lunar";
      return `<div class="seg" style="margin-top:12px;grid-template-columns:1fr 1fr"><button data-ycal="lunar" class="${lunar ? "on" : ""}">农历</button><button data-ycal="solar" class="${lunar ? "" : "on"}">公历</button></div>
        <div class="row2" style="margin-top:10px">
          <select class="field" id="ym">${Array.from({ length: 12 }, (_, i) => `<option value="${i + 1}" ${E.ym === i + 1 ? "selected" : ""}>${lunar ? LM[i] + "月" : i + 1 + " 月"}</option>`).join("")}</select>
          <select class="field" id="yd">${Array.from({ length: lunar ? 30 : 31 }, (_, i) => `<option value="${i + 1}" ${E.yd === i + 1 ? "selected" : ""}>${lunar ? LD[i] : i + 1 + " 日"}</option>`).join("")}</select></div>
        <div class="note gray">${lunar ? "比如生日、忌日、节日。闰月不会重复发；碰上小月没有三十，就在廿九发" : "公历 2 月 29 日这种，平年会在 2 月 28 日发"}</div>`;
    }
    case "workday": return `<div class="note gray">周一到周五发，节假日调休不会自动跳过</div>`;
    case "plan": return planPart();
    case "every": {
      const n = E.every | 0, opts = [2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 14, 15, 20, 21, 28, 30, 45, 60, 90];
      if (!opts.includes(n)) opts.push(n), opts.sort((a, b) => a - b);
      const nxt = [];
      let from = Date.now();
      for (let k = 0; k < 4; k++) { const ms = nextRun({ ...E, times: E.times.slice(0, 1) }, from); if (!ms) break; nxt.push(localParts(ms)); from = ms; }
      const gap = x => x - 1 <= 10 ? ["", "一", "两", "三", "四", "五", "六", "七", "八", "九", "十"][x - 1] : ` ${x - 1} `;
      return `<div class="f" style="margin-top:12px"><div class="lbl">多久一次</div><select class="field" id="every">${opts.map(x => `<option value="${x}" ${x === n ? "selected" : ""}>每 ${x} 天一次（中间隔${gap(x)}天）</option>`).join("")}</select></div>
        <div class="f" style="margin-top:10px"><div class="lbl">从哪天开始</div><input class="field" type="date" id="efrom" value="${E.from}"></div>
        <div class="note gray">接下来：${nxt.map(p => `${p.m}月${p.d}日`).join("、")}…</div>`;
    }
  }
  return "";
}
// AI 规律：一句话让 AI 写，也能自己改每一段
function planPart() {
  const pl = E.plan, wk = Array.isArray(pl.wk) && pl.wk.length === 7, mon = !wk && Array.isArray(pl.mon) && pl.mon.length > 0;
  const p0 = localParts(Date.now()), days = [];
  if (Array.isArray(pl.mon) && pl.mon.length && !(Array.isArray(pl.wk) && pl.wk.length === 7)) {
    for (let d = 0; d < 400 && days.length < 8; d++) { const p = localParts(Date.now() + d * DAY), v = planVal(pl, p.ymd); if (v) days.push({ p, v }); }
  } else for (let d = 0; d < 14; d++) { const p = localParts(Date.now() + d * DAY); days.push({ p, v: planVal(pl, p.ymd) }); }
  const lab = p => p.ymd === p0.ymd ? "今天" : `${p.y !== p0.y ? p.y + "/" : ""}${p.m}/${p.d} 周${WK[p.dow - 1]}`;
  return `<div class="f" style="margin-top:12px"><div class="lbl">说一句，让 AI 写规律</div>
      <div style="display:flex;gap:8px;align-items:center"><input class="field" id="plansay" style="flex:1;min-width:0" placeholder="比如：今天 1.5 颗明天 1 颗，一直轮着来" value="${esc(E.planSay || "")}"><button class="btn pri" id="plango" style="margin:0;width:auto;flex:none;padding:0 16px;height:46px">✨ 写</button></div></div>
    <div class="note gray" style="margin-top:6px">现在是：${esc(planDesc(pl))}</div>
    <div class="seg" style="margin-top:12px;grid-template-columns:1fr 1fr 1fr"><button data-pk="seq" class="${wk || mon ? "" : "on"}">按天数</button><button data-pk="wk" class="${wk ? "on" : ""}">按星期几</button><button data-pk="mon" class="${mon ? "on" : ""}">按每月</button></div>
    ${mon ? `<div class="plrows">${pl.mon.map((x, i) => `<div class="plrow">${Array.isArray(x.days)
        ? `<select class="field pld" data-mt="${i}"><option value="d" selected>几号</option><option value="n">第几个周几</option></select><input class="field" data-md2="${i}" style="flex:0 0 92px" value="${esc(x.days.map(n => n === -1 ? "最后" : n < -1 ? "倒" + -n : n).join(","))}" placeholder="1,15,最后">`
        : `<select class="field pld" data-mt="${i}"><option value="d">几号</option><option value="n" selected>第几个周几</option></select><select class="field" data-mn="${i}" style="flex:0 0 64px">${[[1, "第1个"], [2, "第2个"], [3, "第3个"], [4, "第4个"], [-1, "最后"]].map(([n, t]) => `<option value="${n}" ${x.nth === n ? "selected" : ""}>${t}</option>`).join("")}</select><select class="field" data-mw="${i}" style="flex:0 0 64px">${[1, 2, 3, 4, 5, 6, 7].map(n => `<option value="${n}" ${x.dow === n ? "selected" : ""}>周${WK[n - 1]}</option>`).join("")}</select>`}
        <input class="field" data-mv="${i}" value="${esc(x.v)}" placeholder="提醒什么">${pl.mon.length > 1 ? `<button class="x" data-mdel="${i}" aria-label="删掉">✕</button>` : ""}</div>`).join("")}
        ${pl.mon.length < 20 ? `<button class="addt" id="madd">＋ 再加一条</button>` : ""}</div>
        <div class="note gray">几号可以填几个，用逗号隔开；「最后」= 每月最后一天，「倒2」= 倒数第二天。填 31 号的话，小月在月底那天发</div>`
    : wk ? `<div class="plrows">${pl.wk.map((v, i) => `<div class="plrow"><span class="pln">周${WK[i]}</span><input class="field" data-pw="${i}" value="${esc(v)}" placeholder="不提醒就空着"></div>`).join("")}</div>`
      : `<div class="plrows">${pl.steps.map((x, i) => `<div class="plrow"><select class="field pld" data-pn="${i}">${[1, 2, 3, 4, 5, 6, 7, 10, 14, 15, 21, 28, 30, 60, 90].concat(x.n).filter((n, j, a) => a.indexOf(n) === j).sort((a, b) => a - b).map(n => `<option value="${n}" ${n === x.n ? "selected" : ""}>${n} 天</option>`).join("")}</select><input class="field" data-pv="${i}" value="${esc(x.v)}" placeholder="这几天提醒什么，空着=不提醒">${pl.steps.length > 1 ? `<button class="x" data-pdel="${i}" aria-label="删掉这一段">✕</button>` : ""}</div>`).join("")}
        ${pl.steps.length < 20 ? `<button class="addt" id="padd">＋ 加一段</button>` : ""}</div>
        <div class="f" style="margin-top:10px"><div class="lbl">这几段都过完以后</div><select class="field" id="pafter">${[["loop", "再从第一段开始，一直轮着"], ["last", "一直按最后一段"], ["stop", "就不提醒了"]].map(([k, v]) => `<option value="${k}" ${pl.after === k ? "selected" : ""}>${v}</option>`).join("")}</select></div>`}
    <div class="row2" style="margin-top:10px"><div class="f"><div class="lbl">第一天</div><input class="field" type="date" id="pfrom" value="${pl.from}"></div><div class="f"><div class="lbl">到哪天为止（可空）</div><input class="field" type="date" id="puntil" value="${pl.until || ""}"></div></div>
    <div class="lbl" style="margin-top:12px">接下来会这样提醒</div>
    ${days.length ? "" : `<div class="note">⚠️ 按现在的规律，一年内一次都不会提醒，检查一下上面的设置</div>`}
    <div class="pldays">${days.map(x => `<div class="${x.v ? "" : "off"}"><span>${lab(x.p)}</span><b>${esc(x.v || "不提醒")}</b></div>`).join("")}</div>
    <div class="note gray">内容里的「当天的量」会换成上面这一天的内容。程序每天照着规律算，不会每次都问 AI。</div>`;
}
function bindPlan() {
  if (E.mode !== "plan") return;
  const pl = E.plan, re = () => renderEdit();
  const ps = $("#plansay"), pg = $("#plango");
  ps.oninput = () => (E.planSay = ps.value);
  ps.onkeydown = e => { if (e.key === "Enter") { e.preventDefault(); pg.click(); } };
  pg.onclick = async () => {
    const v = ps.value.trim();
    if (!v) return toast("先说一下规律，比如：今天 1.5 颗明天 1 颗，一直轮着来", true);
    pg.disabled = true; pg.textContent = "写…";
    try {
      const d = (await api(UB + "/ai", { say: v, plan: 1 })).draft;
      E.plan = d.plan; E.times = d.times; if (!E.name) E.name = d.name;
      if (!E.text || !/\{量\}/.test(E.text)) E.text = d.text;
      toast("✨ 写好了，看下面的预览");
      re();
    } catch (e) { fail(e); pg.disabled = false; pg.textContent = "✨ 写"; }
  };
  app.querySelectorAll("[data-pk]").forEach(b => (b.onclick = () => {
    const k = b.dataset.pk, first = (pl.steps || []).find(x => x.v)?.v || "";
    if (k === "wk") { if (!pl.wk) pl.wk = Array(7).fill(first); delete pl.mon; }
    else if (k === "mon") { delete pl.wk; if (!pl.mon || !pl.mon.length) pl.mon = [{ days: [-1], v: first }]; }
    else { delete pl.wk; delete pl.mon; }
    if (!pl.steps || !pl.steps.length) { pl.steps = [{ n: 1, v: "" }]; pl.after = pl.after || "loop"; }
    re();
  }));
  app.querySelectorAll("[data-pw]").forEach(i => (i.onchange = () => { pl.wk[+i.dataset.pw] = i.value.trim(); re(); }));
  app.querySelectorAll("[data-pv]").forEach(i => (i.onchange = () => { pl.steps[+i.dataset.pv].v = i.value.trim(); re(); }));
  app.querySelectorAll("[data-pn]").forEach(i => (i.onchange = () => { pl.steps[+i.dataset.pn].n = +i.value; re(); }));
  app.querySelectorAll("[data-pdel]").forEach(b => (b.onclick = () => { pl.steps.splice(+b.dataset.pdel, 1); re(); }));
  const daysOf = t => [...new Set(String(t).split(/[,，、\s]+/).map(x => /最后|月底/.test(x) ? -1 : /倒/.test(x) ? -Math.max(1, Math.min(3, parseInt(x.replace(/\D/g, "")) || 1)) : parseInt(x)).filter(n => (n >= 1 && n <= 31) || (n <= -1 && n >= -3)))];
  app.querySelectorAll("[data-mt]").forEach(i => (i.onchange = () => { const x = pl.mon[+i.dataset.mt]; pl.mon[+i.dataset.mt] = i.value === "n" ? { nth: 1, dow: 1, v: x.v } : { days: [1], v: x.v }; re(); }));
  app.querySelectorAll("[data-md2]").forEach(i => (i.onchange = () => { const d = daysOf(i.value); if (d.length) pl.mon[+i.dataset.md2].days = d; else toast("几号没看懂，比如：1,15,最后", true); re(); }));
  app.querySelectorAll("[data-mn]").forEach(i => (i.onchange = () => { pl.mon[+i.dataset.mn].nth = +i.value; re(); }));
  app.querySelectorAll("[data-mw]").forEach(i => (i.onchange = () => { pl.mon[+i.dataset.mw].dow = +i.value; re(); }));
  app.querySelectorAll("[data-mv]").forEach(i => (i.onchange = () => { pl.mon[+i.dataset.mv].v = i.value.trim(); re(); }));
  app.querySelectorAll("[data-mdel]").forEach(b => (b.onclick = () => { pl.mon.splice(+b.dataset.mdel, 1); re(); }));
  const ma = $("#madd"); if (ma) ma.onclick = () => { pl.mon.push({ days: [1], v: "" }); re(); };
  const pa = $("#padd"); if (pa) pa.onclick = () => { pl.steps.push({ n: 1, v: "" }); re(); };
  const af = $("#pafter"); if (af) af.onchange = () => { pl.after = af.value; re(); };
  const pf = $("#pfrom"); pf.onchange = () => { if (/^\d{4}-\d\d-\d\d$/.test(pf.value)) pl.from = pf.value; re(); };
  const pu = $("#puntil"); pu.onchange = () => { if (pu.value) pl.until = pu.value; else delete pl.until; re(); };
}
function renderEdit() {
  const y = window.scrollY, BD = E.kind === "bday";
  app.innerHTML = `
    <div class="bar"><button class="link" id="cancel">取消</button><div class="ttl">${E.fromAi ? (E.by === "quick" ? "程序帮你填好了" : "✨ AI 帮你填好了") : BD ? (E.isNew ? "加一个生日" : "改生日") : E.isNew ? "加一条提醒" : "改提醒"}</div><span style="width:34px"></span></div>
    ${byText(E) ? `<div class="bysrc">${byBadge(E)} ${esc(byText(E))}</div>` : ""}
    ${BD ? `<div class="card"><div class="lbl">谁的生日</div><input id="who" class="plain" maxlength="20" placeholder="比如：妈妈" value="${esc(E.who || "")}"></div>`
      : `<div class="card"><div class="lbl">名字</div><input id="nm" class="plain" maxlength="60" placeholder="比如：早上吃药" value="${esc(E.name)}"></div>`}
    <div class="card"><div class="lbl">几点发</div>
      <div class="times">${E.times.map((t, i) => `<div class="tchip"><span>${t}</span><input type="time" value="${t}" data-ti="${i}" aria-label="改时间">${E.times.length > 1 ? `<button class="x" data-tx="${i}" aria-label="删掉">✕</button>` : ""}</div>`).join("")}
      ${E.times.length < 12 ? `<button class="addt" id="addt">＋ 加时间</button>` : ""}</div></div>
    ${BD ? `<div class="card"><div class="lbl">生日是哪天</div>${dayPart()}${preHtml()}</div>` : `<div class="card"><div class="lbl">哪几天</div>
      <div class="seg" style="grid-template-columns:repeat(4,1fr)">${(S.plan || E.mode === "plan" ? [...MODES, ["plan", "✨ AI 规律"]] : MODES).map(([k, v]) => `<button data-mode="${k}" class="${E.mode === k ? "on" : ""}">${v}</button>`).join("")}</div>
      ${dayPart()}${["monthly", "yearly", "dates"].includes(E.mode) ? preHtml() : ""}</div>`}
    <div class="card"><div class="lbl">发什么</div>
      <textarea id="tx" class="field" maxlength="1500" placeholder="比如：记得吃降压药，饭后吃">${esc(E.text)}</textarea>
      <div class="ins"><span>插入：</span>${(BD ? [["还有几天", "{倒数}"], ["谁", "{谁}"], ["几岁", "{几岁}"], ["农历日期", "{农历}"], ["几月几日", "{月日}"]] : E.mode === "plan" ? [["当天的量", "{量}"], ["明天的量", "{明天量}"], ["第几天", "{第几天}"], ...TOKENS.slice(0, 4)] : TOKENS).map(([k, v]) => `<button data-tok="${v}">${k}</button>`).join("")}</div>
      <div class="prev" id="pv">${preview()}</div></div>
    <div class="card"><div class="lbl">推给谁</div>
      ${S.channels.length ? S.channels.map(c => `<div class="who" data-ch="${c.id}"><div class="ck ${E.to.includes(c.id) ? "on" : ""}">${E.to.includes(c.id) ? "✓" : ""}</div><div><div class="n">${esc(c.name)}</div><div class="h">${esc(c.hint)}</div></div></div>`).join("")
        : `<div class="note gray">还没有可以推送的对象，请让帮你设置的人先加上</div>`}</div>
    <button class="btn out" id="test">先发一条试试</button>
    <button class="btn pri" id="save">保存</button>
    ${E.isNew ? "" : `<button class="btn del" id="del">${BD ? "删除这个生日" : "删除这条提醒"}</button>`}`;
  window.scrollTo(0, y);
  const whoI = $("#who");
  if (whoI) whoI.oninput = () => { E.who = whoI.value.trim(); E.name = (E.who || "") + "生日"; $("#pv").innerHTML = preview(); };

  $("#cancel").onclick = () => history.back();
  const nmI = $("#nm");
  if (nmI) nmI.oninput = e => { E.name = e.target.value; $("#pv").innerHTML = preview(); };
  const tx = $("#tx");
  const keep = () => (E.sel = tx.selectionStart);
  tx.oninput = () => { E.text = tx.value; keep(); $("#pv").innerHTML = preview(); };
  ["click", "keyup", "select", "blur"].forEach(ev => tx.addEventListener(ev, keep));
  app.querySelectorAll("[data-tok]").forEach(b => {
    b.onmousedown = e => e.preventDefault();
    b.onclick = () => {
      const t = b.dataset.tok, at = Math.min(E.sel ?? E.text.length, E.text.length);
      E.text = E.text.slice(0, at) + t + E.text.slice(at);
      E.sel = at + t.length;
      tx.value = E.text;
      tx.focus();
      tx.setSelectionRange(E.sel, E.sel);
      $("#pv").innerHTML = preview();
    };
  });
  app.querySelectorAll("[data-ti]").forEach(inp => (inp.onclick = () => { try { inp.showPicker && inp.showPicker(); } catch {} }));
  app.querySelectorAll("[data-ti]").forEach(inp => (inp.onchange = () => {
    if (!inp.value) return;
    E.times[+inp.dataset.ti] = inp.value;
    renderEdit();
  }));
  app.querySelectorAll("[data-tx]").forEach(b => (b.onclick = () => { E.times.splice(+b.dataset.tx, 1); renderEdit(); }));
  const at = $("#addt");
  if (at) at.onclick = () => {
    const last = E.times[E.times.length - 1] || "07:00";
    let h = (+last.slice(0, 2) + 4) % 24, t;
    do { t = String(h).padStart(2, "0") + last.slice(2); h = (h + 1) % 24; } while (E.times.includes(t));
    E.times.push(t);
    renderEdit();
    const inps = app.querySelectorAll("[data-ti]"), el = inps[inps.length - 1];
    try { el.focus(); el.showPicker && el.showPicker(); } catch {}
  };
  bindPlan();
  app.querySelectorAll("[data-mode]").forEach(b => (b.onclick = () => {
    E.mode = b.dataset.mode;
    if (E.mode === "plan" && !E.plan) { E.plan = { from: localParts(Date.now()).ymd, steps: [{ n: 1, v: "" }, { n: 1, v: "" }], after: "loop" }; if (!/\{量\}/.test(E.text || "")) E.text = (E.text ? E.text + "：" : "今天 ") + "{量}"; }
    if (E.mode === "every") { if (!((E.every | 0) >= 2)) E.every = 2; if (!E.from) E.from = localParts(Date.now()).ymd; }
    renderEdit();
  }));
  const evS = $("#every"); if (evS) evS.onchange = () => { E.every = +evS.value; renderEdit(); };
  const efI = $("#efrom"); if (efI) efI.onchange = () => { if (/^\d{4}-\d\d-\d\d$/.test(efI.value)) E.from = efI.value; renderEdit(); };
  app.querySelectorAll("[data-ycal]").forEach(b => (b.onclick = () => {
    if (E.ycal === b.dataset.ycal) return;
    const p = localParts(Date.now()), L = lunarOf(p.y, p.m, p.d);
    E.ycal = b.dataset.ycal;
    if (E.ycal === "lunar" && L) { E.ym = L.m; E.yd = L.d; } else { E.ym = p.m; E.yd = p.d; }
    renderEdit();
  }));
  const pre = $("#pre"), by = $("#byear");
  if (pre) pre.onchange = () => {
    E.pre = +pre.value;
    // 选了提前几天：内容里写死的「明天」等自动换成 {倒数}，不然每天发的都一样
    const t0 = E.text || "";
    if (E.pre > 0 && t0 && !/\{倒数\}|\{还有几天\}/.test(t0)) { E.text = leadText(t0); if ($("#tx")) $("#tx").value = E.text; toast("内容里加了「还有几天」，每天发的会自动变成 3天后/后天/明天/今天"); }
    $("#pv").innerHTML = preview();
  };
  const pv = $("#pv");
  if (pv) pv.onclick = e => {
    if (e.target.id !== "fixlead") return;
    E.text = leadText(E.text || E.name || "");
    if ($("#tx")) $("#tx").value = E.text;
    pv.innerHTML = preview();
  };
  if (by) by.oninput = () => { const v = +by.value; E.byear = v >= 1900 && v <= 2100 ? v : undefined; $("#pv").innerHTML = preview(); };
  const ym = $("#ym"), yd = $("#yd");
  if (ym) ym.onchange = () => { E.ym = +ym.value; $("#pv").innerHTML = preview(); };
  if (yd) yd.onchange = () => { E.yd = +yd.value; $("#pv").innerHTML = preview(); };
  app.querySelectorAll("[data-wd]").forEach(b => (b.onclick = () => { const d = +b.dataset.wd; E.days = E.days.includes(d) ? E.days.filter(x => x !== d) : [...E.days, d].sort(); renderEdit(); }));
  app.querySelectorAll("[data-md]").forEach(b => (b.onclick = () => { const d = +b.dataset.md; E.mdays = E.mdays.includes(d) ? E.mdays.filter(x => x !== d) : [...E.mdays, d].sort((a, b) => a - b); renderEdit(); }));
  app.querySelectorAll("[data-date]").forEach(b => (b.onclick = () => { const s = b.dataset.date; E.dates = E.dates.includes(s) ? E.dates.filter(x => x !== s) : [...E.dates, s].sort(); renderEdit(); }));
  app.querySelectorAll("[data-dcal]").forEach(b => (b.onclick = () => { E.dcal = b.dataset.dcal; renderEdit(); }));
  app.querySelectorAll("[data-lcal]").forEach(b => (b.onclick = () => {
    const { s, L } = lunarMonthStart(E.lcal);
    E.lcal = +b.dataset.lcal > 0 ? s + L.len : lunarMonthStart(s - 1).s;
    renderEdit();
  }));
  app.querySelectorAll("[data-cal]").forEach(b => (b.onclick = () => { let { y, m } = E.cal; m += +b.dataset.cal; if (m < 1) { m = 12; y--; } if (m > 12) { m = 1; y++; } E.cal = { y, m }; renderEdit(); }));
  app.querySelectorAll("[data-ch]").forEach(el => (el.onclick = () => { const id = el.dataset.ch; E.to = E.to.includes(id) ? E.to.filter(x => x !== id) : [...E.to, id]; renderEdit(); }));
  $("#test").onclick = async e => {
    const b = e.target; b.disabled = true; b.textContent = "发送中…";
    try {
      const { isNew, cal, lcal, sel, fromAi, planSay, ...rr } = E;
      const j = await api(UB + "/test", { name: E.name, text: E.text, to: E.to, at: nextRun(E) || 0, r: rr });
      const bad = j.results.filter(x => !x.ok);
      toast(bad.length ? bad.map(x => `${x.ch}：${x.err}`).join("\n") : "发出去了，看看手机收到没有", bad.length > 0);
    } catch (e) { fail(e); }
    b.disabled = false; b.textContent = "先发一条试试";
  };
  $("#save").onclick = async e => {
    const b = e.target; b.disabled = true;
    try {
      const { isNew, cal, lcal, sel, fromAi, planSay, ...r } = E;
      if (r.kind === "bday") { if (!r.who) { b.disabled = false; return toast("写一下是谁的生日", true); } r.name = r.who + "生日"; r.mode = "yearly"; }
      const j = await api(UB + "/save", { r });
      store("tx_to_" + CODE, r.to.join(","));
      S.reminders = j.reminders;
      E = null;
      history.back();
      toast("保存好了");
    } catch (err) { fail(err); b.disabled = false; }
  };
  const d = $("#del");
  if (d) d.onclick = async () => {
    if (!confirm("确定删除这条提醒？")) return;
    try { const j = await api(UB + "/del", { id: E.id }); S.reminders = j.reminders; E = null; history.back(); toast("已删除"); } catch (e) { fail(e); }
  };
}

/* ======================= 管理页 ======================= */
async function adminLoad() {
  try { A = await api("/api/admin/state"); } catch (e) { return fail(e); }
  renderAdmin();
}
function adminLogin() {
  app.innerHTML = `<div class="login"><img class="ic" src="/icon180.png" alt=""><h1>管理页</h1>
    <input id="pw" class="field" type="password" placeholder="管理密码" autocomplete="current-password">
    <button class="btn pri" id="go">登录</button></div>`;
  const go = async () => {
    try { await api("/api/admin/login", { pass: $("#pw").value }); } catch (e) { return toast(e.message, true); }
    try { A = await api("/api/admin/state"); renderAdmin(); }
    catch (e) { toast(e.login ? "密码对了，但浏览器没保存登录状态。请确认地址是 https:// 开头，并允许这个网站的 Cookie" : e.message, true); }
  };
  $("#go").onclick = go;
  $("#pw").addEventListener("keydown", e => { if (e.key === "Enter" && !e.isComposing) go(); });
}
const linkOf = u => `${location.origin}/u/${u.code}`;
function fmtT(t) { const p = localParts(t); return `${relDay(t).replace(/ 周.$/, "")} ${p.hm}`; }
function renderAdmin() {
  app.innerHTML = `
    <div class="kicker">只有你能进 · 管理页 · ${(() => { const t = localParts(Date.now()), L = lunarOf(t.y, t.m, t.d), n = L && lunarName(L); return `${t.m}月${t.d}日 星期${WK[t.dow - 1]}${n ? " · 农历" + n.m + n.d : ""}`; })()}</div>
    <h1>定时提醒</h1>
    <div class="stats"><div class="stat"><div class="k">用户</div><div class="v">${A.users.length}</div></div>
      <div class="stat"><div class="k">提醒</div><div class="v">${A.total}</div></div>
      <div class="stat"><div class="k">今天已发</div><div class="v g">${A.sentToday}</div></div></div>
    ${!A.apps.length ? `<div class="tip" style="margin-top:12px"><div>还没加企业微信应用，推到微信会发不出去。先到最下面加一个。</div></div>` : ""}
    <h2>用户 <button class="pill" id="addu">＋ 加用户</button></h2>
    <label class="who simtog"><input type="checkbox" id="simon" ${store("tx_sim") !== "0" ? "checked" : ""} style="width:22px;height:22px"><div><div class="n">看别人的页面时，完全模拟他们自己打开</div><div class="h">没有 ⚙︎、没有同步；设了密码要先输密码，输错进不去（输错多了你这个网络也会被锁一会儿，和真的一样）。你自己的页面不受影响</div></div></label>
    ${A.users.some(u => u.sync) ? `<button class="link" id="simlo" style="margin:-6px 0 12px">模拟时输过的密码作废，下次重新输</button>` : `<div class="note" style="margin:-4px 0 12px">⚠️ 还没标记哪个是你自己的页面，模拟不会生效：在你自己那个用户的「更多」里勾「这是我自己的页面」</div>`}
    ${A.users.length ? A.users.map((u, i) => { const c = Object.values(PAL)[i % 6]; return `<div class="card ucard">
      <div class="uhd"><div class="av" style="background:${c[1]}">${esc([...u.name][0] || "?")}</div><b>${esc(u.name)}</b><span style="color:${c[1]}">${u.count} 条提醒</span></div>
      <div class="lk"><code>${esc(linkOf(u))}</code><button data-copy="${u.id}">复制</button></div>
      <div class="sm">${u.hasPass ? "密码已设置" : "<b style='color:var(--bad)'>没设密码，知道链接就能打开</b>"} · 把链接发给他们，添加到主屏幕就像个 App</div>
      <button class="accrow" data-acc="${u.id}"><span class="acctx">📱 ${u.last && u.last.t ? `最近打开：${esc(u.last.os.split(" · ")[0])} · ${esc(u.last.br)} · ${esc(u.last.where)} · ${agoText(u.last.t)}` : "还没有打开记录"}${u.last && u.last.bad ? `<span class="accbad">⚠️ ${u.last.bad} 次陌生设备</span>` : ""}</span><span>›</span></button>
      <div class="chl"><div class="lbl" style="margin-top:4px">他们能推给</div>
        ${u.ch.length ? u.ch.map(ch => `<div class="chrow" data-u="${u.id}" data-c="${ch.id}"><div class="n">${esc(ch.name)}</div><div class="t">${esc(ch.label)}</div></div>`).join("") : `<div class="sm">还没有，点「加推送对象」</div>`}</div>
      <div class="acts"><button data-addch="${u.id}">加推送对象</button><button data-view="${u.id}">看他们的提醒</button><button data-pass="${u.id}">${u.hasPass ? "换密码" : "设密码"}</button><button data-more="${u.id}">更多</button></div>
    </div>`; }).join("") : `<div class="card empty">还没有用户，点右上角「加用户」</div>`}
    <h2>最近发送 ${A.log.length ? `<button class="link" id="clr" style="font-size:14px">清空</button>` : ""}</h2>
    <div class="card">${A.log.length ? A.log.map(l => `<div class="log"><div class="s ${l.ok ? (l.test ? "tst" : "") : "bad"}">${l.ok ? (l.test ? "试发" : "成功") : "失败"}</div>
      <div><div class="a">${esc(l.r)}</div><div class="b">${fmtT(l.t)} · ${esc(l.u)} → ${esc(l.ch)}${l.re ? (l.ok ? " · 重试后成功" : " · 重试也失败") : ""}${l.ok ? "" : `<br>${esc(l.err)}`}</div></div></div>`).join("") : `<div class="sm">还没有发送记录</div>`}</div>
    <h2>企业微信应用 <button class="pill" id="addapp">＋ 加应用</button></h2>
    <div class="card">
      <div class="sm" style="margin-top:0">推到微信用的。可以加好几个，给用户加「企业微信成员」推送对象时选用哪个。</div>
      ${A.apps.length ? A.apps.map(a => `<div class="chrow" data-app="${a.id}"><div class="n">${esc(a.name)}</div><div class="t">${esc(a.corpid)} · ${esc(a.agentid)}${a.hasSecret ? "" : " · <b style='color:var(--bad)'>没填 Secret</b>"}${a.used.length ? `<br>${esc(a.used.join("、"))} 在用` : ""}</div></div>`).join("") : `<div class="sm">还没有，点右上角「加应用」</div>`}
    </div>
    <h2>企业微信群机器人 <button class="pill" id="addbot">＋ 加机器人</button></h2>
    <div class="card">
      <div class="sm" style="margin-top:0">往企业微信群里发消息用的。加在这里，给用户加「企业微信群机器人」推送对象时直接选，不用每次贴地址。</div>
      ${A.bots.length ? A.bots.map(x => `<div class="chrow" data-bot="${x.id}"><div class="n">${esc(x.name)}</div><div class="t">key ${esc(x.key)}${x.used.length ? `<br>${esc(x.used.join("、"))} 在用` : ""}</div></div>`).join("") : `<div class="sm">还没有，点右上角「加机器人」</div>`}
    </div>
    <h2>家里空气（路由管家）</h2>
    <div class="card">
      <div class="sm" style="margin-top:0">${A.rk ? `✅ 已填：${esc(A.rk.host)}:${A.rk.port}。打开页面时问一次路由器，点空气卡片再问一次。` : "填了以后，可以在某个用户的「更多」里打开「显示家里空气」，他们页面顶上就会显示大金传感器的读数。"}</div>
      <div class="f"><div class="lbl">路由管家的连接设置</div><textarea class="field" id="rkt" rows="2" placeholder="${A.rk ? "已填写，要换就粘贴新的" : "路由管家 App → 设置 → 只复制连接设置，整串粘贴到这里"}"></textarea>
        <div class="help">只用来问路由器要空气读数，不会做别的。</div></div>
      <div class="row2"><button class="btn out" id="rkg">取一次试试</button><button class="btn pri" id="rks">保存</button></div>
      ${A.rk ? `<button class="btn del" id="rkc">删掉连接设置</button>` : ""}
    </div>
    <h2>AI 一句话加提醒</h2>
    <div class="card">
      <div class="sm" style="margin-top:0">简单的说法（明天 8 点开会、每周三看球…）程序自己就认了，不用 AI。认不准的才交给下面的 AI。<br>
        ${A.ai.bound ? "✅" : "⚪"} Cloudflare Workers AI${A.ai.bound ? " 已开启（免费，也负责听写语音兜底）" : " 没开：到 Worker 的「设置 → 绑定 → 添加 → Workers AI」，变量名填 <b>AI</b>"}<br>
        ${A.ai.hasZhipu ? "✅" : "⚪"} 智谱${A.ai.hasZhipu ? " 已填（glm-4-flash 免费；语音转文字也用它，按分钟收费）" : " 没填"}<br>
        ${A.ai.hasDs ? "✅" : "⚪"} DeepSeek${A.ai.hasDs ? ` 已填 <span id="dsbal">· 余额查询中…</span>` : " 没填（要充值才能用，很便宜）"}</div>
      ${aiUseHtml(A.usage)}
      <div class="f"><label class="chk"><input type="checkbox" id="aiall" ${A.ai.all ? "checked" : ""}> <b>全部交给 AI</b></label>
        <div class="sm">打开：每句话都让 AI 理解，不用程序快速识别。会慢一两秒，每句都用一点 AI 额度。<br>关掉：简单的话程序直接认（不到 1 秒、不花钱），认不准的才交给 AI。<br>每条提醒后面有小标志：<span class="byb ai">AI</span> AI 认的　<span class="byb qk">程序</span> 程序认的　<span class="byb hd">手填</span> 手动填的</div></div>
      <div class="f"><div class="lbl">AI 先用哪个，再用哪个</div>
        <div class="row3">${[0, 1, 2].map(i => `<div><div class="sub3">${["第一", "第二", "第三"][i]}</div><select class="field" id="aio${i}">${[["", "不用"], ["deepseek", "DeepSeek"], ["zhipu", "智谱"], ["cf", "Cloudflare"]].map(([v, t]) => `<option value="${v}" ${(A.ai.order || [])[i] === v ? "selected" : ""}>${t}</option>`).join("")}</select></div>`).join("")}</div>
        <div class="sm">按第一、第二、第三的顺序试，前一个出错或超时就换下一个；选「不用」的不会用到。没填 Key 的会跳过。规律提醒也按这个顺序。</div></div>
      <div class="f"><div class="lbl">智谱 API Key</div><input class="field" id="zk" type="password" placeholder="${A.ai.hasZhipu ? "已填写，不改就留空" : "open.bigmodel.cn 控制台 → API Keys"}" autocomplete="new-password">
        ${A.ai.hasZhipu ? `<label class="help"><input type="checkbox" id="zclr"> 删掉智谱 Key</label>` : ""}</div>
      <div class="f"><div class="lbl">DeepSeek API Key</div><input class="field" id="dk" type="password" placeholder="${A.ai.hasDs ? "已填写，不改就留空" : "platform.deepseek.com → API Keys"}" autocomplete="new-password">
        ${A.ai.hasDs ? `<label class="help"><input type="checkbox" id="dclr"> 删掉 DeepSeek Key</label>` : ""}</div>
      <div class="row2"><div class="f"><div class="lbl">智谱模型</div><input class="field" id="zm" value="${esc(A.ai.zhipuModel)}" placeholder="glm-4-flash" autocomplete="off"></div>
        <div class="f"><div class="lbl">DeepSeek 模型</div><input class="field" id="dm" value="${esc(A.ai.dsModel)}" placeholder="deepseek-flash" autocomplete="off"></div></div>
      <div class="f"><div class="lbl">Cloudflare 模型</div><input class="field" id="aim" value="${esc(A.ai.model)}" placeholder="留空 = 自动" autocomplete="off"></div>
      <div class="row2"><button class="btn out" id="ait">试一句</button><button class="btn pri" id="ais">保存</button></div>
    </div>
<h2>设置搬家</h2>
    <div class="card"><div class="help" style="margin-top:0">企业微信应用、群机器人和 AI Key（DeepSeek、智谱）在「定时提醒」和「记账本」之间一键搬过去，不用再填一遍。</div>
      <div class="row2"><button class="btn out" id="mvx">导出设置</button><button class="btn pri" id="mvm">导入设置</button></div></div>
    <h2>发送失败通知你</h2>
    <div class="card">
      <div class="sm" style="margin-top:0">有提醒没发出去、或者自检发现问题时，用这个应用发一条给你。${A.notifyMe ? `账号不填，就发到「${esc(A.notifyMe)}」页面的推送方式。` : "账号不填就不通知。"}</div>
      <div class="row2"><div class="f"><div class="lbl">用哪个应用</div><select class="field" id="nfa">${A.apps.map(a => `<option value="${a.id}" ${a.id === A.notify.app ? "selected" : ""}>${esc(a.name)}</option>`).join("") || `<option value="">（先加应用）</option>`}</select></div>
        <div class="f"><div class="lbl">你的成员账号</div><input class="field" id="nfu" value="${esc(A.notify.user)}" placeholder="可不填" autocomplete="off"></div></div>
      <button class="btn pri" id="nfs" disabled>已保存</button>
    </div>
    <h2>每天自检</h2>
    <div class="card">
      <div class="sm" style="margin-top:0">每天检查一遍：企业微信应用能不能连上、推送对象有没有失效、最近有没有发不出去的${A.rk ? "、家里空气" : ""}${A.ai.hasZhipu ? "、智谱" : ""}${A.ai.hasDs ? "、DeepSeek 余额" : ""}。发现问题就通知你。</div>
      ${checkHtml(A.check)}
      <div class="row2"><div class="f"><div class="lbl">每天几点检查</div><input class="field" type="time" id="ckt" value="${A.checkCfg.time}"></div>
        <div class="f"><div class="lbl">开关</div><select class="field" id="cko"><option value="1">开</option><option value="0" ${A.checkCfg.off ? "selected" : ""}>关</option></select></div></div>
      <label class="who" style="cursor:pointer;margin-top:4px"><input type="checkbox" id="ckw" ${A.checkCfg.weekly ? "checked" : ""} style="width:22px;height:22px"><div><div class="n">每周一没问题也发一条「一切正常」</div><div class="h">收到了就说明自检还在正常跑</div></div></label>
      <div class="row2"><button class="btn out" id="ckn">现在检查一次</button><button class="btn pri" id="cks">保存</button></div>
    </div>
    <button class="btn del" id="out">退出登录</button>
    <div class="sm" style="text-align:center">定时提醒 ${esc(A.version)}</div>`;

  $("#addu").onclick = () => userSheet();
  $("#mvx").onclick = moveExport;
  $("#mvm").onclick = moveImport;
  if ($("#simlo")) $("#simlo").onclick = async () => { await api("/api/ulogout", {}).catch(() => {}); dropLast(); toast("好了，再打开设了密码的页面会要你重新输"); };
  $("#simon").onchange = e => { store("tx_sim", e.target.checked ? "1" : "0"); toast(e.target.checked ? "已打开模拟" : "已关闭模拟：看别人页面时会带管理按钮"); };
  $("#cks").onclick = () => act("checkcfg", { time: $("#ckt").value, weekly: $("#ckw").checked, off: $("#cko").value === "0" }, $("#cko").value === "0" ? "已关闭每天自检" : `保存好了，每天 ${$("#ckt").value} 自检`);
  $("#ckn").onclick = async () => {
    const b = $("#ckn"); b.disabled = true; b.textContent = "检查中…";
    try { const j = await api("/api/admin/checknow", {}); toast(j.check.bad.length ? `发现 ${j.check.bad.length} 个问题` : "✅ 一切正常"); await adminLoad(); }
    catch (e) { fail(e); b.disabled = false; b.textContent = "现在检查一次"; }
  };
  $("#out").onclick = async () => { await api("/api/logout", {}).catch(() => {}); adminLogin(); };
  const clr = $("#clr");
  if (clr) clr.onclick = async () => { if (confirm("清空发送记录？")) { await api("/api/admin/clearlog", {}).catch(fail); adminLoad(); } };
  const U = id => A.users.find(u => u.id === id);
  app.querySelectorAll("[data-copy]").forEach(b => (b.onclick = () => copy(linkOf(U(b.dataset.copy)))));
  app.querySelectorAll("[data-view]").forEach(b => (b.onclick = () => (location.href = "/u/" + U(b.dataset.view).code)));
  app.querySelectorAll("[data-pass]").forEach(b => (b.onclick = () => passSheet(U(b.dataset.pass))));
  app.querySelectorAll("[data-more]").forEach(b => (b.onclick = () => moreSheet(U(b.dataset.more))));
  app.querySelectorAll("[data-acc]").forEach(b => (b.onclick = () => accSheet(U(b.dataset.acc))));
  app.querySelectorAll("[data-addch]").forEach(b => (b.onclick = () => chSheet(U(b.dataset.addch), null)));
  app.querySelectorAll(".chrow").forEach(el => (el.onclick = () => { const u = U(el.dataset.u); chSheet(u, u.ch.find(x => x.id === el.dataset.c)); }));
  $("#addapp").onclick = () => appSheet(null);
  $("#addbot").onclick = () => botSheet(null);
  app.querySelectorAll("[data-bot]").forEach(el => (el.onclick = () => botSheet(A.bots.find(x => x.id === el.dataset.bot))));
  $("#rks").onclick = () => { const t = $("#rkt").value.trim(); if (!t) return toast("先粘贴连接设置", true); act("rk", { text: t }, "保存好了"); };
  if ($("#rkc")) $("#rkc").onclick = () => confirm("删掉路由管家的连接设置？") && act("rk", { clear: true }, "已删除");
  $("#rkg").onclick = async e => {
    e.target.disabled = true; e.target.textContent = "正在问路由器…";
    try { const j = await api("/api/admin/rktest", {}); const n = j.now || {}; alert(n.online ? `取到了：CO₂ ${n.co2}  PM2.5 ${n.pm25}  温度 ${n.temp}°  湿度 ${n.hum}%  TVOC ${n.tvoc}` : j.host ? "路由器回应了，但大金传感器连不上" : "路由器回应了，但路由管家里没填空气传感器"); } catch (err) { fail(err); }
    e.target.disabled = false; e.target.textContent = "取一次试试";
  };
  const aiForm = () => ({ model: $("#aim").value, zhipuKey: $("#zk").value, zhipuModel: $("#zm").value, clearZhipu: $("#zclr")?.checked, dsKey: $("#dk").value, dsModel: $("#dm").value, clearDs: $("#dclr")?.checked,
    all: $("#aiall").checked, order: [0, 1, 2].map(i => $("#aio" + i).value).filter(Boolean) });
  $("#ais").onclick = () => { const f = aiForm(); if (!f.order.length) return toast("至少选一个 AI，三个不能全是「不用」", true); act("ai", f, "保存好了"); };
  if ($("#dsbal")) api("/api/admin/dsbal", {}).then(j => { $("#dsbal").textContent = `· 余额 ${j.bal.total} 元${Number(j.bal.granted) > 0 ? `（含赠送 ${j.bal.granted}）` : ""}${j.bal.ok ? "" : " · 不能用了，要充值"}`; }).catch(e => { $("#dsbal").textContent = "· 余额查不到：" + e.message; });
  $("#ait").onclick = async e => {
    const say = prompt("说一句话试试（简单的句子程序自己就认了，不会用到 AI，所以默认是一句带农历的）：", "明年农历三月二十早上8点提醒我吃蛋糕");
    if (!say) return;
    e.target.disabled = true; e.target.textContent = "AI 正在理解…";
    try {
      // 先把这里填的 Key、优先顺序存起来，再试（以前要先点保存才会用新填的 Key）
      await api("/api/admin/ai", aiForm());
      const j = await api("/api/admin/aitest", { say });
      const d = j.draft;
      alert((j.trace || []).join("\n") + `\n\n理解成：${d.kind === "bday" ? (d.who || "") + "的生日" : d.name}，${d.mode}${d.dates && d.dates.length ? " " + d.dates.join("、") : ""}${d.ym ? ` ${d.ycal === "lunar" ? "农历" : ""}${d.ym}月${d.yd}日` : ""} ${(d.times || []).join(" ")}`);
      adminLoad();
    } catch (err) { alert("没成功：\n" + err.message); }
    e.target.disabled = false; e.target.textContent = "试一句";
  };
  app.querySelectorAll("[data-app]").forEach(el => (el.onclick = () => appSheet(A.apps.find(a => a.id === el.dataset.app))));
  const nfDirty = () => { const d = $("#nfa").value !== (A.notify.app || $("#nfa").value) || $("#nfu").value.trim() !== (A.notify.user || ""); $("#nfs").disabled = !d; $("#nfs").textContent = d ? "保存" : "已保存"; };
  $("#nfa").onchange = nfDirty; $("#nfu").oninput = nfDirty;
  $("#nfs").onclick = () => act("notify", { app: $("#nfa").value, user: $("#nfu").value }, $("#nfu").value.trim() ? "保存好了，发不出去时会通知你" : "保存好了（没填账号，发不出去时不通知）");
}
function appSheet(a) {
  sheet(a ? esc(a.name) : "加企业微信应用", `
    <div class="f"><div class="lbl">名字（自己认得就行）</div><input class="field" id="an" value="${esc(a?.name || "")}" placeholder="比如：家里提醒"></div>
    <div class="f"><div class="lbl">企业ID（corpid）</div><input class="field" id="ac" value="${esc(a?.corpid || "")}" placeholder="ww 开头" autocomplete="off">
      <div class="help">企业微信管理后台 → 我的企业 → 最下面「企业ID」。</div></div>
    <div class="f"><div class="lbl">AgentId</div><input class="field" id="ag" inputmode="numeric" value="${esc(a?.agentid || "")}" autocomplete="off"></div>
    <div class="f"><div class="lbl">Secret</div><input class="field" id="as" type="password" placeholder="${a?.hasSecret ? "已填写，不改就留空" : "应用详情页里的 Secret"}" autocomplete="new-password">
      <div class="help">应用管理 → 点开这个应用 → AgentId 和 Secret 都在这页。</div></div>
    ${a ? `<div class="f"><div class="lbl">发条测试给（成员账号）</div><input class="field" id="at" value="${esc(A.notify.user)}" autocomplete="off"></div><button class="btn out" id="tst">发条测试</button>` : ""}
    <button class="btn pri" id="ok">保存</button>
    ${a ? `<button class="btn del" id="dl">删除这个应用</button>` : ""}`, (m, close) => {
    const q = s => m.querySelector(s);
    q("#ok").onclick = () => act("app", { id: a?.id, name: q("#an").value, corpid: q("#ac").value, agentid: q("#ag").value, secret: q("#as").value }, "保存好了", close);
    if (a) {
      q("#tst").onclick = async e => {
        e.target.disabled = true;
        try { await api("/api/admin/apptest", { id: a.id, touser: q("#at").value }); toast("发出去了，看看微信收到没有"); } catch (err) { fail(err); }
        e.target.disabled = false;
      };
      q("#dl").onclick = () => confirm(`删除应用「${a.name}」？`) && act("delapp", { id: a.id }, "已删除", close);
    }
  });
}
function botSheet(x) {
  sheet(x ? esc(x.name) : "加企业微信群机器人", `
    <div class="f"><div class="lbl">名字（自己认得就行）</div><input class="field" id="bn" value="${esc(x?.name || "")}" placeholder="比如：家里人的群"></div>
    <div class="f"><div class="lbl">Webhook 地址</div><input class="field" id="bu" placeholder="${x ? `已填写（key ${esc(x.key)}），不改就留空` : "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=…"}" autocomplete="off">
      <div class="help">企业微信群 → 右上角 ··· → 消息推送（或「群机器人」）→ 添加 → 复制 Webhook 地址。这个地址谁拿到都能往群里发消息，别外传。</div></div>
    ${x ? `<button class="btn out" id="tst">往群里发条测试</button>` : ""}
    <button class="btn pri" id="ok">保存</button>
    ${x ? `<button class="btn del" id="dl">删除这个机器人</button>` : ""}`, (m, close) => {
    const q = s => m.querySelector(s);
    q("#ok").onclick = () => act("bot", { id: x?.id, name: q("#bn").value, url: q("#bu").value }, "保存好了", close);
    if (x) {
      q("#tst").onclick = async e => {
        e.target.disabled = true;
        try { await api("/api/admin/bottest", { id: x.id }); toast("发出去了，看看群里收到没有"); } catch (err) { fail(err); }
        e.target.disabled = false;
      };
      q("#dl").onclick = () => confirm(`删除机器人「${x.name}」？`) && act("delbot", { id: x.id }, "已删除", close);
    }
  });
}
async function copy(s, what) {
  try { await navigator.clipboard.writeText(s); toast((what || "链接") + "已复制"); }
  catch { prompt("复制这个：", s); }
}
async function shortcutSheet(u, reset) {
  let j;
  try { j = await api("/api/admin/shortcut", { id: u.id, reset: !!reset }); } catch (e) { return fail(e); }
  const url = location.origin + "/api/s/" + j.code, back = `webapp://${location.host}/u/${j.code}#refresh`;   // webapp:// 后面直接接域名，不能带 https://
  sheet(`${esc(u.name)} 的快捷指令 / Siri`, `<div class="help" style="margin:-4px 0 10px">在 iPhone「快捷指令」App 里建一个，以后说「嘿 Siri，加提醒」，说一句话就加好；问「今天有什么提醒」也会念给你听。</div>
    <div class="lbl">地址</div><div class="lk"><code>${esc(url)}</code><button id="cpu">复制</button></div>
    <div class="lbl" style="margin-top:10px">密钥（相当于密码，别发到群里）</div><div class="lk"><code>${esc(j.key)}</code><button id="cpk">复制</button></div>
    <div class="lbl" style="margin-top:10px">打开链接（加完跳回提醒页面并刷新）</div><div class="lk"><code>${esc(back)}</code><button id="cpb">复制</button></div>
    <div class="help" style="margin-top:6px">要先在 Safari 里把这个人的提醒页面「添加到主屏幕」，打开链接才会跳到桌面上的那个图标。自己手打的话注意：<b>webapp://</b> 后面直接接域名，<b>不要再写 https://</b>，不然 iPhone 会打开别的主屏幕网页（比如记账本）。</div>
    <div class="scsteps">
      <b>在 iPhone 上这样建：</b>
      <ol>
        <li>打开「快捷指令」App → 右上角 <b>＋</b> → 名字改成「<b>加提醒</b>」（以后对 Siri 说的就是这个名字）。</li>
        <li>点「添加操作」，搜「<b>听写文本</b>」加进来，语言选「中文（中国大陆）」。</li>
        <li>再搜「<b>获取 URL 内容</b>」加进来：
          <ul><li>URL 粘贴上面的<b>地址</b></li>
          <li>点「显示更多」：方法选 <b>POST</b>，请求体选 <b>JSON</b></li>
          <li>点「添加新字段」→「文本」，键填 <b>key</b>，值粘贴上面的<b>密钥</b></li>
          <li>再加一个「文本」字段，键填 <b>say</b>，值点一下，选上面的「<b>听写的文本</b>」</li></ul></li>
        <li>再搜「<b>显示结果</b>」加进来（想让 Siri 念出来就换成「<b>朗读文本</b>」）。</li>
        <li>想加完自动打开提醒页面：最后搜「<b>打开 URL</b>」加进来，粘贴上面的<b>打开链接</b>（带 #refresh 的那个），新加的提醒会马上出现。不想跳过去就不加这步。</li>
      </ol>
      <b>想问今天有什么提醒：</b>再建一个叫「今天的提醒」的快捷指令，不要「听写文本」，say 字段直接填「今天有什么提醒」，其余一样。
    </div>
    <button class="btn out" id="scr">换一个新密钥（旧的快捷指令会失效）</button>`, (m, close) => {
    m.querySelector("#cpu").onclick = () => copy(url, "地址");
    m.querySelector("#cpk").onclick = () => copy(j.key, "密钥");
    m.querySelector("#cpb").onclick = () => copy(back, "打开链接");
    m.querySelector("#scr").onclick = () => confirm("换了以后，之前建的快捷指令要把密钥改成新的才能用。确定？") && (close(), shortcutSheet(u, true));
  });
}
function sheet(title, body, mount) {
  const m = document.createElement("div");
  m.className = "mask";
  m.innerHTML = `<div class="sheet"><h3><span>${title}</span><button class="link" data-close>关闭</button></h3>${body}</div>`;
  document.body.appendChild(m);
  const close = () => m.remove();
  m.onclick = e => { if (e.target === m || e.target.hasAttribute("data-close")) close(); };
  mount && mount(m, close);
  const f = m.querySelector("input,textarea");
  if (f && !("ontouchstart" in window)) f.focus();
  return m;
}
async function act(path, data, okMsg, close) {
  try { const j = await api("/api/admin/" + path, data); okMsg && toast(okMsg); close && close(); await adminLoad(); return j; } catch (e) { fail(e); }
}
function userSheet(u) {
  sheet(u ? "改名字" : "加用户", `<div class="f"><div class="lbl">名字（他们页面上会显示「XX的提醒」）</div><input class="field" id="un" value="${esc(u?.name || "")}" placeholder="比如：爸妈"></div>
    <button class="btn pri" id="ok">${u ? "保存" : "加上"}</button>`, (m, close) => {
    m.querySelector("#ok").onclick = () => act("user", { id: u?.id, name: m.querySelector("#un").value }, u ? "改好了" : "加好了，接着给他们加推送对象和密码", close);
  });
}
function passSheet(u) {
  sheet(`${esc(u.name)} 的密码`, `<div class="f"><div class="lbl">新密码</div><input class="field" id="pw" autocomplete="off" placeholder="比如 6 位数字，方便老人记"></div>
    <div class="help">他们第一次打开链接时输一次，以后同一台手机就不用再输。改了密码，之前登录过的手机要重新输。<br>留空保存 = 不要密码（知道链接就能打开，不建议）。</div>
    <button class="btn pri" id="ok">保存</button>`, (m, close) => {
    m.querySelector("#ok").onclick = () => {
      const pw = m.querySelector("#pw").value.trim();
      if (!pw && !confirm("不设密码，知道链接的人都能打开。确定？")) return;
      act("pass", { id: u.id, pass: pw }, pw ? `密码改好了：${pw}（记得告诉他们）` : "已取消密码", close);
    };
  });
}
function aiUseHtml(U) {
  if (!U) return "";
  const K = [["quick", "程序直接认（不用 AI）"], ["zhipu", "智谱"], ["deepseek", "DeepSeek"], ["cf", "Cloudflare AI"], ["asr_zhipu", "智谱语音转文字"], ["asr_cf", "Cloudflare 语音转文字"]];
  const cell = (w, k) => { const e = U[w][k]; if (!e || !e.n) return "<td>-</td>"; return `<td>${e.n} 次${e.tok ? `<br><span>${e.tok >= 10000 ? (e.tok / 10000).toFixed(1) + " 万" : e.tok} token</span>` : ""}${e.sec ? `<br><span>${e.sec >= 60 ? (e.sec / 60).toFixed(1) + " 分钟" : Math.round(e.sec) + " 秒"}</span>` : ""}</td>`; };
  const rows = K.filter(([k]) => U.d30[k]).map(([k, t]) => `<tr><th>${t}</th>${cell("today", k)}${cell("d7", k)}${cell("d30", k)}</tr>`).join("");
  const asr = U.d30.asr_zhipu && U.d30.asr_zhipu.sec ? `<div class="ckl ckg">智谱语音转文字按 0.06 元/分钟算，这 30 天大约 ${(U.d30.asr_zhipu.sec / 60 * 0.06).toFixed(2)} 元</div>` : "";
  const last = U.last ? `<div class="ckl ckg">最近一次用的：${esc(U.last.model)}${U.last.ms ? `，用了 ${(U.last.ms / 1000).toFixed(1)} 秒` : ""}（${agoText(U.last.at)}）</div>` : "";
  return `<div class="ckbox"><div class="ckh">用量</div>${rows ? `<table class="usetb"><tr><th></th><td>今天</td><td>7 天</td><td>30 天</td></tr>${rows}</table>` : `<div class="ckl ckg">还没用过</div>`}${last}${asr}</div>`;
}
function checkHtml(c) {
  if (!c) return `<div class="ckbox">还没检查过</div>`;
  const q = localParts(c.at);
  const head = `上次检查：${q.m}月${q.d}日 ${q.hm}${c.why === "manual" ? "（手动）" : ""}`;
  return `<div class="ckbox ${c.bad.length ? "bad" : "ok"}"><div class="ckh">${head} · ${c.bad.length ? `⚠️ ${c.bad.length} 个问题` : "✅ 一切正常"}</div>
    ${c.bad.map(x => `<div class="ckl">• ${esc(x)}</div>`).join("")}${(c.tip || []).map(x => `<div class="ckl ckg">提示：${esc(x)}</div>`).join("")}
    ${c.notifyErr ? `<div class="ckl">⚠️ 通知没发出去：${esc(c.notifyErr)}</div>` : c.sent ? `<div class="ckl ckg">已经发通知给你</div>` : ""}</div>`;
}
function agoText(t) {
  const m = Math.floor((Date.now() - t) / 60000);
  if (m < 1) return "刚刚";
  if (m < 60) return m + " 分钟前";
  if (m < 1440) return Math.floor(m / 60) + " 小时前";
  const q = localParts(t);
  return m < 7 * 1440 ? Math.floor(m / 1440) + " 天前" : `${q.m}月${q.d}日`;
}
async function accSheet(u) {
  let j;
  try { j = await api("/api/admin/access", { id: u.id }); } catch (e) { return fail(e); }
  const K = { open: "打开", login: "登录", fail: "❌ 密码错" };
  const rows = j.list.map((x, i) => { const q = localParts(x.t); return `<div class="acci ${x.kind === "fail" ? "bad" : ""}">
      <div class="acct">${q.m}月${q.d}日 ${q.hm} · ${K[x.kind] || x.kind}${x.ok ? "" : ' <span class="acctag">陌生设备</span>'}</div>
      <div class="accd">${esc(x.os)} · ${esc(x.br)}${x.scr ? " · 屏幕 " + esc(x.scr) : ""}</div>
      <div class="accw">${esc(x.where)}${x.net ? " · " + esc(x.net) : ""} · ${esc(x.ip)}</div>
      ${x.ok || j.list.findIndex(y => y.dk === x.dk) !== i ? "" : `<button class="acclink" data-tr="${i}">是他们的，设为可信设备</button>`}</div>`; }).join("");
  const trs = j.trust.map((x, i) => `<div class="acci accrw"><div><div class="accd">${esc(x.os)}</div><div class="accw">屏幕 ${esc(x.dk.split("|")[1] || "不知道")}${x.last ? " · 最近 " + agoText(x.last) : ""}${x.auto ? " · 自动加的（他们最常用的）" : ""}</div></div><button class="acclink" data-un="${i}">移除</button></div>`).join("");
  sheet(`${esc(u.name)} 的登录设备`, `
    <div class="help" style="margin:-4px 0 6px"><b>可信设备（${j.trust.length}）</b>：这些设备打开不推送。按「哪种设备 + 屏幕大小」认，系统升级、换浏览器、换网络都还算同一台；同型号的两台手机分不出来。</div>
    ${trs || '<div class="ckbox">还没有。他们下次打开时，那台会自动当成可信设备。</div>'}
    <div class="help" style="margin:14px 0 6px"><b>最近打开</b>：不在可信设备里的会标「陌生设备」并推送给你，同一台一天最多推一次。同一台设备、同一个网络 6 小时内只记一次；你用管理员身份打开不算。</div>
    ${rows || `<div class="ckbox">还没有记录。新版本部署之后，他们再打开时才会开始记。</div>`}
    <label class="who" style="cursor:pointer;margin-top:12px"><input type="checkbox" id="watch" ${A.watch ? "checked" : ""} style="width:22px;height:22px"><div><div class="n">陌生设备打开、或连续输错密码时通知我</div><div class="h">所有用户通用</div></div></label>
    ${j.list.length ? `<button class="btn out" id="accc">清空 ${esc(u.name)} 的打开记录（可信设备留着）</button>` : ""}`, (m, close) => {
    const again = () => { close(); accSheet(u); };
    m.querySelector("#watch").onchange = e => act("watch", { on: e.target.checked }, e.target.checked ? "已打开：陌生设备会通知你" : "已关闭陌生设备通知");
    m.querySelectorAll("[data-tr]").forEach(b => b.onclick = async () => { const x = j.list[+b.dataset.tr]; if (await act("trust", { id: u.id, dk: x.dk, on: true }, "已设为可信，这台以后不推了")) again(); });
    m.querySelectorAll("[data-un]").forEach(b => b.onclick = async () => { const x = j.trust[+b.dataset.un]; if (!confirm(`把「${x.os}」从可信设备里移除？以后它再打开会通知你。`)) return; if (await act("trust", { id: u.id, dk: x.dk, on: false }, "已移除")) again(); });
    const c = m.querySelector("#accc");
    if (c) c.onclick = () => confirm("清空打开记录？可信设备不会删。") && act("accclear", { id: u.id }, "已清空", close);
  });
}
function moreSheet(u) {
  sheet(esc(u.name), `<label class="who" style="cursor:pointer"><input type="checkbox" id="uair" ${u.air ? "checked" : ""} style="width:22px;height:22px"><div><div class="n">在他们页面上显示「家里空气」</div><div class="h">大金传感器的读数，要先在管理页填路由管家的连接设置</div></div></label>
    <label class="who" style="cursor:pointer"><input type="checkbox" id="uplan" ${u.plan ? "checked" : ""} ${u.sync ? "disabled" : ""} style="width:22px;height:22px"><div><div class="n">可以用「✨ AI 规律提醒」${u.sync ? "（我自己的页面一直能用）" : ""}</div><div class="h">比如今天 1.5 颗明天 1 颗轮着来、前 7 天 2 颗之后 1 颗。用 DeepSeek 写规律，每条不到一分钱</div></div></label>
    <label class="who" style="cursor:pointer"><input type="checkbox" id="usync" ${u.sync ? "checked" : ""} style="width:22px;height:22px"><div><div class="n">这是我自己的页面（能把生日同步给别人）</div><div class="h">只能有一个，勾了这个，其他人的页面就不能同步</div></div></label>
    <button class="btn out" id="sc">📲 快捷指令 / Siri 加提醒</button>
    <button class="btn out" id="rn">改名字</button><button class="btn out" id="rl">换一个新链接</button>
    <div class="help">换链接后，旧链接马上失效，要把新链接重新发给他们。</div>
    <button class="btn del" id="du">删除这个用户（连同他们的提醒）</button>`, (m, close) => {
    m.querySelector("#uair").onchange = e => act("useropt", { id: u.id, air: e.target.checked }, e.target.checked ? "已打开：他们页面上会显示家里空气" : "已关闭家里空气");
    m.querySelector("#uplan").onchange = e => act("useropt", { id: u.id, plan: e.target.checked }, e.target.checked ? `已打开：「${u.name}」可以用 AI 规律提醒了` : "已关闭 AI 规律提醒（已经建好的照常提醒）");
    m.querySelector("#usync").onchange = e => act("useropt", { id: u.id, sync: e.target.checked }, e.target.checked ? `已设好：只有「${u.name}」的页面能同步生日` : "已取消");
    m.querySelector("#rn").onclick = () => { close(); userSheet(u); };
    m.querySelector("#sc").onclick = () => { close(); shortcutSheet(u); };
    m.querySelector("#rl").onclick = () => confirm("旧链接会失效，确定换？") && act("relink", { id: u.id }, "换好了，新链接复制给他们", close);
    m.querySelector("#du").onclick = () => confirm(`删除「${u.name}」和他们的 ${u.count} 条提醒？删了找不回来。`) && act("deluser", { id: u.id }, "已删除", close);
  });
}
const CH_TYPES = [
  ["wxapp", "企业微信成员（在微信里收）"], ["wxbot", "企业微信群机器人"], ["ding", "钉钉群机器人"],
  ["feishu", "飞书群机器人"], ["bark", "Bark（苹果手机 App）"], ["pushplus", "PushPlus（微信公众号）"],
];
function chFields(type, ch) {
  const same = ch && ch.type === type;
  const keepPh = v => (same && v ? `已填写：${v}，不改就留空` : "");
  switch (type) {
    case "wxapp": return `${A.apps.length > 1 ? `<div class="f"><div class="lbl">用哪个企业微信应用</div><select class="field" id="f_app">${A.apps.map(a => `<option value="${a.id}" ${a.id === (same && ch.app) ? "selected" : ""}>${esc(a.name)}</option>`).join("")}</select></div>` : !A.apps.length ? `<div class="tip">先在管理页下面加一个企业微信应用</div>` : ""}
      <label class="who" style="cursor:pointer"><input type="checkbox" id="f_all" ${same && ch.users === "@all" ? "checked" : ""} style="width:22px;height:22px"><div><div class="n">发给这个应用里的所有人</div><div class="h">应用「可见范围」里的人都会收到，不用填账号</div></div></label>
      <div class="f" id="f_userbox" style="${same && ch.users === "@all" ? "display:none" : ""}"><div class="lbl">成员账号</div><input class="field" id="f_users" value="${esc(same && ch.users !== "@all" ? ch.users : "")}" placeholder="比如 BaBa，多个用 | 隔开" autocomplete="off">
      <div class="help">企业微信管理后台 → 通讯录 → 点开成员 → 「账号」那一栏。成员要在这个应用的「可见范围」里；家人想在普通微信里收，要先用微信扫码关注你企业的「微信插件」。</div></div>`;
    case "wxbot": {
      const cur = same ? ch.bot || "" : A.bots[0]?.id || "";
      return `<div class="f"><div class="lbl">用哪个群机器人</div><select class="field" id="f_bot">${A.bots.map(x => `<option value="${x.id}" ${x.id === cur ? "selected" : ""}>${esc(x.name)}</option>`).join("")}<option value="" ${cur ? "" : "selected"}>＋ 新的机器人（填地址）</option></select></div>
      <div class="f" id="f_urlbox" style="${cur ? "display:none" : ""}"><div class="lbl">Webhook 地址</div><input class="field" id="f_url" placeholder="${keepPh(ch?.url) || "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=…"}" autocomplete="off">
      <div class="help">企业微信群 → 右上角 ··· → 消息推送 / 群机器人 → 添加 → 复制 Webhook 地址。保存后会自动加到管理页的「企业微信群机器人」里，下次直接选。</div></div>`;
    }
    case "ding": case "feishu": return `<div class="f"><div class="lbl">Webhook 地址</div><input class="field" id="f_url" placeholder="${keepPh(ch?.url) || "https://…"}" autocomplete="off"></div>
      <div class="f"><div class="lbl">加签密钥（安全设置选了「加签」才填）</div><input class="field" id="f_secret" placeholder="${same && ch.hasSecret ? "已填写，不改就留空" : "没有就不填"}" autocomplete="off">
      ${same && ch.hasSecret ? `<label class="help"><input type="checkbox" id="f_clr"> 去掉加签密钥</label>` : ""}
      <div class="help">${type === "ding" ? "钉钉群 → 设置 → 机器人 → 添加自定义机器人。如果安全设置用的是「自定义关键词」，提醒内容里要带上那个词。" : "飞书群 → 设置 → 群机器人 → 添加自定义机器人。"}</div></div>`;
    case "bark": return `<div class="f"><div class="lbl">Bark 地址</div><input class="field" id="f_url" placeholder="${keepPh(ch?.url) || "https://api.day.app/你的key"}" autocomplete="off">
      <div class="help">对方 iPhone 装 Bark App，首页会显示一个地址（https://api.day.app/…），复制过来。</div></div>`;
    case "pushplus": return `<div class="f"><div class="lbl">Token</div><input class="field" id="f_token" placeholder="${keepPh(ch?.token) || "PushPlus 网站上的 token"}" autocomplete="off">
      <div class="help">对方微信关注「pushplus 推送加」公众号，在 pushplus.plus 网站登录后复制 token。</div></div>`;
  }
  return "";
}
function chSheet(u, ch) {
  let type = ch?.type || "wxapp";
  const body = () => `<div class="f"><div class="lbl">名字（他们看到的）</div><input class="field" id="f_name" value="${esc(ch?.name || "")}" placeholder="比如：妈妈的微信"></div>
    <div class="f"><div class="lbl">推送方式</div><select class="field" id="f_type">${CH_TYPES.map(([k, v]) => `<option value="${k}" ${k === type ? "selected" : ""}>${v}</option>`).join("")}</select></div>
    <div id="ff">${chFields(type, ch)}</div>
    ${ch ? `<button class="btn out" id="tst">发条测试</button>` : ""}
    <button class="btn pri" id="ok">保存</button>
    ${ch ? `<button class="btn del" id="dl">删除这个推送对象</button>` : ""}`;
  sheet(`${esc(u.name)} · ${ch ? "推送对象" : "加推送对象"}`, body(), (m, close) => {
    const q = s => m.querySelector(s);
    const bindAll = () => {
      const a = q("#f_all"); if (a) a.onchange = () => (q("#f_userbox").style.display = a.checked ? "none" : "");
      const bt = q("#f_bot"); if (bt) bt.onchange = () => (q("#f_urlbox").style.display = bt.value ? "none" : "");
    };
    bindAll();
    q("#f_type").onchange = e => { type = e.target.value; q("#ff").innerHTML = chFields(type, ch); bindAll(); };
    const val = id => (q("#" + id) ? q("#" + id).value : "");
    const payload = () => ({ uid: u.id, ch: { id: ch?.id, name: val("f_name"), type, users: val("f_users"), all: !!q("#f_all")?.checked, app: val("f_app"), bot: val("f_bot"), url: q("#f_bot")?.value ? "" : val("f_url"), secret: val("f_secret"), token: val("f_token"), clearSecret: q("#f_clr")?.checked } });
    q("#ok").onclick = () => act("ch", payload(), "保存好了", close);
    if (ch) {
      q("#tst").onclick = async e => {
        e.target.disabled = true;
        try {
          await api("/api/admin/ch", payload());
          const j = await api("/api/admin/chtest", { uid: u.id, id: ch.id });
          toast(j.ok ? "已保存，测试消息发出去了，看看收到没有" : "已保存，但没发出去：" + j.error, !j.ok);
        } catch (err) { fail(err); }
        e.target.disabled = false;
      };
      q("#dl").onclick = () => confirm(`删除「${ch.name}」？用到它的提醒会不再推给它。`) && act("delch", { uid: u.id, id: ch.id }, "已删除", close);
    }
  });
}

/* ---------- 启动 ---------- */
if (MODE === "admin") { document.documentElement.classList.add("admin"); adminLoad(); }
else { if (location.hash) history.replaceState(null, "", location.pathname); userLoad(); }
/* ---------- 设置搬家：和另一个工具（定时提醒 / 记账本）互相导入导出 ---------- */
function moveExport() {
  api("/api/admin/export", {}).then(j => {
    sheet("导出设置", `<div class="help" style="margin:-4px 0 10px">里面有 ${j.apps} 个企业微信应用、${j.bots} 个群机器人${j.ai.length ? "，" + j.ai.join("、") + " 的 Key" : ""}。到另一个工具的管理页点「导入设置」粘贴进去就行。</div>
      <textarea class="field" id="mvc" rows="5" readonly style="font-size:12px;word-break:break-all">${esc(j.code)}</textarea>
      <div class="note" style="background:#FFF3E0;color:#8A4B00;border-radius:12px;padding:10px 12px;font-size:13px;margin-top:10px">⚠️ 这串字里有 Secret、Key 和机器人地址，相当于密码。只粘到你自己的管理页，别发到群里、别发给别人。</div>
      <button class="btn pri" id="mvcp">复制</button>`, m => {
      m.querySelector("#mvcp").onclick = () => copy(j.code, "设置码");
    });
  }).catch(fail);
}
function moveImport() {
  sheet("导入设置", `<div class="help" style="margin:-4px 0 10px">在另一个工具（定时提醒 / 记账本）的管理页点「导出设置」→「复制」，再回来粘贴到下面。已经有的不会重复加。</div>
    <textarea class="field" id="mvi" rows="5" placeholder="ABOSET1:…" style="font-size:12px;word-break:break-all"></textarea>
    <div class="row2"><button class="btn out" id="mvp">从剪贴板粘贴</button><button class="btn pri" id="mvok">导入</button></div>`, (m, close) => {
    m.querySelector("#mvp").onclick = async () => {
      try { m.querySelector("#mvi").value = await navigator.clipboard.readText(); } catch { toast("读不了剪贴板，长按框里手动粘贴", true); }
    };
    m.querySelector("#mvok").onclick = async e => {
      e.target.disabled = true;
      try { const j = await api("/api/admin/import", { code: m.querySelector("#mvi").value }); close(); alert("✅ 导入好了\n\n" + j.done.join("\n")); await adminLoad(); }
      catch (err) { fail(err); e.target.disabled = false; }
    };
  });
}
