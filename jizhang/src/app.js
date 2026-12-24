"use strict";
const $ = s => document.querySelector(s);
const app = $("#app");
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const DAY = 864e5, WK = "日一二三四五六";
// 分类颜色：按用途分几组
const PAL = {};
for (const [cs, col] of [
  ["餐饮 零食 水果 酒水饮料 烟酒", ["#FFF1E6", "#E0661B"]], ["买菜 蔬菜 工资 兼职 理财 薅羊毛", ["#E7F6EC", "#1F9254"]],
  ["交通 汽车 加油 汽车用品 旅行", ["#E8F0FF", "#2F66D6"]], ["购物 服饰 美容", ["#FDE8F2", "#C2367A"]],
  ["日用 居家 快递 液化气 水电", ["#E2F5F5", "#13858A"]], ["住房 维修 电器 数码", ["#EFEAFF", "#6A45CF"]],
  ["医疗 捐赠 党费", ["#FDECEC", "#D23B3B"]], ["孩子 学习 书籍 办公", ["#FFF6D9", "#B07D00"]],
  ["亲友 礼金 礼物 长辈 社交 社团", ["#FFE8EA", "#D0384E"]], ["娱乐 运动 彩票", ["#ECEBFF", "#5049D6"]],
  ["通讯 花呗 京东白条", ["#E4F2FD", "#1F73C2"]], ["其它", ["#EEF0F4", "#5B6080"]],
]) for (const c of cs.split(" ")) PAL[c] = col;
const PAL2 = [["#FFF1E6", "#C25E14"], ["#E8EFFF", "#2F5BD3"], ["#E5F6EE", "#1E7F50"], ["#FDE7F3", "#B0306E"], ["#EFEAFF", "#6440C8"], ["#FFF8DB", "#8A6A00"], ["#E3F5F5", "#16797A"]];
function colOf(c) {
  if (PAL[c]) return PAL[c];
  let h = 0; for (const ch of String(c)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return PAL2[h % PAL2.length];
}
// 分类图标：自己画的线条图（主题 A、C）和表情（主题 B）。自己加的分类没有图标，就用第一个字
const CICON = {
  买菜: '<path d="M4 9.5h16l-1.6 9.2a2 2 0 0 1-2 1.8H7.6a2 2 0 0 1-2-1.8z"/><path d="M8.5 9.5l3.5-5 3.5 5M10 14v3M14 14v3"/>',
  餐饮: '<path d="M5 3v5a2 2 0 0 0 4 0V3M7 3v18"/><path d="M17 21v-8M17 13c-1.8 0-3-2.2-3-5s1.2-5 3-5 3 2.2 3 5-1.2 5-3 5z"/>',
  花呗: '<circle cx="12" cy="12" r="2.4"/><path d="M12 9.6c-2-3-1-6 0-6.6 1 .6 2 3.6 0 6.6zM14.4 12c3-2 6-1 6.6 0-.6 1-3.6 2-6.6 0zM12 14.4c2 3 1 6 0 6.6-1-.6-2-3.6 0-6.6zM9.6 12c-3 2-6 1-6.6 0 .6-1 3.6-2 6.6 0z"/>',
  京东白条: '<rect x="3" y="6" width="18" height="12" rx="2.5"/><path d="M3 10h18M7 14.5h4"/>',
  通讯: '<path d="M5.5 4h3l1.5 4-2 1.5a11 11 0 0 0 6.5 6.5l1.5-2 4 1.5v3a2 2 0 0 1-2 2A15.5 15.5 0 0 1 3.5 6a2 2 0 0 1 2-2z"/>',
  服饰: '<path d="M8.5 3.5l-5 3 2 3.5 2-1v11.5h9V9l2 1 2-3.5-5-3a3.5 3.5 0 0 1-7 0z"/>',
  住房: '<path d="M3.5 11L12 4l8.5 7"/><path d="M5.5 9.5V20h13V9.5"/><path d="M10 20v-5.5h4V20"/>',
  水电: '<path d="M13 3L6 13.5h5L10 21l7-10.5h-5z"/>',
  亲友: '<circle cx="9" cy="8" r="3"/><path d="M3.5 20a5.5 5.5 0 0 1 11 0"/><circle cx="16.5" cy="9" r="2.5"/><path d="M15.5 14.1a4.5 4.5 0 0 1 5.5 4.4"/>',
  礼金: '<rect x="5" y="3" width="14" height="18" rx="2.5"/><path d="M5 8.5c3 2 11 2 14 0"/><circle cx="12" cy="13" r="2.2"/>',
  汽车: '<path d="M5 15.5V11l2-4.5h10l2 4.5v4.5"/><rect x="3" y="11" width="18" height="6" rx="2"/><circle cx="7.5" cy="17.5" r="1.6"/><circle cx="16.5" cy="17.5" r="1.6"/>',
  加油: '<rect x="4" y="4" width="10" height="16" rx="1.5"/><path d="M4 10h10M14 9h2.5a1.5 1.5 0 0 1 1.5 1.5V17a1.5 1.5 0 0 0 3 0V8l-3-3M2.5 20h13"/>',
  交通: '<rect x="5" y="3" width="14" height="15" rx="2.5"/><path d="M5 11h14M8 18v2.5M16 18v2.5"/><circle cx="8.5" cy="14.5" r=".9"/><circle cx="15.5" cy="14.5" r=".9"/>',
  党费: '<path d="M5 21V4M5 4h12l-2.5 3.5L17 11H5"/>',
  水果: '<path d="M12 7.5c-1.5-1-5-1.5-6.5 1.5S5 17 8 19.5c1.5 1.2 2.8.5 4 .5s2.5.7 4-.5c3-2.5 4-7.5 2.5-10.5S13.5 6.5 12 7.5z"/><path d="M12 7.5c0-2 1-3.5 3-4"/>',
  零食: '<ellipse cx="12" cy="12" rx="4.5" ry="3.5"/><path d="M7.5 12L3 8.5v7zM16.5 12L21 8.5v7z"/>',
  居家: '<path d="M5 11V8a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v3"/><path d="M3 13a2 2 0 0 1 4 0v2h10v-2a2 2 0 0 1 4 0v5H3z"/><path d="M5 18v2M19 18v2"/>',
  购物: '<path d="M5 8h14l-1 12.5H6z"/><path d="M9 10V6.5a3 3 0 0 1 6 0V10"/>',
  日用: '<path d="M12 3.5s6 6.4 6 10.6a6 6 0 0 1-12 0c0-4.2 6-10.6 6-10.6z"/><path d="M9.5 14.5a2.5 2.5 0 0 0 2.5 2.5"/>',
  液化气: '<rect x="6" y="7" width="12" height="14" rx="4"/><path d="M9 7V4h6v3M6 13h12"/>',
  快递: '<path d="M3.5 7.5L12 3l8.5 4.5v9L12 21l-8.5-4.5z"/><path d="M3.5 7.5L12 12l8.5-4.5M12 12v9"/>',
  汽车用品: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="2"/><path d="M3.5 12H10M14 12h6.5M12 14v6.5"/>',
  医疗: '<rect x="4" y="4" width="16" height="16" rx="4.5"/><path d="M12 8.5v7M8.5 12h7"/>',
  旅行: '<rect x="4" y="7" width="16" height="13" rx="2.5"/><path d="M9 7V4.5h6V7M9 7v13M15 7v13"/>',
  运动: '<path d="M6.5 6.5v11M17.5 6.5v11M3.5 9v6M20.5 9v6M6.5 12h11"/>',
  娱乐: '<rect x="3" y="6" width="18" height="12" rx="2.5"/><path d="M10 9.5v5l4.5-2.5z"/>',
  学习: '<path d="M2 9.5L12 5l10 4.5-10 4.5z"/><path d="M6 11.5V16c1.5 1.5 3.5 2 6 2s4.5-.5 6-2v-4.5M22 9.5V15"/>',
  办公: '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M9 8h6M9 12h6M9 16h3"/>',
  美容: '<path d="M11 3l1.8 4.7 4.7 1.8-4.7 1.8L11 16l-1.8-4.7-4.7-1.8 4.7-1.8z"/><path d="M18 14.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z"/>',
  孩子: '<circle cx="12" cy="12.5" r="7.5"/><path d="M9.2 14.6a3.4 3.4 0 0 0 5.6 0"/><path d="M9.5 11h.01M14.5 11h.01"/><path d="M12 5c0-1.2 1-2 2-1.5"/>',
  长辈: '<circle cx="10" cy="5" r="2.2"/><path d="M10 8.5v5.5l-3 7M10 14l2.5 7M10 9.5l-3 3.5M10 9.5l4 2.5M16.5 12v9M16.5 12c0-1.5 2.5-1.5 2.5 0"/>',
  社交: '<path d="M4 4.5h11a1.5 1.5 0 0 1 1.5 1.5v6a1.5 1.5 0 0 1-1.5 1.5H9l-4 3v-3H4A1.5 1.5 0 0 1 2.5 12V6A1.5 1.5 0 0 1 4 4.5z"/><path d="M19.5 8.5h.5a1.5 1.5 0 0 1 1.5 1.5v6a1.5 1.5 0 0 1-1.5 1.5h-1v3l-4-3h-4"/>',
  烟酒: '<path d="M7 3h10l-.5 5a4.5 4.5 0 0 1-9 0z"/><path d="M12 12.5V20M8 20.5h8M7.3 6.5h9.4"/>',
  数码: '<rect x="4" y="5" width="16" height="11" rx="1.5"/><path d="M2 19h20"/>',
  书籍: '<path d="M12 6c-2-1.5-5-2-8.5-1.5V19c3.5-.5 6.5 0 8.5 1.5 2-1.5 5-2 8.5-1.5V4.5C17 4 14 4.5 12 6zM12 6v14.5"/>',
  礼物: '<rect x="4" y="10" width="16" height="10" rx="1.5"/><path d="M3 10h18M12 10v10"/><path d="M12 10c-1.5-4-6-4.5-6-2s6 2 6 2zM12 10c1.5-4 6-4.5 6-2s-6 2-6 2z"/>',
  彩票: '<circle cx="8" cy="9" r="4"/><circle cx="16" cy="9" r="4"/><circle cx="12" cy="16" r="4"/>',
  捐赠: '<path d="M12 20s-7.5-4.5-7.5-10A4.2 4.2 0 0 1 12 7.5 4.2 4.2 0 0 1 19.5 10c0 5.5-7.5 10-7.5 10z"/>',
  社团: '<path d="M12 3l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.4l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z"/>',
  电器: '<rect x="3" y="6" width="18" height="12" rx="2"/><path d="M8 21h8M9 3l3 3 3-3"/>',
  蔬菜: '<path d="M15 9L5 19.5c-.5.5-1.2 0-1-.6L8.5 8.5A4 4 0 0 1 15 9z"/><path d="M14 6.5L16 3M15.5 8l4-1M8 12l2 2M6.5 15.5L8 17"/>',
  维修: '<path d="M15 4a4.5 4.5 0 0 0-4.3 5.9L4 16.6V20h3.4l6.7-6.7A4.5 4.5 0 0 0 20 9l-3 1-2-2 1-3z"/>',
  酒水饮料: '<path d="M10 2.5h4M10.5 2.5V6L8 9v11.5h8V9l-2.5-3V2.5M8 13h8"/>',
  其它: '<circle cx="6" cy="12" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="18" cy="12" r="1.2"/>',
  工资: '<rect x="3" y="7" width="18" height="13" rx="2.5"/><path d="M3 11h18"/><path d="M16 15.5h2"/><path d="M6 7l9-3.5 1.5 3.5"/>',
  兼职: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  理财: '<path d="M3 20h18"/><path d="M4 16l5-5 4 3 7-7"/><path d="M15 7h5v5"/>',
  薅羊毛: '<path d="M4 7h16v3a2 2 0 0 0 0 4v3H4v-3a2 2 0 0 0 0-4z"/><path d="M9.5 14.5l5-5M10 10h.01M14 14h.01"/>',
};
const CEMOJI = { 买菜: "🥬", 餐饮: "🍜", 花呗: "🌸", 京东白条: "💳", 通讯: "📱", 服饰: "👕", 住房: "🏠", 水电: "⚡", 亲友: "👨‍👩‍👧", 礼金: "🧧", 汽车: "🚗", 加油: "⛽", 交通: "🚌", 党费: "🚩", 水果: "🍎", 零食: "🍬", 居家: "🛋️", 购物: "🛍️", 日用: "🧻", 液化气: "🔥", 快递: "📦", 汽车用品: "🛞", 医疗: "💊", 旅行: "🧳", 运动: "🏋️", 娱乐: "🎬", 学习: "🎓", 办公: "📄", 美容: "💄", 孩子: "🧸", 长辈: "👵", 社交: "💬", 烟酒: "🍷", 数码: "💻", 书籍: "📖", 礼物: "🎁", 彩票: "🎱", 捐赠: "❤️", 社团: "⭐", 电器: "📺", 蔬菜: "🥕", 维修: "🔧", 酒水饮料: "🥤", 其它: "▫️", 工资: "💰", 兼职: "⏰", 理财: "📈", 薅羊毛: "🎟️" };
// 主题：[代号, 名字, 底色, 主色, 版式]。版式 a 清新卡片 / b 手账（表情图标）/ c 彩色头部；同一个版式可以配不同颜色
const THEMES = [
  ["a", "清新", "#EEF0FA", "#5B5BD6", "a"], ["b", "暖色手账", "#FBF5EC", "#D9622B", "b"], ["c", "深色头部", "#3E3FB8", "#8E5BE0", "c"],
  ["d", "鲨鱼黄", "#F6F6F3", "#F5C518", "a"], ["e", "薄荷绿", "#EDF6F2", "#1E9468", "a"], ["f", "樱花手账", "#FDF2F5", "#D2456F", "b"],
  ["g", "海蓝头部", "#1F6FD1", "#1FA8C9", "c"], ["h", "黑金头部", "#1E1E22", "#C9A24B", "c"],
];
const THM = Object.fromEntries(THEMES.map(x => [x[0], x]));
const theme = () => THM[S?.theme] ? S.theme : THM[store("jz_theme")] ? store("jz_theme") : "a";
const lay = (t = theme()) => (THM[t] || THM.a)[4];
function applyTheme(t) {
  t = t || theme();
  document.documentElement.dataset.theme = t;
  document.documentElement.dataset.lay = lay(t);
  const m = document.querySelector('meta[name="theme-color"]');
  if (m) m.content = getComputedStyle(document.documentElement).getPropertyValue("--bg").trim() || "#EEF0FA";
}
const svgOf = (path, color, size = 22, sw = 1.9) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
// 一个分类的小图标块：按主题换画法
function icHtml(c, size = 40) {
  const [bg, fg] = colOf(c), t = lay(), r = t === "a" ? Math.round(size / 3.1) : size / 2, isz = Math.round(size * 0.52);
  const box = (b, inner) => `<div class="ic" style="width:${size}px;height:${size}px;border-radius:${r}px;background:${b};color:${fg}">${inner}</div>`;
  // 花呗：中间一个「花」字，底色和其他分类一样跟着主题走
  if (c === "花呗") { const w = `<b style="font-size:${Math.round(size * 0.46)}px;line-height:1;font-weight:700">花</b>`; return t === "b" ? box("var(--acc2)", w) : t === "c" ? box(fg, `<span style="color:#fff">${w}</span>`) : box(bg, w); }
  if (t === "b") return box("var(--acc2)", CEMOJI[c] ? `<span style="font-size:${Math.round(size * 0.5)}px;line-height:1">${CEMOJI[c]}</span>` : esc(String(c).slice(0, 1)));
  if (t === "c") return CICON[c] ? box(fg, svgOf(CICON[c], "#fff", isz, 2)) : box(fg, `<span style="color:#fff">${esc(String(c).slice(0, 1))}</span>`);
  return CICON[c] ? box(bg, svgOf(CICON[c], fg, isz)) : box(bg, esc(String(c).slice(0, 1)));
}
// 圆环图
function donutSvg(cats, size, sw, colors, track) {
  const r = (size - sw) / 2, cx = size / 2, C = 2 * Math.PI * r, total = cats.reduce((a, x) => a + x[1], 0);
  let off = 0, segs = "";
  if (total) for (const [c, a] of cats) {
    const L = a / total * C, gap = cats.length > 1 ? Math.min(3, L * 0.3) : 0;
    segs += `<circle cx="${cx}" cy="${cx}" r="${r}" fill="none" stroke="${colors(c)}" stroke-width="${sw}" stroke-dasharray="${Math.max(0.1, L - gap)} ${C}" stroke-dashoffset="${-off}" transform="rotate(-90 ${cx} ${cx})"/>`;
    off += L;
  }
  return `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" aria-hidden="true"><circle cx="${cx}" cy="${cx}" r="${r}" fill="none" stroke="${track}" stroke-width="${sw}"/>${segs}</svg>`;
}
// 前 5 类 + 剩下的合成「其它」
function topCats(list, n = 5) {
  const m = {}; for (const e of list) if (e.k === "out") m[e.c] = (m[e.c] || 0) + e.a;
  const arr = Object.entries(m).sort((a, b) => b[1] - a[1]);
  if (arr.length <= n + 1) return arr;
  return [...arr.slice(0, n), ["其余", arr.slice(n).reduce((a, x) => a + x[1], 0)]];
}
const SVG_N = {
  chart: '<path d="M3 20h18"/><path d="M4 15l5-5 4 3 7-7"/>',
  budget: '<circle cx="12" cy="12" r="8.5"/><path d="M12 3.5V12l6 6"/>',
  month: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  year: '<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4M16 3v4"/>',
  all: '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 5 5"/>',
  set: '<path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/>',
};
const SVG = {
  month: '<svg viewBox="0 0 24 24" fill="none" stroke-width="1.8" stroke-linecap="round"><path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/></svg>',
  year: '<svg viewBox="0 0 24 24" fill="none" stroke-width="1.8" stroke-linecap="round"><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>',
  all: '<svg viewBox="0 0 24 24" fill="none" stroke-width="1.8" stroke-linecap="round"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 5 5"/></svg>',
  set: '<svg viewBox="0 0 24 24" fill="none" stroke-width="1.8" stroke-linecap="round"><path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/></svg>',
  mic: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>',
  stop: '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="7" y="7" width="10" height="10" rx="2"/></svg>',
  cam: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg>',
};

let S = null, VIEW = "home", V = {}, BUSY = false;

function toast(msg, bad) {
  const t = $("#toast");
  t.textContent = msg;
  t.className = "show" + (bad ? " bad" : "");
  clearTimeout(t._h);
  t._h = setTimeout(() => (t.className = bad ? "bad" : ""), Math.min(7000, Math.max(bad ? 4000 : 2600, String(msg).length * 110)));
}
// 告诉服务器这是什么设备（屏幕大小、是不是从主屏幕图标打开、安卓型号），管理页的「登录设备」用
let DEVH = null;
async function devHeader() {
  if (DEVH) return DEVH;
  const h = { s: `${screen.width}x${screen.height}@${Math.round((devicePixelRatio || 1) * 10) / 10}`, pwa: (navigator.standalone || matchMedia("(display-mode: standalone)").matches) ? 1 : 0, tp: navigator.maxTouchPoints || 0 };
  try { if (navigator.userAgentData && navigator.userAgentData.getHighEntropyValues) { const v = await Promise.race([navigator.userAgentData.getHighEntropyValues(["model"]), new Promise(r => setTimeout(r, 300))]); if (v && v.model) h.model = v.model; } } catch {}
  return (DEVH = encodeURIComponent(JSON.stringify(h)));
}
async function api(path, data) {
  const dh = { "x-jz-dev": await devHeader() };
  const opt = data === undefined ? { headers: dh } : { method: "POST", headers: { "content-type": "application/json", ...dh }, body: JSON.stringify(data) };
  let res, j;
  try { res = await fetch(path, opt); j = await res.json(); } catch { throw new Error("网络不通，稍后再试"); }
  if (res.status === 401 && j.error === "login") { const e = new Error("login"); e.login = true; throw e; }
  if (!res.ok || j.error) throw new Error(j.error || "出错了");
  // 记了、改了、删了、导入了：「全部账单」存的上一份就不准了，扔掉
  if (/\/(del|import|save|shot|settings)$/.test(path)) dropCache();
  return j;
}
function fail(e) { if (e.login) return (MODE === "admin" ? adminLogin() : userLogin()); toast(e.message, true); }
function store(k, v) { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch { return null; } }
function rid(n = 10) { const a = "abcdefghijkmnpqrstuvwxyz23456789"; return [...crypto.getRandomValues(new Uint8Array(n))].map(x => a[x % a.length]).join(""); }
const sum = (list, k = "out") => list.filter(e => e.k === k).reduce((a, e) => a + e.a, 0);
const ymName = ym => { const [y, m] = ym.split("-").map(Number); return y === localParts(Date.now()).y ? `${m} 月` : `${y} 年 ${m} 月`; };
const shiftYM = (ym, n) => { let [y, m] = ym.split("-").map(Number); m += n; while (m < 1) { m += 12; y--; } while (m > 12) { m -= 12; y++; } return `${y}-${String(m).padStart(2, "0")}`; };
function dayName(d) {
  const t = localParts(Date.now()), y = localParts(Date.now() - DAY);
  const w = "星期" + WK[new Date(d + "T00:00:00Z").getUTCDay()];
  const [yy, m, dd] = d.split("-").map(Number);
  const tag = d === t.ymd ? "今天 " : d === y.ymd ? "昨天 " : "";
  return tag + (yy === t.y ? "" : yy + "年") + `${String(m).padStart(2, "0")}月${String(dd).padStart(2, "0")}日 ${w}`;
}
function sheet(title, body, mount) {
  const m = document.createElement("div");
  m.className = "mask";
  m.innerHTML = `<div class="sheet"><h3><span>${title}</span><button class="link" data-close>关闭</button></h3>${body}</div>`;
  document.body.appendChild(m);
  const close = () => m.remove();
  m.onclick = e => { if (e.target === m || e.target.hasAttribute("data-close")) close(); };
  mount && mount(m, close);
  return m;
}
async function copy(s, what) {
  try { await navigator.clipboard.writeText(s); toast((what || "内容") + "已复制"); }
  catch { prompt("复制这个：", s); }
}
const catsOf = k => (S?.cats || []).filter(c => c.k === k).map(c => c.n);

/* ======================= 用户页 ======================= */
const UB = "/api/u/" + CODE;
// 快捷指令刚回过的话（记好了 / 记过了 / 没认出 / 出错），打开记账本时在页面上弹一次，每条只弹一次
function showLast(j) {
  const L = j && j.last, k = "jzlast:" + CODE;
  if (!L || !L.at || !L.msg) return false;
  try { if (Number(localStorage.getItem(k) || 0) >= L.at) return false; localStorage.setItem(k, String(L.at)); } catch {}
  toast("快捷指令：" + String(L.msg).replace(/\n这个月已花[\s\S]*$/, ""), !L.ok);
  return true;
}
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
const LAST_KEY = "jz_last_" + (window.CODE || "");
function saveLast(j) { try { localStorage.setItem(LAST_KEY, JSON.stringify(j)); } catch {} }
function readLast() { try { const c = JSON.parse(localStorage.getItem(LAST_KEY) || "null"); return c && c.v === window.APPV ? c : null; } catch { return null; } }
function dropLast() { try { localStorage.removeItem(LAST_KEY); } catch {} }
async function userLoad(quiet) {
  let j, fromLast = false;
  // 刚打开：先画出上次的账（存在手机里的），新的拿回来再换上
  if (!quiet && !S) { const c = readLast(); if (c) { try { S = c; PINAT = 0; fromLast = true; render(); } catch { S = null; fromLast = false; } } }
  try { j = await api(UB); } catch (e) {
    if (e.login) dropLast();
    if (fromLast && !e.login) { toast("网络不通，先显示上次的账", true); return; }
    return quiet ? null : fail(e);
  }
  if (j.v && window.APPV && j.v !== window.APPV && freshReload()) return;
  saveLast(j);
  if (fromLast) S = null;   // 上次的只是先给你看看，不拿来比较
  // 别的地方（快捷指令、另一台手机）记了账：存着的月报、年报、全部账单都作废
  const sig = x => x ? JSON.stringify(x.months || {}) + "|" + (x.list || []).map(e => e.id + e.a + e.c + e.d).join(",") : "";
  if (S && sig(S) !== sig(j)) dropCache();
  S = j;
  pinSync();
  if ((quiet || fromLast) && busy()) { showLast(j); return; }
  render();
  showLast(j);
}
function userLogin() {
  app.innerHTML = `<div class="login"><img class="ic" src="/icon180.png" alt=""><h1>记账本</h1><div class="s13">这是你的私人账本，输入密码打开</div>
    <input class="field" id="pw" type="password" placeholder="密码" autocomplete="current-password"><button class="btn pri" id="go">打开</button></div>`;
  const go = async () => {
    try { await api(UB + "/login", { pass: $("#pw").value }); userLoad(); } catch (e) { toast(e.message, true); }
  };
  $("#go").onclick = go;
  $("#pw").onkeydown = e => { if (e.key === "Enter") go(); };
}
const busy = () => BUSY || REC || SEL || document.querySelector(".mask") || document.activeElement?.id === "say" || ["set", "import", "short"].includes(VIEW);
function go(view, opts = {}) { endSel(); if (view !== "home") OLD = null; VIEW = view; V = opts; scrollTo(0, 0); render(); if (window.__topUpd) window.__topUpd(); }
function render() {
  if (!S) return;
  applyTheme();
  if (S.theme) store("jz_theme", S.theme);
  ({ home: renderHome, chart: renderChart, budget: renderBudget, month: renderMonth, year: renderYear, all: renderAll, set: renderSet, import: renderImport, short: renderShort }[VIEW] || renderHome)();
}

// 圆环中间的数字：按字数缩小字号，保证放得进圈里不压到圆环
function fitPx(t, w, max) { let u = 0; for (const ch of String(t)) u += /[\d¥]/.test(ch) ? 0.6 : /[.,]/.test(ch) ? 0.3 : 1; return Math.max(10, Math.min(max, Math.floor(w / Math.max(1, u)))); }

/* ---------- 列表 ---------- */
// 两种排法（设置里选）：按记账先后（新记的在最上面）／按账上的日期时间（按天分组）
const shortDay = d => { const t = localParts(Date.now()), y = localParts(Date.now() - DAY), [yy, m, dd] = d.split("-").map(Number); return d === t.ymd ? "今天" : d === y.ymd ? "昨天" : (yy === t.y ? "" : yy + "年") + `${m}月${dd}日`; };
const srcTag = e => e.s === "shot" ? " · 截图" : e.s === "import" ? " · 导入" : e.s === "siri" ? " · Siri" : "";
// 一行账：向左滑露出「删除」，点开可以改
function rowHtml(e, when) {
  return `<div class="rw"><button class="rdel" data-del="${e.id}">删除</button><div class="it${e.q ? " q" : ""}" data-id="${e.id}" data-ym="${e.d.slice(0, 7)}"><span class="ck"></span>${icHtml(e.c)}<div class="tx"><div class="nm">${esc(e.n)}${e.q ? '<span class="qtag">分类待确认</span>' : ""}</div><div class="sb">${esc(e.c)} · ${when}${e.m ? " · " + esc(e.m) : ""}${srcTag(e)}</div></div><div class="am${e.k === "in" ? " in" : ""}">${e.k === "in" ? "+" : "-"}${yuan(e.a)}</div></div></div>`;
}
function listHtml(list, max, byTime) {
  if (!list.length) return "";
  return `<div class="lsel"><button class="link" data-selmode>多选</button></div>` + listBody(list, max, byTime);
}
function listBody(list, max, byTime) {
  // 和鲨鱼记账一样：新的日期在最上面，每天一组（几月几日 星期几 + 当天收支），每笔下面小字写分类和时间
  if (false) {
    const arr = list.slice().sort((a, b) => (b.at || 0) - (a.at || 0) || (b.d + b.t).localeCompare(a.d + a.t));
    const shown = max ? arr.slice(0, max) : arr;
    return `<div class="dayh"><span>新记的在最上面</span><span>向左滑可以删除</span></div><div class="list">` + shown.map(e => rowHtml(e, `${shortDay(e.d)} ${e.t}`)).join("") + "</div>";
  }
  let h = "", last = "";
  const shown = max ? list.slice(0, max) : list;
  const daySum = {}, dayIn = {};
  for (const e of list) { const o = e.k === "out" ? daySum : dayIn; o[e.d] = (o[e.d] || 0) + e.a; }
  const tot = d => [dayIn[d] ? "收入：" + yuan(dayIn[d]) : "", daySum[d] ? "支出：" + yuan(daySum[d]) : ""].filter(Boolean).join("　");
  for (const e of shown) {
    if (e.d !== last) { if (last) h += "</div>"; h += `<div class="dayh" data-day="${e.d}"><span>${dayName(e.d)}</span><span>${tot(e.d)}</span></div><div class="list">`; last = e.d; }
    h += rowHtml(e, e.t);
  }
  return h + "</div>";
}
/* 多选：点「多选」后每行前面出现圆圈，点一行勾上/取消，底部一条：全选、删除、完成 */
let SEL = null;
function endSel() {
  SEL = null;
  document.body.classList.remove("selecting");
  document.querySelector(".selbar")?.remove();
  app.querySelectorAll(".it.on").forEach(x => x.classList.remove("on"));
}
function startSel(list, after) {
  endSel();
  SEL = new Set();
  app.querySelectorAll(".rw.open").forEach(o => o.classList.remove("open"));
  document.body.classList.add("selecting");
  const bar = document.createElement("div");
  bar.className = "selbar";
  document.body.appendChild(bar);
  const rows = () => [...app.querySelectorAll(".it[data-id]")];
  const draw = () => {
    const all = rows(), picked = list.filter(e => SEL.has(e.id));
    const allOn = all.length && all.every(x => SEL.has(x.dataset.id));
    all.forEach(x => x.classList.toggle("on", SEL.has(x.dataset.id)));
    bar.innerHTML = `<button class="link" id="sa">${allOn ? "取消全选" : "全选"}</button>
      <span class="s13">已选 <b>${picked.length}</b> 笔${picked.length ? ` · ¥${yuan(picked.reduce((a, e) => a + e.a, 0))}` : ""}</span>
      <button class="btn sdel" id="sd"${picked.length ? "" : " disabled"}>删除</button><button class="link" id="sx">完成</button>`;
    bar.querySelector("#sx").onclick = endSel;
    bar.querySelector("#sa").onclick = () => { if (allOn) SEL.clear(); else all.forEach(x => SEL.add(x.dataset.id)); draw(); };
    bar.querySelector("#sd").onclick = async () => {
      if (!picked.length || !confirm(`删除选中的 ${picked.length} 笔？删了就找不回来了。`)) return;
      const byYM = {};
      for (const e of picked) (byYM[e.d.slice(0, 7)] = byYM[e.d.slice(0, 7)] || []).push(e.id);
      bar.querySelector("#sd").disabled = true;
      try {
        const j = await api(UB + "/del", { groups: byYM }); S.list = j.list;
        endSel();
        toast(`已删除 ${picked.length} 笔`);
        after ? after() : render();
      } catch (er) { fail(er); draw(); }
    };
  };
  SEL.draw = draw;
  draw();
}
function bindList(list, after, root = app) {
  root.querySelectorAll("[data-selmode]").forEach(b => b.onclick = () => startSel(list, after));
  const closeAll = except => app.querySelectorAll(".rw.open").forEach(o => o !== except && o.classList.remove("open"));
  root.querySelectorAll(".rw").forEach(rw => {
    const el = rw.querySelector(".it[data-id]");
    if (!el || rw.dataset.b) return;
    rw.dataset.b = "1";
    let sx = null, sy = 0, base = 0, dx = 0, moved = false, skip = false;
    el.addEventListener("pointerdown", e => { if (SEL) return; sx = e.clientX; sy = e.clientY; dx = 0; moved = false; base = rw.classList.contains("open") ? -84 : 0; });
    el.addEventListener("pointermove", e => {
      if (sx === null) return;
      dx = e.clientX - sx;
      if (!moved && Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(e.clientY - sy)) {
        moved = true; rw.classList.add("drag");
        try { el.setPointerCapture(e.pointerId); } catch {}
        closeAll(rw);
      }
      if (moved) el.style.transform = `translateX(${Math.max(-110, Math.min(0, base + dx))}px)`;
    });
    const up = () => {
      if (sx === null) return;
      sx = null;
      if (moved) { skip = true; rw.classList.remove("drag"); el.style.transform = ""; rw.classList.toggle("open", base + dx < -40); }
    };
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
    el.addEventListener("click", () => {
      if (SEL) { const id = el.dataset.id; SEL.has(id) ? SEL.delete(id) : SEL.add(id); return SEL.draw(); }
      if (skip) { skip = false; return; }
      if (rw.classList.contains("open")) return rw.classList.remove("open");
      if (app.querySelector(".rw.open")) return closeAll();
      const e = list.find(x => x.id === el.dataset.id);
      if (e) editSheet(e, after);
    });
    rw.querySelector("[data-del]").onclick = async ev => {
      ev.stopPropagation();
      const e = list.find(x => x.id === el.dataset.id);
      if (!e) return;
      rw.classList.add("gone");
      try {
        const j = await api(UB + "/del", { id: e.id, ym: e.d.slice(0, 7) });
        S.list = j.list;
        toast(`已删除：${e.n} ¥${yuan(e.a)}`);
        after ? after() : render();
      } catch (er) { rw.classList.remove("gone"); fail(er); }
    };
  });
}
// 跳到某一天那组账：滚到日期那行（留出顶部状态栏），那天的每笔闪一下；页面上没有这一天就返回 false
function jumpDay(ymd) {
  const h = [...app.querySelectorAll(".dayh[data-day]")].find(x => x.dataset.day === ymd && !x.closest(".cdet"));
  if (!h) return false;
  scrollTo({ top: Math.max(0, h.getBoundingClientRect().top + scrollY - 64), behavior: "smooth" });
  const box = h.nextElementSibling;
  if (box) box.querySelectorAll(".it").forEach(el => { el.classList.remove("hl"); void el.offsetWidth; el.classList.add("hl"); });
  return true;
}
function flash(ids) {
  for (const id of ids) { const el = app.querySelector(`.it[data-id="${id}"]`); if (el) { el.classList.add("hl"); el.scrollIntoView({ block: "nearest" }); } }
}

/* ---------- 首页：三种主题（设置里切换） ---------- */
const NAV = [["chart", "图表", SVG_N.chart], ["budget", "预算", SVG_N.budget], ["month", "月报", SVG_N.month], ["year", "年报", SVG_N.year], ["all", "全部", SVG_N.all], ["set", "设置", SVG_N.set]];
function homeData() {
  const now = localParts(Date.now()), list = S.list || [];
  const out = sum(list), inc = sum(list, "in"), b = S.budget;
  const daysLeft = new Date(Date.UTC(now.y, now.m, 0)).getUTCDate() - now.d + 1;
  const today = list.filter(e => e.d === now.ymd && e.k === "out").reduce((a, e) => a + e.a, 0);
  return { now, list, out, inc, b, daysLeft, today, cats: topCats(list) };
}
function budgetLine(d) {
  if (!d.b) return d.list.length ? `记了 ${d.list.length} 笔` : "";
  return d.out > d.b ? `超预算 ¥${yuan(d.out - d.b)}` : `预算还剩 ¥${yuan(d.b - d.out)}${d.daysLeft > 0 ? ` · 每天 ¥${yuan(Math.floor((d.b - d.out) / d.daysLeft / 100) * 100)}` : ""}`;
}
/* 刚截图识别的账：这次打开页面时先排在最上面，方便马上核对；下次重新打开（或点「对好了」）就回到它自己的日期里 */
let PINAT = 0;
function pinSync() {
  const f = S && S.fresh, k = "jzfresh:" + CODE;
  if (!f || !f.at || !f.list || !f.list.length) { PINAT = 0; return; }
  if (f.at === PINAT) return;
  let seen = 0; try { seen = Number(localStorage.getItem(k) || 0); } catch {}
  if (f.at > seen) { PINAT = f.at; try { localStorage.setItem(k, String(f.at)); } catch {} }
  else PINAT = 0;
}
const pinned = () => PINAT && S && S.fresh && S.fresh.at === PINAT ? S.fresh.list : [];
const unpin = list => { const p = pinned(); if (!p.length) return list; const ids = new Set(p.map(e => e.id)); return list.filter(e => !ids.has(e.id)); };
function pinHtml() {
  const p = pinned();
  return p.length ? `<div class="pinb"><div class="list">${p.map(e => rowHtml(e, `${shortDay(e.d)} ${e.t}`)).join("")}</div></div>` : "";
}
function listPart(d) {
  const older = `<div id="olderBox"></div><div id="older" class="older"></div>`;
  const rest = unpin(d.list), ph = pinHtml();
  if (ph) return `<div class="lsel"><button class="link" data-selmode>多选</button></div>` + ph + (rest.length ? listBody(rest) : "") + older;
  if (d.list.length) return listHtml(d.list) + older;
  if (olderYMs(d.now.ym).length) return `<div class="lsel"><button class="link" data-selmode>多选</button></div><div class="s13" style="text-align:center;margin:14px 0 4px">这个月还没记账</div>` + older;
  return `<div class="empty">还没有账。<br>在下面说一句或打字，比如「<b>午饭 25</b>」<br>一句话说几笔也行：「早上包子八块，打车二十三」${S.ai ? "" : "<br><br>（管理员还没开 AI，现在只认「名称 金额」这种）"}</div>`;
}
/* 首页一直往下滑：这个月的账后面接着上个月、再上个月……直到最早一笔 */
let OLD = null;   // { cur, yms: [已经加载的月份], lists: {月份: 账} }，离开首页就清掉
function olderYMs(cur) { return Object.keys(S.months || {}).filter(k => /^\d{4}-\d\d$/.test(k) && k < cur && S.months[k] > 0).sort().reverse(); }
const ymLong = ym => { const [y, m] = ym.split("-").map(Number); return y === localParts(Date.now()).y ? `${m} 月` : `${y} 年 ${m} 月`; };
function monthDiv(ym, list) {
  const o = sum(list), i = sum(list, "in");
  return `<div class="mdiv"><b>${ymLong(ym)}</b><span>${list.length} 笔 · 支出 ¥${yuan(o)}${i ? ` · 收入 ¥${yuan(i)}` : ""}</span></div>`;
}
async function refreshOld() {
  if (!OLD || !OLD.yms.length) return;
  const r = await Promise.all(OLD.yms.map(ym => api(UB + "/month", { ym }).catch(() => null)));
  OLD.yms.forEach((ym, i) => { if (r[i]) OLD.lists[ym] = r[i].list; });
}
function setupOlder(d, all, after) {
  const box = $("#olderBox"), sen = $("#older");
  if (window.__oldIO) { window.__oldIO.disconnect(); window.__oldIO = null; }
  if (!box || !sen) return;
  if (!OLD || OLD.cur !== d.now.ym) OLD = { cur: d.now.ym, yms: [], lists: {} };
  const todo = olderYMs(d.now.ym);
  const put = ym => {
    const list = OLD.lists[ym] || [], rest = unpin(list);
    if (!list.length) return;
    all.push(...rest);
    const sec = document.createElement("section");
    sec.className = "oldm"; sec.dataset.ym = ym;
    sec.innerHTML = monthDiv(ym, list) + (rest.length ? listBody(rest) : "");
    box.appendChild(sec);
    bindList(all, after, sec);
    if (SEL) SEL.draw();
  };
  OLD.yms.forEach(put);
  const left = () => todo.filter(y => !OLD.yms.includes(y));
  const tail = () => {
    sen.onclick = null;
    if (left().length) sen.innerHTML = `<span class="spin"></span>往下滑，接着看 ${ymLong(left()[0])}`;
    else sen.innerHTML = todo.length || d.list.length ? `<i></i><span>到底了${todo.length ? `，最早的账在 ${ymLong(todo[todo.length - 1])}` : ""}</span><i></i>` : "";
  };
  let loading = false;
  const more = async () => {
    const l = left();
    if (loading || !l.length) return;
    loading = true;
    const ym = l[0];
    try {
      const j = DC["m:" + ym] || await dcFetch("m:" + ym);
      if (VIEW !== "home" || !document.body.contains(box)) return;
      OLD.lists[ym] = j.list; OLD.yms.push(ym); put(ym);
    } catch (e) {
      loading = false;
      sen.innerHTML = "没加载出来，点这里再试一次";
      sen.onclick = () => more();
      return;
    }
    loading = false; tail();
    if (sen.getBoundingClientRect().top < innerHeight + 800) more();
  };
  tail();
  if (!left().length) return;
  const io = new IntersectionObserver(es => { if (es.some(e => e.isIntersecting)) more(); }, { rootMargin: "0px 0px 800px 0px" });
  io.observe(sen); window.__oldIO = io;
}

/* 回到顶部：滑下去一段后，底部中间浮出一个小胶囊，写着现在看到的是几月，点一下回到最上面 */
(function backToTop() {
  const b = document.createElement("button");
  b.id = "totop"; b.type = "button"; b.setAttribute("aria-label", "回到顶部");
  document.body.appendChild(b);
  let raf = 0, last = null;
  const arrow = `<i><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5M5 12l7-7 7 7"/></svg></i>`;
  const upd = () => {
    raf = 0;
    const show = scrollY > 650 && !document.querySelector(".mask");
    b.classList.toggle("on", show);
    b.classList.toggle("hi", !!document.querySelector(".dock,.dockB,.selbar"));
    if (!show) return;
    // 找屏幕顶上那一天属于哪个月（二分查找，几百个日期也不卡）
    const hs = [...app.querySelectorAll(".dayh[data-day]")].filter(h => !h.closest(".cdet"));
    let lo = 0, hi = hs.length - 1, at = -1;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (hs[mid].getBoundingClientRect().top < 110) { at = mid; lo = mid + 1; } else hi = mid - 1; }
    const ym = at >= 0 ? hs[at].dataset.day.slice(0, 7) : "";
    if (ym === last) return;
    last = ym;
    b.innerHTML = arrow + (ym ? `<b>${ymLong(ym)}</b><span>回到顶部</span>` : `<span>回到顶部</span>`);
  };
  addEventListener("scroll", () => { if (!raf) raf = requestAnimationFrame(upd); }, { passive: true });
  b.onclick = () => scrollTo({ top: 0, behavior: "smooth" });
  window.__topUpd = () => { last = null; upd(); };
})();
const catCol = c => c === "其余" ? "#B8BCCF" : colOf(c)[1];
const DARK = ["#FFD166", "#7EE0B5", "#8EC5FF", "#FF9EC4", "#C7B8FF", "rgba(255,255,255,.5)"];
function homeA(d) {
  const legend = d.cats.slice(0, 4).map(([c, a]) => `<div class="lg"><i style="background:${catCol(c)}"></i>${esc(c)}<span>${Math.round(a / d.out * 100)}%</span></div>`).join("");
  return `
    <div class="top"><div><div class="kicker">${d.now.m}月${d.now.d}日 · 周${WK[new Date(d.now.ymd + "T00:00:00Z").getUTCDay()]}</div><div class="hname">${esc(S.name)}的账本</div></div><div class="lock">🔒 只有你能看</div></div>
    <div class="card sumA">
      <div class="dn">${donutSvg(d.cats, 112, 13, catCol, "var(--bg)")}<div class="dnc"><small>${d.now.m} 月已花</small><b style="font-size:${fitPx("¥" + yuan(d.out), 76, 20)}px">¥${yuan(d.out)}</b></div></div>
      <div class="sumR">${legend || '<div class="s13">还没有支出</div>'}
        ${d.b ? `<div class="barbg${d.out > d.b ? " over" : ""}"><div style="width:${Math.min(100, Math.round(d.out / d.b * 100))}%"></div></div>` : ""}
        <div class="s12">${budgetLine(d)}${d.inc ? ` · 收入 ¥${yuan(d.inc)}` : ""}</div></div>
    </div>
    <div class="nav">${NAV.map(([v, n, p]) => `<button data-v="${v}">${svgOf(p, "var(--acc)", 21, 1.8)}${n}</button>`).join("")}</div>
    ${listPart(d)}
    <div class="dockfade"></div>
    <div class="dock">
      <button class="rb mic" id="mic" aria-label="说一句">${SVG.mic}</button>
      <input id="say" placeholder="说一句或打字" enterkeyhint="done" autocomplete="off" value="${esc(store("jz_say") || "")}">
      <button class="go" id="add">记一笔</button>
      ${S.shot ? `<button class="rb cam" id="cam" aria-label="截图识别">${SVG.cam}</button>` : ""}
    </div>`;
}
function homeB(d) {
  // 这周每天花了多少（周一到周日）：这个月的从账单算，上个月的用服务器给的
  const mon = Date.now() - (d.now.dow - 1) * DAY, wk = [];
  for (let i = 0; i < 7; i++) {
    const p = localParts(mon + i * DAY);
    const a = p.ym === d.now.ym ? d.list.filter(e => e.d === p.ymd && e.k === "out").reduce((x, e) => x + e.a, 0) : ((S.week || []).find(w => w.d === p.ymd) || {}).out || 0;
    wk.push({ n: "一二三四五六日"[i], a, d: p.ymd, today: p.ymd === d.now.ymd, future: p.ymd > d.now.ymd });
  }
  const mx = Math.max(1, ...wk.map(w => w.a));
  const top = d.cats.filter(([c]) => c !== "其余").slice(0, 6);
  return `
    <div class="topB"><div><div class="kicker">${d.now.m} 月 · 已经花了</div><div class="bigB">¥${yuan(d.out)}${d.b ? `<span> / ${yuan(d.b)}</span>` : ""}</div></div><div class="lock">🔒 只有你能看</div></div>
    ${d.b || d.inc ? `<div class="s13" style="margin:-6px 2px 10px">${d.b ? budgetLine(d) : ""}${d.inc ? `${d.b ? " · " : ""}收入 ¥${yuan(d.inc)}` : ""}</div>` : ""}
    <div class="card"><div class="row s13"><span>这周每天 · 点柱子看那天</span><span id="wkday">今天 <b style="color:var(--ink)">¥${yuan(d.today)}</b></span></div>
      <div class="wk">${wk.map(w => `<button class="wd" data-day="${w.d}" data-a="${w.a}" data-n="${w.n}"><div class="wb"><i style="height:${w.a ? Math.max(4, Math.round(w.a / mx * 56)) : 3}px;${w.today ? "background:var(--acc);opacity:1" : w.a ? "" : "background:var(--line);opacity:1"}"></i></div><span class="${w.today ? "on" : ""}">${w.n}</span></button>`).join("")}</div></div>
    ${top.length ? `<div class="topcats">${top.map(([c, a]) => `<button data-c="${esc(c)}">${icHtml(c, 46)}<span>${esc(c)}</span><small>¥${yuan(a)}</small></button>`).join("")}</div>` : ""}
    <div class="navB">${NAV.map(([v, n, p]) => `<button data-v="${v}">${svgOf(p, "var(--acc)", 17, 2)}${n}</button>`).join("")}</div>
    ${listPart(d)}
    <div class="dockfade"></div>
    <div class="dockB">
      <div class="pill"><input id="say" placeholder="说一句或打字：午饭 25" enterkeyhint="done" autocomplete="off" value="${esc(store("jz_say") || "")}">${S.shot ? `<button class="rb cam" id="cam" aria-label="截图识别">${SVG.cam}</button>` : ""}</div>
      <button class="rb mic big" id="mic" aria-label="说一句">${SVG.mic}</button>
    </div>`;
}
function homeC(d) {
  const col = c => c === "其余" ? DARK[5] : DARK[d.cats.findIndex(x => x[0] === c) % 5];
  return `
    <div class="hdrC">
      <div class="row" style="color:rgba(255,255,255,.8);font-size:14px"><span>${d.now.m} 月 · ${esc(S.name)}</span><span>🔒 只有你能看</span></div>
      <div class="row" style="margin-top:12px;align-items:center">
        <div><div style="font-size:13px;opacity:.75">这个月花了</div><div class="bigC">¥${yuan(d.out)}</div>
          <div style="font-size:12px;opacity:.75">${S.prevOut ? `上个月 ¥${yuan(S.prevOut)}` : ""}${S.prevOut && (d.b || d.inc) ? " · " : ""}${d.b ? budgetLine(d) : d.inc ? `收入 ¥${yuan(d.inc)}` : ""}</div></div>
        <div style="flex:none">${donutSvg(d.cats, 92, 12, col, "rgba(255,255,255,.15)")}</div></div>
      ${d.cats.length ? `<div class="lgC">${d.cats.slice(0, 4).map(([c, a]) => `<div><i style="background:${col(c)}"></i>${esc(c)} ¥${yuan(a)}</div>`).join("")}</div>` : ""}
      <div class="navC">${NAV.map(([v, n, p]) => `<button data-v="${v}"><b>${svgOf(p, "#fff", 21, 1.8)}</b>${n}</button>`).join("")}</div>
    </div>
    <div class="bodyC">${listPart(d)}</div>
    <div class="dockfade"></div>
    <div class="dock dockC">
      <button class="rb mic" id="mic" aria-label="说一句">${SVG.mic}</button>
      <input id="say" placeholder="说一句或打字" enterkeyhint="done" autocomplete="off" value="${esc(store("jz_say") || "")}">
      ${S.shot ? `<button class="rb cam" id="cam" aria-label="截图识别">${SVG.cam}</button>` : ""}
      <button class="go" id="add">记一笔</button>
    </div>`;
}
function renderHome() {
  const d = homeData(), t = lay();
  applyTheme();
  app.innerHTML = (t === "b" ? homeB : t === "c" ? homeC : homeA)(d);
  app.querySelectorAll("[data-v]").forEach(x => x.onclick = () => go(x.dataset.v, x.dataset.v === "month" ? { ym: d.now.ym } : x.dataset.v === "year" ? { y: d.now.y } : {}));
  app.querySelectorAll(".topcats [data-c]").forEach(x => x.onclick = () => go("month", { ym: d.now.ym, cat: x.dataset.c }));
  const more = $("#more"); if (more) more.onclick = () => go("month", { ym: d.now.ym });
  // 这周每天：点哪天的柱子，就跳到那天的账（这页没显示到的、或者是上个月的，就去那个月的月报里找）
  app.querySelectorAll(".wk .wd").forEach(x => x.onclick = () => {
    const ymd = x.dataset.day, a = +x.dataset.a;
    app.querySelectorAll(".wk .wd.pick").forEach(y => y.classList.remove("pick"));
    x.classList.add("pick");
    const lab = $("#wkday");
    if (lab) lab.innerHTML = `${ymd === d.now.ymd ? "今天" : "周" + x.dataset.n} <b style="color:var(--ink)">¥${yuan(a)}</b>`;
    if (jumpDay(ymd)) return;
    if (ymd > d.now.ymd) return toast("那天还没到", true);
    if (ymd.slice(0, 7) !== d.now.ym || d.list.some(e => e.d === ymd)) return go("month", { ym: ymd.slice(0, 7), day: ymd });
    toast(`${dayName(ymd)}没记账`, true);
  });
  // 首页上的账（这个月 + 往下滑加载的更早月份）放在同一个数组里，多选、点开改、删除都认得
  const all = unpin(d.list).concat(pinned()), after = async () => { await refreshOld(); userLoad(true); };
  bindList(all, after);
  setupOlder(d, all, after);
  setTimeout(prefetchAll, 1200);
  const say = $("#say");
  say.oninput = () => { store("jz_say", say.value); bigSync(); };
  say.onkeydown = e => { if (e.key === "Enter") { e.preventDefault(); addSay(); } };
  const add = $("#add"); if (add) add.onclick = () => addSay();
  // 主题 B 没有「记一笔」按钮：打了字，大圆按钮就变成「记」
  $("#mic").onclick = () => REC ? stopRec() : ($("#mic").classList.contains("send") ? addSay() : startMR());
  const cam = $("#cam"); if (cam) cam.onclick = pickShot;
  bigSync();
  if (window.__hl) { flash(window.__hl); window.__hl = null; }
}
function bigSync() {
  const m = $("#mic.big"), say = $("#say");
  if (!m || REC || BUSY) return;
  const send = !!say.value.trim();
  m.classList.toggle("send", send);
  m.innerHTML = send ? "记" : SVG.mic;
}
async function addSay(fromVoice) {
  const say = $("#say"), v = say.value.trim();
  if (!v) return toast("先说一句或打字，比如：午饭 25", true);
  if (BUSY) return;
  BUSY = true;
  const btn = $("#add") || $("#mic.big"); if (btn) { btn.disabled = true; btn.textContent = "认…"; }
  try {
    const j = await api(UB + "/parse", { say: v, voice: !!fromVoice });
    const items = j.items.map(x => ({ ...x, id: rid() }));
    say.value = ""; store("jz_say", "");
    if (items.length === 1) await saveItems(items, [], true);
    else confirmSheet(items, `听出了 ${items.length} 笔，对一下`);
  } catch (e) { fail(e); }
  BUSY = false;
  const b2 = $("#add"); if (b2) { b2.disabled = false; b2.textContent = "记一笔"; }
  const b3 = $("#mic.big"); if (b3) { b3.disabled = false; b3.classList.remove("send"); bigSync(); }
}
async function saveItems(items, learn, single) {
  const j = await api(UB + "/save", { items, learn });
  S.list = j.list;
  if ("fresh" in j) { S.fresh = j.fresh; pinSync(); }
  window.__hl = j.items.map(e => e.id);
  if (VIEW === "home") render(); else userLoad(true);
  const dup = j.dup || [], dupT = dup.length ? `${dup.map(x => `${x.n} ¥${yuan(x.a)}`).join("；")} 之前记过，没再记` : "";
  if (!j.items.length) { toast("这笔已经记过了：" + dupT.replace(/ 之前记过，没再记$/, ""), true); return j; }
  const e = j.items[0];
  if (dupT) toast(`✓ 记好了 ${j.items.length} 笔\n（${dupT}）`);
  else if (single || j.items.length === 1) toast(e.q ? `记好了：${e.n} ¥${yuan(e.a)}\n分类拿不准，点它选一下` : `✓ ${e.c} · ${e.n}${e.m ? " " + e.m : ""} ¥${yuan(e.a)}`);
  else toast(`✓ 记好了 ${j.items.length} 笔，共 ¥${yuan(j.items.reduce((a, x) => a + (x.k === "out" ? x.a : 0), 0))}`);
  return j;
}
// 一句话说了几笔 / 截图：先对一下再记
function confirmSheet(items, title) {
  const orig = items.map(e => e.c);
  const rowHtml = (e, i) => {
    const cats = catsOf(e.k);
    return `<div class="pitem" data-i="${i}">
      <div class="row2"><input data-f="n" value="${esc(e.n)}" placeholder="花在什么上"><input data-f="a" value="${yuan(e.a).replace(/,/g, "")}" inputmode="decimal" style="flex:0 0 96px;text-align:right"><button class="x" data-del title="删掉这笔">✕</button></div>
      <div class="row2" style="margin-top:8px"><select data-f="c">${cats.map(c => `<option${c === e.c ? " selected" : ""}>${esc(c)}</option>`).join("")}</select><select data-f="k" style="flex:0 0 80px"><option value="out"${e.k === "out" ? " selected" : ""}>支出</option><option value="in"${e.k === "in" ? " selected" : ""}>收入</option></select><input data-f="d" type="date" value="${e.d || localParts(Date.now()).ymd}" style="flex:0 0 140px"></div>
      ${e.q ? '<div class="s12" style="margin-top:6px;color:#8A6A00">分类拿不准，看一下对不对</div>' : ""}
    </div>`;
  };
  sheet(title, `<div id="pl"></div><button class="btn pri" id="ok">都记上</button>`, (m, close) => {
    const pl = m.querySelector("#pl");
    const draw = () => { pl.innerHTML = items.map(rowHtml).join("") || '<div class="empty">都删掉了</div>'; };
    draw();
    pl.oninput = pl.onchange = ev => {
      const box = ev.target.closest(".pitem"); if (!box) return;
      const e = items[+box.dataset.i], f = ev.target.dataset.f;
      if (f === "a") e.a = Math.round(parseFloat(ev.target.value) * 100) || 0;
      else if (f === "k") { e.k = ev.target.value; e.c = catsOf(e.k).slice(-1)[0]; draw(); }
      else if (f === "c") { e.c = ev.target.value; e.q = 0; }
      else e[f] = ev.target.value;
    };
    pl.onclick = ev => { if (ev.target.hasAttribute("data-del")) { const i = +ev.target.closest(".pitem").dataset.i; items.splice(i, 1); orig.splice(i, 1); draw(); } };
    m.querySelector("#ok").onclick = async ev => {
      if (!items.length) return close();
      if (items.some(e => !(e.a > 0))) return toast("有一笔金额不对", true);
      ev.target.disabled = true;
      const learn = items.filter((e, i) => e.c !== orig[i]).map(e => e.id);
      items.forEach(e => { e.q = 0; });
      try { await saveItems(items, learn); close(); } catch (er) { fail(er); ev.target.disabled = false; }
    };
  });
}
// 改一笔
function editSheet(e0, after) {
  const e = { ...e0 }, fromYM = e0.d.slice(0, 7);
  const body = () => `
    <div class="seg" style="margin-bottom:4px"><button data-k="out" class="${e.k === "out" ? "on" : ""}">支出</button><button data-k="in" class="${e.k === "in" ? "on" : ""}">收入</button></div>
    <div class="row2"><div><div class="lbl">花在什么上</div><input class="field" id="en" value="${esc(e.n)}"></div><div style="flex:0 0 120px"><div class="lbl">金额（元）</div><input class="field" id="ea" inputmode="decimal" value="${yuan(e.a).replace(/,/g, "")}"></div></div>
    <div class="row2 edrow"><div class="edd"><div class="lbl">日期</div><input class="field" id="ed" type="date" value="${e.d}"></div><div class="edt"><div class="lbl">时间</div><input class="field" id="et" type="time" value="${e.t}"></div><div><div class="lbl">备注</div><input class="field" id="em" value="${esc(e.m || "")}" placeholder="可不填"></div></div>
    <div class="lbl">分类${e0.q ? '（AI 拿不准，选一个，以后同样的就记住了）' : "（改了以后，同样的名字会自动记住）"}</div>
    <div class="ecg" id="ec">${catsOf(e.k).map(c => `<button data-c="${esc(c)}" class="${c === e.c ? "on" : ""}">${icHtml(c, 32)}<span class="cn">${esc(c)}</span></button>`).join("")}</div>
    <div class="edft"><button class="btn del" id="dl">删除</button><button class="btn pri" id="sv">保存</button></div>`;
  sheet("改一笔", `<div id="eb"></div>`, (m, close) => {
    const sh = m.querySelector(".sheet");
    sh.classList.add("edsh");   // 一页放下：分类在中间自己滚，保存按钮一直在底部
    const eb = m.querySelector("#eb");
    // 保险：万一浏览器没把分类区压小，量一下超出多少，直接给分类区定高度，保证底部的保存按钮在屏幕里
    const fit = () => { const box = eb.querySelector("#ec"); if (!box) return; box.style.maxHeight = ""; const over = sh.scrollHeight - sh.clientHeight; if (over > 0) box.style.maxHeight = Math.max(96, box.clientHeight - over) + "px"; };
    const onRs = () => { if (!document.body.contains(m)) { removeEventListener("resize", onRs); window.visualViewport && visualViewport.removeEventListener("resize", onRs); return; } fit(); };
    addEventListener("resize", onRs); window.visualViewport && visualViewport.addEventListener("resize", onRs);
    const keep = () => { e.n = m.querySelector("#en").value; e.a = Math.round(parseFloat(m.querySelector("#ea").value) * 100) || 0; e.d = m.querySelector("#ed").value; e.t = m.querySelector("#et").value; e.m = m.querySelector("#em").value; };
    const draw = () => {
      eb.innerHTML = body();
      eb.querySelectorAll("[data-k]").forEach(b => b.onclick = () => { keep(); e.k = b.dataset.k; if (!catsOf(e.k).includes(e.c)) e.c = catsOf(e.k).slice(-1)[0]; draw(); });
      eb.querySelectorAll("#ec button").forEach(b => b.onclick = () => { e.c = b.dataset.c; eb.querySelectorAll("#ec button").forEach(x => x.classList.toggle("on", x === b)); });
      fit();
      const on = eb.querySelector("#ec button.on"), box = eb.querySelector("#ec");
      if (on && box) box.scrollTop = Math.max(0, on.offsetTop - box.offsetTop - box.clientHeight / 2 + on.offsetHeight / 2);
      eb.querySelector("#sv").onclick = async ev => {
        keep();
        if (!(e.a > 0)) return toast("金额不对", true);
        if (!e.d) return toast("选一个日期", true);
        ev.target.disabled = true;
        const learn = e.c !== e0.c || e0.q ? [e.id] : [];
        try {
          const j = await api(UB + "/save", { items: [{ ...e, q: 0 }], learn, from: fromYM });
          S.list = j.list;
          if ("fresh" in j) S.fresh = j.fresh;
          close(); toast("已保存" + (learn.length && e.c !== e0.c ? `，以后「${e.n.slice(0, 12)}」都记到${e.c}` : ""));
          after ? after() : render();
        } catch (er) { fail(er); ev.target.disabled = false; }
      };
      eb.querySelector("#dl").onclick = async () => {
        if (!confirm(`删除「${e0.n} ¥${yuan(e0.a)}」？`)) return;
        try { const j = await api(UB + "/del", { id: e0.id, ym: fromYM }); S.list = j.list; close(); toast("已删除"); after ? after() : render(); } catch (er) { fail(er); }
      };
    };
    draw();
  });
}

