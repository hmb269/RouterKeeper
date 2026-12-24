// 记账本 — Cloudflare Worker
// 部署：KV 绑定变量名 DB；机密 ADMIN_PASSWORD；Workers AI 绑定变量名 AI（可选）；Cron 触发器 "0 1 * * *"（每天北京时间 9 点，1 号发月报）
// 管理页 /admin ；每个人的账本 /u/<随机码>

const VERSION = "4.23";
const MAX_NAME = 40, MAX_MEMO = 200, MAX_AMT = 100000000; // 金额上限 100 万元（单位：分）
// 分类和鲨鱼记账一样（支出 43 个 + 「其它」兜底，收入 6 个），导入鲨鱼的账时名字能直接对上
const OUT_CATS = ["买菜", "餐饮", "花呗", "京东白条", "通讯", "服饰", "住房", "水电", "亲友", "礼金", "汽车", "加油", "交通", "党费", "水果", "零食", "居家", "购物", "日用", "液化气", "快递", "汽车用品", "医疗", "旅行", "运动", "娱乐", "学习", "办公", "美容", "孩子", "长辈", "社交", "烟酒", "数码", "书籍", "礼物", "彩票", "捐赠", "社团", "电器", "蔬菜", "维修", "酒水饮料", "其它"];
const IN_CATS = ["工资", "兼职", "理财", "礼金", "其它", "薅羊毛"];
const DEF_CATS = [...OUT_CATS.map(n => [n, "out"]), ...IN_CATS.map(n => [n, "in"])];
const CATV = 2;   // 分类版本：2 = 鲨鱼记账那套
// 老分类 → 新分类（升级时旧账、记住的改法、分类预算都跟着改名）
const OLD_MAP = { out: { 吃喝: "餐饮", 人情: "礼金", 话费网费: "通讯" }, in: { 红包转账: "礼金", 其它收入: "其它" } };
// 没有你自己的规则时，按这些字眼先分（AI 都不用叫）。从上往下，先对上的算
const KW = [
  ["液化气", /液化气|煤气罐|换气|燃气罐/],
  ["水电", /水费|电费|燃气费|燃气|天然气|暖气|水电|电网|国家电网|自来水/],
  ["加油", /加油|油费|中石化|中石油|壳牌|充电桩|充电费/],
  ["汽车用品", /车载|行车记录仪|脚垫|座套|雨刷|玻璃水|机油|车蜡|汽车用品/],
  ["汽车", /停车|过路费|高速费|洗车|保养|车险|年检|ETC|违章|罚款|车位|轮胎|4S/],
  ["交通", /打车|滴滴|出租|地铁|公交|高铁|火车|动车|机票|飞机|共享单车|哈啰|单车|车费|车票|大巴|顺风车|花小猪|曹操出行/],
  ["花呗", /花呗/],
  ["京东白条", /白条/],
  ["党费", /党费/],
  ["快递", /快递|顺丰|邮费|运费|寄件|中通|圆通|韵达|申通|EMS|邮政/],
  ["通讯", /话费|流量|宽带|手机费|网费|充值话费|移动|联通|电信/],
  ["彩票", /彩票|双色球|大乐透|刮刮乐|体彩|福彩/],
  ["捐赠", /捐款|捐赠|公益|慈善|水滴筹|轻松筹/],
  ["美容", /理发|剪发|美发|美甲|化妆品|护肤|面膜|口红|美容|洗发水/],
  ["日用", /纸巾|卫生纸|洗衣液|沐浴露|牙膏|牙刷|洗洁精|垃圾袋|日用|电池|灯泡/],
  ["烟酒", /香烟|烟草|买烟|包烟|条烟|白酒|啤酒|红酒|洋酒|黄酒|米酒|茅台|五粮液|二锅头/],
  ["酒水饮料", /饮料|可乐|雪碧|矿泉水|纯净水|果汁|奶茶|咖啡|瑞幸|星巴克|蜜雪|喜茶|茶颜|霸王茶姬|古茗|茶百道|酸奶|牛奶/],
  ["水果", /水果|苹果|香蕉|橙|橘|葡萄|西瓜|草莓|芒果|榴莲|车厘子|樱桃|梨|桃|荔枝|龙眼|柚/],
  ["零食", /零食|薯片|饼干|糖|巧克力|坚果|瓜子|辣条|面包|蛋糕|甜品|冰淇淋|雪糕|良品铺子|三只松鼠|百草味|好想你/],
  ["蔬菜", /蔬菜|青菜|白菜|生菜|菠菜|土豆|番茄|西红柿|黄瓜|萝卜|茄子|豆角|芹菜|韭菜|葱|姜|蒜/],
  ["买菜", /买菜|菜市场|菜场|猪肉|牛肉|羊肉|鸡肉|鸡蛋|鲜鱼|活虾|大米|面粉|食用油|生鲜|朴朴|叮咚|盒马|永辉|小象超市|超市买菜/],
  ["餐饮", /早餐|早饭|午饭|午餐|中饭|晚饭|晚餐|夜宵|宵夜|外卖|饭|面|粉|粥|包子|饺子|馒头|火锅|烧烤|麦当劳|肯德基|汉堡|餐|小吃|美团外卖|饿了么|食堂|螺蛳粉|老友粉/],
  ["医疗", /药|医院|门诊|挂号|体检|看病|牙|诊所|医保|核酸|疫苗/],
  ["孩子", /孩子|小孩|宝宝|幼儿园|奶粉|尿不湿|纸尿裤|玩具|绘本|童装/],
  ["学习", /学费|补习|培训|课程|网课|考试|报名费|文具|作业本|笔记本|教材/],
  ["书籍", /书|图书|当当|电子书|Kindle|杂志/i],
  ["长辈", /孝敬|给妈|给爸|爸妈|父母|爷爷|奶奶|外公|外婆/],
  ["礼金", /红包|份子|礼金|随礼|压岁钱|喜钱/],
  ["礼物", /礼物|送礼|礼品|鲜花|花束/],
  ["社交", /请客|聚餐|聚会|AA|团建/],
  ["社团", /会费|社团|俱乐部|协会/],
  ["旅行", /旅游|旅行|门票|景区|酒店|民宿|住宿|携程|飞猪|去哪儿/],
  ["运动", /健身|游泳|球馆|羽毛球|篮球|跑步|瑜伽|运动|迪卡侬|Keep/i],
  ["娱乐", /电影|游戏|KTV|唱歌|会员|视频会员|爱奇艺|腾讯视频|优酷|网易云|B站|桌游|剧本杀|按摩|足浴/i],
  ["数码", /手机|电脑|耳机|平板|iPad|充电器|数据线|键盘|鼠标|硬盘|U盘|相机|手表|Apple|华为|小米/i],
  ["电器", /家电|电视|冰箱|洗衣机|空调|微波炉|电饭煲|吹风机|净化器|热水器|扫地机/],
  ["办公", /打印|复印|办公|文件夹|A4/],
  ["维修", /维修|修理|修车|换锁|开锁|装修|上门/],
  ["住房", /房租|物业|房贷|租金|中介/],
  ["居家", /家具|家居|床|沙发|窗帘|锅|碗|收纳|宜家|无印良品|被子|枕头/],
  ["服饰", /衣服|裤子|鞋|外套|夹克|羽绒服|大衣|卫衣|毛衣|衬衫|T恤|裙|袜|帽|内衣|睡衣|优衣库|UNIQLO|ZARA|H&M|耐克|Nike|阿迪|安踏|李宁/i],
  ["购物", /淘宝|京东|拼多多|天猫|网购|唯品会|抖音商城|包/],
];
const KW_IN = [["工资", /工资|薪水|奖金|绩效|年终奖|报销/], ["兼职", /兼职|副业|稿费|外快|私活/], ["理财", /利息|理财|收益|分红|基金|股票|余额宝/], ["礼金", /红包|转账|收款|别人转|礼金|压岁钱/], ["薅羊毛", /返现|返利|羊毛|签到|奖励金|红包雨|立减/]];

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
    ctx.waitUntil(runDaily(env, ev.scheduledTime).catch(e => console.log("cron", errText(e))));
  },
};