/* ---------- 截图 / 照片识别 ---------- */
// 选文件：输入框放进页面里再点（iPhone 上不放进页面，第二次选图常常没反应），每次用完清空，同一张图也能再选
function pickFile(accept, cb) {
  let inp = document.getElementById("filepick");
  if (!inp) { inp = document.createElement("input"); inp.type = "file"; inp.id = "filepick"; inp.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0"; document.body.appendChild(inp); }
  inp.accept = accept;
  inp.value = "";
  inp.onchange = () => { const f = inp.files && inp.files[0]; inp.value = ""; if (f) cb(f); };
  inp.click();
}
function pickShot() {
  if (BUSY) return toast("上一张还在认，稍等一下");
  pickFile("image/*", sendShot);
}
async function shrink(file, max = 1280) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error("这张图打不开，换一张试试（或者先截个屏再选截屏）")); i.src = url; });
    const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement("canvas");
    c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
    c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL("image/jpeg", 0.82).split(",")[1];
  } finally { URL.revokeObjectURL(url); }
}
async function sendShot(file) {
  if (BUSY) return toast("上一张还在认，稍等一下");
  BUSY = true;
  const cam = $("#cam"), t0 = Date.now();
  if (cam) { cam.disabled = true; cam.innerHTML = "⏳"; }
  // 看图要几秒到十几秒：一直显示，别让人以为没反应
  const tip = () => { const t = $("#toast"); t.textContent = `⏳ 正在看图… ${Math.floor((Date.now() - t0) / 1000)} 秒`; t.className = "show"; clearTimeout(t._h); };
  tip();
  const tick = setInterval(tip, 1000);
  try {
    const image = await shrink(file);
    const j = await api(UB + "/shot", { image, mime: "image/jpeg" });
    clearInterval(tick); $("#toast").className = "";
    // 认出来就直接记上，排在首页最上面（红框）；哪笔不对，点它改
    await saveItems(j.items.map(x => ({ ...x, id: rid() })), []);
  } catch (e) { clearInterval(tick); fail(e.message === "Failed to fetch" ? new Error("网络不通，稍后再试") : e); }
  clearInterval(tick);
  BUSY = false;
  const c2 = $("#cam"); if (c2) { c2.disabled = false; c2.innerHTML = SVG.cam; }
}

/* ---------- 语音：每次录音都重新开麦克风，录完马上关，交给服务器听写 ---------- */
let REC = null;
const MIC = { stream: null };
function stopMic() { if (MIC.stream) { MIC.stream.getTracks().forEach(t => t.stop()); MIC.stream = null; } }
document.addEventListener("visibilitychange", () => { if (document.hidden && REC) stopRec(true); });
function micUI(on, busy) {
  const m = $("#mic"), say = $("#say");
  if (m) { m.classList.toggle("on", !!on); m.classList.remove("send"); m.innerHTML = busy ? "⏳" : on ? SVG.stop : SVG.mic; m.disabled = !!busy; }
  if (say) say.placeholder = on ? "🔴 正在录音 0 秒…说完点 ■" : busy ? "⏳ 正在转成文字…" : "说一句或打字";
}
async function startMR() {
  if (!S.asr) return toast("管理员还没开语音听写。可以点输入框，用键盘上的话筒说", true);
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.MediaRecorder) return toast("这个浏览器不能录音，可以点输入框，用键盘上的话筒说", true);
  if (REC) return;
  stopMic();
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }); }
  catch { return toast("没有麦克风权限。到 设置 里允许这个网站（或 Safari）用麦克风", true); }
  MIC.stream = stream;
  let mr;
  try { mr = new MediaRecorder(stream); } catch { stopMic(); return toast("录音没开起来，再点一次", true); }
  const chunks = [];
  let cancel = false;
  mr.ondataavailable = e => e.data && e.data.size && chunks.push(e.data);
  mr.onstop = () => { stopMic(); if (!cancel) sendVoice(new Blob(chunks, { type: mr.mimeType || "audio/mp4" })); else micUI(false); };
  try { mr.start(); } catch { stopMic(); return toast("录音没开起来，再点一次", true); }
  REC = { mr, t0: Date.now(), timer: setTimeout(stopRec, 30000), cancel: () => { cancel = true; } };
  REC.tick = setInterval(() => { const say = $("#say"); if (say && REC) say.placeholder = `🔴 正在录音 ${Math.floor((Date.now() - REC.t0) / 1000)} 秒…说完点 ■`; }, 250);
  const say = $("#say"); if (say) say.value = "";
  micUI(true);
}
function stopRec(cancel) {
  if (!REC) return;
  const r = REC; REC = null;
  clearTimeout(r.timer); clearInterval(r.tick);
  if (cancel) r.cancel();
  if (r.mr.state !== "inactive") r.mr.stop(); else stopMic();
  micUI(false, !cancel);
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
  let ok = false;
  try {
    if (blob.size < 1500) throw new Error("没录到声音，再说一次");
    const audio = await toWav16k(blob);
    const j = await api(UB + "/voice", { audio });
    const say = $("#say"); if (say) say.value = j.text;
    ok = true;
  } catch (e) { fail(e); }
  micUI(false);
  if (ok) addSay(true);
}