/* ---------- 前后端共用 ---------- */
function localParts(ms) {
  const t = new Date(ms + 8 * 3600e3);
  const y = t.getUTCFullYear(), m = t.getUTCMonth() + 1, d = t.getUTCDate();
  const dow = t.getUTCDay() || 7, hh = t.getUTCHours(), mi = t.getUTCMinutes();
  const p2 = n => String(n).padStart(2, "0");
  return { y, m, d, dow, ymd: `${y}-${p2(m)}-${p2(d)}`, ym: `${y}-${p2(m)}`, hm: `${p2(hh)}:${p2(mi)}` };
}
function yuan(fen) {
  const v = Math.round(Number(fen) || 0) / 100;
  return (Number.isInteger(v) ? v.toLocaleString("en-US") : v.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 2 }));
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
    if (path === "/") return html(`<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width"><title>记账本</title><body style="font-family:system-ui;padding:40px;color:#667">这是一个私人记账工具。请打开发给你的专属链接。</body>`);
    if (path === "/admin") return page("admin", "", "记账本 · 管理");
    if (path === "/sw.js") return new Response(swScript("jz-shell"), { headers: { "content-type": "application/javascript;charset=utf-8", "cache-control": "no-cache" } });
    if (path === "/icon180.png") return png(ICON180);
    if (path === "/icon512.png") return png(ICON512);
    let m = path.match(/^\/u\/([A-Za-z0-9]{6,20})$/);
    if (m) return page("user", m[1], "记账本");
    m = path.match(/^\/m\/([A-Za-z0-9]{6,20})\.json$/);
    if (m) return new Response(JSON.stringify({
      name: "记账本", short_name: "记账本", start_url: `/u/${m[1]}`, scope: `/u/${m[1]}`, display: "standalone",
      background_color: "#EEF0FA", theme_color: "#EEF0FA",
      icons: [{ src: "/icon180.png", sizes: "180x180", type: "image/png" }, { src: "/icon512.png", sizes: "512x512", type: "image/png" }],
    }), { headers: { "content-type": "application/manifest+json" } });
  }

  if (!path.startsWith("/api/")) return text("找不到这个页面", 404);
  {
    const sm = path.match(/^\/api\/s\/([A-Za-z0-9]{6,20})$/);
    if (sm) {
      const r = await shortcutApi(req, env, sm[1], url).catch(e => text("出错了：" + errText(e), 500));
      // 记下快捷指令这次回了什么，打开记账本时在页面上再弹一次（快捷指令的通知可能没弹出来，或者被跳转盖住了）
      if (r.status !== 401 && !r.headers.get("x-jz-quiet")) {
        try { const t = await r.clone().text(); await env.DB.put("last:" + sm[1], JSON.stringify({ msg: t.slice(0, 300), at: Date.now(), ok: r.status < 400 }), { expirationTtl: 600 }); } catch {}
      }
      return r;
    }
  }
  if (method !== "GET" && method !== "POST") return json({ error: "不支持" }, 405);
  let body = {};
  if (method === "POST") {
    if (!(req.headers.get("content-type") || "").includes("application/json")) return json({ error: "格式不对" }, 400);
    body = await req.json().catch(() => ({}));
  }
  const ip = req.headers.get("CF-Connecting-IP") || "?";

  if (path === "/api/logout") return json({ ok: true }, 200, [clearCookie("jz_a")]);
  if (path === "/api/ulogout") return json({ ok: true }, 200, [clearCookie("jz_u")]);

  /* ----- 管理员 ----- */
  if (path === "/api/admin/login") {
    if (!env.ADMIN_PASSWORD) return json({ error: "还没设置管理密码：到 Worker 的「设置 → 变量和机密」添加机密 ADMIN_PASSWORD" }, 400);
    const lock = await checkLock(env, "a", ip);
    if (lock) return json({ error: lock }, 429);
    if (!safeEq(String(body.pass || ""), env.ADMIN_PASSWORD)) return json({ error: await addFail(env, "a", ip) }, 401);
    await clearFail(env, "a", ip);
    const tok = await sign(env, { k: "a", exp: Date.now() + 30 * 864e5 });
    return json({ ok: true }, 200, [cookie("jz_a", tok, 30 * 86400)]);
  }
  if (path.startsWith("/api/admin/")) {
    if (!(await isAdmin(env, req))) return json({ error: "login" }, 401);
    return adminApi(path.slice(11), body, env);
  }

  /* ----- 账本主人（管理员也一样要输这个人的密码：管理员看不到别人的账） ----- */
  const m = path.match(/^\/api\/u\/([A-Za-z0-9]{6,20})(?:\/(\w+))?$/);
  if (m) {
    const users = await getUsers(env);
    const u = users.find(x => x.code === m[1]);
    if (!u) return json({ error: "链接无效，可能已经换了新链接，问问帮你设置的人" }, 404);
    const act = m[2] || "";
    if (act === "login") {
      // 每个账本分开锁；这个浏览器登着管理页的（就是你自己）不锁，反正管理员本来就能给他重设密码
      const adm = await isAdmin(env, req);
      const lock = adm ? null : await checkLock(env, u.id, ip);
      if (lock) return json({ error: lock + "。忘了密码可以找管理员在管理页解锁或重设" }, 429);
      if (u.ph && (await hashPass(u.salt, String(body.pass || ""))) !== u.ph) {
        await track(env, u, req, ip, "fail").catch(() => {});
        return json({ error: await addFail(env, u.id, ip, adm) }, 401);
      }
      await clearFail(env, u.id, ip);
      await track(env, u, req, ip, "login").catch(() => {});
      const tok = await sign(env, { k: "u", uid: u.id, v: u.ver, exp: Date.now() + 400 * 864e5 });
      return json({ ok: true }, 200, [cookie("jz_u", tok, 400 * 86400)]);
    }
    if (u.ph) {
      const s = await verify(env, getCookie(req, "jz_u"));
      if (!s || s.k !== "u" || s.uid !== u.id || s.v !== u.ver) return json({ error: "login" }, 401);
    }
    // 记一下用什么设备打开的（快捷指令走的是另一个地址，不记）
    if (act === "" && !url.searchParams.has("poll")) await track(env, u, req, ip, "open").catch(() => {});
    return userApi(act, body, env, u, url);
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
const DEV_HDR = "x-jz-dev", APP_NAME = "记账本";
const accFixHint = u => "到管理页给 TA 改密码（他所有手机都要重新登录），必要时换个新链接。";
// 推送到管理页「登录提醒」里设的地方
async function accNotify(env, text) {
  const cfg = await getCfg(env);
  if (!cfg.alert) throw new Error("还没设登录提醒推送");
  await sendPush(env, cfg, cfg.alert, "记账本登录提醒", text);
}

/* ---------- 账目存储：每人每月一个 KV（e:<uid>:<YYYY-MM>），另有月份目录 mi:<uid> ---------- */
async function getMonth(env, uid, ym) { return getJ(env, `e:${uid}:${ym}`, []); }
async function putMonth(env, uid, ym, list) {
  list.sort((a, b) => (b.d + b.t).localeCompare(a.d + a.t));
  await putJ(env, `e:${uid}:${ym}`, list);
  const mi = await getJ(env, "mi:" + uid, {});
  if (list.length) mi[ym] = list.length; else delete mi[ym];
  await putJ(env, "mi:" + uid, mi);
}
async function getSet(env, uid) {
  const s = await getJ(env, "set:" + uid, null) || {};
  const fresh = !Array.isArray(s.cats) || !s.cats.length;
  if (fresh) s.cats = DEF_CATS.map(([n, k]) => ({ n, k }));
  s.rules = s.rules && typeof s.rules === "object" ? s.rules : {};
  s.budget = Number(s.budget) || 0;
  s.cb = s.cb && typeof s.cb === "object" ? s.cb : {};
  if (s.cv !== CATV) { if (!fresh) await upgradeCats(env, uid, s); s.cv = CATV; await putJ(env, "set:" + uid, s); }
  return s;
}
// 升级到鲨鱼记账那套分类：老分类改名（吃喝→餐饮、人情→礼金、话费网费→通讯、红包转账→礼金、其它收入→其它），
// 鲨鱼有的分类都加上，你自己加的分类留着放后面；旧账和「记住的改法」跟着改名
async function upgradeCats(env, uid, s) {
  const to = (n, k) => OLD_MAP[k][n] || n;
  const mine = s.cats.map(c => ({ n: to(c.n, c.k), k: c.k }));
  const cats = DEF_CATS.map(([n, k]) => ({ n, k }));
  for (const c of mine) if (!cats.some(x => x.n === c.n && x.k === c.k)) cats.push(c);
  s.cats = cats;
  for (const [kw, c] of Object.entries(s.rules)) s.rules[kw] = OLD_MAP.out[c] || OLD_MAP.in[c] || c;
  const mi = await getJ(env, "mi:" + uid, {});
  for (const ym of Object.keys(mi)) {
    const list = await getMonth(env, uid, ym);
    let ch = false;
    for (const e of list) { const n = to(e.c, e.k === "in" ? "in" : "out"); if (n !== e.c) { e.c = n; ch = true; } }
    if (ch) await putJ(env, `e:${uid}:${ym}`, list);
  }
}
// 兜底分类：认不出时放这里（支出、收入都叫「其它」）
function otherCat(set, k) {
  const names = set.cats.filter(c => c.k === k).map(c => c.n);
  return names.includes("其它") ? "其它" : names.includes("其它收入") ? "其它收入" : names[names.length - 1] || "其它";
}
// 把一笔账整理干净（金额用「分」存）
function cleanEntry(e, set) {
  const t0 = localParts(Date.now());
  const k = e.k === "in" ? "in" : "out";
  let a = Math.round(Number(e.a));
  if (!(a > 0 && a <= MAX_AMT)) throw new Error("金额不对");
  const d = /^\d{4}-\d\d-\d\d$/.test(e.d || "") ? e.d : t0.ymd;
  const t = /^\d\d:\d\d$/.test(e.t || "") ? e.t : t0.hm;
  const names = set.cats.filter(c => c.k === k).map(c => c.n);
  const c = names.includes(e.c) ? e.c : otherCat(set, k);
  const out = { id: /^[a-z0-9]{6,16}$/.test(e.id || "") ? e.id : rid(10), d, t, a, k, c, n: String(e.n || "").trim().slice(0, MAX_NAME) || c };
  const memo = String(e.m || "").trim().slice(0, MAX_MEMO);
  if (memo) out.m = memo;
  if (["say", "voice", "shot", "import", "hand", "siri"].includes(e.s)) out.s = e.s;
  if (e.q) out.q = 1;              // 分类拿不准，页面上标黄
  if (e.h) out.h = String(e.h).slice(0, 40);
  out.at = Number(e.at) > 1.6e12 && Number(e.at) <= Date.now() + 864e5 ? Math.round(Number(e.at)) : Date.now();   // 什么时候记的（按记账先后排用）
  return out;
}
// 存几笔（可能跨月）
// 一次存好几个月：每个月写一次，月份目录（mi）最后只写一次 —— Cloudflare KV 同一个键 1 秒内只能写 1 次，
// 以前每个月都写一遍目录，导入一整年就会报「429 Too Many Requests」
// touch：顺便把这几个月在目录里的笔数也对一遍（上次导入半路出错留下的，再导一次就修好）
async function saveEntries(env, uid, items, touch = []) {
  const by = {};
  for (const e of items) (by[e.d.slice(0, 7)] = by[e.d.slice(0, 7)] || []).push(e);
  const mi = await getJ(env, "mi:" + uid, {}), mi0 = JSON.stringify(mi);
  for (const ym of new Set([...Object.keys(by), ...touch])) {
    const cur = await getMonth(env, uid, ym);
    if (by[ym]) {
      for (const e of by[ym]) { const i = cur.findIndex(x => x.id === e.id); if (i >= 0) cur[i] = e; else cur.push(e); }
      cur.sort((a, b) => (b.d + b.t).localeCompare(a.d + a.t));
      await putJ(env, `e:${uid}:${ym}`, cur);
    }
    if (cur.length) mi[ym] = cur.length; else delete mi[ym];
  }
  if (JSON.stringify(mi) !== mi0) await putJ(env, "mi:" + uid, mi);
}
// 一看商家就知道分类的：比 AI 的猜测优先（你自己改出来的规则还是排最前）
const SURE = [["买菜", /小象超市/]];
function sureCat(name, kind, set) {
  if (kind === "in") return null;
  for (const [c, re] of SURE) if (re.test(String(name || "")) && set.cats.some(x => x.n === c && x.k === "out")) return c;
  return null;
}
// 按你的规则 / 常见字眼分类；分不出来返回 null
function guessCat(name, kind, set) {
  const s = String(name || "");
  const has = n => set.cats.some(c => c.n === n && c.k === kind);
  const byWord = t => { for (const [c, re] of kind === "in" ? KW_IN : KW) if (re.test(t) && has(c)) return c; return null; };
  // 你记住的改法：好几条都对得上，用字最多（最具体）的那条
  const hit = Object.entries(set.rules).filter(([kw, c]) => kw && s.includes(kw) && has(c)).sort((a, b) => b[0].length - a[0].length)[0];
  if (hit) {
    // 规则是「美团 → 买菜」，但名字里除了「美团」还写了「外卖」「午饭」这种更具体的字：按那个字分（美团外卖 → 餐饮）
    const more = byWord(s.split(hit[0]).join(" "));
    return more && more !== hit[1] ? more : hit[1];
  }
  return sureCat(s, kind, set) || byWord(s);
}

/* ---------- 一句话记账：简单的自己认，复杂的交给 AI ---------- */
const CN_D = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 俩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
// 中文整数：「两百零六」「一千二」「两百一」（= 210）
function cnInt(intPart) {
  let v = 0, sec = 0, num = 0, lastUnit = 1;
  for (const ch of intPart) {
    if (ch in CN_D) { num = CN_D[ch]; continue; }
    const u = { 十: 10, 百: 100, 千: 1000, 万: 10000 }[ch];
    if (!u) return NaN;
    if (u === 10000) { sec = (sec + num) * 10000; v += sec; sec = 0; num = 0; lastUnit = 10000; continue; }
    sec += (num || (u === 10 ? 1 : 0)) * u; num = 0; lastUnit = u;
  }
  // 「两百一」= 210、「三千五」= 3500：末尾单独的数字按上一位的十分之一（「两百零六」的六不算）
  if (num && lastUnit >= 100 && !/零/.test(intPart.slice(-2))) sec += num * lastUnit / 10; else sec += num;
  return v + sec;
}
// 「两百一」「两百零六点四五」「三块五」「十二块八毛五」「206.45」「206点45」「1.5万」→ 元
function cnAmount(s) {
  s = String(s).replace(/[,，\s]/g, "").replace(/元|圆/g, "块").replace(/块钱$/, "块").replace(/(\d)点(\d)/, "$1.$2");
  let m = s.match(/^(\d+(?:\.\d+)?)(万|千)?(?:块(\d)?)?(?:毛|角)?$/);
  if (m) return +m[1] * (m[2] === "万" ? 10000 : m[2] === "千" ? 1000 : 1) + (m[3] ? +m[3] / 10 : 0);
  const D = "[零〇一二两三四五六七八九]";
  // 带「点」的小数：两百零六点四五
  m = s.match(new RegExp(`^([零〇一二两俩三四五六七八九十百千万]*)点(${D}+)块?$`));
  if (m) { const i = m[1] ? cnInt(m[1]) : 0; return i + parseFloat("0." + [...m[2]].map(c => CN_D[c]).join("")); }
  // 只有毛：五毛
  m = s.match(new RegExp(`^(${D})(?:毛|角)(${D})?分?$`));
  if (m) return CN_D[m[1]] / 10 + (m[2] ? CN_D[m[2]] / 100 : 0);
  // 几块几毛几：十二块八毛五、三块五
  m = s.match(new RegExp(`^([零〇一二两俩三四五六七八九十百千万]+)(?:块(${D})?(?:毛|角)?(${D})?分?)?$`));
  if (!m) return NaN;
  return cnInt(m[1]) + (m[2] ? CN_D[m[2]] / 10 : 0) + (m[3] ? CN_D[m[3]] / 100 : 0);
}
// 一笔：「午饭 25」「打车23块」「加油三百」「工资 8000」
function quickParse(say, set) {
  let s = String(say).trim().replace(/[。！!？?]+$/, "").replace(/^(记一笔|记账|记一下|帮我记)[:：，, ]*/, "");
  // 开头的「昨天」「前天早上」：记到那天
  let day = 0, when = null;
  const dm = s.match(/^(今天|昨天|前天)(早上|上午|中午|下午|晚上)?[的，, ]*/);
  if (dm) { day = { 今天: 0, 昨天: 1, 前天: 2 }[dm[1]]; when = dm[2] ? { 早上: "08:00", 上午: "10:00", 中午: "12:00", 下午: "15:00", 晚上: "19:00" }[dm[2]] : null; s = s.slice(dm[0].length); }
  if (!s || s.length > 30) return null;
  const AM = "(\\d+(?:(?:\\.|点)\\d+)?(?:万|千)?(?:块\\d?(?:毛|角)?|元|块钱|毛)?|[零〇一二两俩三四五六七八九十百千万]+(?:点[零〇一二两三四五六七八九]+)?(?:块[零一二两三四五六七八九]?(?:毛|角)?[零一二两三四五六七八九]?|元|块钱|毛|角)?)";
  const m = s.match(new RegExp("^(.*?)[\\s:：，,]*" + AM + "$")) || s.match(new RegExp("^" + AM + "[\\s:：，,]*(.+)$"));
  if (!m) return null;
  const amtFirst = !s.match(new RegExp("^(.*?)[\\s:：，,]*" + AM + "$"));
  let name = (amtFirst ? m[2] : m[1]).trim(), amt = cnAmount((amtFirst ? m[1] : m[2]).replace(/块钱$/, "块"));
  if (!name || !(amt > 0) || /\d/.test(name) || /[，,、和跟还有又]/.test(name) || name.length > 14) return null;
  // 名字末尾还剩中文数字：说明金额没切对（比如「…两百零六点四」+「五」），交给 AI
  if (/[零〇一二两三四五六七八九十百千万]{2,}点?$|点$/.test(name)) return null;
  name = name.replace(/^(花了|买了|付了)/, "").replace(/(花了|用了|共|一共|总共|总共花了|一共花了)$/, "").trim() || name;
  if (/今天|昨天|前天|号|月|周|星期/.test(name)) return null;
  const kind = /工资|薪水|奖金|收到|收入|报销|退款/.test(name) ? "in" : "out";
  const c = guessCat(name, kind, set);
  const e = { n: name, a: Math.round(amt * 100), k: kind, c: c || otherCat(set, kind), q: c ? 0 : 1 };
  if (day) e.d = localParts(Date.now() - day * 864e5).ymd;
  if (when) e.t = when;
  return [e];
}
function aiPrompt(set) {
  const t = localParts(Date.now()), y = localParts(Date.now() - 864e5), y2 = localParts(Date.now() - 2 * 864e5);
  const outs = set.cats.filter(c => c.k === "out").map(c => c.n).join("、"), ins = set.cats.filter(c => c.k === "in").map(c => c.n).join("、");
  return `你是记账助手。把用户说的话拆成一笔一笔的账，只输出 JSON，不要别的文字。
今天 ${t.ymd}，现在 ${t.hm}。昨天 ${y.ymd}，前天 ${y2.ymd}。
支出分类只能从这些里选：${outs}
收入分类只能从这些里选：${ins}
格式：{"items":[{"name":"花在什么上，简短，2~8 个字","amount":金额数字(元),"kind":"out 或 in","cat":"分类","date":"YYYY-MM-DD，没说就用今天","time":"HH:MM，没说就 null"}]}
规则：
- 一句话里有几笔就拆几笔；「早上包子八块，打车二十三」是两笔。
- 中文数字要换成数字：两百一=210，三块五=3.5，一百二=120，两百零六点四五=206.45，十二块八毛五=12.85。
- 「收到/工资/奖金/报销/别人转给我」是收入 kind=in，其它都是支出 kind=out。
- 说了「早上/中午/晚上」但没说几点，time 用 08:00 / 12:00 / 19:00。
- 说了在哪家店、哪个商家（比如「在小象超市买东西」），name 就写店名「小象超市」，不要只写分类名。
- 拿不准分类就选「其它」。
例子：「早上包子八块，打车二十三，晚上跟老婆吃火锅两百一」→ {"items":[{"name":"早餐 包子","amount":8,"kind":"out","cat":"餐饮","date":"${t.ymd}","time":"08:00"},{"name":"打车","amount":23,"kind":"out","cat":"交通","date":"${t.ymd}","time":null},{"name":"火锅","amount":210,"kind":"out","cat":"餐饮","date":"${t.ymd}","time":"19:00"}]}`;
}
function itemsFromAI(o, set, src) {
  const arr = Array.isArray(o) ? o : Array.isArray(o?.items) ? o.items : [];
  const out = [];
  for (const x of arr.slice(0, 30)) {
    const amt = typeof x.amount === "number" ? x.amount : cnAmount(String(x.amount || ""));
    if (!(amt > 0)) continue;
    const k = x.kind === "in" ? "in" : "out";
    const name = String(x.name || "").trim().slice(0, MAX_NAME);
    let c = set.cats.some(cc => cc.n === x.cat && cc.k === k) ? x.cat : null;
    const g = guessCat(name, k, set);
    const sure = sureCat(name, k, set);
    if (sure) c = sure;                                                      // 小象超市这种：不管 AI 怎么猜都归买菜
    if (g && Object.keys(set.rules).some(kw => name.includes(kw))) c = g;   // 你自己的规则优先
    if (!c) c = g;
    const e = { n: name, a: Math.round(amt * 100), k, c: c || otherCat(set, k), q: c && c !== "其它" ? 0 : 1, s: src };
    if (x.memo && String(x.memo).trim() !== name) e.m = String(x.memo).trim().slice(0, 40);
    if (/^\d{4}-\d\d-\d\d$/.test(x.date || "") && x.date <= localParts(Date.now()).ymd) e.d = x.date;
    if (/^\d\d:\d\d$/.test(x.time || "")) e.t = x.time;
    out.push(e);
  }
  return out;
}
async function parseSay(env, cfg, say, set, src) {
  const q = quickParse(say, set);
  if (q) { await useAdd(env, "quick", { model: "程序直接认（不用 AI）" }); return { items: q.map(x => ({ ...x, s: src })), by: "quick" }; }
  const { o, model } = await aiJSON(env, cfg, aiPrompt(set), say);
  const items = itemsFromAI(o, set, src);
  if (!items.length) throw new Error("没听出金额，换个说法，比如：午饭 25");
  return { items, by: model };
}

/* ---------- AI 调用（DeepSeek / 智谱 / Cloudflare，按管理页选的顺序） ---------- */
let aiGood = "";
const AI_MODELS = ["@cf/google/gemma-4-26b-a4b-it", "@cf/meta/llama-3.3-70b-instruct-fp8-fast", "@cf/mistralai/mistral-small-3.1-24b-instruct"];
function aiText(r) {
  if (r == null) return "";
  if (typeof r === "string") return r;
  if (typeof r.response === "string") return r.response;
  if (r.response && typeof r.response === "object") return JSON.stringify(r.response);
  const c = r.choices?.[0]?.message?.content;
  if (typeof c === "string") return c;
  return r.output_text || "";
}
// AI 回的 JSON 常常不规范：带说明文字、代码块、<|begin_of_box|>、单引号、中文引号、注释、没加引号的键、多余逗号……
// 先按标准解析，不行就修一修再解析；一个都解析不出来才报错（报中文，不把 JSON.parse 的英文原样甩给用户）
function cleanAIText(t) {
  return String(t || "").replace(/<think>[\s\S]*?<\/think>/g, "").replace(/<\|[a-z_]+\|>/gi, "").replace(/```[a-zA-Z]*/g, "");
}
// 从 a 开始找到配对的括号（跳过字符串里的括号）；没配上（被截断）就补上缺的括号
function jsonSpan(t, a) {
  const st = []; let q = "", esc = false;
  for (let i = a; i < t.length; i++) {
    const c = t[i];
    if (q) { if (esc) esc = false; else if (c === "\\") esc = true; else if (c === q) q = ""; continue; }
    if (c === '"') q = c;
    else if (c === "{" || c === "[") st.push(c === "{" ? "}" : "]");
    else if (c === "}" || c === "]") { if (st.pop() !== c) return null; if (!st.length) return t.slice(a, i + 1); }
  }
  return st.length && st.length < 6 ? t.slice(a).replace(/[,\s]+$/, "") + st.reverse().join("") : null;
}
function fixJSON(t) {
  return t
    .replace(/[\u201c\u201d\uff02]/g, '"').replace(/[\u2018\u2019]/g, "'")          // 中文引号
    .replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'\\])\/\/[^\n]*/g, "$1")   // 注释
    .replace(/'((?:[^'\\\n]|\\.)*)'/g, (m, x) => JSON.stringify(x.replace(/\\'/g, "'")))     // 单引号字符串
    .replace(/([{,]\s*)([A-Za-z_\u4e00-\u9fa5][\w\u4e00-\u9fa5]*)\s*[:：]/g, '$1"$2":')     // 没加引号的键
    .replace(/"\s*：\s*/g, '":').replace(/([}\]"\d]|true|false|null)\s*，\s*/g, "$1,")       // 全角冒号逗号
    .replace(/:\s*(?:[¥￥]\s*)(-?\d)/g, ":$1")                                              // 金额前带 ¥
    .replace(/\bTrue\b/g, "true").replace(/\bFalse\b/g, "false").replace(/\b(?:None|undefined|NaN)\b/g, "null")
    .replace(/,\s*([}\]])/g, "$1")                                                         // 多余逗号
    .replace(/^\{\s*\{([\s\S]*)\}\s*\}$/, "{$1}");                                           // {{ ... }}
}
function tryJSON(t) {
  t = cleanAIText(t);
  let n = 0;
  for (let a = t.search(/[\[{]/); a >= 0 && n < 30; a = t.slice(a + 1).search(/[\[{]/) < 0 ? -1 : a + 1 + t.slice(a + 1).search(/[\[{]/), n++) {
    for (const src of [t, fixJSON(t.slice(a))]) {
      const seg = jsonSpan(src, src === t ? a : 0);
      if (!seg) continue;
      for (const v of [seg, fixJSON(seg)]) {
        try { const o = JSON.parse(v); if (o && typeof o === "object") return o; } catch {}
      }
    }
  }
  return undefined;
}
function pickJSON(t, who) {
  const o = tryJSON(t);
  if (o !== undefined) return o;
  console.log(who, "回的不是 JSON:", String(t || "").slice(0, 400));
  throw new Error(who + " 回的格式不对，没看懂");
}
async function chatCall(url, key, model, sys, say, extra = {}) {
  const res = await fetch(url, {
    method: "POST", signal: AbortSignal.timeout(40000),
    headers: { "content-type": "application/json", authorization: "Bearer " + key },
    body: JSON.stringify({ model, temperature: 0.1, max_tokens: 3000, messages: [{ role: "system", content: sys }, { role: "user", content: say }], ...extra }),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${res.status} ${j.error?.message || j.msg || ""}`);
  return { t: aiText(j), tok: j.usage?.total_tokens || 0 };
}
async function aiJSON(env, cfg, sys, say) {
  const have = { deepseek: !!cfg.dsKey, zhipu: !!cfg.zhipuKey, cf: !!env.AI };
  const order = [...new Set([cfg.aiFirst, "deepseek", "zhipu", "cf"].filter(x => x && have[x]))];
  if (!order.length) throw new Error("还没开 AI：管理员要在管理页填 DeepSeek 或智谱的 Key，或者给 Worker 绑定 Workers AI（变量名 AI）");
  let lastErr;
  for (const who of order) {
    const t0 = Date.now();
    try {
      if (who === "deepseek") {
        const model = cfg.dsModel || "deepseek-flash";
        const { t, tok } = await chatCall("https://api.deepseek.com/chat/completions", cfg.dsKey, model, sys, say, { thinking: { type: "disabled" } });
        const o = pickJSON(t, "DeepSeek");
        await useAdd(env, "deepseek", { tok, model: "DeepSeek " + model, ms: Date.now() - t0 });
        return { o, model: "DeepSeek " + model };
      }
      if (who === "zhipu") {
        const model = cfg.zhipuModel || "glm-4-flash";
        const { t, tok } = await chatCall("https://open.bigmodel.cn/api/paas/v4/chat/completions", cfg.zhipuKey, model, sys, say);
        const o = pickJSON(t, "智谱");
        await useAdd(env, "zhipu", { tok, model: "智谱 " + model, ms: Date.now() - t0 });
        return { o, model: "智谱 " + model };
      }
      for (const model of [...new Set([cfg.aiModel, aiGood, ...AI_MODELS].filter(Boolean))]) {
        try {
          const r = await env.AI.run(model, { messages: [{ role: "system", content: sys }, { role: "user", content: say }], max_tokens: 3000, temperature: 0.1 });
          const o = pickJSON(aiText(r), "Cloudflare");
          aiGood = model;
          await useAdd(env, "cf", { model: "Cloudflare " + model.replace("@cf/", ""), ms: Date.now() - t0 });
          return { o, model: "Cloudflare " + model.replace("@cf/", "") };
        } catch (e) { lastErr = e; }
      }
    } catch (e) { lastErr = e; console.log(who, errText(e)); }
  }
  throw new Error("AI 没理解成功（" + errText(lastErr).slice(0, 60) + "）");
}
// AI 回的东西实在解析不了时，从文字里直接找金额、商家、日期、时间（只认得出一笔）
function fieldsFromText(t) {
  t = cleanAIText(t);
  const g = re => (t.match(re) || [])[1];
  const amt = g(/amount["'\u201c\u201d]?\s*[:：=]\s*["'\u201c]?\s*[-+]?[¥￥]?\s*(\d+(?:\.\d+)?)/i) || g(/(?:金额|实付|付款|支付|合计)[^\d\n]{0,8}(\d+(?:\.\d{1,2})?)/);
  if (!amt) return undefined;
  const str = k => (g(new RegExp(k + `["'\u201c\u201d]?\\s*[:：=]\\s*["'\u201c]?([^"'\u201d,，}\\n]{1,40})`, "i")) || "").trim().replace(/^null$/i, "");
  const d = t.match(/(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})/), tm = t.match(/\b(\d{1,2}):(\d{2})(?::\d{2})?\b/);
  return { items: [{ name: str("name"), memo: str("memo"), amount: +amt, income: /income["']?\s*[:：]\s*true/i.test(t), date: d ? `${d[1]}-${d[2]}-${d[3]}` : null, time: tm ? `${tm[1]}:${tm[2]}` : null }] };
}
// 截图记账的提示词。fromText=true 时给的是 iPhone 从截图里认出来的文字（没有排版），false 时给的是图
function shotPrompt(set, fromText) {
  const t = localParts(Date.now());
  const outs = set.cats.filter(c => c.k === "out").map(c => c.n).join("、");
  return (fromText ? `下面是用户 iPhone 从一张记账截图里认出来的文字（顺序可能有点乱，没有排版）。截图` : `这是用户为了记账发来的截图：`) + `可能是付款成功页、订单页、商品详情页（准备买或刚买的东西）、外卖/打车订单或小票。
找出这一笔花了多少钱：付款页用实付金额；商品页用页面上最醒目的售价（不是原价、划线价、优惠、补贴、免息、余额、已售数量）。
这几乎都是「花钱」（支出）。只有图里明确写着「收款成功」「已收款」「到账」「收入」「退款成功」这类字样时，才是收到钱。
name 只写品牌或商家的中文名，比如「优衣库」「肯德基」「滴滴出行」「盒马」，看商品图上的 logo、店铺名或收款方（UNIQLO 是优衣库，logo 被挡住一半也要认出来）。
京东、淘宝、天猫、拼多多、抖音、美团、饿了么是购物/外卖平台，不是品牌：在这些平台买东西时，name 写店铺或商品的品牌（比如「优衣库」），实在认不出品牌才写平台名。
memo 写买的是什么，比如「外套」「午饭」「快车」，2~8 个字。
cat 从这些分类里选一个最合适的：${outs}（买菜、超市、生鲜一般是买菜；吃饭、外卖算餐饮；奶茶、咖啡、饮料算酒水饮料）。
只输出 JSON：
{"items":[{"name":"品牌或商家","memo":"买的什么","cat":"分类","amount":金额数字,"income":false,"date":"YYYY-MM-DD，图里没有就 null","time":"HH:MM，图里没有就 null"}]}
income 只在明确收到钱时才是 true。今天是 ${t.ymd}。一张图通常只有一笔。看不出金额就输出 {"items":[]}。`;
}
// 快：iPhone 自己先把截图里的字认出来，发文字过来，用文字 AI 拆（比看图快很多）
async function textShotItems(env, cfg, ocr, set) {
  const { o, model } = await aiJSON(env, cfg, shotPrompt(set, true), ocr);
  return { items: await shotPost(env, cfg, o, set), model };
}
// 看图：付款截图、小票。用智谱的看图模型
async function visionItems(env, cfg, b64, mime, set) {
  if (!cfg.zhipuKey) throw new Error("截图识别要用智谱：管理员在管理页填智谱的 API Key");
  const prompt = shotPrompt(set, false);
  const t0 = Date.now();
  let model, tok = 0;
  const ask = async (text) => {
    let j, lastErr;
    for (const m of [...new Set([cfg.visionModel, "glm-4.6v-flash", "glm-4v-flash"].filter(Boolean))]) {
      model = m;
      try {
        const res = await fetch("https://open.bigmodel.cn/api/paas/v4/chat/completions", {
          method: "POST", signal: AbortSignal.timeout(45000),
          headers: { "content-type": "application/json", authorization: "Bearer " + cfg.zhipuKey },
          body: JSON.stringify({ model: m, temperature: 0.1, ...(m.includes("4.6v") || m.includes("4.5v") ? { thinking: { type: "disabled" } } : {}), messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: `data:${mime || "image/jpeg"};base64,${b64}` } }, { type: "text", text }] }] }),
        });
        j = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(`智谱看图 ${res.status} ${j.error?.message || j.msg || ""}`);
        if (!aiText(j)) throw new Error("智谱看图没回内容");
        break;
      } catch (e) { lastErr = e; j = null; }
    }
    if (!j) throw lastErr;
    tok += j.usage?.total_tokens || 0;
    return aiText(j);
  };
  // 先按 JSON 解析（会自动修常见的格式毛病），还不行就从文字里直接抠金额、商家、时间
  const read = raw => tryJSON(raw) ?? fieldsFromText(raw);
  let raw = await ask(prompt), o = read(raw);
  if (o === undefined) {
    console.log("看图第一次回的不是 JSON:", String(raw).slice(0, 400));
    raw = await ask(prompt + "\n\n注意：只输出一行合法的 JSON，键和字符串都用英文双引号，不要代码块、注释或任何解释文字。");
    o = read(raw);
  }
  await useAdd(env, "vision", { tok, model: "智谱 " + model, ms: Date.now() - t0 });
  if (o === undefined) {
    console.log("看图第二次还不是 JSON:", String(raw).slice(0, 400));
    throw new Error("截图没认出来：看图的 AI 这次回的内容格式乱了。再发一次试试，老是这样就换一张截图，或者直接打字记");
  }
  return shotPost(env, cfg, o, set);
}
// 截图认出来的 JSON → 账（金额、日期整理，品牌名，分类）
async function shotPost(env, cfg, o, set) {
  const arr = (Array.isArray(o) ? o : Array.isArray(o?.items) ? o.items : o && typeof o === "object" && "amount" in o ? [o] : []).filter(x => x && typeof x === "object");
  for (const x of arr) {
    // 金额：账单页常写成 -73.82、"¥73.82"、"73.82元"，都按 73.82 算
    if (typeof x.amount === "string") { const n = parseFloat(x.amount.replace(/[０-９．]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0)).replace(/[¥￥,，\s元]/g, "")); if (!Number.isNaN(n)) x.amount = n; }
    if (typeof x.amount === "number") x.amount = Math.abs(x.amount);
    const d = String(x.date || "").match(/(\d{4})\D(\d{1,2})\D(\d{1,2})/);
    x.date = d ? `${d[1]}-${d[2].padStart(2, "0")}-${d[3].padStart(2, "0")}` : null;
    const tm = String(x.time || "").match(/(\d{1,2})[:：](\d{2})/);
    x.time = tm ? `${tm[1].padStart(2, "0")}:${tm[2]}` : null;
  }
  for (const x of arr) {
    const nm = String(x.name || "");
    for (const [re, b] of BRANDS) if (re.test(nm)) { x.name = b; const rest = nm.replace(re, "").replace(/品牌|旗舰店|官方|[·\s]+/g, ""); if (!x.memo && rest) x.memo = rest; break; }
  }
  for (const x of arr) x.kind = x.income === true && /收款|到账|收入|退款|红包|转账|工资/.test(String(x.name || "") + " " + JSON.stringify(o)) ? "in" : "out";
  const items = itemsFromAI({ items: arr }, set, "shot");
  // 按商家名再分一次（你的规则、常见商家优先）；AI 已经给了分类的就不用再问
  for (const e of items) { const g = guessCat(e.n + " " + (e.m || ""), e.k, set); if (g) { e.c = g; e.q = 0; } }
  const need = items.filter(e => e.q);
  if (need.length) {
    try {
      const key = e => e.n + (e.m ? " " + e.m : "");
      const map = await aiCats(env, cfg, set, need.map(key));
      for (const e of need) if (map[key(e)]) { e.c = map[key(e)]; e.q = e.c === "其它" ? 1 : 0; }
    } catch {}
  }
  return items;
}
// 一批商家名 → 分类（导入、截图用）
async function aiCats(env, cfg, set, names) {
  const outs = set.cats.filter(c => c.k === "out").map(c => c.n);
  const out = {};
  for (let i = 0; i < names.length; i += 120) {
    const part = names.slice(i, i + 120);
    const { o } = await aiJSON(env, cfg, `你是记账分类助手。给每个商家或商品名选一个支出分类，只能从这些里选：${outs.join("、")}。拿不准就选「其它」。只输出 JSON 对象：{"名字":"分类", ...}`, part.join("\n"));
    for (const [k, v] of Object.entries(o || {})) if (outs.includes(v)) out[k] = v;
  }
  return out;
}
async function transcribe(env, cfg, b64) {
  const JUNK = /订阅|点赞|打赏|转发|字幕|明镜|点点栏目|谢谢观看|感谢观看|請不吝|Amara/i;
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
      if (t && !JUNK.test(t)) { await useAdd(env, "asr_zhipu", { sec: Math.max(0, (bin.length - 44) / 32000) }); return t; }
      if (t) lastErr = new Error("没听清");
    } catch (e) { lastErr = e; }
  }
  if (!env.AI) throw lastErr || new Error("语音听写要开 AI：管理员在管理页填智谱 Key，或给 Worker 绑定 Workers AI");
  const r = await env.AI.run("@cf/openai/whisper-large-v3-turbo", { audio: b64, language: "zh", initial_prompt: "以下是普通话的一句记账，请用简体中文。" });
  const t = String(r?.text || "").trim();
  await useAdd(env, "asr_cf", {});
  return JUNK.test(t) ? "" : t;
}