/* ---------- 滚轮选年月 ---------- */
// 两列滚轮（年、月），像手机上的日期滚轮；不能选到以后的月份
function wheelCol(items, idx) {
  return `<div class="whc"><div class="whs">${items.map((t, i) => `<div class="whi" data-i="${i}">${t}</div>`).join("")}</div></div>`;
}
function pickYM(ym, done) {
  const now = localParts(Date.now()), keys = Object.keys(S.months || {}).filter(k => /^\d{4}-\d{2}$/.test(k)).sort();
  const y0 = Math.min(keys.length ? +keys[0].slice(0, 4) : now.y, now.y - 5, +ym.slice(0, 4));
  const years = []; for (let y = y0; y <= now.y; y++) years.push(y);
  const months = Array.from({ length: 12 }, (_, i) => i + 1);
  let sy = +ym.slice(0, 4), sm = +ym.slice(5, 7);
  sheet("选择月份", `<div class="wheel">${wheelCol(years.map(y => y + "年"))}${wheelCol(months.map(m => m + "月"))}<div class="whband"></div></div>
    <button class="btn pri" id="ok">确定</button>`, (m, close) => {
    const [cy, cm] = m.querySelectorAll(".whs"), H = 44;
    const mark = () => {
      cy.querySelectorAll(".whi").forEach((x, i) => x.classList.toggle("on", years[i] === sy));
      cm.querySelectorAll(".whi").forEach((x, i) => { x.classList.toggle("on", months[i] === sm); x.classList.toggle("off", sy === now.y && months[i] > now.m); });
    };
    const to = (el, i, smooth) => el.scrollTo({ top: i * H, behavior: smooth ? "smooth" : "auto" });
    const watch = (el, onPick) => {
      let t = 0;
      el.addEventListener("scroll", () => { clearTimeout(t); t = setTimeout(() => onPick(Math.round(el.scrollTop / H)), 90); });
      el.querySelectorAll(".whi").forEach(x => x.onclick = () => to(el, +x.dataset.i, true));
    };
    watch(cy, i => { i = Math.max(0, Math.min(years.length - 1, i)); sy = years[i]; if (sy === now.y && sm > now.m) { sm = now.m; to(cm, sm - 1, true); } mark(); });
    watch(cm, i => { i = Math.max(0, Math.min(11, i)); sm = months[i]; if (sy === now.y && sm > now.m) { sm = now.m; to(cm, sm - 1, true); } mark(); });
    requestAnimationFrame(() => { to(cy, years.indexOf(sy)); to(cm, sm - 1); mark(); });
    m.querySelector("#ok").onclick = () => { close(); done(`${sy}-${String(sm).padStart(2, "0")}`); };
  });
}

// 一列滚轮选年份（年报）
function pickY(y, done) {
  const now = localParts(Date.now()), years = stripItems("year", y).map(x => x.v);
  let sy = y;
  sheet("选择年份", `<div class="wheel">${wheelCol(years.map(v => v + "年"))}<div class="whband"></div></div><button class="btn pri" id="ok">确定</button>`, (m, close) => {
    const cy = m.querySelector(".whs"), H = 44;
    const mark = () => cy.querySelectorAll(".whi").forEach((x, i) => x.classList.toggle("on", years[i] === sy));
    const to = (i, smooth) => cy.scrollTo({ top: i * H, behavior: smooth ? "smooth" : "auto" });
    let t = 0;
    cy.addEventListener("scroll", () => { clearTimeout(t); t = setTimeout(() => { sy = years[Math.max(0, Math.min(years.length - 1, Math.round(cy.scrollTop / H)))]; mark(); }, 90); });
    cy.querySelectorAll(".whi").forEach(x => x.onclick = () => to(+x.dataset.i, true));
    requestAnimationFrame(() => { to(Math.max(0, years.indexOf(sy))); mark(); });
    m.querySelector("#ok").onclick = () => { close(); done(sy); };
  });
}

/* ---------- 横向滑动选时间（图表、年报） ---------- */
// 一排可以左右滑的月份 / 年份 / 周，点一下就切过去；打开时把选中的那个滚到中间
function firstYM() {
  const now = localParts(Date.now()), keys = Object.keys(S.months || {}).filter(k => /^\d{4}-\d{2}$/.test(k) && (S.months[k] || 0) > 0).sort();
  return keys.length && keys[0] < now.ym ? keys[0] : now.ym;
}
function stripItems(per, sel) {
  const now = localParts(Date.now()), out = [];
  if (per === "year") {
    const y0 = Math.min(+firstYM().slice(0, 4), now.y - 1, +sel);
    for (let y = y0; y <= now.y; y++) out.push({ v: y, l: y === now.y ? "今年" : y === now.y - 1 ? "去年" : y + "年" });
  } else if (per === "month") {
    let m = [firstYM(), shiftYM(now.ym, -1), sel].sort()[0];
    for (; m <= now.ym; m = shiftYM(m, 1)) out.push({ v: m, l: m === now.ym ? "本月" : m === shiftYM(now.ym, -1) ? "上月" : `${m}月` });
  } else {
    const thisMon = mondayOf(now.ymd);
    let w = [mondayOf(firstYM() + "-01"), addDays(thisMon, -7), sel].sort()[0];
    for (; w <= thisMon; w = addDays(w, 7)) {
      const e = addDays(w, 6), md = d => `${+d.slice(5, 7)}.${+d.slice(8)}`;
      out.push({ v: w, l: w === thisMon ? "本周" : w === addDays(thisMon, -7) ? "上周" : `${w.slice(0, 4) === now.ymd.slice(0, 4) ? "" : w.slice(0, 4) + "."}${md(w)}-${md(e)}` });
    }
  }
  return out;
}
function stripHtml(items, sel) {
  return `<div class="hs" id="hs">${items.map(x => `<button data-hv="${x.v}"${String(x.v) === String(sel) ? ' class="on"' : ""}>${x.l}</button>`).join("")}</div>`;
}
function bindStrip(onPick) {
  const h = $("#hs"); if (!h) return;
  const on = h.querySelector(".on");
  if (on) h.scrollLeft = Math.max(0, on.offsetLeft - h.offsetLeft - (h.clientWidth - on.offsetWidth) / 2);
  h.querySelectorAll("[data-hv]").forEach(b => b.onclick = () => onPick(b.dataset.hv));
}

/* ---------- 月报 ---------- */
function catBars(cats, total, sel, detail) {
  const arr = Object.entries(cats).sort((a, b) => b[1] - a[1]);
  if (!arr.length) return '<div class="s13">还没有支出</div>';
  const max = arr[0][1];
  return arr.map(([c, a]) => `<div class="cbar${sel === c ? " on" : ""}" data-c="${esc(c)}"><div class="row"><span style="display:flex;align-items:center;gap:8px">${icHtml(c, 26)}${esc(c)}</span><span>¥${yuan(a)} <span class="s12">${Math.round(a / total * 100)}%</span></span></div><div class="barbg"><div style="width:${Math.max(2, a / max * 100)}%;background:${colOf(c)[1]}"></div></div></div>${sel === c && detail ? `<div class="cdet">${detail}</div>` : ""}`).join("");
}
function sumCats(list, k = "out") { const r = {}; for (const e of list) if (e.k === k) r[e.c] = (r[e.c] || 0) + e.a; return r; }
async function renderMonth() {
  const ym = V.ym || localParts(Date.now()).ym, cur = localParts(Date.now()).ym;
  if (!V.data || V.data.ym !== ym) {
    if (!DC["m:" + ym]) {
      app.innerHTML = `<button class="back" id="bk">‹ 返回</button><div class="boot">加载中…</div>`;
      $("#bk").onclick = () => go("home");
    }
    try { V.data = DC["m:" + ym] || await dcFetch("m:" + ym); } catch (e) { return fail(e); }
    if (VIEW !== "month" || V.ym !== ym && V.ym) return;
  }
  setTimeout(() => prefetchNear(ym), 300);
  const d = V.data, list = d.list, out = sum(list), inc = sum(list, "in"), cats = sumCats(list);
  const shown = V.cat ? list.filter(e => e.c === V.cat) : list;
  const diff = out - d.prevOut;
  app.innerHTML = `
    <div class="hdr"><button class="back" id="pv">‹ 返回</button><h1 style="margin:6px 0"><button class="ympk" id="ymp">${+ym.slice(0, 4) === localParts(Date.now()).y ? ymName(ym) : `${ym.slice(0, 4)}年${+ym.slice(5)}月`}<i class="dd"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg></i></button></h1><span style="width:48px"></span></div>
    ${stripHtml(stripItems("month", ym), ym)}
    <div class="card">
      <div class="s13">支出</div><div class="big">¥${yuan(out)}</div>
      <div class="row s13" style="margin-top:6px"><span>${d.prevOut ? `比上个月${diff >= 0 ? "多" : "少"} ¥${yuan(Math.abs(diff))}` : "上个月没记账"}</span><span>${list.length} 笔${inc ? ` · 收入 <b style="color:var(--ok)">¥${yuan(inc)}</b>` : ""}</span></div>
    </div>
    <div class="card"><div class="row" style="margin-bottom:4px"><b>花在哪了</b><span class="s12">${V.cat ? "再点一下收起" : "点一项展开明细"}</span></div>${catBars(cats, out, V.cat, V.cat ? listBody(shown) : "")}</div>
    <div class="card"><div class="row"><b>✨ AI 小结</b><button class="link" id="ai">${d.summary ? "重新生成" : "生成"}</button></div>
      <div class="ai" id="ait">${d.summary ? esc(d.summary.text) : list.length ? '<span class="s13">点「生成」，AI 帮你看看这个月钱花哪了、怎么省</span>' : '<span class="s13">这个月还没账</span>'}</div></div>
    <h2>这个月的账</h2>
    ${listHtml(list) || '<div class="empty">没有</div>'}
    <button class="btn out" id="bk2">返回首页</button>`;
  $("#pv").onclick = () => go("home");
  $("#ymp").onclick = () => pickYM(ym, v => { if (v !== ym) go("month", { ym: v }); });
  bindStrip(v => { if (v !== ym) go("month", { ym: v }); });
  $("#bk2").onclick = () => go("home");
  app.querySelectorAll(".cbar").forEach(x => x.onclick = () => {
    const keep = x.getBoundingClientRect().top;
    V.cat = V.cat === x.dataset.c ? "" : x.dataset.c; renderMonth();
    // 点的那一项留在原来的位置，明细就在它下面展开
    const nx = [...app.querySelectorAll(".cbar")].find(y => y.dataset.c === x.dataset.c);
    if (nx) scrollBy(0, nx.getBoundingClientRect().top - keep);
  });
  bindList(list, () => { V.data = null; renderMonth(); });
  // 从首页「这周每天」点过来的：跳到那一天
  if (V.day) { const dd = V.day; V.day = ""; if (!jumpDay(dd)) toast(`${dayName(dd)}没记账`, true); }
  $("#ai").onclick = async ev => {
    if (!list.length) return toast("这个月还没账", true);
    ev.target.disabled = true; $("#ait").innerHTML = '<span class="s13">⏳ AI 正在看…</span>';
    try { const j = await api(UB + "/summary", { ym }); d.summary = j.summary; } catch (e) { fail(e); }
    renderMonth();
  };
}