/* ---------- 统计 ---------- */
function sumList(list) {
  const r = { out: 0, inc: 0, n: list.length, cats: {}, catsIn: {} };
  for (const e of list) {
    if (e.k === "in") { r.inc += e.a; r.catsIn[e.c] = (r.catsIn[e.c] || 0) + e.a; }
    else { r.out += e.a; r.cats[e.c] = (r.cats[e.c] || 0) + e.a; }
  }
  return r;
}
function prevYM(ym) { let [y, m] = ym.split("-").map(Number); m--; if (!m) { m = 12; y--; } return `${y}-${String(m).padStart(2, "0")}`; }
async function yearData(env, uid, y) {
  const months = [], all = [];
  // 12 个月一起读；账本目录里没有账的月份不用读
  const mi = await getJ(env, "mi:" + uid, {});
  const yms = Array.from({ length: 12 }, (_, i) => `${y}-${String(i + 1).padStart(2, "0")}`);
  const lists = await Promise.all(yms.map(ym => mi[ym] ? getMonth(env, uid, ym) : []));
  for (let m = 1; m <= 12; m++) {
    const ym = yms[m - 1], list = lists[m - 1];
    const s = sumList(list);
    months.push({ ym, out: s.out, inc: s.inc, n: s.n });
    all.push(...list);
  }
  const s = sumList(all);
  const names = {};
  for (const e of all) if (e.k === "out") { const k = e.n; (names[k] = names[k] || { n: k, a: 0, c: 0 }); names[k].a += e.a; names[k].c++; }
  const topNames = Object.values(names).sort((a, b) => b.c - a.c).slice(0, 5);
  return { y, months, out: s.out, inc: s.inc, n: s.n, cats: s.cats, catsIn: s.catsIn, topNames };
}
function catLines(cats, total, k = 4) {
  return Object.entries(cats).sort((a, b) => b[1] - a[1]).slice(0, k).map(([c, a]) => `${c} ¥${yuan(a)}（${total ? Math.round(a / total * 100) : 0}%）`).join(" · ");
}
async function aiSummary(env, cfg, what, facts) {
  const { o } = await aiJSON(env, cfg, `你是记账助手，根据账单数据写一段${what}小结：3~4 句大白话，说钱主要花在哪、和之前比多了还是少了、有什么明显变化，最后给一条具体可行的省钱建议。不要编数据里没有的东西，金额用「元」。只输出 JSON：{"text":"..."}`, JSON.stringify(facts));
  return String(o?.text || "").slice(0, 400);
}