/* ---------- 年报 ---------- */
async function renderYear() {
  const y = V.y || localParts(Date.now()).y, cy = localParts(Date.now()).y;
  if (!V.data || V.data.y !== y) {
    if (!DC["y:" + y]) {
      app.innerHTML = `<button class="back" id="bk">‹ 返回</button><div class="boot">加载中…</div>`;
      $("#bk").onclick = () => go("home");
    }
    try { V.data = DC["y:" + y] || await dcFetch("y:" + y); } catch (e) { return fail(e); }
    if (VIEW !== "year") return;
  }
  const d = V.data, max = Math.max(1, ...d.months.map(m => m.out));
  const done = d.months.filter(m => m.n);
  const avg = done.length ? Math.round(d.out / done.length) : 0;
  const hi = done.slice().sort((a, b) => b.out - a.out)[0];
  // 点了某个分类：那一年这类的账（第一次点要去拿，拿到前先显示「加载中」）
  const yk = V.cat ? `yc:${y}:${V.cat}` : "", yl = yk ? DC[yk] : null;
  if (yk && !yl) yearCat(y, V.cat);
  app.innerHTML = `
    <div class="hdr"><button class="back" id="bk">‹ 返回</button><h1 style="margin:6px 0"><button class="ympk" id="ypk">${y} 年<i class="dd"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg></i></button></h1><span style="width:48px"></span></div>
    ${stripHtml(stripItems("year", y), y)}
    <div class="card">
      <div class="s13">一年花了</div><div class="big">¥${yuan(d.out)}</div>
      <div class="row s13" style="margin-top:6px"><span>收入 <b style="color:var(--ok)">¥${yuan(d.inc)}</b>${d.inc ? ` · 结余 ¥${yuan(d.inc - d.out)}` : ""}</span><span>${d.n} 笔</span></div>
      <div class="row s13"><span>${avg ? `平均每月 ¥${yuan(avg)}` : ""}</span><span>${d.lastOut ? `去年 ¥${yuan(d.lastOut)}` : ""}</span></div>
      <div class="bars">${d.months.map((m, i) => `<div data-ym="${m.ym}"><i style="height:${Math.max(2, m.out / max * 90)}px;${hi && hi.ym === m.ym ? "background:var(--bad)" : m.n ? "" : "background:#DADCEB"}"></i><span>${i + 1}</span></div>`).join("")}</div>
      ${hi ? `<div class="s12" style="margin-top:6px">花得最多是 ${+hi.ym.slice(5)} 月 ¥${yuan(hi.out)} · 点柱子看那个月</div>` : ""}
    </div>
    <div class="card"><div class="row" style="margin-bottom:4px"><b>花在哪了</b><span class="s12">${V.cat ? "再点一下收起" : "点一项展开明细"}</span></div>${catBars(d.cats, d.out, V.cat, V.cat ? (yl ? listBody(yl) || '<div class="s13" style="padding:8px 0">没有</div>' : '<div class="s13" style="padding:10px 4px">加载中…</div>') : "")}</div>
    ${d.topNames.length ? `<div class="card"><b>最常花钱的</b><div class="kv" style="margin-top:8px">${d.topNames.map(x => `<div class="row"><span>${esc(x.n)}</span><span class="s13">${x.c} 次 · ¥${yuan(x.a)}</span></div>`).join("")}</div></div>` : ""}
    <div class="card"><div class="row"><b>✨ AI 年度小结</b><button class="link" id="ai">${d.summary ? "重新生成" : "生成"}</button></div>
      <div class="ai" id="ait">${d.summary ? esc(d.summary.text) : d.n ? '<span class="s13">点「生成」，AI 帮你回顾这一年</span>' : '<span class="s13">这一年还没账</span>'}</div></div>
    <button class="btn out" id="bk2">返回首页</button>`;
  $("#bk").onclick = () => go("home");
  bindStrip(v => { if (+v !== y) go("year", { y: +v }); });
  $("#ypk").onclick = () => pickY(y, v => { if (v !== y) go("year", { y: v }); });
  $("#bk2").onclick = () => go("home");
  app.querySelectorAll(".bars [data-ym]").forEach(x => x.onclick = () => go("month", { ym: x.dataset.ym }));
  app.querySelectorAll(".cbar").forEach(x => x.onclick = () => {
    V.cat = V.cat === x.dataset.c ? "" : x.dataset.c; keepYear(x.dataset.c, x.getBoundingClientRect().top);
  });
  if (yl) bindList(yl, () => { V.data = null; renderYear(); });
  $("#ai").onclick = async ev => {
    if (!d.n) return toast("这一年还没账", true);
    ev.target.disabled = true; $("#ait").innerHTML = '<span class="s13">⏳ AI 正在看…</span>';
    try { const j = await api(UB + "/summary", { y }); d.summary = j.summary; } catch (e) { fail(e); }
    renderYear();
  };
}

// 年报重画时，点的那一项留在原来的位置，明细就在它下面展开
function keepYear(c, keep) {
  renderYear();
  const nx = [...app.querySelectorAll(".cbar")].find(y => y.dataset.c === c);
  if (nx) scrollBy(0, nx.getBoundingClientRect().top - keep);
}
async function yearCat(y, c) {
  const k = `yc:${y}:${c}`;
  if (DCP[k]) return;
  try {
    DCP[k] = api(UB + "/all", { q: "", y: String(y), c, k: "out", full: 1 });
    DC[k] = (await DCP[k]).list;
  } catch (e) { V.cat = ""; fail(e); }
  finally { delete DCP[k]; }
  if (VIEW !== "year" || (V.y || localParts(Date.now()).y) !== y || V.cat !== c) return;
  const nx = [...app.querySelectorAll(".cbar")].find(x => x.dataset.c === c);
  keepYear(c, nx ? nx.getBoundingClientRect().top : 0);
}

/* ---------- 图表：支出/收入，周 / 月 / 年，折线 + 平均线 + 排行榜 ---------- */
const mondayOf = ymd => { const t = new Date(ymd + "T00:00:00Z"), dow = t.getUTCDay() || 7; return new Date(t.getTime() - (dow - 1) * DAY).toISOString().slice(0, 10); };
const addDays = (ymd, n) => new Date(new Date(ymd + "T00:00:00Z").getTime() + n * DAY).toISOString().slice(0, 10);
const daysIn = ym => { const [y, m] = ym.split("-").map(Number); return new Date(Date.UTC(y, m, 0)).getUTCDate(); };
/* 月报、年报、图表、预算共用一份缓存：看过一次的月份/年份再打开马上就有；
   首页打开后空闲时先悄悄拿好今年和这个月；记账、改账、删账、导入后整份扔掉 */
const DC = {}, DCP = {};   // "m:2026-11" → /month 的结果，"y:2026" → /year 的结果；DCP 是正在拿的
function dropCache() { for (const k in DC) delete DC[k]; if (typeof ALLC === "object") for (const k in ALLC) delete ALLC[k]; }
function dcFetch(key) {
  if (DCP[key]) return DCP[key];
  const t = key[0], v = key.slice(2);
  return DCP[key] = api(UB + (t === "m" ? "/month" : "/year"), t === "m" ? { ym: v } : { y: +v })
    .then(j => (DC[key] = j)).finally(() => { delete DCP[key]; });
}
const dcHas = key => !!DC[key];
// 某个月有没有账（账本目录里没有的月份不用去服务器拿）
const hasMonth = ym => !!(S.months || {})[ym];
function prefetchNear(ym) {
  const p = shiftYM(ym, -1);
  if (hasMonth(p) && !DC["m:" + p] && !DCP["m:" + p]) dcFetch("m:" + p).catch(() => {});
}
async function monthList(ym) {
  if (ym === localParts(Date.now()).ym && S.list) return S.list;
  if (!hasMonth(ym)) return [];
  if (!DC["m:" + ym]) await dcFetch("m:" + ym);
  return DC["m:" + ym].list;
}
const monthReady = ym => ym === localParts(Date.now()).ym || !hasMonth(ym) || dcHas("m:" + ym);
// 折线图：pts=[{l:标签, a:金额, f:还没到}]，avg 画虚线
function lineSvg(pts, avg, sel, ticks) {
  const W = 340, H = 150, L = 8, R = 8, T = 22, B = 24, n = pts.length;
  const max = Math.max(1, ...pts.map(p => p.a)), x = i => L + (n > 1 ? i * (W - L - R) / (n - 1) : (W - L - R) / 2), y = a => T + (1 - a / max) * (H - T - B);
  const live = pts.map((p, i) => [p, i]).filter(([p]) => !p.f);
  const path = live.map(([p, i], k) => `${k ? "L" : "M"}${x(i).toFixed(1)} ${y(p.a).toFixed(1)}`).join("");
  let h = `<svg class="lc" viewBox="0 0 ${W} ${H}" aria-hidden="true">`;
  h += `<line x1="${L}" x2="${W - R}" y1="${T}" y2="${T}" class="lc-g"/><line x1="${L}" x2="${W - R}" y1="${H - B}" y2="${H - B}" class="lc-g"/>`;
  h += `<text x="${W - R}" y="${T - 7}" text-anchor="end" class="lc-t">${yuan(max)}</text>`;
  if (avg) h += `<line x1="${L}" x2="${W - R}" y1="${y(avg).toFixed(1)}" y2="${y(avg).toFixed(1)}" class="lc-avg"/>`;
  if (path) h += `<path d="${path}" class="lc-l"/>`;
  for (const [p, i] of live) h += `<circle cx="${x(i).toFixed(1)}" cy="${y(p.a).toFixed(1)}" r="${sel === i ? 4.6 : n > 12 ? 2.2 : 3.4}" class="lc-p${sel === i ? " on" : ""}"/>`;
  for (const i of ticks) h += `<text x="${x(i).toFixed(1)}" y="${H - 6}" text-anchor="${i === 0 ? "start" : i === n - 1 ? "end" : "middle"}" class="lc-t">${pts[i].l}</text>`;
  for (const [p, i] of live) h += `<rect x="${(x(i) - (W - L - R) / Math.max(1, n - 1) / 2).toFixed(1)}" y="0" width="${((W - L - R) / Math.max(1, n - 1)).toFixed(1)}" height="${H}" fill="transparent" data-pt="${i}"/>`;
  return h + "</svg>";
}
function rankHtml(cats, total, kind, detail) {
  const arr = Object.entries(cats).sort((a, b) => b[1] - a[1]);
  if (!arr.length) return `<div class="empty" style="padding:24px 0">这段时间没有${kind === "in" ? "收入" : "支出"}</div>`;
  const max = arr[0][1];
  return arr.map(([c, a]) => `<div class="rk${V.sel === c ? " on" : ""}" data-c="${esc(c)}">${icHtml(c, 38)}<div class="rkr"><div class="row"><span><b>${esc(c)}</b> <span class="s12">${(a / total * 100).toFixed(1)}%</span></span><span>${yuan(a)}</span></div><div class="rkb"><i style="width:${Math.max(1.5, a / max * 100)}%"></i></div></div></div>${V.sel === c && detail ? `<div class="cdet">${detail}</div>` : ""}`).join("");
}
async function renderChart() {
  const now = localParts(Date.now());
  V.kind = V.kind || "out"; V.per = V.per || "month";
  if (!V.at) V.at = { week: mondayOf(now.ymd), month: now.ym, year: now.y };
  const k = V.kind, per = V.per, at = V.at[per];
  let pts = [], list = null, total = 0, cats = {}, label = "", nextOk = true, ticks = [];
  const loading = () => { app.innerHTML = `<button class="back" id="bk">‹ 返回</button><div class="boot">加载中…</div>`; $("#bk").onclick = () => go("home"); };
  try {
    if (per === "year") {
      if (!DC["y:" + at]) { loading(); await dcFetch("y:" + at); if (VIEW !== "chart") return; }
      const d = DC["y:" + at];
      pts = d.months.map((m, i) => ({ l: `${i + 1}月`, a: k === "in" ? m.inc : m.out, f: m.ym > now.ym, ym: m.ym }));
      cats = k === "in" ? d.catsIn : d.cats; total = k === "in" ? d.inc : d.out;
      label = at === now.y ? "今年" : at === now.y - 1 ? "去年" : `${at} 年`; nextOk = at < now.y; ticks = [0, 2, 5, 8, 11];
    } else if (per === "month") {
      if (!monthReady(at)) { loading(); await monthList(at); if (VIEW !== "chart") return; }
      setTimeout(() => prefetchNear(at), 300);
      list = (await monthList(at)).filter(e => e.k === k);
      const n = daysIn(at);
      for (let i = 1; i <= n; i++) { const ymd = `${at}-${String(i).padStart(2, "0")}`; pts.push({ l: `${i}日`, a: list.filter(e => e.d === ymd).reduce((s, e) => s + e.a, 0), f: ymd > now.ymd, d: ymd }); }
      label = ymName(at); nextOk = at < now.ym; ticks = [0, 4, 9, 14, 19, 24, n - 1];
    } else {
      const end = addDays(at, 6), yms = [...new Set([at.slice(0, 7), end.slice(0, 7)])];
      if (yms.some(ym => !monthReady(ym))) { loading(); await Promise.all(yms.map(monthList)); if (VIEW !== "chart") return; }
      list = [];
      for (const ym of yms) list.push(...(await monthList(ym)).filter(e => e.k === k && e.d >= at && e.d <= end));
      for (let i = 0; i < 7; i++) { const ymd = addDays(at, i); pts.push({ l: "周" + "一二三四五六日"[i], a: list.filter(e => e.d === ymd).reduce((s, e) => s + e.a, 0), f: ymd > now.ymd, d: ymd }); }
      const thisMon = mondayOf(now.ymd);
      label = at === thisMon ? "本周" : at === addDays(thisMon, -7) ? "上周" : `${+at.slice(5, 7)}月${+at.slice(8)}日那周`;
      nextOk = at < thisMon; ticks = [0, 1, 2, 3, 4, 5, 6];
    }
  } catch (e) { return fail(e); }
  if (list) { for (const e of list) cats[e.c] = (cats[e.c] || 0) + e.a; total = list.reduce((s, e) => s + e.a, 0); }
  const live = pts.filter(p => !p.f), avg = live.length ? Math.round(total / live.length) : 0;
  const word = k === "in" ? "收入" : "支出", unit = per === "year" ? "每月" : "每天";
  const sp = Number.isInteger(V.pt) && pts[V.pt] && !pts[V.pt].f ? pts[V.pt] : null;
  const shown = list && V.sel ? list.filter(e => e.c === V.sel) : null;
  app.innerHTML = `
    <div class="hdr"><button class="back" id="bk">‹ 返回</button><div class="seg ksw"><button data-k="out" class="${k === "out" ? "on" : ""}">支出</button><button data-k="in" class="${k === "in" ? "on" : ""}">收入</button></div><span style="width:48px"></span></div>
    <div class="seg per"><button data-p="week" class="${per === "week" ? "on" : ""}">周</button><button data-p="month" class="${per === "month" ? "on" : ""}">月</button><button data-p="year" class="${per === "year" ? "on" : ""}">年</button></div>
    ${stripHtml(stripItems(per, at), at)}
    <div class="card">
      <div class="s13">${label} · 总${word}：<b style="color:var(--ink);font-size:17px">${yuan(total)}</b></div>
      <div class="s12">${unit}平均：${yuan(avg)}</div>
      ${lineSvg(pts, avg, sp ? V.pt : -1, ticks)}
      <div class="s12" style="min-height:18px">${sp ? `${per === "year" ? sp.l : dayName(sp.d)}：${word} ¥${yuan(sp.a)}${per === "year" ? ` · <button class="link" id="gom" style="font-size:12px;padding:0">看这个月 ›</button>` : ""}` : "点图上的某一天看金额，虚线是平均值"}</div>
    </div>
    <h2>${word}排行榜</h2>
    <div class="card rank">${rankHtml(cats, total, k, shown ? listBody(shown, 0, true) : "")}</div>
    <button class="btn out" id="bk2">返回首页</button>`;
  const re = (o = {}) => { Object.assign(V, o); scrollTo(0, 0); renderChart(); };
  $("#bk").onclick = $("#bk2").onclick = () => go("home");
  app.querySelectorAll("[data-k]").forEach(b => b.onclick = () => re({ kind: b.dataset.k, sel: "", pt: null }));
  app.querySelectorAll("[data-p]").forEach(b => b.onclick = () => re({ per: b.dataset.p, sel: "", pt: null }));
  bindStrip(v => { if (v === String(at)) return; V.at[per] = per === "year" ? +v : v; re({ sel: "", pt: null }); });
  app.querySelectorAll("[data-pt]").forEach(r => r.onclick = () => { V.pt = +r.dataset.pt; renderChart(); });
  const gm = $("#gom"); if (gm) gm.onclick = () => { V.at.month = sp.ym; re({ per: "month", sel: "", pt: null }); };
  app.querySelectorAll(".rk[data-c]").forEach(r => r.onclick = () => {
    const c = r.dataset.c;
    if (per === "year") return go("all", { f: { q: "", y: String(at), c, k } });
    const keep = r.getBoundingClientRect().top;
    V.sel = V.sel === c ? "" : c; renderChart();
    const nx = [...app.querySelectorAll(".rk[data-c]")].find(y => y.dataset.c === c);
    if (nx) scrollBy(0, nx.getBoundingClientRect().top - keep);
  });
  if (shown) bindList(shown, () => { dropCache(); userLoad(true).then(() => VIEW === "chart" && renderChart()); });
}

/* ---------- 预算：月总预算圆环 + 分类预算 ---------- */
function ringSvg(frac, over, size = 110, sw = 11) {
  const r = (size - sw) / 2, c = size / 2, C = 2 * Math.PI * r, L = over ? 0 : Math.max(0, Math.min(1, frac)) * C;
  return `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" aria-hidden="true"><circle cx="${c}" cy="${c}" r="${r}" fill="none" stroke="var(--bg)" stroke-width="${sw}"/>${L ? `<circle cx="${c}" cy="${c}" r="${r}" fill="none" stroke="var(--acc)" stroke-width="${sw}" stroke-linecap="round" stroke-dasharray="${L} ${C}" transform="rotate(-90 ${c} ${c})"/>` : ""}</svg>`;
}
async function renderBudget() {
  const now = localParts(Date.now()), ym = V.ym || now.ym;
  let list;
  if (!monthReady(ym)) { app.innerHTML = `<button class="back" id="bk">‹ 返回</button><div class="boot">加载中…</div>`; $("#bk").onclick = () => go("home"); }
  setTimeout(() => prefetchNear(ym), 300);
  try { list = await monthList(ym); } catch (e) { return fail(e); }
  if (VIEW !== "budget") return;
  const b = S.budget || 0, cb = S.cb || {}, out = sum(list), cats = sumCats(list), m = +ym.slice(5);
  const left = b - out, over = b && out > b;
  const daysLeft = ym === now.ym ? daysIn(ym) - now.d + 1 : 0;
  const rows = Object.entries(cb).filter(([c]) => catsOf("out").includes(c)).sort((x, y) => y[1] - x[1]);
  const cbSum = rows.reduce((s, [, a]) => s + a, 0);
  app.innerHTML = `
    <div class="hdr"><button class="back" id="pv">‹ 返回</button><h1 style="margin:6px 0">${ymName(ym)}预算</h1><span style="width:48px"></span></div>
    ${stripHtml(stripItems("month", ym), ym)}
    <div class="card">
      <div class="row"><b>${m}月总预算</b><button class="link" id="ed">编辑</button></div>
      <div class="bgt">
        <div class="bgr">${ringSvg(b ? left / b : 0, over)}<div class="bgc">${!b ? '<span class="s13">没设预算</span>' : over ? '<b style="color:var(--bad)">已超支</b>' : `<small>剩余</small><b>${Math.round(left / b * 100)}%</b>`}</div></div>
        <div class="bgk">
          <div class="row bgl"><span>剩余预算：</span><b style="${over ? "color:var(--bad)" : ""}">${b ? (left < 0 ? "-" : "") + yuan(Math.abs(left)) : "—"}</b></div>
          <div class="row s13"><span>本月预算：</span><span>${b ? yuan(b) : "没设"}</span></div>
          <div class="row s13"><span>本月支出：</span><span>${yuan(out)}</span></div>
          ${daysLeft && b && !over ? `<div class="s12" style="margin-top:4px">还剩 ${daysLeft} 天，每天能花 ¥${yuan(Math.floor(left / daysLeft))}</div>` : ""}
        </div>
      </div>
    </div>
    <h2>分类预算${rows.length ? `<small>共 ¥${yuan(cbSum)}${b && cbSum > b ? " · 超过总预算了" : ""}</small>` : ""}</h2>
    ${rows.length ? `<div class="card rank">${rows.map(([c, a]) => { const sp = cats[c] || 0, ov = sp > a; return `<div class="rk" data-cb="${esc(c)}">${icHtml(c, 38)}<div class="rkr"><div class="row"><b>${esc(c)}</b><span class="${ov ? "bad" : ""}">${ov ? "超支 " + yuan(sp - a) : "剩余 " + yuan(a - sp)}</span></div><div class="rkb${ov ? " over" : ""}"><i style="width:${Math.min(100, Math.max(1.5, sp / a * 100))}%"></i></div><div class="row s12" style="margin-top:4px"><span>预算 ${yuan(a)}</span><span>已花 ${yuan(sp)}</span></div></div></div>`; }).join("")}</div>`
      : `<div class="empty">${svgOf('<path d="M7 3h9a2 2 0 0 1 2 2v14l-3-2-3 2-3-2-3 2V5a2 2 0 0 1 2-2z"/><path d="M9 8h6M9 12h4"/>', "var(--faint)", 46, 1.4)}<br>还没设分类预算<br><span class="s13">比如给「餐饮」「零食」各定个数，超了会标红</span></div>`}
    <button class="btn acc" id="addcb">＋ 添加分类预算</button>
    <button class="btn out" id="bk2">返回首页</button>`;
  $("#bk2").onclick = () => go("home");
  $("#pv").onclick = () => go("home");
  bindStrip(v => { if (v !== ym) { V.ym = v; renderBudget(); } });
  const save = async (data, msg) => { try { const j = await api(UB + "/settings", data); Object.assign(S, j); delete S.ok; toast(msg); renderBudget(); } catch (e) { fail(e); } };
  $("#ed").onclick = () => sheet("每月总预算", `<input class="field" id="bv" inputmode="decimal" placeholder="比如 3000，空着就是不设" value="${b ? b / 100 : ""}"><button class="btn pri" id="ok">保存</button><div class="help" style="margin-top:8px">每个月都按这个数算，首页也会显示还剩多少。</div>`, (mm, close) => {
    mm.querySelector("#ok").onclick = () => { close(); save({ budget: Math.round((parseFloat(mm.querySelector("#bv").value) || 0) * 100) }, "总预算已保存"); };
    setTimeout(() => mm.querySelector("#bv").focus(), 50);
  });
  const catSheet = c0 => {
    let pick = c0 || "";
    const choices = catsOf("out").filter(c => c === c0 || !cb[c]);
    sheet(c0 ? `「${esc(c0)}」的预算` : "添加分类预算", `
      ${c0 ? "" : `<div class="lbl">选一个分类</div><div class="catgrid pickg">${choices.map(c => `<button data-pc="${esc(c)}">${icHtml(c, 40)}${esc(c)}</button>`).join("")}</div>`}
      <div class="lbl">每月预算（元）</div><input class="field" id="cv" inputmode="decimal" placeholder="比如 800" value="${c0 && cb[c0] ? cb[c0] / 100 : ""}">
      <button class="btn pri" id="ok">保存</button>${c0 ? '<button class="btn del" id="rm">不设这个分类的预算了</button>' : ""}`, (mm, close) => {
      mm.querySelectorAll("[data-pc]").forEach(x => x.onclick = () => { pick = x.dataset.pc; mm.querySelectorAll("[data-pc]").forEach(y => y.classList.toggle("on", y === x)); mm.querySelector("#cv").focus(); });
      mm.querySelector("#ok").onclick = () => {
        const a = Math.round((parseFloat(mm.querySelector("#cv").value) || 0) * 100);
        if (!pick) return toast("先选一个分类", true);
        if (!a) return toast("填一下金额", true);
        close(); save({ cb: { [pick]: a } }, `「${pick}」预算已保存`);
      };
      const rm = mm.querySelector("#rm"); if (rm) rm.onclick = () => { close(); save({ cb: { [c0]: 0 } }, "已去掉"); };
    });
  };
  $("#addcb").onclick = () => catSheet("");
  app.querySelectorAll("[data-cb]").forEach(r => r.onclick = () => catSheet(r.dataset.cb));
}