/* 刚截图识别的账：记下来（一天内有效），首页先排在最上面让人核对；页面下次重新打开再回到原来的日期里 */
// 截图、语音、说一句（打字）记的账：刚记好时排最上面加红框，方便马上核对
const PIN_SRC = ["shot", "voice", "say", "siri"];
async function freshMark(env, uid, add = [], move = []) {
  const k = "fresh:" + uid;
  let f = null;
  try { f = JSON.parse(await env.DB.get(k) || "null"); } catch {}
  if (!add.length && !move.some(e => f && f.ids && f.ids[e.id])) return f;
  // 半小时内又识别了几张：并到同一批里；隔得久了就重新算一批
  if (add.length) f = { at: Date.now(), ids: {} };   // 每次新记的只框这一次的（一句话说了几笔就框那几笔），之前框着的回到自己的日期
  for (const e of add) f.ids[e.id] = e.d.slice(0, 7);
  for (const e of move) if (f.ids[e.id]) f.ids[e.id] = e.d.slice(0, 7);
  const ks = Object.keys(f.ids); if (ks.length > 60) for (const id of ks.slice(0, ks.length - 60)) delete f.ids[id];
  try { await env.DB.put(k, JSON.stringify(f), { expirationTtl: 86400 }); } catch (err) { console.log("fresh", err && err.message); }
  return f;
}
// 把记下的 id 换成账上现在的样子（改过的用改后的，删了的就不要了）
async function freshList(env, uid, f, have = {}) {
  if (!f || !f.ids || !Object.keys(f.ids).length) return null;
  const yms = [...new Set(Object.values(f.ids))];
  await Promise.all(yms.filter(ym => !have[ym]).map(async ym => { have[ym] = await getMonth(env, uid, ym); }));
  const list = [];
  for (const [id, ym] of Object.entries(f.ids)) { const e = (have[ym] || []).find(x => x.id === id); if (e) list.push(e); }
  list.sort((a, b) => (b.d + b.t).localeCompare(a.d + a.t));
  return list.length ? { at: f.at, list } : null;
}