/* ---------- 全部：搜索、筛选、导出 ---------- */
/* 全部账单：上次看到的先显示出来（马上就有），后台再去拿最新的，有变化再换上。首页打开后也会悄悄先拿一份 */
const ALLC = {};   // 筛选条件 → 上次拿到的结果
const allKey = f => JSON.stringify([f.q || "", f.y || "", f.c || "", f.k || ""]);
let ALLP = null;
function prefetchAll() {
  const now = localParts(Date.now());
  const rest = () => { if (!DC["y:" + now.y]) dcFetch("y:" + now.y).catch(() => {}); if (!DC["m:" + now.ym]) dcFetch("m:" + now.ym).catch(() => {}); };
  if (ALLP || ALLC[allKey({})]) return rest();
  ALLP = api(UB + "/all", { q: "", y: "", c: "", k: "" }).then(j => { ALLC[allKey({})] = j; }).catch(() => {}).finally(() => { ALLP = null; rest(); });
}
async function renderAll() {
  V.f = V.f || { q: "", y: "", c: "", k: "" };
  const f = V.f, key = allKey(f);
  if (!V.data && ALLC[key]) { V.data = ALLC[key]; V.stale = true; }
  if (!V.data) {
    if (!app.querySelector(".search")) {
      app.innerHTML = `<div class="hdr"><button class="back" id="bk">‹ 返回</button><h1>全部账单</h1><span style="width:48px"></span></div><div class="boot">加载中…</div>`;
      $("#bk").onclick = () => go("home");
    } else { const st = app.querySelector(".stat"); if (st) st.innerHTML = '<span class="spin"></span> 正在找…'; }
    try { V.data = ALLP && key === allKey({}) ? (await ALLP, ALLC[key]) || await api(UB + "/all", f) : await api(UB + "/all", f); } catch (e) { return fail(e); }
    if (VIEW !== "all" || allKey(V.f) !== key) return;
    ALLC[key] = V.data;
  } else if (V.stale) {
    // 先用上次的显示，后台拿最新的；笔数或金额变了才重画（保留滚动位置）
    V.stale = false;
    api(UB + "/all", f).then(j => {
      ALLC[key] = j;
      if (VIEW !== "all" || allKey(V.f) !== key || SEL) return;
      const o = V.data;
      if (o.total === j.total && o.out === j.out && o.inc === j.inc && JSON.stringify(o.list.slice(0, 50)) === JSON.stringify(j.list.slice(0, 50))) return;
      const y = scrollY; V.data = j; renderAll().then(() => scrollTo(0, y));
    }).catch(() => {});
  }
  const d = V.data, cats = [...new Set((S.cats || []).map(c => c.n))];
  app.innerHTML = `
    <div class="hdr"><button class="back" id="bk">‹ 返回</button><h1>全部账单</h1><span style="width:48px"></span></div>
    <div class="search">${SVG.all.replace("<svg", '<svg width="18" height="18" stroke="#8A8FAA"')}<input id="q" placeholder="搜名字、备注，比如：火锅" value="${esc(f.q)}" enterkeyhint="search"></div>
    <div class="filters">
      <select id="fy"><option value="">全部年份</option>${(d.years || []).map(y => `<option${f.y === y ? " selected" : ""}>${y}</option>`).join("")}</select>
      <select id="fc"><option value="">全部分类</option>${cats.map(c => `<option${f.c === c ? " selected" : ""}>${esc(c)}</option>`).join("")}</select>
      <select id="fk"><option value="">收支都看</option><option value="out"${f.k === "out" ? " selected" : ""}>只看支出</option><option value="in"${f.k === "in" ? " selected" : ""}>只看收入</option></select>
    </div>
    <div class="row" style="justify-content:flex-end;margin:-4px 2px 6px"><button class="link" id="rep" style="font-size:13px">${f.q ? `把名字里的「${esc(f.q.trim().slice(0, 10))}」换成…` : "批量改名字"}</button></div>
    <div class="stat">找到 <b>${d.total}</b> 笔 · 支出 <b>¥${yuan(d.out)}</b>${d.inc ? ` · 收入 <b>¥${yuan(d.inc)}</b>` : ""}${d.total > d.list.length ? `<br>只显示最近 ${d.list.length} 笔，导出能拿到全部` : ""}</div>
    ${listHtml(d.list, 0, true) || '<div class="empty">没找到</div>'}
    <button class="btn acc" id="ex">导出成表格（Excel 能打开）</button>
    <div class="s12" style="text-align:center;margin-top:6px">按上面的筛选条件导出</div>`;
  $("#bk").onclick = () => go("home");
  const refetch = () => { V.qFocus = document.activeElement?.id === "q"; V.data = null; renderAll(); };
  if (V.qFocus) { V.qFocus = false; const qi = $("#q"); qi.focus(); qi.setSelectionRange(qi.value.length, qi.value.length); }
  let tm;
  $("#q").oninput = e => { f.q = e.target.value; clearTimeout(tm); tm = setTimeout(refetch, 500); };
  $("#q").onkeydown = e => { if (e.key === "Enter") { e.target.blur(); clearTimeout(tm); refetch(); } };
  $("#fy").onchange = e => { f.y = e.target.value; refetch(); };
  $("#fc").onchange = e => { f.c = e.target.value; refetch(); };
  $("#fk").onchange = e => { f.k = e.target.value; refetch(); };
  bindList(d.list, refetch);
  $("#ex").onclick = () => exportCSV(f);
  $("#rep").onclick = () => replaceSheet(f, refetch);
}
/* 批量改名字：名字里的某几个字统一换掉。按当前选的年份、分类、收支来改；先数一下有几笔、给几个例子，点确认才改 */
function replaceSheet(f, after) {
  const scope = [f.y ? f.y + " 年" : "", f.c ? `「${esc(f.c)}」分类` : "", f.k === "out" ? "支出" : f.k === "in" ? "收入" : ""].filter(Boolean).join("、");
  sheet("批量改名字", `<div class="lbl">名字里有这几个字</div><input class="field" id="rf" maxlength="40" placeholder="比如：阿波" value="${esc((f.q || "").trim())}">
    <div class="lbl">换成</div><input class="field" id="rt" maxlength="40" placeholder="想要的名字；空着就是把这几个字去掉">
    <div class="help" style="margin-top:6px">${scope ? `只改${scope}的账（上面筛选选的）。` : "所有年份、所有分类都会改。"}只改名字，金额、分类、备注不动。</div>
    <div id="rv"></div><button class="btn pri" id="rn">先看看会改几笔</button>`, (m, close) => {
    const btn = m.querySelector("#rn"), rv = m.querySelector("#rv");
    let ready = null;
    const val = () => ({ from: m.querySelector("#rf").value.trim(), to: m.querySelector("#rt").value.trim(), y: f.y, c: f.c, k: f.k });
    m.querySelectorAll("input").forEach(i => i.oninput = () => { ready = null; rv.innerHTML = ""; btn.textContent = "先看看会改几笔"; btn.classList.remove("del"); });
    btn.onclick = async () => {
      const v = val();
      if (!v.from) return toast("先填要找的字", true);
      if (v.from === v.to) return toast("换成的和原来一样", true);
      btn.disabled = true;
      try {
        if (!ready) {
          const j = await api(UB + "/replace", v);
          if (!j.n) { rv.innerHTML = `<div class="s13" style="margin:10px 2px">没有名字里带「${esc(v.from)}」的账</div>`; return; }
          rv.innerHTML = `<div class="s13" style="margin:10px 2px 4px">有 <b>${j.n}</b> 笔会改，比如：</div><div class="kv">${j.samples.map(x => `<div class="row"><span>${esc(x.from)} → <b>${esc(x.to || "（用分类名）")}</b></span><span class="s12">${x.n} 笔</span></div>`).join("")}</div>`;
          ready = j.n; btn.textContent = `确认改这 ${j.n} 笔`;
        } else {
          const j = await api(UB + "/replace", { ...v, commit: 1 });
          dropCache(); if (j.list) S.list = j.list;
          close(); toast(`改好了 ${j.n} 笔`);
          if (f.q && f.q.trim() === v.from) f.q = v.to;
          after();
        }
      } catch (e) { fail(e); } finally { btn.disabled = false; }
    };
  });
}
async function exportCSV(f) {
  let j;
  try { j = await api(UB + "/all", { ...f, full: 1 }); } catch (e) { return fail(e); }
  if (!j.list.length) return toast("没有可导出的", true);
  const q = s => /[",\n]/.test(s) ? `"${String(s).replace(/"/g, '""')}"` : s;
  const rows = [["日期", "时间", "收支", "分类", "名称", "金额", "备注"]].concat(j.list.map(e => [e.d, e.t, e.k === "in" ? "收入" : "支出", e.c, e.n, (e.a / 100).toFixed(2), e.m || ""]));
  const csv = "\uFEFF" + rows.map(r => r.map(x => q(String(x))).join(",")).join("\r\n");
  const name = `记账本_${f.y || "全部"}${f.c ? "_" + f.c : ""}_${localParts(Date.now()).ymd}.csv`;
  const file = new File([csv], name, { type: "text/csv" });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: name }); return; } catch (e) { if (e.name === "AbortError") return; }
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(file); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  toast(`已导出 ${j.list.length} 笔`);
}

/* ---------- 设置：预算、分类、记住的改法 ---------- */
function renderSet() {
  const outs = catsOf("out"), ins = catsOf("in"), rules = Object.entries(S.rules || {});
  const grid = (arr, k) => `<div class="catgrid">${arr.map(c => `<button data-c="${esc(c)}" data-k="${k}">${icHtml(c, 46)}${esc(c)}</button>`).join("")}<button class="add" data-add="${k}"><b>＋</b>加一个</button></div>`;
  app.innerHTML = `
    <div class="hdr"><button class="back" id="bk">‹ 返回</button><h1>设置</h1><span style="width:48px"></span></div>
    <div class="card"><b>主题</b><div class="s12" style="margin:2px 0 10px">点一下马上换，每台手机都会跟着变</div>
      <div class="themes">${THEMES.map(([k, n, bg, ac, l]) => `<button data-th="${k}" class="${theme() === k ? "on" : ""}"><b style="background:${l === "c" ? `linear-gradient(150deg,${bg},${ac})` : bg}"><i style="background:${l === "c" ? "#fff" : ac}"></i><i style="background:${l === "c" ? "rgba(255,255,255,.5)" : ac};opacity:.45"></i><em>${l === "b" ? (k === "f" ? "🌸" : "🍜") : svgOf(CICON["餐饮"], l === "c" ? "#fff" : ac, 18)}</em></b>${n}</button>`).join("")}</div></div>
    <div class="card"><div class="row"><b>每月预算</b><span class="s13">${S.budget ? "¥" + yuan(S.budget) : "没设"}</span></div>
      <div class="row2" style="margin-top:8px"><input class="field" id="bd" inputmode="numeric" placeholder="比如 5000，不想设就空着" value="${S.budget ? S.budget / 100 : ""}"><button class="btn pri" id="bds" style="flex:0 0 90px;margin:0;height:46px">保存</button></div></div>
    <div class="card"><b>支出分类</b><div class="s12" style="margin:2px 0 12px">点一个可以改名或删掉</div>${grid(outs, "out")}
      <div style="margin-top:16px"><b>收入分类</b></div><div style="margin-top:10px">${grid(ins, "in")}</div></div>
    <div class="card"><b>记住的改法</b><div class="s12" style="margin:2px 0 8px">你改过一笔的分类，就记下来，以后同样的名字自动这样分。名字里要是还写了更具体的字，按更具体的分：比如「美团 → 买菜」，记「美团外卖」还是算餐饮。不对就删掉。</div>
      ${rules.length ? `<div class="kv">${rules.map(([k, c]) => `<div class="row"><span>「${esc(k)}」→ ${esc(c)}</span><button class="link" data-rk="${esc(k)}">删掉</button></div>`).join("")}</div>` : '<div class="s13">还没有。在账单上点一笔改分类，就会记到这里</div>'}</div>
    <div class="card" style="padding:4px 18px">
      <div class="it" id="gimp"><div class="ic" style="background:#FFF1E6;color:#C25E14">⇩</div><div class="tx"><div class="nm">导入账单</div><div class="sb">支付宝、微信导出的账单，或别的记账软件的表格</div></div><span class="s13">›</span></div>
      <div class="it" id="gsc"><div class="ic" style="background:#ECECFB;color:#5B5BD6">⌘</div><div class="tx"><div class="nm">快捷指令 / Siri / 截图记账 / 备份</div><div class="sb">说一句就记上；轻点背面截图记账；每周自动备份到手机</div></div><span class="s13">›</span></div>
      <div class="it" id="gpw"><div class="ic" style="background:#EEF0F4;color:#5B6080">🔑</div><div class="tx"><div class="nm">改密码</div></div><span class="s13">›</span></div>
      <div class="it" id="glo"><div class="ic" style="background:#FDECEC;color:#C0392B">⎋</div><div class="tx"><div class="nm">退出登录</div><div class="sb">这台手机上要重新输密码才能看</div></div></div>
    </div>
    <div class="s12" style="text-align:center;margin:16px 0">记账本 ${esc(window.APPV)} · 账只有你自己能看，管理员也看不到</div>`;
  $("#bk").onclick = () => go("home");
  const saveSet = async (data, msg) => {
    try { const j = await api(UB + "/settings", data); Object.assign(S, j); delete S.ok; toast(msg || "已保存"); renderSet(); } catch (e) { fail(e); }
  };
  app.querySelectorAll("[data-th]").forEach(b => b.onclick = async () => {
    const t = b.dataset.th; if (t === theme()) return;
    S.theme = t; store("jz_theme", t); applyTheme(t); renderSet(); toast("换好了，回首页看看");
    try { await api(UB + "/settings", { theme: t }); } catch (e) { fail(e); }
  });
  $("#bds").onclick = () => saveSet({ budget: Math.round((parseFloat($("#bd").value) || 0) * 100) }, "预算已保存");
  app.querySelectorAll(".catgrid [data-c]").forEach(b => b.onclick = () => {
    const c = b.dataset.c, k = b.dataset.k;
    sheet(`分类「${esc(c)}」`, `<div class="lbl">改名（以前的账也会跟着改）</div><input class="field" id="cn" value="${esc(c)}" maxlength="8"><button class="btn pri" id="cs">改名</button><button class="btn del" id="cd">删掉这个分类</button><div class="help">删掉后，以前记在「${esc(c)}」的账还在，只是以后选不到它。</div>`, (m, close) => {
      m.querySelector("#cs").onclick = () => {
        const n = m.querySelector("#cn").value.trim();
        if (!n || n === c) return close();
        if (S.cats.some(x => x.n === n && x.k === k)) return toast("已经有这个分类了", true);
        close(); saveSet({ cats: S.cats.map(x => x.n === c && x.k === k ? { n, k } : x), rename: { from: c, to: n, k } }, "已改名");
      };
      m.querySelector("#cd").onclick = () => { close(); saveSet({ cats: S.cats.filter(x => !(x.n === c && x.k === k)) }, "已删掉"); };
    });
  });
  app.querySelectorAll(".catgrid [data-add]").forEach(b => b.onclick = () => {
    const k = b.dataset.add;
    const n = (prompt(k === "in" ? "新的收入分类叫什么？（最多 8 个字）" : "新的支出分类叫什么？（最多 8 个字，比如：宠物）") || "").trim().slice(0, 8);
    if (!n) return;
    if (S.cats.some(x => x.n === n && x.k === k)) return toast("已经有这个分类了", true);
    saveSet({ cats: [...S.cats, { n, k }] }, "加好了");
  });
  app.querySelectorAll("[data-rk]").forEach(b => b.onclick = () => { const r = { ...S.rules }; delete r[b.dataset.rk]; saveSet({ rules: r }, "已删掉"); });
  $("#gimp").onclick = () => go("import");
  $("#gsc").onclick = () => go("short");
  $("#gpw").onclick = () => sheet("改密码", `<input class="field" id="np" type="password" placeholder="新密码，至少 4 位" autocomplete="new-password"><button class="btn pri" id="ok">保存</button><div class="help" style="margin-top:8px">改了以后，别的手机上要用新密码重新登录。</div>`, (m, close) => {
    m.querySelector("#ok").onclick = async () => { try { await api(UB + "/pass", { pass: m.querySelector("#np").value }); close(); toast("密码已改"); } catch (e) { fail(e); } };
  });
  $("#glo").onclick = async () => { if (!confirm("退出登录？")) return; await api("/api/ulogout", {}).catch(() => {}); dropLast(); location.reload(); };
}

/* ---------- 导入账单 ---------- */
const SRC = [
  ["ali", "支付宝", "#E8EFFF", "#1677FF", "支", "CSV 文件"],
  ["wx", "微信", "#E5F6EE", "#07C160", "微", "Excel 文件"],
  ["other", "其它", "#EEF0F4", "#5B6080", "表", "CSV / Excel"],
];
const HOWTO = {
  ali: `<ol class="steps"><li>打开支付宝 → <b>我的</b> → <b>账单</b></li><li>右上角 <b>…</b> → <b>开具交易流水证明</b> → <b>用于个人对账</b></li><li>选时间范围，填邮箱，申请</li><li>邮件里的压缩包解压（密码在支付宝通知里），里面的 <b>.csv</b> 文件存到「文件」App</li><li>回到这里点下面的按钮，选这个文件</li></ol>`,
  wx: `<ol class="steps"><li>打开微信 → <b>我</b> → <b>服务</b> → <b>钱包</b> → <b>账单</b></li><li>右上角 <b>…</b> → <b>下载账单</b> → <b>用于个人对账</b></li><li>选时间，发到邮箱</li><li>邮件里的压缩包解压（密码在微信支付公众号里），里面的 <b>.xlsx</b> 文件存到「文件」App</li><li>回到这里点下面的按钮，选这个文件</li></ol>`,
  other: `<div class="help" style="margin:8px 0">鲨鱼记账、随手记、钱迹等记账软件导出的 CSV 或 Excel（.xlsx）都行，只要表头里有「日期/时间」和「金额」。记账本的分类和鲨鱼记账一样，原来的类别（买菜、餐饮、亲友…）按名字直接对上；这里没有的分类（比如你在鲨鱼里自己加的）会自动新建。本记账本「全部 → 导出」的表格也能导回来。<br>老的 .xls 格式要先用 Excel 或 Numbers 另存成 .xlsx。</div>`,
};
function renderImport() {
  V.src = V.src || "ali";
  const r = V.res;
  app.innerHTML = `
    <div class="hdr"><button class="back" id="bk">‹ 返回</button><h1>导入账单</h1><span style="width:48px"></span></div>
    <div class="src">${SRC.map(([k, n, bg, fg, g, sub]) => `<button data-s="${k}" class="${V.src === k ? "on" : ""}"><b style="background:${bg};color:${fg}">${g}</b>${n}<small>${sub}</small></button>`).join("")}</div>
    ${HOWTO[V.src]}
    <button class="btn acc" id="pick">${V.busy ? "⏳ 正在读…" : "选账单文件"}</button>
    ${r ? `<div class="card" style="margin-top:14px">
      <div class="row"><b>${esc(V.fname || "")}</b></div>
      <div class="s13" style="margin:4px 0 10px">${r.from ? `${r.from} 到 ${r.to}` : ""}</div>
      <div class="kv">
        <div class="row"><span>读到</span><b>${r.read + (V.refund || 0)} 笔</b></div>
        <div class="row"><span>要导入</span><b style="color:var(--acc)">${r.fresh} 笔</b></div>
        ${r.skip.dup ? `<div class="row"><span>已经记过的（同一天同金额）</span>${r.dups && r.dups.length ? `<button class="link" id="dupsw">跳过 ${r.skip.dup} · ${V.showDup ? "收起" : "看看"}</button>` : `<span>跳过 ${r.skip.dup}</span>`}</div>` : ""}
        ${r.skip.self ? `<div class="row"><span>转给自己 / 提现 / 理财，不算花钱</span><span>跳过 ${r.skip.self}</span></div>` : ""}
        ${V.refund ? `<div class="row"><span>退款（已从原来那笔里扣掉）</span><span>${V.refund}</span></div>` : ""}
        ${r.skip.bad ? `<div class="row"><span>失败 / 关闭的交易</span><span>跳过 ${r.skip.bad}</span></div>` : ""}
        <div class="row"><span>支出 / 收入</span><span>¥${yuan(r.out)} / ¥${yuan(r.inc)}</span></div>
      </div>
      ${V.showDup && r.dups && r.dups.length ? dupHtml(r) : ""}
      ${r.newCats && r.newCats.length ? `<div class="note">这些分类记账本里还没有，${r.dry ? "导入时会" : "已经"}新建：${r.newCats.map(c => esc(c.n) + (c.k === "in" ? "（收入）" : "")).join("、")}</div>` : ""}
      ${r.unknown ? `<div class="note">有 ${r.unknown} 个商家分不出类，导入时交给 AI 分；还分不出的放「其它」，标黄让你确认</div>` : ""}
      ${r.dry ? `${r.sample.length ? `<div class="lbl">前几笔看一下</div><div class="list">${r.sample.map(e => `<div class="it">${icHtml(e.c)}<div class="tx"><div class="nm">${esc(e.n)}</div><div class="sb">${esc(e.c)} · ${e.d} ${e.t}</div></div><div class="am${e.k === "in" ? " in" : ""}">${e.k === "in" ? "+" : "-"}${yuan(e.a)}</div></div>`).join("")}</div>` : ""}
        ${r.fresh ? `<button class="btn pri" id="doit">导入这 ${r.fresh} 笔</button>` : '<div class="note ok-note">没有新的账要导入</div>'}`
      : `<div class="note ok-note">✓ 导入好了 ${r.fresh} 笔</div><button class="btn pri" id="home">回首页看看</button>`}
    </div>` : ""}`;
  $("#bk").onclick = () => go("set");
  app.querySelectorAll("[data-s]").forEach(b => b.onclick = () => { V.src = b.dataset.s; renderImport(); });
  $("#pick").onclick = () => {
    if (V.busy) return;
    pickFile(".csv,.xlsx,.xls,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", readBill);
  };
  const dsw = $("#dupsw"); if (dsw) dsw.onclick = () => { V.showDup = !V.showDup; renderImport(); };
  const doit = $("#doit");
  if (doit) doit.onclick = async () => {
    doit.disabled = true; doit.textContent = "⏳ 正在导入（AI 在分类，可能要几十秒）…";
    try { V.res = await api(UB + "/import", { rows: V.rows, commit: 1 }); V.res.dry = false; V.rows = null; } catch (e) { fail(e); }
    renderImport();
  };
  const h = $("#home"); if (h) h.onclick = () => { go("home"); userLoad(true); };
}
// 跳过的重复：每对上面是文件里的那笔，下面是账本里已经有的那笔
function dupHtml(r) {
  const one = (e, tag) => `<div class="dpr"><span class="dtag">${tag}</span>${icHtml(e.c || "其它", 30)}<div class="tx"><div class="nm">${esc(e.n)}</div><div class="sb">${esc(e.c || "未分类")} · ${e.d}${e.t ? " " + e.t : ""}${e.m ? " · " + esc(e.m) : ""}${e.s ? srcTag(e) : ""}</div></div><div class="am${e.k === "in" ? " in" : ""}">${e.k === "in" ? "+" : "-"}${yuan(e.a)}</div></div>`;
  return `<div class="dups"><div class="s12" style="margin:2px 2px 8px">每组上面是文件里的，下面是记账本里已经有的。不是重复的话，导入后在首页手动补记一笔就行。</div>${r.dups.map(p => `<div class="dpair">${one(p.f, "文件")}${one(p.h, "已有")}</div>`).join("")}${r.skip.dup > r.dups.length ? `<div class="s12" style="text-align:center;margin-top:6px">只列了前 ${r.dups.length} 组，一共 ${r.skip.dup} 笔</div>` : ""}</div>`;
}
async function readBill(file) {
  V.busy = true; V.res = null; V.showDup = false; V.fname = file.name; renderImport();
  try {
    let table;
    if (/\.xlsx$/i.test(file.name)) table = await readXlsx(await file.arrayBuffer());
    else if (/\.xls$/i.test(file.name)) throw new Error("老的 .xls 格式读不了：用 Excel 或 Numbers 打开，另存为 .xlsx 或 .csv 再导入");
    else table = parseCSV(decodeText(await file.arrayBuffer()));
    const { rows, refund } = billRows(table);
    if (!rows.length) throw new Error("没在文件里找到账单（要有「时间」「金额」这样的表头）");
    V.rows = rows; V.refund = refund;
    V.res = await api(UB + "/import", { rows });
  } catch (e) { fail(e); }
  V.busy = false;
  renderImport();
}
// 支付宝的 CSV 是 GBK 编码，别的多半是 UTF-8
// 鲨鱼记账导出的 CSV 是 UTF-16（开头两个字节 FF FE），用制表符分列
function decodeText(buf) {
  const b = new Uint8Array(buf.slice ? buf.slice(0, 4) : buf);
  if (b[0] === 0xFF && b[1] === 0xFE) return new TextDecoder("utf-16le").decode(buf).replace(/^\uFEFF/, "");
  if (b[0] === 0xFE && b[1] === 0xFF) return new TextDecoder("utf-16be").decode(buf).replace(/^\uFEFF/, "");
  if (b.length >= 4 && b[1] === 0 && b[3] === 0 && b[0] && b[2]) return new TextDecoder("utf-16le").decode(buf);
  const u = new TextDecoder("utf-8").decode(buf);
  if (!u.includes("\uFFFD")) return u.replace(/^\uFEFF/, "");
  try { return new TextDecoder("gbk").decode(buf); } catch { return u; }
}
function parseCSV(s) {
  const first = (s.split(/\r?\n/).find(l => l.trim()) || "");
  const sep = (first.match(/\t/g) || []).length > (first.match(/,/g) || []).length ? "\t" : ",";
  const rows = []; let row = [], f = "", q = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === '"') { if (s[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; continue; }
    if (c === '"') q = true;
    else if (c === sep) { row.push(f); f = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && s[i + 1] === "\n") i++; row.push(f); rows.push(row); row = []; f = ""; }
    else f += c;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  return rows.map(r => r.map(x => x.trim().replace(/^\t+|\t+$/g, "")));
}
// 读 .xlsx（其实是个 zip 压缩包）：只取第一张表
async function readXlsx(buf) {
  const u8 = new Uint8Array(buf), dv = new DataView(buf);
  let eocd = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 70000); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error("这个 Excel 文件打不开");
  const n = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const files = {};
  for (let k = 0; k < n; k++) {
    const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true), nl = dv.getUint16(p + 28, true), el = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true), off = dv.getUint32(p + 42, true);
    const name = new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nl));
    files[name] = { method, csize, off };
    p += 46 + nl + el + cl;
  }
  const read = async name => {
    const f = files[name]; if (!f) return "";
    const lp = f.off, start = lp + 30 + dv.getUint16(lp + 26, true) + dv.getUint16(lp + 28, true);
    const data = u8.subarray(start, start + f.csize);
    if (f.method === 0) return new TextDecoder().decode(data);
    if (!window.DecompressionStream) throw new Error("这个浏览器读不了 Excel，请先另存为 CSV 再导入");
    const ds = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    return await new Response(ds).text();
  };
  const xml = s => new DOMParser().parseFromString(s, "application/xml");
  const ss = [];
  const sst = await read("xl/sharedStrings.xml");
  if (sst) for (const si of xml(sst).getElementsByTagName("si")) ss.push([...si.getElementsByTagName("t")].map(t => t.textContent).join(""));
  const sheetName = Object.keys(files).filter(x => /^xl\/worksheets\/sheet\d+\.xml$/.test(x)).sort()[0];
  if (!sheetName) throw new Error("Excel 里没找到表格");
  const doc = xml(await read(sheetName)), out = [];
  const colIdx = ref => { let c = 0; for (const ch of ref.replace(/\d+/g, "")) c = c * 26 + ch.charCodeAt(0) - 64; return c - 1; };
  for (const r of doc.getElementsByTagName("row")) {
    const row = [];
    for (const c of r.getElementsByTagName("c")) {
      const t = c.getAttribute("t"), v = c.getElementsByTagName("v")[0]?.textContent ?? "";
      let val = t === "s" ? ss[+v] ?? "" : t === "inlineStr" ? [...c.getElementsByTagName("t")].map(x => x.textContent).join("") : v;
      row[colIdx(c.getAttribute("r") || "A")] = String(val).trim();
    }
    out.push([...row].map(x => x ?? ""));
  }
  return out;
}
function parseTime(s) {
  s = String(s || "").trim();
  if (/^\d{5}(\.\d+)?$/.test(s)) { const t = new Date((parseFloat(s) - 25569) * DAY); const p = n => String(n).padStart(2, "0"); return { d: `${t.getUTCFullYear()}-${p(t.getUTCMonth() + 1)}-${p(t.getUTCDate())}`, t: /\.\d*[1-9]/.test(s) ? `${p(t.getUTCHours())}:${p(t.getUTCMinutes())}` : "" }; }
  const m = s.match(/(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?(?:[ T]+(\d{1,2}):(\d{2}))?/);
  if (!m) return null;
  const p = n => String(n).padStart(2, "0");
  return { d: `${m[1]}-${p(m[2])}-${p(m[3])}`, t: m[4] ? `${p(m[4])}:${m[5]}` : "" };
}
const money = s => { const v = parseFloat(String(s || "").replace(/[¥￥,\s元]/g, "")); return isNaN(v) ? NaN : v; };
// 把表格变成一笔一笔：自动找表头，认支付宝 / 微信 / 通用格式
function billRows(table) {
  let hi = -1, H = [];
  for (let i = 0; i < Math.min(table.length, 60); i++) {
    const r = table[i].map(x => String(x || "").replace(/\s/g, ""));
    if (r.some(x => /时间|日期/.test(x)) && r.some(x => /金额/.test(x))) { hi = i; H = r; break; }
  }
  if (hi < 0) return { rows: [], refund: 0 };
  const col = (...res) => { for (const re of res) { const i = H.findIndex(h => re.test(h)); if (i >= 0) return i; } return -1; };
  const C = {
    time: col(/^交易时间$/, /交易创建时间/, /付款时间/, /^时间$/, /日期/, /时间/),
    tm2: H.findIndex(h => /^时间$/.test(h)),
    amt: col(/^金额/, /金额/),
    io: col(/^收\/支$/, /收支/, /^类型$/),
    name: col(/交易对方/, /商户|商家/, /^名称$/, /对方/, /摘要/),
    memo: col(/商品说明/, /商品名称/, /^商品$/, /备注/, /说明/),
    cat: col(/交易分类/, /^分类$/, /类别/, /分类/),
    ty: col(/交易类型/),
    st: col(/交易状态/, /当前状态/, /状态/),
  };
  const isWx = H.includes("交易类型") && H.some(h => /当前状态/.test(h));
  const isAli = H.includes("交易分类") && H.includes("交易对方");
  const ownCat = !isWx && !isAli && C.cat >= 0;   // 记账软件（鲨鱼记账等）自己的分类：原样用，没有的新建
  const rows = [], refunds = [];
  for (const r of table.slice(hi + 1)) {
    const g = i => (i >= 0 ? String(r[i] ?? "").trim() : "");
    const tt = parseTime(g(C.time));
    if (!tt) continue;
    if (!tt.t && C.tm2 >= 0 && C.tm2 !== C.time) tt.t = (g(C.tm2).match(/\d{1,2}:\d{2}/) || [""])[0].padStart(5, "0");
    let a = money(g(C.amt)), io = g(C.io), st = g(C.st), ty = g(C.ty), memo = g(C.memo), name = g(C.name);
    if (isNaN(a) || a === 0) continue;
    let k = /收入/.test(io) ? "in" : /支出/.test(io) ? "out" : a < 0 ? "out" : "";
    a = Math.abs(a);
    const cat0 = g(C.cat);
    // 没有「商家/对方」这一列（鲨鱼记账等）：名字用备注，备注也没有就用它原来的类别
    const row = { d: tt.d, t: tt.t || "12:00", nt: tt.t ? 0 : 1, a, k: k || "out", n: name && name !== "/" ? name : memo && memo !== "/" ? memo : cat0 || "未命名", m: memo && memo !== "/" && memo !== name && (name && name !== "/") ? memo : "", ty };
    if (C.cat >= 0) { row.c = g(C.cat); row.ac = g(C.cat); if (ownCat) row.nc = 1; }
    if (/关闭|失败|撤销/.test(st)) { row.bad = 1; rows.push({ ...row, a: NaN }); continue; }
    // 退款：先收着，等会儿从原来那笔里扣
    // 鲨鱼记账等记账软件导出的表：每一笔都原样导入，备注里写了「退款」的收入也照样记成收入
    if (!ownCat && /退款/.test(st + ty + (k === "in" ? memo : "")) && (k === "in" || /^(不计收支|\/)?$/.test(io)) && !/已全额退款|已退款/.test(st)) { refunds.push(row); continue; }
    if (isWx && /已全额退款/.test(st)) { refunds.push({ ...row, full: 1 }); continue; }
    if (!k) { row.skip = 1; rows.push(row); continue; }   // 不计收支、「/」：转给自己、提现、理财
    if (isWx) { const pm = st.match(/已退款[（(]?[¥￥]?([\d.]+)/); if (pm) { row.a = Math.max(0, a - parseFloat(pm[1])); if (!row.a) { refunds.push({ ...row, full: 1 }); continue; } } }
    rows.push(row);
  }
  // 支付宝的退款是单独一行：找同一个商家、金额够的那笔支出扣掉
  let refund = 0;
  for (const f of refunds) {
    refund++;
    if (f.full) continue;
    const o = rows.filter(x => x.k === "out" && !x.skip && x.a >= f.a && x.n === f.n && x.d <= f.d).sort((x, y) => (y.d + y.t).localeCompare(x.d + x.t))[0];
    if (o) o.a = Math.round((o.a - f.a) * 100) / 100;
  }
  return { rows: rows.filter(x => !(x.a === 0 && !x.skip)).map(x => isNaN(x.a) ? { ...x, a: 0 } : x).slice(0, 5000), refund };
}

/* ---------- 快捷指令 ---------- */
async function renderShort() {
  if (!V.key) {
    app.innerHTML = `<button class="back" id="bk">‹ 返回</button><div class="boot">加载中…</div>`;
    $("#bk").onclick = () => go("set");
    try { V.key = (await api(UB + "/shortcut", { reset: false })).key; } catch (e) { return fail(e); }
    if (VIEW !== "short") return;
  }
  const url = location.origin + "/api/s/" + CODE, back = `webapp://${location.host}/u/${CODE}#refresh`;   // webapp:// 后面直接接域名，不能再带 https://，不然 iPhone 认不出是哪个网页
  app.innerHTML = `
    <div class="hdr"><button class="back" id="bk">‹ 返回</button><h1>快捷指令</h1><span style="width:48px"></span></div>
    <div class="help" style="margin-bottom:10px">在 iPhone「快捷指令」App 里建好，就能对 Siri 说「<b>记一笔</b>」直接记账，轻点手机背面两下截图记账，问 Siri「这个月花了多少」。</div>
    <div class="lbl">地址</div><div class="code"><code>${esc(url)}</code><button id="cu">复制</button></div>
    <div class="lbl">密钥（相当于密码，别发给别人）</div><div class="code"><code>${esc(V.key)}</code><button id="ck">复制</button></div>
    <div class="lbl">打开链接（记完跳回记账本并刷新）</div><div class="code"><code>${esc(back)}</code><button id="cb">复制</button></div>
    <div class="note">先在 Safari 里把记账本「添加到主屏幕」，打开链接才会跳到桌面上的记账本。<br>自己手打的话注意：<b>webapp://</b> 后面直接接域名，<b>不要再写 https://</b>，不然会打开别的主屏幕网页。</div>
    <h2>① 记一笔（Siri 说一句）</h2>
    <ol class="steps">
      <li>「快捷指令」App → 右上角 <b>＋</b> → 名字改成「<b>记一笔</b>」</li>
      <li>添加操作「<b>听写文本</b>」，语言选 中文（中国大陆）</li>
      <li>添加「<b>获取 URL 内容</b>」：URL 粘贴上面的<b>地址</b>；展开后方法选 <b>POST</b>，请求体选 <b>JSON</b>；加「文本」字段 键 <b>key</b> 值粘贴<b>密钥</b>；再加「文本」字段 键 <b>say</b>，值选「听写的文本」</li>
      <li>添加「<b>显示通知</b>」，内容选「URL 的内容」（想听 Siri 念就换「朗读文本」）</li>
      <li>添加「<b>打开 URL</b>」，粘贴上面的<b>打开链接</b>（带 #refresh 的那个）</li>
    </ol>
    <div class="help">说完就记上，然后自动打开记账本，新记的那笔会马上出现并闪一下。不想跳过去就不加最后这步。</div>
    <h2>② 截图记账（轻点背面）</h2>
    <ol class="steps">
      <li>新建快捷指令「<b>截图记账</b>」，添加「<b>截屏</b>」</li>
      <li>添加「<b>从图像中提取文本</b>」，图像选「截屏」（手机自己认字，一眨眼就好）</li>
      <li>添加「<b>调整图像大小</b>」，图像选「截屏」，宽度填 <b>720</b></li>
      <li>添加「<b>获取 URL 内容</b>」：URL 同上，方法 <b>POST</b>，请求体选 <b>表单</b>；加「文本」字段 <b>key</b> = 密钥；加「文本」字段 <b>ocr</b>，值选「从图像中提取的文本」；加「<b>文件</b>」字段 键 <b>image</b>，值选「调整大小后的图像」</li>
      <li>添加「<b>显示通知</b>」，内容选「URL 的内容」</li>
      <li>添加「<b>打开 URL</b>」，粘贴上面的<b>打开链接</b>（不想跳过去就不加）</li>
      <li>到 iPhone <b>设置 → 辅助功能 → 触控 → 轻点背面 → 轻点两下</b>，选「截图记账」</li>
    </ol>
    <div class="help">付完钱停在「支付成功」页面，轻点手机背面两下，就记好了。同一张图发两次不会重复记。<br>有 <b>ocr</b> 时先用文字拆，几秒就好；文字里认不出才用 image 看图（慢一些）。只想最快可以不加 image，旧的只发 image 的也照样能用。<br>想从相册里选截图或小票：在这个快捷指令的设置里打开「<b>在共享表单中显示</b>」，把第一步「截屏」换成「快捷指令输入」，以后在相册里点分享 → 截图记账。</div>
    <h2>③ 问花了多少</h2>
    <ol class="steps"><li>新建「<b>花了多少</b>」，和 ① 一样，但不要「听写文本」，say 直接填「<b>这个月花了多少</b>」</li><li>想问某一类：填「这个月餐饮花了多少」</li></ol>
    <div class="help">问花了多少只要听答案，最后用「朗读文本」或「显示结果」，不用打开记账本。</div>
    <h2>④ 每周自动备份到手机</h2>
    <ol class="steps">
      <li>「快捷指令」App 底部 <b>自动化</b> → 右上角 <b>＋</b> → <b>特定时间</b>，比如每周日 22:00，选「<b>立即运行</b>」</li>
      <li>添加「<b>获取 URL 内容</b>」：URL 同上，方法 <b>POST</b>，请求体选 <b>表单</b>；加「文本」字段 <b>key</b> = 密钥；再加「文本」字段 <b>backup</b>，值填 <b>1</b></li>
      <li>添加「<b>存储文件</b>」，文件选「URL 的内容」；关掉「询问存储位置」，位置选 <b>iCloud 云盘</b>，子路径填 <b>记账本备份/</b> 再插入变量「<b>当前日期</b>」，后面写 <b>.csv</b></li>
    </ol>
    <div class="help">到点手机自己把整本账存一份到「文件」App 的 iCloud 云盘 → 记账本备份，一周一个文件。这个表格 Excel、Numbers 能打开，也能在「导入账单 → 其它」里导回来（导回来会自动跳过已有的）。</div>
    <button class="btn out" id="rs">换一个新密钥（旧的快捷指令会失效）</button>`;
  $("#bk").onclick = () => go("set");
  $("#cu").onclick = () => copy(url, "地址");
  $("#ck").onclick = () => copy(V.key, "密钥");
  $("#cb").onclick = () => copy(back, "链接");
  $("#rs").onclick = async () => {
    if (!confirm("换了以后，之前建的快捷指令要把密钥改成新的才能用。确定？")) return;
    try { V.key = (await api(UB + "/shortcut", { reset: true })).key; toast("已换新密钥"); renderShort(); } catch (e) { fail(e); }
  };
}

/* ---------- 刷新：回到页面、快捷指令 #refresh、页面开着时每 15 秒、下拉 ---------- */
let LASTLOAD = Date.now();
function backRefresh() {
  if (document.hidden || MODE !== "user" || !S || Date.now() - LASTLOAD < 2000) return;
  LASTLOAD = Date.now();
  pollOnce();
}
document.addEventListener("visibilitychange", backRefresh);
addEventListener("focus", backRefresh);
addEventListener("pageshow", e => { if (e.persisted) backRefresh(); });
async function pollOnce() {
  if (MODE !== "user" || document.hidden || !S || busy()) return;
  let j;
  try { j = await api(UB + "?poll=1"); } catch { return; }
  if (j.v && window.APPV && j.v !== window.APPV && freshReload()) return;
  const said = showLast(j);
  // 快捷指令截图记的账：服务器标了「刚识别」，就算这个月的账没变（记到了别的月份）也要重画，排到最上面加红框
  const frAt = x => x && x.fresh && x.fresh.at || 0;
  if (busy() || (JSON.stringify(j.list) === JSON.stringify(S.list) && frAt(j) === frAt(S))) return;
  const old = new Set(S.list.map(e => e.id)), added = j.list.filter(e => !old.has(e.id));
  if (JSON.stringify(j.months || {}) !== JSON.stringify(S.months || {}) || added.length || frAt(j) !== frAt(S)) dropCache();
  S = j;
  pinSync();
  if (VIEW === "home") { window.__hl = added.map(e => e.id); render(); }
  else if (VIEW === "month" && V.data && V.data.ym === j.ym) { V.data = null; render(); }
  if (added.length && !said) toast(`✓ 新记了 ${added.length === 1 ? `${added[0].n} ¥${yuan(added[0].a)}` : added.length + " 笔"}`);
}
setInterval(pollOnce, 15000);
let BURST = [];
function burst() { BURST.forEach(clearTimeout); BURST = [2000, 5000, 9000, 14000, 22000, 35000, 50000, 70000].map(t => setTimeout(pollOnce, t)); }
addEventListener("blur", burst);
addEventListener("focus", burst);
document.addEventListener("visibilitychange", () => { if (!document.hidden) burst(); });
function hashRefresh() {
  if (!/^#refresh/i.test(location.hash)) return;
  history.replaceState(null, "", location.pathname + location.search);
  if (MODE === "user" && S) {
    LASTLOAD = Date.now();
    document.querySelectorAll(".mask").forEach(m => m.remove());
    if (VIEW !== "home") { VIEW = "home"; V = {}; scrollTo(0, 0); render(); }
    pollOnce(); burst();
  }
}
addEventListener("hashchange", hashRefresh);
(function pullToRefresh() {
  let y0 = null, dy = 0, el = null;
  const ok = e => !(REC || document.querySelector(".mask")) && (document.scrollingElement || document.documentElement).scrollTop <= 0 && !e.target.closest("textarea,input,select,.dock");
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
    const goR = Math.min(dy * 0.5, 90) >= 60;
    y0 = null;
    if (!el) return;
    if (goR) { el.textContent = "刷新中…"; setTimeout(() => location.reload(), 150); }
    else { el.style.opacity = 0; el.style.transform = "translateX(-50%) translateY(0)"; }
  });
})();

/* ======================= 管理页：只管人、推送、AI，看不到任何人的账 ======================= */
let A = null;
async function adminLoad() {
  try { A = await api("/api/admin/state"); renderAdmin(); } catch (e) { fail(e); }
}
function adminLogin() {
  app.innerHTML = `<div class="login"><img class="ic" src="/icon180.png" alt=""><h1>记账本 · 管理</h1><div class="s13">输入管理密码</div>
    <input class="field" id="pw" type="password" placeholder="管理密码" autocomplete="current-password"><button class="btn pri" id="go">登录</button></div>`;
  const goL = async () => { try { await api("/api/admin/login", { pass: $("#pw").value }); adminLoad(); } catch (e) { toast(e.message, true); } };
  $("#go").onclick = goL;
  $("#pw").onkeydown = e => { if (e.key === "Enter") goL(); };
}
async function act(path, data, okMsg, close) {
  try { const j = await api("/api/admin/" + path, data); okMsg && toast(okMsg); close && close(); await adminLoad(); return j; } catch (e) { fail(e); }
}
const linkOf = u => `${location.origin}/u/${u.code}`;
const pushName = p => !p ? "没设" : p.type === "wxapp" ? `企业微信 · ${(A.apps.find(x => x.id === p.app) || {}).name || "应用已删"}${p.user && p.user !== "@all" ? " · " + p.user : ""}` : p.type === "wxbot" ? `群机器人 · ${(A.bots.find(x => x.id === p.bot) || {}).name || "已删"}` : p.type === "bark" ? "Bark" : "PushPlus";
function useHtml(U) {
  const rows = [["quick", "程序直接认（不花钱）"], ["deepseek", "DeepSeek"], ["zhipu", "智谱 文字"], ["vision", "智谱 看图"], ["cf", "Cloudflare AI"], ["asr_zhipu", "智谱 听写"], ["asr_cf", "Cloudflare 听写"], ["import", "导入笔数"]];
  const cell = e => !e ? "—" : `${e.n}${e.tok ? `<br><span>${e.tok > 9999 ? Math.round(e.tok / 1000) + "k" : e.tok} tok</span>` : ""}${e.sec ? `<br><span>${Math.round(e.sec / 6) / 10} 分钟</span>` : ""}`;
  const any = rows.filter(([k]) => U.d30[k]);
  if (!any.length) return '<div class="s13">还没用过</div>';
  return `<table class="usetb"><tr><th></th><td><b>今天</b></td><td><b>7 天</b></td><td><b>30 天</b></td></tr>${any.map(([k, n]) => `<tr><th>${n}</th><td>${cell(U.today[k])}</td><td>${cell(U.d7[k])}</td><td>${cell(U.d30[k])}</td></tr>`).join("")}</table>
    ${U.last ? `<div class="s12" style="margin-top:6px">最近一次用：${esc(U.last.model)}${U.last.ms ? ` · ${(U.last.ms / 1000).toFixed(1)} 秒` : ""}</div>` : ""}`;
}
function renderAdmin() {
  const a = A, ai = a.ai;
  const order = [["deepseek", "DeepSeek", ai.hasDs], ["zhipu", "智谱", ai.hasZhipu], ["cf", "Cloudflare", ai.bound]];
  app.innerHTML = `
    <div class="top"><div class="kicker">记账本 ${esc(a.version)} · 管理</div><button class="link" id="lo">退出</button></div>
    <h1>管理</h1>
    <div class="note ok-note">🔒 每个人的账只有他自己（用他的密码）能看，这里只显示记了多少笔。</div>
    <h2>用的人<small>${a.users.length} 人</small></h2>
    <div class="card" style="padding:4px 18px">${a.users.map(u => `<div class="uitem" data-id="${u.id}">
      <div class="row"><b>${esc(u.name)}</b><span class="s13">记了 ${u.count} 笔</span></div>
      <div class="s12">月报推送：${esc(pushName(u.push))}${u.push && !u.report ? "（已关）" : ""}</div>
      ${accRow(u.last)}
      ${u.lock ? `<div class="lockrow"><span>🔒 密码输错太多次，锁着（还剩 ${u.lock.min} 分钟）</span><button class="link" data-a="unlock">解锁</button></div>` : ""}
      <div class="acts"><button data-a="link">复制链接</button><button data-a="push">月报推送</button><button data-a="pass">改密码</button><button data-a="more">更多</button></div>
    </div>`).join("") || '<div class="empty">还没有人，点下面加一个</div>'}</div>
    <button class="btn acc" id="addu">＋ 加一个人</button>
    <h2>登录提醒</h2>
    <div class="card"><div class="help" style="margin-top:0">有人在<b>陌生设备</b>上打开账本、或 1 小时内输错 3 次密码，就推送给你。设成可信的设备不推。</div>
      <div class="row" style="margin-top:10px"><span>推送到</span><span class="s13">${esc(pushName(a.alert))}</span></div>
      <div class="row2"><button class="btn out" id="alset">${a.alert ? "改推送方式" : "设置推送"}</button>${a.alert ? '<button class="btn out" id="altest">发条测试</button>' : ""}</div></div>
    <h2>AI</h2>
    <div class="card">
      <div class="kv">
        ${order.map(([k, n, on]) => `<div class="row"><span>${n}${ai.first === k ? " <span class='qtag' style='background:var(--acc2);color:var(--acc)'>先用</span>" : ""}</span><span class="s13">${on ? "✓ 已开" : "没开"}</span></div>`).join("")}
      </div>
      <div class="s12" style="margin-top:8px">「午饭 25」这种程序自己认，不花钱；一句话几笔、导入分类、月报小结才用 AI。截图识别要智谱。</div>
      <button class="btn out" id="aiset">设置 AI</button>
      <div class="row2"><button class="btn out" id="aitest">试一句</button>${ai.hasDs ? '<button class="btn out" id="bal">DeepSeek 余额</button>' : ""}</div>
    </div>
    <h2>用量</h2><div class="card">${useHtml(a.usage)}</div>
<h2>设置搬家</h2>
    <div class="card"><div class="help" style="margin-top:0">企业微信应用、群机器人和 AI Key（DeepSeek、智谱）在「定时提醒」和「记账本」之间一键搬过去，不用再填一遍。</div>
      <div class="row2"><button class="btn out" id="mvx">导出设置</button><button class="btn pri" id="mvm">导入设置</button></div></div>
    <h2>企业微信应用<small>用来推月报</small></h2>
    <div class="card" style="padding:4px 18px">${a.apps.map(x => `<div class="uitem"><div class="row"><b>${esc(x.name)}</b><button class="link" data-app="${x.id}">改</button></div><div class="s12">${esc(x.corpid)} · ${esc(x.agentid)}</div></div>`).join("") || '<div class="s13" style="padding:12px 0">还没有。也可以用 Bark 或 PushPlus 推</div>'}</div>
    <button class="btn out" id="adda">＋ 加企业微信应用</button>
    <h2>企业微信群机器人<small>月报也能发到群里</small></h2>
    <div class="card" style="padding:4px 18px">${a.bots.map(x => `<div class="uitem"><div class="row"><b>${esc(x.name)}</b><button class="link" data-bot="${x.id}">改</button></div><div class="s12">key ${esc(x.key)}${x.used.length ? ` · ${esc(x.used.join("、"))} 在用` : ""}</div></div>`).join("") || '<div class="s13" style="padding:12px 0">还没有</div>'}</div>
    <button class="btn out" id="addb">＋ 加群机器人</button>
    <h2>月报</h2>
    <div class="card"><div class="help">每月 1 号早上 9 点给设了推送的人发上个月账单小结；1 月 1 号再加上去年的年度小结。（要在 Worker 里加 Cron 触发器 <b>0 1 * * *</b>）</div>
      ${a.lastReport ? `<div class="s12" style="margin-top:8px">上次发送：${new Date(a.lastReport.at).toLocaleString("zh-CN")}（${esc(a.lastReport.ym)}）<br>${a.lastReport.log.map(l => `${esc(l.u)} ${l.ok ? "✓" : "✗ " + esc(l.err)}`).join("<br>") || "没人设推送"}</div>` : ""}</div>`;
  $("#lo").onclick = async () => { await api("/api/logout", {}).catch(() => {}); location.reload(); };
  $("#addu").onclick = () => sheet("加一个人", `<div class="lbl">名字</div><input class="field" id="un" placeholder="比如：老婆"><div class="lbl">密码（他打开账本要输，至少 4 位）</div><input class="field" id="up" type="text" autocomplete="off"><div class="help" style="margin-top:6px">账本是私人的，所以一定要设密码。建好后把链接和密码发给他，他自己可以改密码。</div><button class="btn pri" id="ok">建好</button>`, (m, close) => {
    m.querySelector("#ok").onclick = () => act("user", { name: m.querySelector("#un").value, pass: m.querySelector("#up").value }, "建好了，点「复制链接」发给他", close);
  });
  app.querySelectorAll(".uitem[data-id]").forEach(el => {
    const u = a.users.find(x => x.id === el.dataset.id);
    el.querySelectorAll("[data-a]").forEach(b => b.onclick = () => ({ link: () => copy(linkOf(u), "链接"), push: () => pushSheet(u), pass: () => passSheet(u), more: () => moreSheet(u), acc: () => accSheet(u), unlock: () => act("unlock", { id: u.id }, `已解锁，${u.name} 现在可以重新输密码了`) })[b.dataset.a]());
  });
  $("#alset").onclick = alertSheet;
  const alt = $("#altest"); if (alt) alt.onclick = () => act("alerttest", {}, "发出去了，看看收到没有");
  $("#aiset").onclick = aiSheet;
  $("#aitest").onclick = () => sheet("试一句", `<input class="field" id="ts" value="早上包子八块，打车二十三，晚上吃火锅两百一"><button class="btn pri" id="ok">试</button><div id="tr" class="help" style="margin-top:10px"></div>`, m => {
    m.querySelector("#ok").onclick = async ev => {
      ev.target.disabled = true; m.querySelector("#tr").textContent = "⏳ …";
      try { const j = await api("/api/admin/aitest", { say: m.querySelector("#ts").value }); m.querySelector("#tr").innerHTML = `用的：${esc(j.model)} · ${(j.ms / 1000).toFixed(1)} 秒<br>` + j.items.map(e => `${esc(e.c)} · ${esc(e.n)} ¥${yuan(e.a)}${e.t ? " " + e.t : ""}`).join("<br>"); }
      catch (e) { m.querySelector("#tr").textContent = "✗ " + e.message; }
      ev.target.disabled = false;
    };
  });
  const bal = $("#bal"); if (bal) bal.onclick = async () => { try { const j = await api("/api/admin/dsbal", {}); toast(`DeepSeek 余额 ¥${j.bal.total}${+j.bal.granted ? `（赠送 ¥${j.bal.granted}）` : ""}${j.bal.ok ? "" : "\n余额不足，用不了"}`, !j.bal.ok); } catch (e) { fail(e); } };
  $("#adda").onclick = () => appSheet({});
  $("#addb").onclick = () => botSheet(null);
  app.querySelectorAll("[data-bot]").forEach(b => b.onclick = () => botSheet(a.bots.find(x => x.id === b.dataset.bot)));
  $("#mvx").onclick = moveExport;
  $("#mvm").onclick = moveImport;
  app.querySelectorAll("[data-app]").forEach(b => b.onclick = () => appSheet(a.apps.find(x => x.id === b.dataset.app)));
}
function passSheet(u) {
  sheet(`${esc(u.name)} 的密码`, `<input class="field" id="np" type="text" placeholder="新密码，至少 4 位" autocomplete="off"><div class="help" style="margin-top:6px">他忘了密码时用。改了以后他所有手机都要用新密码重新登录；输错被锁着的也会一起解锁。</div><button class="btn pri" id="ok">保存</button>`, (m, close) => {
    m.querySelector("#ok").onclick = () => act("pass", { id: u.id, pass: m.querySelector("#np").value }, "密码已改，告诉他新密码", close);
  });
}
function moreSheet(u) {
  sheet(esc(u.name), `<div class="lbl">名字</div><input class="field" id="nm" value="${esc(u.name)}"><button class="btn pri" id="rn">改名</button>
    <button class="btn out" id="rl">换一个新链接（旧链接和他的快捷指令失效）</button>
    <button class="btn del" id="dl">删除这个人和他的全部账</button>`, (m, close) => {
    m.querySelector("#rn").onclick = () => act("user", { id: u.id, name: m.querySelector("#nm").value }, "已改名", close);
    m.querySelector("#rl").onclick = () => confirm("换新链接后，旧链接打不开了，要把新链接发给他。确定？") && act("relink", { id: u.id }, "已换，记得把新链接发给他", close);
    m.querySelector("#dl").onclick = () => confirm(`删除「${u.name}」和他记的 ${u.count} 笔账？删了找不回来。`) && confirm("真的删？") && act("deluser", { id: u.id }, "已删除", close);
  });
}
// 选推送方式（月报和登录提醒共用）
function pushBody(t, p, extra) {
  return `
    <div class="chips" id="pt">${[["", "不推"], ["wxapp", "企业微信"], ["wxbot", "群机器人"], ["bark", "Bark"], ["pushplus", "PushPlus"]].map(([k, n]) => `<button data-t="${k}" class="${t === k ? "on" : ""}">${n}</button>`).join("")}</div>
    ${t === "wxapp" ? (A.apps.length ? `<div class="lbl">企业微信应用</div><select class="field" id="pa">${A.apps.map(x => `<option value="${x.id}"${p.app === x.id ? " selected" : ""}>${esc(x.name)}</option>`).join("")}</select><div class="help" style="margin-top:8px">会发给这个应用「可见范围」里的人，不用填成员账号。</div><details style="margin-top:8px"${p.user && p.user !== "@all" ? " open" : ""}><summary class="s13" style="cursor:pointer">只发给某几个人（一般不用）</summary><input class="field" id="pu" style="margin-top:8px" placeholder="成员账号，多个用 | 隔开；不填就是所有人" value="${esc(p.user && p.user !== "@all" ? p.user : "")}"></details>` : '<div class="note">先在管理页下面加一个企业微信应用</div>') : ""}
    ${t === "wxbot" ? (A.bots.length ? `<div class="lbl">发到哪个群</div><select class="field" id="pbt">${A.bots.map(x => `<option value="${x.id}"${p.bot === x.id ? " selected" : ""}>${esc(x.name)}</option>`).join("")}</select><div class="note">群里的人都能看到</div>` : '<div class="note">先在管理页下面加一个群机器人</div>') : ""}
    ${t === "bark" ? `<div class="lbl">Bark 地址（App 里复制，形如 https://api.day.app/xxxx）</div><input class="field" id="pb" value="" placeholder="${p.type === "bark" ? "已填写，不改就空着" : ""}">` : ""}
    ${t === "pushplus" ? `<div class="lbl">PushPlus token</div><input class="field" id="pp" value="" placeholder="${p.type === "pushplus" ? "已填写，不改就空着" : ""}">` : ""}
    ${extra || ""}`;
}
function pushData(m, t) {
  const q = s => m.querySelector(s)?.value || "";
  return { type: t, bot: q("#pbt"), app: q("#pa"), user: q("#pu"), url: q("#pb"), token: q("#pp") };
}
function pushSheet(u) {
  const p = u.push || { type: "" };
  const body = t => pushBody(t, p, `
    ${t ? `<label class="row" style="margin-top:12px;justify-content:flex-start;gap:8px"><input type="checkbox" id="rp"${u.report !== false ? " checked" : ""}> 每月 1 号推月报</label>` : ""}
    <button class="btn pri" id="ok">保存</button>
    ${u.push ? '<div class="row2"><button class="btn out" id="ts">发条测试</button><button class="btn out" id="rn">现在发上个月月报</button></div>' : ""}`);
  sheet(`${esc(u.name)} 的月报推送`, `<div id="pb0"></div>`, (m, close) => {
    let t = p.type || "";
    const draw = () => {
      m.querySelector("#pb0").innerHTML = body(t);
      m.querySelectorAll("[data-t]").forEach(b => b.onclick = () => { t = b.dataset.t; draw(); });
      m.querySelector("#ok").onclick = () => act("push", { id: u.id, ...pushData(m, t), report: m.querySelector("#rp") ? m.querySelector("#rp").checked : true }, "已保存", close);
      const ts = m.querySelector("#ts"); if (ts) ts.onclick = () => act("pushtest", { id: u.id }, "发出去了，看看收到没有");
      const rn = m.querySelector("#rn"); if (rn) rn.onclick = () => act("reportnow", { id: u.id }, "月报发出去了");
    };
    draw();
  });
}
function alertSheet() {
  const p = A.alert || { type: "" };
  sheet("登录提醒推送到哪", `<div class="help" style="margin:-4px 0 10px">有人在陌生设备上打开账本、或连续输错密码时推送给你。一般选你自己收月报的那个。</div><div id="pb0"></div>`, (m, close) => {
    let t = p.type || "";
    const draw = () => {
      m.querySelector("#pb0").innerHTML = pushBody(t, p, `<button class="btn pri" id="ok">保存</button>`);
      m.querySelectorAll("[data-t]").forEach(b => b.onclick = () => { t = b.dataset.t; draw(); });
      m.querySelector("#ok").onclick = () => act("alert", pushData(m, t), t ? "已保存，可以点「发条测试」试试" : "已关闭登录提醒", close);
    };
    draw();
  });
}
// 名字下面那一栏：最近一次用什么设备打开
function agoText(t) {
  const m = Math.floor((Date.now() - t) / 60000);
  if (m < 1) return "刚刚";
  if (m < 60) return m + " 分钟前";
  if (m < 1440) return Math.floor(m / 60) + " 小时前";
  const q = localParts(t);
  return m < 7 * 1440 ? Math.floor(m / 1440) + " 天前" : `${q.m}月${q.d}日`;
}
function accRow(l) {
  const txt = !l || !l.t ? "还没有打开记录" : `最近打开：${esc(l.os.split(" · ")[0])} · ${esc(l.br)} · ${esc(l.where)} · ${agoText(l.t)}`;
  const warn = l && l.bad ? `<span class="accbad">⚠️ ${l.bad} 次陌生设备</span>` : "";
  return `<button class="accrow" data-a="acc"><span class="acctx">📱 ${txt}${warn}</span><span>›</span></button>`;
}
async function accSheet(u) {
  let j;
  try { j = await api("/api/admin/access", { id: u.id }); } catch (e) { return fail(e); }
  const K = { open: "打开", login: "登录", fail: "❌ 密码错" };
  const when = t => { const q = localParts(t); return `${q.m}月${q.d}日 ${q.hm}`; };
  const rows = j.list.map((x, i) => `<div class="acci ${x.kind === "fail" ? "bad" : ""}">
      <div class="acct">${when(x.t)} · ${K[x.kind] || x.kind}${x.ok ? "" : ' <span class="acctag">陌生设备</span>'}</div>
      <div class="accd">${esc(x.os)} · ${esc(x.br)}${x.scr ? " · 屏幕 " + esc(x.scr) : ""}</div>
      <div class="accw">${esc(x.where)}${x.net ? " · " + esc(x.net) : ""} · ${esc(x.ip)}</div>
      ${x.ok || j.list.findIndex(y => y.dk === x.dk) !== i ? "" : `<button class="link" data-tr="${i}">是他的，设为可信设备</button>`}</div>`).join("");
  const trs = j.trust.map((x, i) => `<div class="acci"><div class="row"><div><div class="accd">${esc(x.os)}</div><div class="accw">屏幕 ${esc(x.dk.split("|")[1] || "不知道")}${x.last ? " · 最近 " + agoText(x.last) : ""}${x.auto ? " · 自动加的（他最常用的）" : ""}</div></div><button class="link" data-un="${i}">移除</button></div></div>`).join("");
  sheet(`${esc(u.name)} 的登录设备`, `
    ${A.alert ? "" : '<div class="note">还没设「登录提醒」的推送，陌生设备只记下来、不会推给你。在管理页「登录提醒」里设一下。</div>'}
    <div class="lbl" style="margin-top:0">可信设备（${j.trust.length}）</div>
    <div class="help" style="margin-bottom:4px">按「哪种设备 + 屏幕大小」认：系统升级、换浏览器、换网络都还算同一台；同型号的两台手机分不出来。</div>
    ${trs || '<div class="s13" style="padding:8px 0">还没有。他下次打开时，那台会自动当成可信设备。</div>'}
    <div class="lbl">最近打开</div>
    <div class="help" style="margin-bottom:4px">同一台设备、同一个网络 6 小时内只记一次。快捷指令记账不算打开。</div>
    ${rows || '<div class="s13" style="padding:8px 0">还没有记录。新版本部署之后，他再打开时才会开始记。</div>'}
    ${j.list.length ? `<button class="btn out" id="accc">清空打开记录（可信设备留着）</button>` : ""}`, (m, close) => {
    const again = () => { close(); accSheet(u); };
    m.querySelectorAll("[data-tr]").forEach(b => b.onclick = async () => { const x = j.list[+b.dataset.tr]; if (await act("trust", { id: u.id, dk: x.dk, on: true }, "已设为可信，这台以后不推了")) again(); });
    m.querySelectorAll("[data-un]").forEach(b => b.onclick = async () => { const x = j.trust[+b.dataset.un]; if (!confirm(`把「${x.os}」从可信设备里移除？以后它再打开会推送给你。`)) return; if (await act("trust", { id: u.id, dk: x.dk, on: false }, "已移除")) again(); });
    const c = m.querySelector("#accc");
    if (c) c.onclick = () => confirm("清空打开记录？可信设备不会删。") && act("accclear", { id: u.id }, "已清空", close);
  });
}
function botSheet(x) {
  sheet(x ? "改群机器人" : "加企业微信群机器人", `
    <div class="lbl">名字（自己看的）</div><input class="field" id="bn" value="${esc(x?.name || "")}" placeholder="比如：家里人的群">
    <div class="lbl">Webhook 地址</div><input class="field" id="bu" autocomplete="off" placeholder="${x ? `已填写（key ${esc(x.key)}），不改就空着` : "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=…"}">
    <div class="help" style="margin-top:6px">企业微信群 → 右上角 ··· → 消息推送（或「群机器人」）→ 添加 → 复制 Webhook 地址。注意：月报发到群里，群里的人都能看到账。</div>
    ${x ? '<button class="btn out" id="tst">往群里发条测试</button>' : ""}
    <button class="btn pri" id="ok">保存</button>${x ? '<button class="btn del" id="dl">删除</button>' : ""}`, (m, close) => {
    const q = s => m.querySelector(s).value;
    m.querySelector("#ok").onclick = () => act("bot", { id: x?.id, name: q("#bn"), url: q("#bu") }, "已保存", close);
    if (x) {
      m.querySelector("#tst").onclick = () => act("bottest", { id: x.id }, "发出去了，看看群里收到没有");
      m.querySelector("#dl").onclick = () => confirm(`删除「${x.name}」？`) && act("delbot", { id: x.id }, "已删除", close);
    }
  });
}
function appSheet(x) {
  sheet(x.id ? "改企业微信应用" : "加企业微信应用", `
    <div class="lbl">名字（自己看的）</div><input class="field" id="an" value="${esc(x.name || "记账本")}">
    <div class="lbl">企业ID（我的企业 → 企业信息，最下面）</div><input class="field" id="ac" value="${esc(x.corpid || "")}">
    <div class="lbl">AgentId（应用管理 → 点进应用）</div><input class="field" id="ag" value="${esc(x.agentid || "")}" inputmode="numeric">
    <div class="lbl">Secret</div><input class="field" id="as" value="${esc(x.secret || "")}" autocomplete="off">
    <div class="help" style="margin-top:6px">可以和「定时提醒」用同一个应用。Secret 存在服务器上，网页里不会再显示出来。</div>
    <button class="btn pri" id="ok">保存</button>${x.id ? '<button class="btn del" id="dl">删除</button>' : ""}`, (m, close) => {
    const q = s => m.querySelector(s).value;
    m.querySelector("#ok").onclick = () => act("app", { app: { id: x.id, name: q("#an"), corpid: q("#ac"), agentid: q("#ag"), secret: q("#as") } }, "已保存", close);
    const dl = m.querySelector("#dl"); if (dl) dl.onclick = () => confirm(`删除「${x.name}」？`) && act("delapp", { id: x.id }, "已删除", close);
  });
}
function aiSheet() {
  const ai = A.ai;
  sheet("设置 AI", `
    <div class="lbl">先用哪个</div>
    <select class="field" id="fi"><option value="">自动（DeepSeek → 智谱 → Cloudflare）</option><option value="deepseek"${ai.first === "deepseek" ? " selected" : ""}>DeepSeek</option><option value="zhipu"${ai.first === "zhipu" ? " selected" : ""}>智谱</option><option value="cf"${ai.first === "cf" ? " selected" : ""}>Cloudflare</option></select>
    <div class="lbl">DeepSeek API Key ${ai.hasDs ? "（已填，不改就空着）" : ""}</div><input class="field" id="dk" autocomplete="off" placeholder="${ai.hasDs ? "已填写" : "sk-…"}">
    ${ai.hasDs ? '<label class="row" style="justify-content:flex-start;gap:8px;margin-top:6px"><input type="checkbox" id="dc"> 删掉 DeepSeek Key</label>' : ""}
    <div class="lbl">DeepSeek 模型</div><input class="field" id="dm" value="${esc(ai.dsModel)}" placeholder="空着就用 deepseek-flash">
    <div class="lbl">智谱 API Key ${ai.hasZhipu ? "（已填，不改就空着）" : "（语音听写、截图识别要用）"}</div><input class="field" id="zk" autocomplete="off" placeholder="${ai.hasZhipu ? "已填写" : "可以和定时提醒用同一个"}">
    ${ai.hasZhipu ? '<label class="row" style="justify-content:flex-start;gap:8px;margin-top:6px"><input type="checkbox" id="zc"> 删掉智谱 Key</label>' : ""}
    <div class="row2"><div><div class="lbl">智谱文字模型</div><input class="field" id="zm" value="${esc(ai.zhipuModel)}" placeholder="glm-4-flash"></div><div><div class="lbl">智谱看图模型</div><input class="field" id="vm" value="${esc(ai.visionModel)}" placeholder="glm-4.6v-flash"></div></div>
    <div class="help" style="margin-top:6px">Cloudflare AI 不用填，在 Worker 绑定 Workers AI（变量名 AI）就有。${ai.bound ? "现在已经绑了。" : "现在还没绑。"}</div>
    <button class="btn pri" id="ok">保存</button>`, (m, close) => {
    const q = s => m.querySelector(s)?.value || "";
    m.querySelector("#ok").onclick = () => act("ai", { first: q("#fi"), dsKey: q("#dk"), dsModel: q("#dm"), zhipuKey: q("#zk"), zhipuModel: q("#zm"), visionModel: q("#vm"), clearDs: !!m.querySelector("#dc")?.checked, clearZhipu: !!m.querySelector("#zc")?.checked }, "已保存", close);
  });
}

/* ---------- 启动 ---------- */
if (MODE !== "admin") applyTheme(store("jz_theme") || "a");
if (MODE === "admin") adminLoad();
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