/* ---------- 用户接口 ---------- */
async function userApi(act, b, env, u, url) {
  const [cfg, set] = await Promise.all([getCfg(env), getSet(env, u.id)]);
  const now = localParts(Date.now());
  switch (act) {
    case "": {
      const [list, prevList, mi, last, fr] = await Promise.all([getMonth(env, u.id, now.ym), getMonth(env, u.id, prevYM(now.ym)), getJ(env, "mi:" + u.id, {}), getJ(env, "last:" + u.code, null), freshMark(env, u.id)]);
      const prev = sumList(prevList);
      const fresh = await freshList(env, u.id, fr, { [now.ym]: list, [prevYM(now.ym)]: prevList });
      // 这周（周一到今天）落在上个月的那几天，每天花了多少
      const week = [];
      for (let i = now.dow - 1; i > 0; i--) {
        const p = localParts(Date.now() - i * 864e5);
        if (p.ym !== now.ym) week.push({ d: p.ymd, out: prevList.filter(e => e.d === p.ymd && e.k === "out").reduce((a, e) => a + e.a, 0) });
      }
      return json({ v: VERSION, last: last && Date.now() - last.at < 5 * 60e3 ? last : null, fresh, name: u.name, ym: now.ym, list, prevOut: prev.out, week, theme: set.theme || "a", sort: set.sort || "time", cats: set.cats, rules: set.rules, budget: set.budget, cb: set.cb, months: mi, ai: !!(cfg.dsKey || cfg.zhipuKey || env.AI), shot: !!cfg.zhipuKey, asr: cfg.zhipuKey ? "zhipu" : env.AI ? "cf" : "" });
    }
    case "month": {
      const ym = /^\d{4}-\d\d$/.test(b.ym || "") ? b.ym : now.ym;
      const [list, pl, sum] = await Promise.all([getMonth(env, u.id, ym), getMonth(env, u.id, prevYM(ym)), getJ(env, `sum:${u.id}:${ym}`, null)]);
      const prev = sumList(pl);
      return json({ ym, list, prevOut: prev.out, prevIn: prev.inc, summary: sum });
    }
    case "year": {
      const y = Number(b.y) || now.y;
      const [d, last, sum] = await Promise.all([yearData(env, u.id, y), yearData(env, u.id, y - 1), getJ(env, `sum:${u.id}:${y}`, null)]);
      return json({ ...d, lastOut: last.out, summary: sum });
    }
    case "summary": {
      if (!aiOk("m" + u.id, 4000)) return json({ error: "太快了，等几秒再试" }, 429);
      if (/^\d{4}-\d\d$/.test(b.ym || "")) {
        const list = await getMonth(env, u.id, b.ym), s = sumList(list), p = sumList(await getMonth(env, u.id, prevYM(b.ym)));
        if (!s.n) return json({ error: "这个月还没有账" }, 400);
        const top = {}; for (const e of list) if (e.k === "out") top[e.n] = (top[e.n] || 0) + 1;
        const text = await aiSummary(env, cfg, "月度", { 月份: b.ym, 支出元: s.out / 100, 收入元: s.inc / 100, 笔数: s.n, 分类支出元: Object.fromEntries(Object.entries(s.cats).map(([k, v]) => [k, v / 100])), 上个月支出元: p.out / 100, 上个月分类支出元: Object.fromEntries(Object.entries(p.cats).map(([k, v]) => [k, v / 100])), 出现最多的: Object.entries(top).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([n, c]) => `${n} ${c}次`) });
        const r = { text, at: Date.now() };
        await putJ(env, `sum:${u.id}:${b.ym}`, r);
        return json({ summary: r });
      }
      const y = Number(b.y) || now.y, [d, l] = await Promise.all([yearData(env, u.id, y), yearData(env, u.id, y - 1)]);
      if (!d.n) return json({ error: "这一年还没有账" }, 400);
      const text = await aiSummary(env, cfg, "年度", { 年份: y, 支出元: d.out / 100, 收入元: d.inc / 100, 笔数: d.n, 每月支出元: d.months.map(m => m.out / 100), 分类支出元: Object.fromEntries(Object.entries(d.cats).map(([k, v]) => [k, v / 100])), 去年支出元: l.out / 100, 最常买的: d.topNames.map(x => `${x.n} ${x.c}次 共${x.a / 100}元`) });
      const r = { text, at: Date.now() };
      await putJ(env, `sum:${u.id}:${y}`, r);
      return json({ summary: r });
    }
    case "all": {
      const mi = await getJ(env, "mi:" + u.id, {});
      let yms = Object.keys(mi).sort().reverse();
      if (/^\d{4}$/.test(String(b.y || ""))) yms = yms.filter(x => x.startsWith(b.y + "-"));
      const q = String(b.q || "").trim().toLowerCase(), cat = String(b.c || ""), kind = b.k === "in" || b.k === "out" ? b.k : "";
      const hits = [];
      // 各个月一起读（以前一个月一个月排队读，几年的账要等好几秒）；一次读 24 个月
      const lists = [];
      for (let i = 0; i < yms.length; i += 24) lists.push(...await Promise.all(yms.slice(i, i + 24).map(ym => getMonth(env, u.id, ym))));
      for (const list of lists) {
        for (const e of list) {
          if (kind && e.k !== kind) continue;
          if (cat && e.c !== cat) continue;
          if (q && !(`${e.n} ${e.m || ""} ${e.c}`.toLowerCase().includes(q))) continue;
          hits.push(e);
        }
      }
      const s = sumList(hits);
      return json({ total: hits.length, out: s.out, inc: s.inc, list: b.full ? hits : hits.slice(0, 300), years: [...new Set(Object.keys(mi).map(x => x.slice(0, 4)))].sort().reverse() });
    }
    case "replace": {
      // 批量改名字：把账单名字里的 from 换成 to；按「全部账单」当前的年份、分类、收支筛选；先 dry 数一下，确认后再改
      const from = String(b.from || "").trim().slice(0, MAX_NAME), to = String(b.to || "").trim().slice(0, MAX_NAME);
      if (!from) return json({ error: "先填要找的字" }, 400);
      if (from === to) return json({ error: "换成的和原来一样" }, 400);
      const mi = await getJ(env, "mi:" + u.id, {});
      let yms = Object.keys(mi).sort().reverse();
      if (/^\d{4}$/.test(String(b.y || ""))) yms = yms.filter(x => x.startsWith(b.y + "-"));
      const cat = String(b.c || ""), kind = b.k === "in" || b.k === "out" ? b.k : "";
      const hit = e => e.n.includes(from) && (!kind || e.k === kind) && (!cat || e.c === cat);
      const lists = [];
      for (let i = 0; i < yms.length; i += 24) lists.push(...await Promise.all(yms.slice(i, i + 24).map(ym => getMonth(env, u.id, ym))));
      let n = 0; const samples = [], names = {};
      for (const list of lists) for (const e of list) if (hit(e)) { n++; names[e.n] = (names[e.n] || 0) + 1; }
      for (const [k, c] of Object.entries(names).sort((a, b) => b[1] - a[1]).slice(0, 6)) samples.push({ from: k, to: (k.split(from).join(to).trim() || "").slice(0, MAX_NAME), n: c });
      if (!b.commit) return json({ n, samples });
      let months = 0;
      for (let i = 0; i < yms.length; i++) {
        const list = lists[i]; let ch = false;
        for (const e of list) if (hit(e)) { e.n = e.n.split(from).join(to).trim().slice(0, MAX_NAME) || e.c; ch = true; }
        if (ch) { await putJ(env, `e:${u.id}:${yms[i]}`, list); months++; }
      }
      return json({ ok: true, n, months, list: await getMonth(env, u.id, now.ym) });
    }
    case "parse": {
      const say = String(b.say || "").trim().slice(0, 500);
      if (!say) return json({ error: "先说一句或打字，比如：午饭 25" }, 400);
      if (!quickParse(say, set) && !aiOk(u.id, 2500)) return json({ error: "太快了，等两秒再试" }, 429);
      const r = await parseSay(env, cfg, say, set, b.voice ? "voice" : "say");
      return json(r);
    }
    case "voice": {
      const audio = String(b.audio || "");
      if (!audio || audio.length > 6e6) return json({ error: "录音太长了，说短一点" }, 400);
      if (!aiOk("v" + u.id, 2500)) return json({ error: "太快了，等两秒再说" }, 429);
      const t = await transcribe(env, cfg, audio);
      if (!t) return json({ error: "没听清，再说一次" }, 400);
      return json({ text: t });
    }
    case "shot": {
      const img = String(b.image || "");
      if (!img || img.length > 8e6) return json({ error: "图片太大了" }, 400);
      if (!aiOk("s" + u.id, 3000)) return json({ error: "太快了，等几秒再试" }, 429);
      const items = await visionItems(env, cfg, img, b.mime, set);
      if (!items.length) return json({ error: "图里没认出金额，换一张清楚点的" }, 400);
      return json({ items });
    }
    case "save": {
      let items = (Array.isArray(b.items) ? b.items : []).slice(0, 50).map(e => cleanEntry(e, set));
      if (!items.length) return json({ error: "没有要记的" }, 400);
      // 截图识别完直接记：同一笔（金额、日期、时间、收支都一样）已经在账上，就不再记一遍
      let dup = [];
      if (!b.from && items.some(e => e.s === "shot")) {
        const have = {};
        await Promise.all([...new Set(items.map(e => e.d.slice(0, 7)))].map(async ym => { have[ym] = await getMonth(env, u.id, ym); }));
        const keep = [];
        for (const e of items) {
          const same = x => x.id !== e.id && x.a === e.a && x.d === e.d && x.t === e.t && x.k === e.k;
          if (e.s === "shot" && (have[e.d.slice(0, 7)].some(same) || keep.some(same))) dup.push(e); else keep.push(e);
        }
        items = keep;
        if (!items.length) { const list = await getMonth(env, u.id, now.ym); return json({ ok: true, items, dup, list, fresh: await freshList(env, u.id, await freshMark(env, u.id), { [now.ym]: list }) }); }
      }
      // 改了分类 → 记住：以后同样的名字就这样分
      if (Array.isArray(b.learn) && b.learn.length) await learn(env, u.id, set, items.filter(e => b.learn.includes(e.id)));
      await saveEntries(env, u.id, items);
      // 原来在别的月份、改了日期挪到这个月的：从旧月份删掉
      if (b.from && /^\d{4}-\d\d$/.test(b.from) && items.length === 1 && b.from !== items[0].d.slice(0, 7)) {
        const old = await getMonth(env, u.id, b.from);
        await putMonth(env, u.id, b.from, old.filter(x => x.id !== items[0].id));
      }
      // 截图认出来、刚记上的：先排在首页最上面；改了日期的跟着挪
      const fr = b.from ? await freshMark(env, u.id, [], items) : await freshMark(env, u.id, items.filter(e => PIN_SRC.includes(e.s)));
      const list = await getMonth(env, u.id, now.ym);
      return json({ ok: true, items, dup, list, fresh: await freshList(env, u.id, fr, { [now.ym]: list }) });
    }
    case "del": {
      // groups：{ "2021-01": [id…], "2021-02": [id…] } 多选跨了好几个月，一次删完，目录只写一次
      const groups = b.groups && typeof b.groups === "object" ? b.groups : { [/^\d{4}-\d\d$/.test(b.ym || "") ? b.ym : now.ym]: Array.isArray(b.ids) ? b.ids : [b.id] };
      const mi = await getJ(env, "mi:" + u.id, {}), mi0 = JSON.stringify(mi);
      for (const [ym, arr] of Object.entries(groups).slice(0, 240)) {
        if (!/^\d{4}-\d\d$/.test(ym) || !Array.isArray(arr)) continue;
        const ids = new Set(arr.map(String)), list = await getMonth(env, u.id, ym), left = list.filter(x => !ids.has(x.id));
        if (left.length !== list.length) await putJ(env, `e:${u.id}:${ym}`, left);
        if (left.length) mi[ym] = left.length; else delete mi[ym];
      }
      if (JSON.stringify(mi) !== mi0) await putJ(env, "mi:" + u.id, mi);
      return json({ ok: true, list: await getMonth(env, u.id, now.ym) });
    }
    case "settings": {
      if (Array.isArray(b.cats)) {
        const seen = new Set(), cats = [];
        for (const c of b.cats.slice(0, 100)) {
          const n = String(c.n || "").trim().slice(0, 8), k = c.k === "in" ? "in" : "out";
          if (!n || seen.has(k + n)) continue;
          seen.add(k + n); cats.push({ n, k });
        }
        if (!cats.some(c => c.k === "out")) cats.push({ n: "其它", k: "out" });
        if (!cats.some(c => c.k === "in")) cats.push({ n: "其它", k: "in" });
        // 改名：旧账也跟着改
        if (b.rename && b.rename.from && b.rename.to) {
          await renameCat(env, u.id, b.rename.from, b.rename.to, b.rename.k);
          if (b.rename.k !== "in" && set.cb[b.rename.from]) { set.cb[b.rename.to] = set.cb[b.rename.from]; delete set.cb[b.rename.from]; }
        }
        set.cats = cats;
        for (const n of Object.keys(set.cb)) if (!cats.some(c => c.n === n && c.k === "out")) delete set.cb[n];
      }
      if (b.rules && typeof b.rules === "object") {
        const r = {};
        for (const [k, v] of Object.entries(b.rules).slice(0, 300)) { const kk = String(k).trim().slice(0, 20); if (kk && typeof v === "string") r[kk] = v.slice(0, 8); }
        set.rules = r;
      }
      if (/^[a-h]$/.test(b.theme || "")) set.theme = b.theme;
      if (["at", "time"].includes(b.sort)) set.sort = b.sort;
      if ("budget" in b) set.budget = Math.max(0, Math.min(MAX_AMT, Math.round(Number(b.budget) || 0)));
      // 分类预算：{ 分类名: 分 }，填 0 就是不设
      if (b.cb && typeof b.cb === "object") {
        for (const [n, v] of Object.entries(b.cb).slice(0, 100)) {
          if (!set.cats.some(c => c.n === n && c.k === "out")) continue;
          const a = Math.max(0, Math.min(MAX_AMT, Math.round(Number(v) || 0)));
          if (a) set.cb[n] = a; else delete set.cb[n];
        }
      }
      await putJ(env, "set:" + u.id, set);
      return json({ ok: true, cats: set.cats, rules: set.rules, budget: set.budget, cb: set.cb, theme: set.theme || "a", sort: set.sort || "time" });
    }
    case "import": {
      const rows = Array.isArray(b.rows) ? b.rows.slice(0, 5000) : [];
      if (!rows.length) return json({ error: "文件里没读到账" }, 400);
      return json(await importRows(env, cfg, u, set, rows, !b.commit));
    }
    case "shortcut": {
      const users = await getUsers(env), x = users.find(y => y.id === u.id);
      if (!x.sk || b.reset) { x.sk = rid(24, true); await putJ(env, "users", users); }
      return json({ key: x.sk });
    }
    case "pass": {
      const pw = String(b.pass || "").trim();
      if (pw.length < 4) return json({ error: "密码至少 4 位" }, 400);
      const users = await getUsers(env), x = users.find(y => y.id === u.id);
      x.salt = rid(16); x.ph = await hashPass(x.salt, pw); x.ver = (x.ver || 0) + 1;
      await putJ(env, "users", users);
      const tok = await sign(env, { k: "u", uid: x.id, v: x.ver, exp: Date.now() + 400 * 864e5 });
      return json({ ok: true }, 200, [cookie("jz_u", tok, 400 * 86400)]);
    }
  }
  return json({ error: "不认识的操作" }, 404);
}
async function learn(env, uid, set, items) {
  let changed = false;
  for (const e of items) {
    const kw = e.n.replace(/[（(].*$/, "").trim().slice(0, 12);
    if (!kw || kw === e.c) continue;
    const g = guessCat(e.n, e.k, { ...set, rules: {} });
    if (g === e.c) { if (set.rules[kw]) { delete set.rules[kw]; changed = true; } continue; }
    if (set.rules[kw] !== e.c) { set.rules[kw] = e.c; changed = true; }
  }
  if (changed) await putJ(env, "set:" + uid, set);
}
async function renameCat(env, uid, from, to, k) {
  const mi = await getJ(env, "mi:" + uid, {});
  for (const ym of Object.keys(mi)) {
    const list = await getMonth(env, uid, ym);
    let ch = false;
    for (const e of list) if (e.c === from && (!k || e.k === k)) { e.c = to; ch = true; }
    if (ch) await putJ(env, `e:${uid}:${ym}`, list);
  }
}

/* ---------- 导入：网页把支付宝/微信/其它账单读成一行一行，这里去重、分类 ---------- */
// 支付宝自带的「交易分类」直接对上我们的分类
// 支付宝的「交易分类」、鲨鱼记账等记账软件的「类别」→ 我们的分类
const ALI_CAT = [
  [/生鲜|肉蛋|粮油|买菜/, "买菜"], [/蔬菜/, "蔬菜"], [/水果/, "水果"], [/零食/, "零食"], [/烟酒/, "烟酒"], [/饮料|酒水/, "酒水饮料"],
  [/餐饮|美食|早餐|午餐|晚餐|夜宵|外卖/, "餐饮"], [/加油/, "加油"], [/爱车|养车|汽车/, "汽车"], [/交通|出行|打车|停车/, "交通"],
  [/服饰|衣服|鞋|装扮/, "服饰"], [/数码/, "数码"], [/电器|家电/, "电器"], [/美容|美发|美妆|化妆|个护/, "美容"], [/母婴|亲子|孩子|宝宝/, "孩子"],
  [/运动|健身|户外/, "运动"], [/快递|物流/, "快递"], [/居家|家居|家装/, "居家"], [/日用|百货|超市|便利店/, "日用"],
  [/水电|燃气|生活缴费/, "水电"], [/充值|通讯|话费|网费|宽带/, "通讯"], [/维修|装修/, "维修"], [/住房|物业|房产|房租|房贷/, "住房"],
  [/医疗|健康|药|医院/, "医疗"], [/书籍|图书/, "书籍"], [/教育|培训|文具|学习/, "学习"], [/长辈|孝敬/, "长辈"], [/礼物/, "礼物"],
  [/社交|请客/, "社交"], [/红包|人情|礼金/, "礼金"], [/亲友/, "亲友"], [/彩票/, "彩票"], [/公益|捐赠|慈善/, "捐赠"],
  [/酒店|旅行|旅游|景区/, "旅行"], [/休闲|娱乐|文化|游戏|电影|会员/, "娱乐"], [/办公/, "办公"], [/购物|网购|商业服务/, "购物"],
];
const ALI_CAT_IN = [[/工资|薪水|奖金|年终/, "工资"], [/兼职/, "兼职"], [/理财|投资|收益|利息/, "理财"], [/返现|返利|羊毛/, "薅羊毛"], [/红包|礼金|转账|亲友/, "礼金"]];
async function importRows(env, cfg, u, set, rows, dry) {
  const clean = [], skip = { dup: 0, bad: 0, self: 0 }, made = [];
  for (const r of rows) {
    const a = Math.round(Number(r.a) * 100);
    if (!(a > 0 && a <= MAX_AMT) || !/^\d{4}-\d\d-\d\d$/.test(r.d || "")) { skip.bad++; continue; }
    if (r.skip) { skip.self++; continue; }
    const k = r.k === "in" ? "in" : "out";
    const n = String(r.n || r.m || "").trim().slice(0, MAX_NAME) || "未命名";
    const rc = String(r.c || "").trim().slice(0, 8);
    let c = set.cats.some(x => x.n === rc && x.k === k) ? rc : null;
    // 记账软件（鲨鱼记账等）导出的表：分类名原样用，这里没有的就新建一个同名分类
    if (!c && r.nc && rc && !/^[\/\-]$/.test(rc) && set.cats.length < 100) {
      set.cats.push({ n: rc, k }); made.push({ n: rc, k }); c = rc;
    }
    const keep = c && r.nc;   // 原来就分好类的，不再按名字改
    if (!c && r.ac) for (const [re, cc] of k === "in" ? ALI_CAT_IN : ALI_CAT) if (re.test(r.ac) && set.cats.some(x => x.n === cc && x.k === k)) { c = cc; break; }
    if (!c && /红包/.test(r.ty || "") && k === "out" && set.cats.some(x => x.n === "礼金" && x.k === "out")) c = "礼金";
    if (!c && /红包|转账/.test((r.ty || "") + (r.ac || "")) && k === "in" && set.cats.some(x => x.n === "礼金" && x.k === "in")) c = "礼金";
    const g = keep ? null : guessCat(n + " " + (r.m || ""), k, set);
    if (!keep && sureCat(n, k, set)) c = sureCat(n, k, set);
    if (g && Object.keys(set.rules).some(kw => n.includes(kw))) c = g;
    if (!c) c = g;
    clean.push({ d: r.d, t: /^\d\d:\d\d/.test(r.t || "") ? r.t.slice(0, 5) : "12:00", a, k, c, n, m: String(r.m || "").slice(0, MAX_MEMO), s: "import", ...(r.nt ? { nt: 1 } : {}) });
  }
  // 去重：同一天、同一分钟、同金额、同收支，账本里已经有的跳过。按笔数对：账本里有 1 笔、文件里有 2 笔一样的，导入 1 笔
  // （鲨鱼记账导出的表没有时间，同一天两笔一样的午饭都算 12:00，不能当成重复）
  const byM = {};
  for (const e of clean) (byM[e.d.slice(0, 7)] = byM[e.d.slice(0, 7)] || []).push(e);
  const fresh = [], dups = [];
  for (const [ym, list] of Object.entries(byM)) {
    // 表里没写时间的（鲨鱼记账）：同一天、同金额、同收支就算已经有了，不管账本里那笔是几点记的
    // 每个键下面放账本里还没被「认领」的那几笔，认领一笔就拿掉一笔，这样能告诉用户是跟哪一笔重复
    const have = new Map(), day = new Map(), add = (m, k, x) => { if (!m.has(k)) m.set(k, []); m.get(k).push(x); };
    const take = (m, k, x) => { const a = m.get(k); if (!a) return; const i = a.indexOf(x); if (i >= 0) a.splice(i, 1); };
    for (const x of await getMonth(env, u.id, ym)) { add(have, `${x.d} ${x.t} ${x.a} ${x.k}`, x); add(day, `${x.d} ${x.a} ${x.k}`, x); }
    for (const e of list) {
      const key = `${e.d} ${e.t} ${e.a} ${e.k}`, dk = `${e.d} ${e.a} ${e.k}`, nt = e.nt;
      delete e.nt;
      const pool = nt ? day.get(dk) : have.get(key);
      if (pool && pool.length) {
        const x = pool[0];
        take(have, `${x.d} ${x.t} ${x.a} ${x.k}`, x); take(day, dk, x);
        skip.dup++;
        if (dups.length < 30) dups.push({ f: { d: e.d, t: nt ? "" : e.t, a: e.a, k: e.k, c: e.c || "", n: e.n, m: e.m || "" }, h: { d: x.d, t: x.t, a: x.a, k: x.k, c: x.c, n: x.n, m: x.m || "", s: x.s || "" } });
        continue;
      }
      fresh.push(e);
    }
  }
  // 还没分类的，交给 AI 按商家名分（导入时才做，预览只数一下）
  const unknown = [...new Set(fresh.filter(e => !e.c && e.k === "out").map(e => e.n))];
  if (!dry && unknown.length && (cfg.dsKey || cfg.zhipuKey || env.AI)) {
    try { const map = await aiCats(env, cfg, set, unknown); for (const e of fresh) if (!e.c && map[e.n]) e.c = map[e.n]; } catch (e) { console.log("import ai", errText(e)); }
  }
  for (const e of fresh) if (!e.c || (unknown.includes(e.n) && /^其它/.test(e.c))) { e.c = e.c || otherCat(set, e.k); e.q = 1; }
  const s = sumList(fresh);
  // 新建的分类只算这次真要导入的账里用到的
  const used = new Set(fresh.map(e => e.k + e.c)), newCats = made.filter(c => used.has(c.k + c.n));
  set.cats = set.cats.filter(c => !made.some(m => m.n === c.n && m.k === c.k) || used.has(c.k + c.n));
  const res = { dry, read: rows.length, fresh: fresh.length, skip, dups, out: s.out, inc: s.inc, unknown: unknown.length, newCats, sample: fresh.slice(0, 5).map(e => ({ ...e, c: e.c || "（导入时 AI 分）" })), from: fresh.map(e => e.d).sort()[0] || "", to: fresh.map(e => e.d).sort().pop() || "" };
  if (dry) return res;
  if (newCats.length) await putJ(env, "set:" + u.id, set);
  const items = fresh.map(e => cleanEntry({ ...e, q: e.q }, set));
  await saveEntries(env, u.id, items, Object.keys(byM));
  await useAdd(env, "import", { n: items.length });
  return res;
}

/* ---------- 快捷指令 / Siri：/api/s/<链接码>，带 key 和 say（或截图 image），回一句话 ---------- */
async function shortcutApi(req, env, code, url) {
  let b = {}, file = null;
  if (req.method === "POST") {
    const ct = req.headers.get("content-type") || "";
    if (ct.includes("json")) b = await req.json().catch(() => ({}));
    else if (ct.includes("form")) {
      const fd = await req.formData().catch(() => new FormData());
      for (const [k, v] of fd.entries()) { if (typeof v === "string") b[k] = v; else if (k === "image" || !file) file = v; }
    } else if (ct.startsWith("image/")) file = new File([await req.arrayBuffer()], "shot", { type: ct });
  }
  const key = String(b.key || url.searchParams.get("key") || ""), say = String(b.say || url.searchParams.get("say") || "").trim().slice(0, 500);
  const users = await getUsers(env), u = users.find(x => x.code === code);
  if (!u || !u.sk || !safeEq(key, u.sk)) return text("❌ 快捷指令的地址或密钥不对，到记账本的「快捷指令」里重新复制", 401);
  const cfg = await getCfg(env), set = await getSet(env, u.id), now = localParts(Date.now());
  const monthOut = async () => sumList(await getMonth(env, u.id, now.ym)).out;
  // 备份：快捷指令带 backup=1，回整本账的表格（和「全部 → 导出」一样，能再导回来）
  if (b.backup || url.searchParams.get("backup")) {
    const mi = await getJ(env, "mi:" + u.id, {}), all = [];
    for (const ym of Object.keys(mi).sort().reverse()) all.push(...await getMonth(env, u.id, ym));
    const q = v => /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
    const rows = [["日期", "时间", "收支", "分类", "名称", "金额", "备注"]].concat(all.map(e => [e.d, e.t || "", e.k === "in" ? "收入" : "支出", e.c, e.n, (e.a / 100).toFixed(2), e.m || ""]));
    const csv = "\uFEFF" + rows.map(r => r.map(x => q(String(x))).join(",")).join("\r\n");
    const name = `记账本备份_${now.ymd}.csv`;
    return new Response(csv, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(name)}`, "cache-control": "no-store", "x-jz-quiet": "1" } });
  }
  // 截图
  let img = String(b.image || ""), mime = String(b.mime || "image/jpeg");
  // 快捷指令里「从图像中提取文本」认出来的字，键 ocr（也认 text）
  const ocr = String(b.ocr || b.text || "").replace(/[ \t]+/g, " ").trim().slice(0, 4000);
  if (file) { const buf = new Uint8Array(await file.arrayBuffer()); mime = file.type || mime; let s = ""; for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000)); img = btoa(s); }
  if (img || ocr.length >= 4) {
    img = img.replace(/^data:[^,]+,/, "").replace(/\s/g, "");
    if (img.length > 8e6) return text("图片太大了，快捷指令里先「调整图像大小」到宽 1000 再发");
    const hash = (await sha256(img || "ocr:" + ocr.replace(/\s/g, ""))).slice(0, 24);
    if (await env.DB.get(`shot:${u.id}:${hash}`)) return text("这张图已经记过了");
    if (!aiOk("s" + u.id, 3000)) return text("太快了，等几秒再试");
    let items = [], firstErr;
    if (ocr.length >= 4) {
      try { items = (await textShotItems(env, cfg, ocr, set)).items; } catch (e) { firstErr = e; console.log("文字截图", errText(e)); }
    }
    if (!items.length && img) items = await visionItems(env, cfg, img, mime, set);   // 文字没认出来，再用看图兜底
    else if (!items.length && firstErr) throw firstErr;
    if (!items.length) return text("图里没认出金额，换一张清楚点的");
    const saved = items.map(e => cleanEntry({ ...e, s: "shot" }, set));
    // 同一笔（金额、日期、时间、收支都一样）已经在账上，就不再记一遍（截图换了一张、裁了一下也认得出来）
    const have = {};
    const fresh = [], dup = [];
    for (const e of saved) {
      const ym = e.d.slice(0, 7);
      if (!have[ym]) have[ym] = await getMonth(env, u.id, ym);
      if (have[ym].some(x => x.a === e.a && x.d === e.d && x.t === e.t && x.k === e.k) || fresh.some(x => x.a === e.a && x.d === e.d && x.t === e.t && x.k === e.k)) dup.push(e); else fresh.push(e);
    }
    if (fresh.length) { await saveEntries(env, u.id, fresh); await freshMark(env, u.id, fresh); }
    // 记住这张图，60 天内再发同一张就直接说记过了（KV 的过期时间单位是秒）
    try { await env.DB.put(`shot:${u.id}:${hash}`, "1", { expirationTtl: 60 * 86400 }); } catch (err) { console.log("shot mark", err && err.message); }
    if (!fresh.length) return text(`这笔已经记过了：${dup.map(e => `${e.n} ¥${yuan(e.a)}`).join("；")}`);
    let msg = `✓ 记好了：${fresh.map(e => `${e.c} · ${e.n} ¥${yuan(e.a)}`).join("；")}`;
    if (dup.length) msg += `\n（${dup.map(e => `${e.n} ¥${yuan(e.a)}`).join("；")} 之前记过，没再记）`;
    return text(`${msg}\n这个月已花 ¥${yuan(await monthOut())}`);
  }
  if (!say) return text("没听到内容。说一句，比如：午饭 25");
  // 问账
  if (/花了多少|花多少|用了多少|还剩多少|剩多少|预算/.test(say) && !/\d|[一二两三四五六七八九十百千]块/.test(say.replace(/多少/g, ""))) {
    const list = await getMonth(env, u.id, now.ym), s = sumList(list);
    const cat = set.cats.find(c => say.includes(c.n));
    if (cat) { const a = list.filter(e => e.c === cat.n).reduce((x, e) => x + e.a, 0); return text(`这个月${cat.n}花了 ¥${yuan(a)}，一共 ${list.filter(e => e.c === cat.n).length} 笔`); }
    let t = `这个月花了 ¥${yuan(s.out)}，一共 ${s.n} 笔`;
    if (set.budget) t += `，预算还剩 ¥${yuan(Math.max(0, set.budget - s.out))}`;
    if (Object.keys(s.cats).length) t += `\n最多的：${catLines(s.cats, s.out, 3)}`;
    return text(t);
  }
  if (!quickParse(say, set) && !aiOk("k" + u.id, 2500)) return text("太快了，等两秒再说");
  const { items } = await parseSay(env, cfg, say, set, "siri");
  const saved = items.map(e => cleanEntry(e, set));
  await saveEntries(env, u.id, saved);
  await freshMark(env, u.id, saved);
  return text(`✓ 记好了：${saved.map(e => `${e.c} · ${e.n} ¥${yuan(e.a)}`).join("；")}\n这个月已花 ¥${yuan(await monthOut())}`);
}

/* ---------- 管理接口：只管用户、推送、AI；看不到任何人的账 ---------- */
// 推送方式（月报、登录提醒共用）：type 空 = 不推；Bark/PushPlus 不重填就沿用原来的
function pushOf(b, cfg, old) {
  const t = b.type;
  if (!t) return null;
  if (t === "wxapp") { if (!cfg.apps.some(a => a.id === b.app)) return { error: "先选企业微信应用" }; const user = String(b.user || "").trim().replace(/[,，、\s]+/g, "|").slice(0, 200); return { type: t, app: b.app, user: user || "@all" }; }
  if (t === "wxbot") { if (!cfg.bots.some(x => x.id === b.bot)) return { error: "先选一个群机器人" }; return { type: t, bot: b.bot }; }
  if (t === "bark") { const x = String(b.url || "").trim(); if (!x && old && old.type === t) return old; if (!/^https:\/\/[^\s]+$/.test(x)) return { error: "Bark 地址要以 https:// 开头" }; return { type: t, url: x }; }
  if (t === "pushplus") { const x = String(b.token || "").trim(); if (!x && old && old.type === t) return old; if (!/^[A-Za-z0-9]{16,64}$/.test(x)) return { error: "PushPlus token 不对" }; return { type: t, token: x }; }
  return { error: "不认识的推送方式" };
}
async function adminApi(act, b, env) {
  const users = await getUsers(env);
  const saveUsers = () => putJ(env, "users", users);
  const findU = () => { const u = users.find(x => x.id === b.id); if (!u) throw new Error("找不到这个人"); return u; };
  const cfg = await getCfg(env);
  switch (act) {
    case "state": {
      const counts = {};
      const lastAcc = {}, locks = {};
      for (const u of users) {
        const [mi, A, lk] = await Promise.all([getJ(env, "mi:" + u.id, {}), getJ(env, "acc:" + u.id, null), lockOf(env, u.id)]);
        counts[u.id] = Object.values(mi).reduce((a, n) => a + n, 0);
        lastAcc[u.id] = accLast(A); locks[u.id] = lk;
      }
      return json({
        version: VERSION,
        users: users.map(u => ({ id: u.id, name: u.name, code: u.code, hasPass: !!u.ph, count: counts[u.id] || 0, push: pubPush(u.push), report: u.report !== false, last: lastAcc[u.id] || null, lock: locks[u.id] || null })),
        alert: pubPush(cfg.alert),
        apps: cfg.apps.map(a => ({ id: a.id, name: a.name, corpid: a.corpid, agentid: a.agentid, secret: a.secret ? "已填写" : "" })),
        bots: cfg.bots.map(x => ({ id: x.id, name: x.name, key: botKey(x.url), used: users.filter(u => u.push && u.push.type === "wxbot" && u.push.bot === x.id).map(u => u.name) })),
        ai: { bound: !!env.AI, hasDs: !!cfg.dsKey, hasZhipu: !!cfg.zhipuKey, dsModel: cfg.dsModel || "", zhipuModel: cfg.zhipuModel || "", visionModel: cfg.visionModel || "", first: cfg.aiFirst || "" },
        usage: useSum(await getJ(env, "usage", { days: {} })),
        lastReport: await getJ(env, "lastReport", null),
      });
    }
    case "user": {
      const name = String(b.name || "").trim().slice(0, 20);
      if (!name) return json({ error: "名字不能空" }, 400);
      if (b.id) { findU().name = name; }
      else {
        if (users.length >= 30) return json({ error: "最多 30 个人" }, 400);
        const pw = String(b.pass || "").trim();
        if (pw.length < 4) return json({ error: "要设一个至少 4 位的密码（账本是私人的）" }, 400);
        const u = { id: rid(8), name, code: rid(10, true), salt: rid(16), ver: 1 };
        u.ph = await hashPass(u.salt, pw);
        users.push(u);
      }
      await saveUsers();
      return json({ ok: true });
    }
    case "pass": {
      const u = findU(), pw = String(b.pass || "").trim();
      if (pw.length < 4) return json({ error: "密码至少 4 位" }, 400);
      u.salt = rid(16); u.ph = await hashPass(u.salt, pw); u.ver = (u.ver || 0) + 1;
      await saveUsers();
      await delK(env, "lk:" + u.id);   // 重设了密码就顺便解锁
      return json({ ok: true });
    }
    case "unlock": { const u = findU(); await delK(env, "lk:" + u.id); return json({ ok: true }); }
    case "relink": { const u = findU(); u.code = rid(10, true); u.ver = (u.ver || 0) + 1; delete u.sk; await saveUsers(); return json({ ok: true }); }
    case "deluser": {
      const u = findU();
      const mi = await getJ(env, "mi:" + u.id, {});
      for (const ym of Object.keys(mi)) await delK(env, `e:${u.id}:${ym}`);
      await delK(env, "mi:" + u.id); await delK(env, "set:" + u.id); await delK(env, "fresh:" + u.id); await delK(env, "acc:" + u.id); await delK(env, "lk:" + u.id);
      users.splice(users.indexOf(u), 1);
      await saveUsers();
      return json({ ok: true });
    }
    case "push": {
      const u = findU(), p = pushOf(b, cfg, u.push);
      if (p && p.error) return json(p, 400);
      if (p) u.push = p; else delete u.push;
      u.report = b.report !== false;
      await saveUsers();
      return json({ ok: true });
    }
    case "alert": {
      const p = pushOf(b, cfg, cfg.alert);
      if (p && p.error) return json(p, 400);
      if (p) cfg.alert = p; else delete cfg.alert;
      await putJ(env, "cfg", cfg);
      return json({ ok: true });
    }
    case "alerttest": {
      if (!cfg.alert) return json({ error: "还没设登录提醒推送" }, 400);
      await sendPush(env, cfg, cfg.alert, "记账本登录提醒", "🔔 记账本登录提醒测试：以后有人在陌生设备上打开记账本、或连续输错密码，会推到这里。");
      return json({ ok: true });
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
    case "pushtest": {
      const u = findU();
      if (!u.push) return json({ error: "这个人还没设推送方式" }, 400);
      await sendPush(env, cfg, u.push, "记账本", "📒 记账本测试：以后每月 1 号早上，上个月的账单小结会发到这里。");
      return json({ ok: true });
    }
    case "app": {
      const a = b.app || {};
      const name = String(a.name || "").trim().slice(0, 20) || "企业微信应用";
      const corpid = String(a.corpid || "").trim(), agentid = String(a.agentid || "").trim();
      if (!/^ww[0-9a-z]{10,30}$/i.test(corpid)) return json({ error: "企业ID 一般是 ww 开头" }, 400);
      if (!/^\d{5,12}$/.test(agentid)) return json({ error: "AgentId 是一串数字" }, 400);
      let x = cfg.apps.find(y => y.id === a.id);
      if (!x) { x = { id: rid(6) }; cfg.apps.push(x); }
      Object.assign(x, { name, corpid, agentid });
      if (a.secret && a.secret !== "已填写") x.secret = String(a.secret).trim();
      if (!x.secret) return json({ error: "要填 Secret" }, 400);
      await putJ(env, "cfg", cfg);
      return json({ ok: true });
    }
    case "bot": {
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
      return json({ ok: true });
    }
    case "delbot": {
      const used = users.filter(u => u.push && u.push.type === "wxbot" && u.push.bot === b.id);
      if (used.length) return json({ error: `还有人用这个机器人收月报：${used.map(u => u.name).join("、")}，先给他们换掉` }, 400);
      if (cfg.alert && cfg.alert.type === "wxbot" && cfg.alert.bot === b.id) return json({ error: "登录提醒在用这个机器人，先在「登录提醒」里换掉" }, 400);
      cfg.bots = cfg.bots.filter(x => x.id !== b.id);
      await putJ(env, "cfg", cfg);
      return json({ ok: true });
    }
    case "bottest": {
      const x = cfg.bots.find(y => y.id === b.id);
      if (!x) return json({ error: "机器人不存在了，刷新一下" }, 404);
      await sendPush(env, cfg, { type: "wxbot", bot: x.id }, "记账本", `📒 记账本：群机器人「${x.name}」配置正常 ✅`);
      return json({ ok: true });
    }
    case "delapp": {
      if (users.some(u => u.push && u.push.app === b.id)) return json({ error: "还有人用这个应用收月报，先给他们换掉" }, 400);
      if (cfg.alert && cfg.alert.app === b.id) return json({ error: "登录提醒在用这个应用，先在「登录提醒」里换掉" }, 400);
      cfg.apps = cfg.apps.filter(a => a.id !== b.id);
      await putJ(env, "cfg", cfg);
      return json({ ok: true });
    }
    case "ai": {
      if (b.clearDs) delete cfg.dsKey; else if (b.dsKey) cfg.dsKey = String(b.dsKey).trim().slice(0, 200);
      if (b.clearZhipu) delete cfg.zhipuKey; else if (b.zhipuKey) cfg.zhipuKey = String(b.zhipuKey).trim().slice(0, 200);
      cfg.dsModel = String(b.dsModel || "").trim().slice(0, 60);
      cfg.zhipuModel = String(b.zhipuModel || "").trim().slice(0, 60);
      cfg.visionModel = String(b.visionModel || "").trim().slice(0, 60);
      cfg.aiFirst = ["deepseek", "zhipu", "cf"].includes(b.first) ? b.first : "";
      await putJ(env, "cfg", cfg);
      return json({ ok: true });
    }
    case "aitest": {
      const set = { cats: DEF_CATS.map(([n, k]) => ({ n, k })), rules: {} };
      const t0 = Date.now();
      const { o, model } = await aiJSON(env, cfg, aiPrompt(set), String(b.say || "早上包子八块，打车二十三，晚上吃火锅两百一"));
      return json({ model, ms: Date.now() - t0, items: itemsFromAI(o, set, "say") });
    }
    case "export": return json({ ok: true, ...exportSettings(cfg, "记账本") });
    case "import": {
      const done = await importSettings(env, cfg, b.code);
      await putJ(env, "cfg", cfg);
      wxTok.clear();
      return json({ ok: true, done });
    }
    case "dsbal": {
      if (!cfg.dsKey) return json({ error: "还没填 DeepSeek Key" }, 400);
      return json({ bal: await dsBalance(cfg) });
    }
    case "reportnow": {
      const u = findU();
      if (!u.push) return json({ error: "这个人还没设推送方式" }, 400);
      const now = localParts(Date.now());
      await sendReport(env, cfg, u, prevYM(now.ym), now.m === 1);
      return json({ ok: true });
    }
  }
  return json({ error: "不认识的操作" }, 404);
}
function pubPush(p) {
  if (!p) return null;
  if (p.type === "wxapp") return { type: p.type, app: p.app, user: p.user };
  if (p.type === "wxbot") return { type: p.type, bot: p.bot };
  if (p.type === "bark") return { type: p.type, url: p.url.replace(/(https:\/\/[^/]+\/)([^/]{4})[^/]*/, "$1$2…") };
  if (p.type === "pushplus") return { type: p.type, token: p.token.slice(0, 4) + "…" };
  return null;
}

/* ---------- 每天跑一次：1 号早上发上个月月报，1 月 1 号再发去年年报 ---------- */
async function runDaily(env, sched) {
  const now = localParts(sched || Date.now());
  if (now.d !== 1) return;
  const key = "rep:" + now.ym;
  if (await env.DB.get(key)) return;
  await env.DB.put(key, "1", { expirationTtl: 40 * 86400 });
  const cfg = await getCfg(env), users = await getUsers(env), log = [];
  for (const u of users) {
    if (!u.push || u.report === false) continue;
    try { await sendReport(env, cfg, u, prevYM(now.ym), now.m === 1); log.push({ u: u.name, ok: true }); }
    catch (e) { log.push({ u: u.name, ok: false, err: errText(e) }); }
  }
  await putJ(env, "lastReport", { at: Date.now(), ym: prevYM(now.ym), log });
}
async function sendReport(env, cfg, u, ym, withYear) {
  const list = await getMonth(env, u.id, ym), s = sumList(list), p = sumList(await getMonth(env, u.id, prevYM(ym)));
  const [y, m] = ym.split("-").map(Number);
  let t = `📒 ${m} 月账单\n`;
  if (!s.n) t += "这个月一笔都没记。";
  else {
    t += `一共花了 ¥${yuan(s.out)}${p.out ? `，比 ${m === 1 ? 12 : m - 1} 月${s.out >= p.out ? "多" : "少"} ¥${yuan(Math.abs(s.out - p.out))}` : ""}\n`;
    if (s.inc) t += `收入 ¥${yuan(s.inc)}\n`;
    t += catLines(s.cats, s.out, 4);
    try {
      if (cfg.dsKey || cfg.zhipuKey || env.AI) {
        const text2 = await aiSummary(env, cfg, "月度", { 月份: ym, 支出元: s.out / 100, 分类支出元: Object.fromEntries(Object.entries(s.cats).map(([k, v]) => [k, v / 100])), 上个月支出元: p.out / 100 });
        if (text2) { t += "\n\n" + text2; await putJ(env, `sum:${u.id}:${ym}`, { text: text2, at: Date.now() }); }
      }
    } catch {}
  }
  if (withYear) {
    const d = await yearData(env, u.id, y);
    if (d.n) t += `\n\n🎉 ${y} 年一共花了 ¥${yuan(d.out)}，收入 ¥${yuan(d.inc)}，记了 ${d.n} 笔\n最多的：${catLines(d.cats, d.out, 3)}`;
  }
  await sendPush(env, cfg, u.push, `${m} 月账单`, t);
}
async function sendPush(env, cfg, p, title, body) {
  if (p.type === "wxapp") {
    const a = cfg.apps.find(x => x.id === p.app);
    if (!a) throw new Error("它用的企业微信应用已经删掉了");
    return sendWxApp(env, a, p.user, body);
  }
  if (p.type === "wxbot") {
    const x = cfg.bots.find(y => y.id === p.bot);
    if (!x) throw new Error("它用的群机器人已经删掉了");
    const r = await postJSON(x.url, { msgtype: "text", text: { content: body } });
    if (r.errcode !== 0) throw new Error(`群机器人报错：${r.errcode} ${r.errmsg || ""}`);
    return;
  }
  if (p.type === "bark") {
    const r = await postJSON(p.url.replace(/\/+$/, ""), { title, body, group: "记账本" });
    if (r.code !== 200) throw new Error(`Bark 报错：${r.code} ${r.message || ""}`);
    return;
  }
  if (p.type === "pushplus") {
    const r = await postJSON("https://www.pushplus.plus/send", { token: p.token, title, content: body.replace(/\n/g, "<br>"), template: "html" });
    if (r.code !== 200) throw new Error(`PushPlus 报错：${r.code} ${r.msg || ""}`);
    return;
  }
  throw new Error("不认识的推送方式");
}
const wxTok = new Map();
async function wxToken(env, app, fresh) {
  const now = Date.now(), sig = app.corpid + "/" + app.agentid, key = "tok:" + app.id;
  if (!fresh) {
    const m = wxTok.get(app.id);
    if (m && m.exp > now && m.c === sig) return m.t;
    const k = await getJ(env, key, null);
    if (k && k.exp > now && k.c === sig) { wxTok.set(app.id, k); return k.t; }
  }
  const r = await getJSON(`https://qyapi.weixin.qq.com/cgi-bin/gettoken?corpid=${encodeURIComponent(app.corpid)}&corpsecret=${encodeURIComponent(app.secret)}`);
  if (!r.access_token) throw new Error(`「${app.name}」取 token 失败：${r.errcode} ${r.errmsg || ""}`);
  const t = { t: r.access_token, exp: now + (r.expires_in || 7200) * 1000 - 300e3, c: sig };
  wxTok.set(app.id, t);
  await putJ(env, key, t, { expirationTtl: Math.max(60, (r.expires_in || 7200) - 300) });
  return t.t;
}
async function sendWxApp(env, app, touser, content) {
  for (let i = 0; i < 2; i++) {
    const t = await wxToken(env, app, i > 0);
    const r = await postJSON(`https://qyapi.weixin.qq.com/cgi-bin/message/send?access_token=${t}`, { touser, msgtype: "text", agentid: Number(app.agentid) || app.agentid, text: { content } });
    if (r.errcode === 0) { if (r.invaliduser) throw new Error(`成员账号不存在或不在应用可见范围：${r.invaliduser}`); return; }
    if (i === 0 && [40014, 42001, 40001].includes(r.errcode)) continue;
    throw new Error(`企业微信报错：${r.errcode} ${String(r.errmsg || "").split(",")[0]}`);
  }
}
async function dsBalance(cfg) {
  const res = await fetch("https://api.deepseek.com/user/balance", { headers: { authorization: "Bearer " + cfg.dsKey }, signal: AbortSignal.timeout(15000) });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`DeepSeek ${res.status} ${j.error?.message || ""}`);
  const b = (j.balance_infos || []).find(x => x.currency === "CNY") || (j.balance_infos || [])[0] || {};
  return { ok: !!j.is_available, total: b.total_balance || "0", granted: b.granted_balance || "0" };
}

/* ---------- 用量统计（留最近 40 天） ---------- */
async function useAdd(env, kind, extra = {}) {
  try {
    const U = await getJ(env, "usage", { days: {}, last: null });
    const d = localParts(Date.now()).ymd, day = (U.days[d] = U.days[d] || {}), e = (day[kind] = day[kind] || { n: 0 });
    e.n += extra.n || 1;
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
const aiSeen = new Map();
function aiOk(id, gap = 4000) {
  const now = Date.now(), last = aiSeen.get(id) || 0;
  if (now - last < gap) return false;
  aiSeen.set(id, now);
  return true;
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
async function sha256(s) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map(x => x.toString(16).padStart(2, "0")).join("");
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
  const s = await verify(env, getCookie(req, "jz_a"));
  return !!(s && s.k === "a");
}
async function hashPass(salt, pass) { return sha256(salt + ":" + pass); }
function safeEq(a, b) {
  a = String(a); b = String(b);
  let r = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) r |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return r === 0;
}
/* 密码输错：管理页（"a"）和每个人的账本分开记，按网络地址分开，一个锁了不影响别的。
   错 5 次锁一会儿：第一次 1 分钟，第二次 5 分钟，之后 15 分钟；1 小时没再输错就从头算 */
const LOCK_MIN = [1, 5, 15];
function minLeft(ms) { return Math.max(1, Math.ceil(ms / 60000)); }
async function getLocks(env, scope) {
  const L = await getJ(env, "lk:" + scope, null) || {}, now = Date.now();
  for (const [ip, f] of Object.entries(L)) if (!(f.until > now) && now - (f.t || 0) > 3600e3) delete L[ip];
  return L;
}
async function checkLock(env, scope, ip) {
  const f = (await getLocks(env, scope))[ip];
  if (f && f.until > Date.now()) return `密码错太多次了，${minLeft(f.until - Date.now())} 分钟后再试`;
  return null;
}
async function addFail(env, scope, ip, noLock) {
  const L = await getLocks(env, scope), now = Date.now();
  const f = L[ip] = L[ip] || { n: 0, lv: 0 };
  f.n++; f.t = now;
  let msg = noLock ? "密码不对" : `密码不对（还能试 ${5 - f.n} 次）`;
  if (f.n >= 5) {
    if (noLock) { f.n = 0; msg = "密码不对"; }
    else { const m = LOCK_MIN[Math.min(f.lv, LOCK_MIN.length - 1)]; f.until = now + m * 60e3; f.lv++; f.n = 0; msg = `密码错了 5 次，先等 ${m} 分钟再试`; }
  }
  await putJ(env, "lk:" + scope, L, { expirationTtl: 86400 });
  return msg;
}
async function clearFail(env, scope, ip) {
  const L = await getJ(env, "lk:" + scope, null);
  if (!L || !L[ip]) return;
  delete L[ip];
  if (Object.keys(L).length) await putJ(env, "lk:" + scope, L, { expirationTtl: 86400 }); else await delK(env, "lk:" + scope);
}
// 管理页用：这个人的账本现在锁着没有（最晚解锁的那个）
async function lockOf(env, uid) {
  const L = await getLocks(env, uid), now = Date.now();
  const until = Math.max(0, ...Object.values(L).map(f => f.until || 0));
  return until > now ? { until, min: minLeft(until - now) } : null;
}
function getCookie(req, name) {
  const m = (req.headers.get("cookie") || "").match(new RegExp("(?:^|;\\s*)" + name + "=([^;]+)"));
  return m ? m[1] : "";
}
const cookie = (n, v, age) => `${n}=${v}; Path=/; Max-Age=${age}; HttpOnly; Secure; SameSite=Lax`;
const clearCookie = n => `${n}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;

/* ---------- 工具 ---------- */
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
async function getCfg(env) {
  const c = await getJ(env, "cfg", {});
  if (!Array.isArray(c.apps)) c.apps = [];
  if (!Array.isArray(c.bots)) c.bots = [];
  return c;
}
async function getUsers(env) { return getJ(env, "users", []); }
// KV 写完后最多要等 60 秒各处才读得到新值；刚写过的先从内存里读
const recent = new Map();
// KV 刚写进去的数据，别的节点可能要过几十秒才读得到（快捷指令刚记的，打开网页却看不到）。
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
  // 同一个键写太快会被 KV 拦（429），等一下再写，最多试 5 次
  for (let i = 0; ; i++) {
    try { await env.DB.put(k, s, opt); break; }
    catch (e) { if (i >= 4 || !/429|Too Many/i.test(String(e?.message || e))) throw e; await new Promise(r => setTimeout(r, 1100 * (i + 1))); }
  }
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
  const shared = [localParts, yuan].map(f => f.toString()).join("\n");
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

/* ---------- 企业微信群机器人 ---------- */
const BOT_RE = /^https:\/\/qyapi\.weixin\.qq\.com\/cgi-bin\/webhook\/send\?key=[\w-]{8,}$/;
function botKey(url) { const k = (String(url).match(/key=([\w-]+)/) || [])[1] || ""; return k ? k.slice(0, 4) + "…" + k.slice(-4) : ""; }

/* ---------- 截图里常见的英文 / 半截 logo → 中文品牌名 ---------- */
const BRANDS = [[/UNI\s*QLO|^QLO|QLO品牌/i, "优衣库"], [/KFC/i, "肯德基"], [/McDonald|麦当劳/i, "麦当劳"], [/Starbucks/i, "星巴克"], [/luckin/i, "瑞幸咖啡"], [/MIXUE/i, "蜜雪冰城"], [/HEYTEA/i, "喜茶"], [/IKEA/i, "宜家"], [/Decathlon|DECATHLON/i, "迪卡侬"], [/MUJI/i, "无印良品"]];
