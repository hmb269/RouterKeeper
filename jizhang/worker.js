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

/* ---------- 网页（自动生成，别改这里） ---------- */
const PAGE_HTML = "<!doctype html>\n<html lang=\"zh-CN\">\n<head>\n<meta charset=\"utf-8\">\n<meta name=\"viewport\" content=\"width=device-width,initial-scale=1,viewport-fit=cover\">\n<meta name=\"apple-mobile-web-app-capable\" content=\"yes\">\n<meta name=\"mobile-web-app-capable\" content=\"yes\">\n<meta name=\"apple-mobile-web-app-title\" content=\"记账本\">\n<meta name=\"apple-mobile-web-app-status-bar-style\" content=\"default\">\n<meta name=\"theme-color\" content=\"#EEF0FA\">\n<meta name=\"format-detection\" content=\"telephone=no\">\n<link rel=\"apple-touch-icon\" href=\"/icon180.png\">\n__MANIFEST__\n<title>__TITLE__</title>\n__CSS__\n</head>\n<body>\n<div id=\"app\"><div class=\"boot\">加载中…</div></div>\n<div id=\"toast\"></div>\n__BOOT__\n__APP__\n</body>\n</html>\n";
const APP_CSS = ":root{--bg:#EEF0FA;--card:#fff;--ink:#1E2440;--sub:#5B6080;--faint:#8A8FAA;--line:#EEF0F6;--acc:#5B5BD6;--acc2:#ECECFB;--ok:#1F7A4D;--bad:#D6453D;--chip:#F1F2F8;--warn:#FFF7E3}\n*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}\nhtml,body{margin:0;background:var(--bg);color:var(--ink);font-family:-apple-system,BlinkMacSystemFont,\"PingFang SC\",\"Noto Sans SC\",\"Microsoft YaHei\",sans-serif;font-size:16px;line-height:1.45}\nhtml,body{overscroll-behavior-y:contain}\nbutton,input,textarea,select{font:inherit;color:inherit}\n#app{max-width:560px;margin:0 auto;padding:calc(env(safe-area-inset-top) + 16px) 16px calc(env(safe-area-inset-bottom) + 120px)}\n.boot{padding:80px 0;text-align:center;color:var(--sub)}\n.top{display:flex;justify-content:space-between;align-items:center;gap:10px}\n.kicker{font-size:14px;color:var(--sub)}\n.lock{display:flex;align-items:center;gap:5px;font-size:12px;color:var(--sub);background:#fff;border-radius:14px;padding:5px 10px}\nh1{font-size:30px;margin:6px 0 14px;font-weight:700}\nh2{font-size:17px;font-weight:600;margin:20px 2px 10px;display:flex;align-items:baseline;justify-content:space-between;gap:8px}\nh2 small{font-size:13px;font-weight:400;color:var(--sub)}\n.card{background:var(--card);border-radius:22px;padding:16px 18px;margin-bottom:12px;box-shadow:0 6px 20px rgba(30,36,64,.06)}\n.big{font-size:36px;font-weight:700;letter-spacing:-.5px;line-height:1.2}\n.mid{font-size:24px;font-weight:700}\n.s13{font-size:13px;color:var(--sub)}\n.s12{font-size:12px;color:var(--faint)}\n.row{display:flex;justify-content:space-between;align-items:center;gap:10px}\n.barbg{height:8px;background:var(--bg);border-radius:4px;overflow:hidden;margin-top:12px}\n.barbg>div{height:8px;border-radius:4px;background:var(--acc)}\n.barbg.over>div{background:var(--bad)}\n.nav{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:6px;margin:4px 0 6px}\n.nav button{border:0;background:#fff;border-radius:16px;padding:10px 0 8px;font-size:13px;color:var(--ink);cursor:pointer;display:flex;flex-direction:column;align-items:center;gap:3px}\n.nav button svg{width:22px;height:22px;stroke:var(--acc)}\n.list{background:var(--card);border-radius:20px;padding:2px 14px;box-shadow:0 6px 20px rgba(30,36,64,.06);margin-bottom:12px;overflow:hidden;isolation:isolate}\n.dayh{display:flex;justify-content:space-between;font-size:13px;color:var(--faint);margin:14px 6px 6px}\n.it{display:flex;align-items:center;gap:12px;padding:11px 0;border-bottom:1px solid var(--line);cursor:pointer}\n.it:last-child{border-bottom:0}\n.ic{display:flex;align-items:center;justify-content:center;font-size:15px;font-weight:600;flex:none}\n.it .ic{width:40px;height:40px;border-radius:13px}\n.it .tx{flex:1;min-width:0}\n.it .nm{font-size:15px;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}\n.it .sb{font-size:12px;color:var(--sub);margin-top:1px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}\n.it .am{font-size:16px;font-weight:600;white-space:nowrap}\n.it .am.in{color:var(--ok)}\n.it.q .ic{box-shadow:0 0 0 2px #F2B705}\n.it.hl{animation:hl 1.6s ease}\n@keyframes hl{0%{background:#FFF3C4}100%{background:var(--card)}}\n@media (prefers-reduced-motion:reduce){.it.hl{animation:none}}\n.qtag{font-size:11px;background:#FFF3C4;color:#7A5A00;border-radius:6px;padding:1px 6px;margin-left:6px}\n.empty{text-align:center;color:var(--sub);padding:34px 10px;font-size:15px;line-height:1.7}\n.dock{position:fixed;left:50%;transform:translateX(-50%);bottom:calc(env(safe-area-inset-bottom) + 14px);width:min(528px,calc(100% - 28px));background:#fff;border-radius:30px;padding:7px;display:flex;align-items:center;gap:8px;box-shadow:0 10px 30px rgba(30,36,64,.16);z-index:30}\n.dockfade{position:fixed;left:0;right:0;bottom:0;height:110px;background:linear-gradient(rgba(238,240,250,0),var(--bg) 55%);pointer-events:none;z-index:29}\n.dock .rb{width:46px;height:46px;border-radius:23px;border:0;display:flex;align-items:center;justify-content:center;flex:none;cursor:pointer;font-size:20px}\n.dock .mic{background:var(--acc);color:#fff}\n.dock .mic.on{background:var(--bad)}\n.dock .cam{background:var(--chip);color:var(--acc)}\n.dock .cam svg,.dock .mic svg{width:22px;height:22px}\n.dock input{flex:1;min-width:0;border:0;outline:none;font-size:16px;background:transparent;padding:0 4px}\n.dock .go{height:44px;padding:0 16px;border-radius:22px;border:0;background:var(--ink);color:#fff;font-size:15px;font-weight:600;flex:none;cursor:pointer;white-space:nowrap}\n.dock .go:disabled{opacity:.6}\n.seg{display:flex;background:#fff;border-radius:14px;padding:3px;gap:2px}\n.seg button{flex:1;border:0;background:transparent;padding:7px 14px;border-radius:11px;font-size:14px;color:var(--sub);cursor:pointer;white-space:nowrap}\n.seg button.on{background:var(--acc);color:#fff}\n.hdr{display:flex;align-items:center;justify-content:space-between;gap:10px;margin:4px 0 14px}\n.hdr h1{margin:0;font-size:22px;text-align:center;flex:1}\n.circ{width:40px;height:40px;border-radius:20px;border:0;background:#fff;font-size:20px;color:var(--sub);cursor:pointer;flex:none}\n.circ:disabled{opacity:.35}\n.back{border:0;background:none;color:var(--acc);font-size:16px;cursor:pointer;padding:6px 0}\n.cbar{padding:7px 0;cursor:pointer}\n.cbar .row{font-size:14px}\n.cbar .barbg{margin-top:6px}\n.cbar.on .row span:first-child{font-weight:700;color:var(--acc)}\n.bars{display:flex;align-items:flex-end;gap:5px;height:110px;margin-top:14px}\n.bars>div{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:flex-end;gap:4px;height:110px;cursor:pointer}\n.bars i{display:block;width:100%;border-radius:4px;background:var(--acc);min-height:2px}\n.bars span{font-size:10px;color:#6B7090}\n.ai{font-size:14px;line-height:1.75;color:#3A4060;margin-top:8px;white-space:pre-wrap}\n.lbl{font-size:13px;color:var(--sub);margin:12px 0 6px}\n.field{width:100%;border:1px solid #E3E5EF;background:#fff;border-radius:12px;padding:11px 12px;font-size:16px;outline:none}\n.field:focus{border-color:var(--acc)}\nselect.field{height:46px;padding:0 10px}\n.row2{display:flex;gap:10px}.row2>*{flex:1;min-width:0}\n.btn{display:block;width:100%;height:50px;border-radius:25px;border:0;font-size:16px;font-weight:600;cursor:pointer;margin-top:12px}\n.btn.pri{background:var(--ink);color:#fff}\n.btn.acc{background:var(--acc);color:#fff}\n.btn.out{background:#fff;border:1.5px solid #C9CBE6;color:var(--ink);font-weight:500}\n.btn.del{background:transparent;color:var(--bad);font-weight:500}\n.btn:disabled{opacity:.55}\n.link{background:none;border:0;color:var(--acc);font-size:15px;padding:6px 0;cursor:pointer}\n.chips{display:flex;flex-wrap:wrap;gap:8px}\n.chips button{border:0;border-radius:14px;padding:7px 12px;font-size:14px;cursor:pointer;background:var(--chip);color:var(--ink)}\n.chips button.on{background:var(--acc);color:#fff}\n.mask{position:fixed;inset:0;background:rgba(20,24,44,.38);z-index:50;display:flex;align-items:flex-end;justify-content:center}\n.sheet{background:var(--bg);width:min(560px,100%);max-height:92vh;overflow:auto;border-radius:24px 24px 0 0;padding:16px 18px calc(env(safe-area-inset-bottom) + 20px)}\n.sheet h3{margin:0 0 12px;font-size:18px;display:flex;justify-content:space-between;align-items:center}\n.help{font-size:13px;color:var(--sub);line-height:1.6}\n.note{font-size:13px;line-height:1.6;background:var(--warn);color:#7A4B00;border-radius:14px;padding:10px 12px;margin:10px 0}\n.ok-note{background:#E9F7EF;color:#1F5E3C}\n.kv{display:flex;flex-direction:column;gap:7px;font-size:14px}\n.kv .row b{font-weight:600}\n.code{display:flex;align-items:center;gap:8px;background:#fff;border-radius:12px;padding:10px 12px;font-size:13px;word-break:break-all}\n.code code{flex:1}\n.code button{flex:none;border:0;background:var(--acc2);color:var(--acc);border-radius:10px;padding:6px 10px;font-size:13px;cursor:pointer}\n.steps{font-size:14px;line-height:1.75;background:#fff;border-radius:16px;padding:12px 14px 12px 34px;margin:8px 0}\n.steps li{margin:2px 0}\n.catgrid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px 8px}\n.catgrid button{border:0;background:transparent;display:flex;flex-direction:column;align-items:center;gap:5px;font-size:12px;color:#3A4060;cursor:pointer;padding:0}\n.catgrid b{width:46px;height:46px;border-radius:15px;display:flex;align-items:center;justify-content:center;font-size:16px}\n.cchips button{display:flex;align-items:center;gap:6px;padding:5px 12px 5px 5px}\n.cchips button.on{box-shadow:inset 0 0 0 2px var(--acc);background:var(--acc2);color:var(--ink)}\n.catgrid .add b{border:1.5px dashed #B5B8D6;color:var(--acc);background:transparent}\n.pitem{background:#fff;border-radius:16px;padding:10px 12px;margin-bottom:8px}\n.pitem .row2{align-items:center}\n.pitem input{border:1px solid #E3E5EF;border-radius:10px;padding:8px 10px;font-size:15px;width:100%;outline:none}\n.pitem .x{flex:none;width:32px;height:32px;border-radius:16px;border:0;background:var(--chip);color:var(--sub);cursor:pointer}\n.pitem select{border:1px solid #E3E5EF;border-radius:10px;padding:0 8px;height:38px;font-size:14px;background:#fff;width:100%}\n.login{max-width:360px;margin:60px auto 0;text-align:center}\n.login .ic{width:72px;height:72px;border-radius:18px}\n.login h1{margin:14px 0 6px}\n.login .field{margin-top:18px;text-align:center}\n.usetb{width:100%;border-collapse:collapse;margin-top:6px;font-size:13px;table-layout:fixed}\n.usetb th{text-align:left;font-weight:500;padding:5px 4px 5px 0;width:38%}\n.usetb td{padding:5px 2px;text-align:right;vertical-align:top}.usetb td span{color:#6b7280;font-size:12px}\n.usetb tr+tr{border-top:1px solid rgba(30,36,64,.07)}\n.uitem{padding:12px 0;border-bottom:1px solid var(--line)}\n.uitem:last-child{border-bottom:0}\n.uitem .acts{display:flex;flex-wrap:wrap;gap:8px;margin-top:8px}\n.uitem .acts button{border:0;background:var(--chip);border-radius:12px;padding:6px 10px;font-size:13px;cursor:pointer}\n#toast{opacity:0;visibility:hidden;pointer-events:none;position:fixed;left:50%;top:calc(env(safe-area-inset-top) + 12px);transform:translate(-50%,-120px);background:var(--ink);color:#fff;padding:11px 16px;border-radius:16px;font-size:14px;line-height:1.5;max-width:calc(100% - 32px);white-space:pre-line;z-index:99;transition:transform .25s,opacity .2s,visibility .25s;text-align:center}\n#toast.show{opacity:1;visibility:visible;pointer-events:auto;transform:translate(-50%,0)}\n#toast.bad{background:var(--bad)}\n#ptr{position:fixed;left:50%;top:calc(env(safe-area-inset-top) + 4px);transform:translateX(-50%);z-index:60;background:rgba(255,255,255,.95);color:var(--acc);font-size:14px;font-weight:600;padding:8px 16px;border-radius:18px;box-shadow:0 6px 18px rgba(30,36,64,.15);pointer-events:none;opacity:0;transition:opacity .15s}\n.filters{display:flex;gap:8px;margin:10px 0}\n.filters select{flex:1;min-width:0;border:0;background:#fff;border-radius:14px;height:38px;padding:0 8px;font-size:13px}\n.search{display:flex;align-items:center;gap:8px;background:#fff;border-radius:14px;padding:0 12px;height:46px}\n.search input{flex:1;border:0;outline:none;font-size:16px;background:transparent}\n.stat{font-size:13px;color:#3A4060;background:#FFF1E6;border-radius:12px;padding:10px 12px}\n.src{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}\n.src button{border:1.5px solid #fff;background:#fff;border-radius:16px;padding:12px 6px;display:flex;flex-direction:column;align-items:center;gap:5px;cursor:pointer;font-size:13px}\n.src button b{width:36px;height:36px;border-radius:11px;display:flex;align-items:center;justify-content:center;font-size:15px}\n.src button small{font-size:11px;color:#6B7090}\n.src button.on{border-color:var(--acc)}\n\n/* ===== 主题 A 清新（默认） ===== */\n.hname{font-size:26px;font-weight:700;margin-top:2px}\n.sumA{display:flex;gap:16px;align-items:center;margin-top:12px}\n.dn{position:relative;width:112px;height:112px;flex:none}\n.dn svg{display:block}\n.dnc{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center}\n.dnc small{font-size:11px;color:var(--faint)}\n.dnc b{font-size:20px;font-weight:700;letter-spacing:-.3px}\n.sumR{flex:1;min-width:0;display:flex;flex-direction:column;gap:7px}\n.sumR .barbg{margin-top:2px;height:6px}.sumR .barbg>div{height:6px}\n.lg{display:flex;align-items:center;gap:6px;font-size:12px;color:#3A4060}\n.lg i{width:8px;height:8px;border-radius:4px;flex:none}\n.lg span{margin-left:auto;color:var(--faint)}\n.themes{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px}\n.themes button{border:0;background:none;padding:0;display:flex;flex-direction:column;align-items:center;gap:6px;font-size:13px;color:var(--ink);cursor:pointer}\n.themes b{width:100%;height:64px;border-radius:14px;position:relative;box-shadow:inset 0 0 0 1px rgba(0,0,0,.06);display:block}\n.themes b i{position:absolute;left:10px;height:6px;border-radius:3px;width:40%;top:14px}\n.themes b i+i{top:26px;width:60%}\n.themes b em{position:absolute;right:8px;bottom:6px;font-style:normal;font-size:16px}\n.themes button.on b{box-shadow:0 0 0 2.5px var(--acc)}\n.themes button.on{font-weight:600;color:var(--acc)}\n\n/* ===== 主题 B 暖色手账 ===== */\nhtml[data-theme=\"b\"]{--bg:#FBF5EC;--ink:#231C17;--sub:#5E554C;--faint:#7D7266;--line:#EFE4D6;--acc:#D9622B;--acc2:#FFEBDD;--chip:#F4E9DC;--warn:#FFF4E0}\nhtml[data-lay=\"b\"] .card,html[data-lay=\"b\"] .list{box-shadow:0 6px 20px rgba(120,80,40,.06)}\nhtml[data-lay=\"b\"] .it{border-bottom-style:dashed;border-color:#EADFD2}\nhtml[data-lay=\"b\"] .dock .go,html[data-lay=\"b\"] .btn.pri{background:var(--ink)}\n.topB{display:flex;justify-content:space-between;align-items:flex-end;gap:10px;margin-bottom:12px}\n.bigB{font-size:40px;font-weight:800;letter-spacing:-1px;line-height:1.15}\n.bigB span{font-size:16px;color:var(--sub);font-weight:500;letter-spacing:0}\n.wk{display:flex;gap:4px;margin-top:8px}\n.wk>div{flex:1;display:flex;flex-direction:column;align-items:center;gap:5px}\n.wb{height:56px;width:100%;display:flex;align-items:flex-end;justify-content:center}\n.wb i{display:block;width:14px;border-radius:7px;background:var(--acc);opacity:.32}\n.wk span{font-size:11px;color:var(--faint)}.wk span.on{color:var(--ink);font-weight:700}\n.wk .wd{flex:1;display:flex;flex-direction:column;align-items:center;gap:5px;background:none;border:0;padding:0;margin:0;font:inherit;color:inherit;cursor:pointer;-webkit-tap-highlight-color:transparent}\n.wk .wd.pick .wb i{background:var(--acc)!important;opacity:1!important}\n.wk .wd.pick span{color:var(--acc);font-weight:700}\n.topcats{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:4px;margin:4px 0 12px}\n.topcats button{border:0;background:none;padding:0;display:flex;flex-direction:column;align-items:center;gap:3px;cursor:pointer;color:var(--ink)}\n.topcats .ic{box-shadow:0 3px 10px rgba(120,80,40,.1);background:#fff!important}\n.topcats span{font-size:11px;white-space:nowrap}.topcats small{font-size:10px;color:var(--faint)}\n.navB{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;margin-bottom:4px}\n.navB button{flex:1;border:0;background:#fff;border-radius:14px;height:38px;display:flex;align-items:center;justify-content:center;gap:5px;font-size:13px;color:var(--ink);cursor:pointer;box-shadow:0 3px 10px rgba(120,80,40,.05)}\n.dockB{position:fixed;left:50%;transform:translateX(-50%);bottom:calc(env(safe-area-inset-bottom) + 14px);width:min(528px,calc(100% - 28px));display:flex;align-items:center;gap:10px;z-index:30}\n.dockB .pill{flex:1;min-width:0;height:56px;background:#fff;border-radius:28px;display:flex;align-items:center;padding:0 8px 0 18px;gap:6px;box-shadow:0 10px 30px rgba(120,80,40,.16)}\n.dockB input{flex:1;min-width:0;border:0;outline:none;font-size:16px;background:transparent}\n.dockB .rb{border:0;display:flex;align-items:center;justify-content:center;cursor:pointer;flex:none}\n.dockB .cam{width:42px;height:42px;border-radius:21px;background:var(--acc2);color:var(--acc)}\n.dockB .cam svg{width:21px;height:21px}\n.dockB .big{width:62px;height:62px;border-radius:31px;background:var(--acc);color:#fff;box-shadow:0 10px 24px rgba(0,0,0,.18);font-size:20px;font-weight:700}\n.dockB .big svg{width:26px;height:26px}\n.dockB .big.on{background:var(--bad)}\n.dockB .big.send{background:var(--ink);box-shadow:0 10px 24px rgba(43,36,32,.35)}\nhtml[data-lay=\"b\"] .dockfade{background:linear-gradient(transparent,var(--bg) 55%);height:120px}\n\n/* ===== 主题 C 深色头部 ===== */\nhtml[data-theme=\"c\"]{--bg:#F3F4FA;--acc:#6B4BD8;--acc2:#EEE9FF}\n.hdrC{margin:calc(-16px - env(safe-area-inset-top)) -16px 0;padding:calc(env(safe-area-inset-top) + 18px) 22px 46px;background:linear-gradient(150deg,var(--h1,#3E3FB8) 0%,var(--h2,#6B4BD8) 60%,var(--h3,#8E5BE0) 100%);color:#fff;border-radius:0 0 28px 28px}\n.bigC{font-size:40px;font-weight:800;letter-spacing:-1px;line-height:1.2}\n.lgC{display:grid;grid-template-columns:1fr 1fr;gap:6px 12px;margin-top:14px;font-size:12px;color:rgba(255,255,255,.88)}\n.lgC div{display:flex;align-items:center;gap:6px;white-space:nowrap;overflow:hidden}\n.lgC i{width:8px;height:8px;border-radius:4px;flex:none}\n.navC{display:flex;justify-content:space-between;margin-top:18px;padding:0 6px}\n.navC button{border:0;background:none;color:#fff;display:flex;flex-direction:column;align-items:center;gap:5px;font-size:12px;cursor:pointer}\n.navC b{width:44px;height:44px;border-radius:15px;background:rgba(255,255,255,.16);display:flex;align-items:center;justify-content:center}\n.bodyC{position:relative;margin-top:-28px;background:#fff;border-radius:24px;padding:2px 16px 8px;box-shadow:0 10px 30px rgba(30,36,64,.08)}\n.bodyC .list{box-shadow:none;padding:0;margin:0;background:transparent;overflow:visible}\n.bodyC .btn.out{margin-bottom:8px}\n.dockC{background:#1E2440}\n.dockC input{color:#fff}.dockC input::placeholder{color:rgba(255,255,255,.55)}\n.dockC .mic{background:linear-gradient(150deg,var(--h1,#5B5BD6),var(--h3,#8E5BE0))}\n.dockC .cam{background:rgba(255,255,255,.12);color:#fff}\n.dockC .go{background:#fff;color:#1E2440}\n/* iPhone 的日期/时间框有自己的最小宽度，会挤出去盖住旁边的框 */\ninput[type=date].field,input[type=time].field,.pitem input[type=date]{min-width:0;width:100%;max-width:100%;-webkit-appearance:none;appearance:none;box-sizing:border-box;display:block;height:46px;text-align:left;background:#fff}\ninput[type=date]::-webkit-date-and-time-value,input[type=time]::-webkit-date-and-time-value{text-align:left}\n.row2>div{min-width:0}\n\n/* 向左滑删除 */\n.rw{position:relative;overflow:hidden;margin:0 -14px}\n.rw .it{-webkit-user-select:none;user-select:none;-webkit-touch-callout:none;position:relative;z-index:1;background:var(--card);padding:11px 14px;transition:transform .2s;touch-action:pan-y}\n.rw:not(:last-child) .it{border-bottom:1px solid var(--line)}\nhtml[data-lay=\"b\"] .rw:not(:last-child) .it{border-bottom:1px dashed #EADFD2}\n.rw:last-child .it{border-bottom:0}\n.rw.drag .it{transition:none}\n.rw.open .it{transform:translateX(-84px)}\n.rdel{position:absolute;right:0;top:0;bottom:0;width:84px;border:0;background:#EF4444;color:#fff;font-size:15px;font-weight:600;cursor:pointer}\n.rdel{opacity:0;transition:opacity .15s}\n.rw.open .rdel,.rw.drag .rdel{opacity:1}\n.rw.gone{opacity:.4;pointer-events:none}\n\n/* 图表 */\n.seg.per{margin:0 0 12px}\n.ksw{flex:0 1 180px}\n.lc{display:block;width:100%;height:auto;margin-top:8px;overflow:visible}\n.lc-g{stroke:var(--line);stroke-width:1}\n.lc-avg{stroke:var(--faint);stroke-width:1;stroke-dasharray:4 4}\n.lc-l{fill:none;stroke:var(--acc);stroke-width:2;stroke-linejoin:round;stroke-linecap:round;vector-effect:non-scaling-stroke}\n.lc-p{fill:var(--card);stroke:var(--acc);stroke-width:2;vector-effect:non-scaling-stroke}\n.lc-p.on{fill:var(--acc)}\n.lc-t{font-size:10px;fill:var(--faint)}\n.rank{padding:6px 14px}\n.rk{display:flex;align-items:center;gap:12px;padding:10px 0;cursor:pointer}\n.rk:not(:last-child){border-bottom:1px solid var(--line)}\n.rk>.ic{flex:none}\n.rkr{flex:1;min-width:0}\n.rkr .row{font-size:14px}\n.rk.on .rkr b{color:var(--acc)}\n.rkb{height:6px;background:var(--bg);border-radius:3px;overflow:hidden;margin-top:7px}\n.rkb i{display:block;height:6px;border-radius:3px;background:var(--acc)}\n.rkb.over i{background:var(--bad)}\n.bad{color:var(--bad)}\n/* 预算 */\n.bgt{display:flex;align-items:center;gap:18px;margin-top:10px}\n.bgr{position:relative;flex:none;width:110px;height:110px}\n.bgc{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;font-size:15px}\n.bgc small{font-size:12px;color:var(--faint)}\n.bgc b{font-size:20px}\n.bgk{flex:1;min-width:0;display:flex;flex-direction:column;gap:6px}\n.bgl{padding-bottom:6px;border-bottom:1px solid var(--line);font-size:15px}\n.bgl b{font-size:20px}\n.pickg{max-height:42vh;overflow:auto;padding:4px 0}\n.pickg button{border-radius:14px;padding:6px 0}\n.pickg button.on{background:var(--acc2);box-shadow:inset 0 0 0 2px var(--acc)}\n.ympk{border:0;background:var(--card);font:inherit;font-size:20px;font-weight:700;color:var(--ink,inherit);cursor:pointer;padding:6px 10px 6px 16px;border-radius:22px;display:inline-flex;align-items:center;gap:8px;box-shadow:0 3px 12px rgba(30,36,64,.08)}\n.ympk .dd{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;border-radius:12px;background:var(--acc);color:#fff;font-style:normal}\n.wheel{position:relative;display:flex;gap:8px;height:220px;margin:6px 0 14px}\n.whc{flex:1;position:relative;overflow:hidden;-webkit-mask-image:linear-gradient(transparent,#000 30%,#000 70%,transparent);mask-image:linear-gradient(transparent,#000 30%,#000 70%,transparent)}\n.whs{height:100%;overflow-y:scroll;scroll-snap-type:y mandatory;padding:88px 0;box-sizing:border-box;scrollbar-width:none;-webkit-overflow-scrolling:touch}\n.whs::-webkit-scrollbar{display:none}\n.whi{height:44px;line-height:44px;text-align:center;font-size:18px;color:var(--sub);scroll-snap-align:center;cursor:pointer}\n.whi.on{color:inherit;font-weight:700;font-size:20px}\n.whi.off{opacity:.3}\n.whband{position:absolute;left:0;right:0;top:88px;height:44px;border-top:1px solid var(--line,rgba(0,0,0,.1));border-bottom:1px solid var(--line,rgba(0,0,0,.1));pointer-events:none}\n.lsel{display:flex;justify-content:flex-end;margin:6px 4px -6px}\n.lsel .link{font-size:13px;padding:2px 4px}\nbody.selecting .lsel{visibility:hidden}\n.it .ck{display:none;width:22px;height:22px;border-radius:11px;border:2px solid var(--faint);flex:none;box-sizing:border-box}\nbody.selecting .it .ck{display:block}\nbody.selecting .it.on .ck{border-color:var(--acc);background:var(--acc) url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='white' stroke-width='3' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M5 12l5 5 9-10'/%3E%3C/svg%3E\") center/14px no-repeat}\nbody.selecting .rdel{display:none}\n.selbar{position:fixed;left:0;right:0;bottom:0;z-index:60;display:flex;align-items:center;gap:12px;background:var(--card);box-shadow:0 -4px 20px rgba(20,24,44,.12);padding:12px 18px calc(env(safe-area-inset-bottom) + 12px)}\n.selbar .s13{flex:1}\n.selbar .sdel{width:auto;height:auto;margin:0;padding:8px 18px;background:#EF4444;color:#fff;border:0}\n.selbar .sdel:disabled{opacity:.4}\nbody.selecting .dock,body.selecting .dockB,body.selecting .dockfade{display:none}\n\n.hs{display:flex;gap:4px;overflow-x:auto;scroll-snap-type:x proximity;-webkit-overflow-scrolling:touch;scrollbar-width:none;margin:10px -4px 10px;padding:0 4px 2px}\n.hs::-webkit-scrollbar{display:none}\n.hs button{flex:none;border:0;background:none;font-size:15px;color:var(--sub);padding:8px 10px 6px;border-bottom:2px solid transparent;scroll-snap-align:center;white-space:nowrap;cursor:pointer}\n.hs button.on{color:var(--ink);font-weight:700;border-bottom-color:var(--acc)}\n.dnc{padding:0 16px;text-align:center}\n.dnc b{white-space:nowrap;line-height:1.15}\n.cdet{margin:2px -6px 10px;border-radius:14px;background:var(--bg);overflow:hidden}\n.cdet .dayh{padding:8px 10px 4px;margin:0}\n.cdet .list{box-shadow:none;margin:0 6px 6px}\n\n/* ===== 更多主题（配色，版式沿用 a/b/c） ===== */\nhtml[data-theme=\"b\"] .it .nm{font-weight:600}\nhtml[data-theme=\"b\"] .dayh{color:var(--sub);font-weight:500}\nhtml[data-theme=\"d\"]{--bg:#F6F6F3;--ink:#1F1F1F;--sub:#5C5C57;--faint:#85857F;--line:#ECECE6;--acc:#E0A800;--acc2:#FFF4C9;--chip:#F1F0EA;--warn:#FFF7D6}\nhtml[data-theme=\"d\"] .btn.pri,html[data-theme=\"d\"] .dock .go,html[data-theme=\"d\"] .seg button.on{background:#1F1F1F;color:#FFD84D}\nhtml[data-theme=\"d\"] .ympk .dd{background:#1F1F1F;color:#FFD84D}\nhtml[data-theme=\"d\"] .hs button.on{border-bottom-color:#F5C518}\nhtml[data-theme=\"e\"]{--bg:#EDF6F2;--ink:#14302A;--sub:#4C6860;--faint:#77918A;--line:#E1EEE8;--acc:#1E9468;--acc2:#DDF2E9;--chip:#E5F1EC;--warn:#FFF6E0}\nhtml[data-theme=\"f\"]{--bg:#FDF2F5;--ink:#2E1A22;--sub:#6A5059;--faint:#8E7480;--line:#F4E1E8;--acc:#D2456F;--acc2:#FDE3EC;--chip:#F8E7EE;--warn:#FFF4E6}\nhtml[data-theme=\"g\"]{--bg:#EFF5FB;--acc:#1F6FD1;--acc2:#E2EEFB;--h1:#1F5FC2;--h2:#1F7FD6;--h3:#1FA8C9}\nhtml[data-theme=\"h\"]{--bg:#F4F2EE;--ink:#1E1E22;--sub:#5D5A55;--faint:#85817A;--acc:#B48A2E;--acc2:#F4ECDA;--h1:#141416;--h2:#26262B;--h3:#3A3530}\nhtml[data-theme=\"h\"] .navC b{background:rgba(201,162,75,.22)}\nhtml[data-theme=\"d\"] .btn.acc{background:#F5C518;color:#1F1F1F}\n\n/* 导入预览：跳过的重复两笔对比 */\n.dups{margin:10px 0 4px}\n.dpair{background:var(--bg);border-radius:14px;padding:4px 10px;margin-bottom:8px}\n.dpr{display:flex;align-items:center;gap:8px;padding:7px 0}\n.dpr+.dpr{border-top:1px dashed var(--line)}\n.dpr .tx{flex:1;min-width:0}.dpr .nm{font-size:14px;font-weight:600;color:var(--ink)}.dpr .sb{font-size:12px;color:var(--sub);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}\n.dpr .am{font-weight:700;color:var(--ink)}.dpr .am.in{color:var(--ok)}\n.dtag{flex:none;font-size:11px;padding:2px 6px;border-radius:8px;background:var(--acc2,#eee);color:var(--acc);font-weight:600}\n\n/* 花呗：蓝底白字 */\n/* 首页往下滑接着看更早的月份 */\n.mdiv{display:flex;align-items:baseline;justify-content:space-between;gap:10px;margin:26px 4px 2px;padding:10px 14px;border-radius:16px;background:var(--card);box-shadow:0 4px 14px rgba(30,36,64,.06)}\n.mdiv b{font-size:17px;color:var(--ink)}.mdiv span{font-size:12px;color:var(--sub)}\n.older{display:flex;align-items:center;justify-content:center;gap:10px;min-height:56px;margin:12px 0 4px;font-size:13px;color:var(--faint)}\n.older i{flex:1;height:1px;background:var(--line);max-width:60px}\n.older .spin{width:14px;height:14px;border-radius:50%;border:2px solid var(--line);border-top-color:var(--acc);animation:spin .8s linear infinite}\n@keyframes spin{to{transform:rotate(360deg)}}\n/* 回到顶部：底部中间的小胶囊，毛玻璃，带当前月份 */\n#totop{position:fixed;left:50%;bottom:calc(env(safe-area-inset-bottom) + 22px);z-index:28;display:flex;align-items:center;gap:7px;height:38px;padding:0 14px 0 5px;border:0;border-radius:19px;background:rgba(255,255,255,.82);-webkit-backdrop-filter:blur(14px) saturate(1.6);backdrop-filter:blur(14px) saturate(1.6);box-shadow:0 8px 24px rgba(20,24,44,.16),inset 0 0 0 1px rgba(255,255,255,.6);color:var(--ink);font:inherit;font-size:13px;cursor:pointer;opacity:0;pointer-events:none;transform:translate(-50%,14px) scale(.96);transition:opacity .22s,transform .25s cubic-bezier(.2,.9,.3,1.2),bottom .25s;-webkit-tap-highlight-color:transparent}\n#totop.hi{bottom:calc(env(safe-area-inset-bottom) + 92px)}\n#totop.on{opacity:1;pointer-events:auto;transform:translate(-50%,0) scale(1)}\n#totop:active{transform:translate(-50%,0) scale(.94)}\n#totop i{display:flex;align-items:center;justify-content:center;width:28px;height:28px;border-radius:50%;background:var(--acc);color:#fff;flex:none}\n#totop b{font-weight:700}\n#totop b+span{color:var(--sub);padding-left:7px;border-left:1px solid var(--line)}\n@media (prefers-reduced-motion:reduce){#totop{transition:opacity .2s}}\n[data-theme=\"d\"] #totop i{background:#1F1F1F;color:#F5C518}\n/* 刚截图识别的账：红框排在最上面，下次打开回到自己的日期里。红框和卡片同一个圆角，里面的行被圆角裁齐 */\n.pinb{margin:10px 0 14px;border-radius:20px;box-shadow:0 0 0 2px var(--bad),0 6px 20px rgba(214,69,61,.12)}\n.pinb .list,.bodyC .pinb .list{margin:0;padding:0 14px;border-radius:20px;overflow:hidden;background:var(--card);box-shadow:none;animation:pinIn .45s ease both}\n.bodyC .pinb{margin:12px 0 10px}\n@keyframes pinIn{from{opacity:0;transform:translateY(-6px)}to{opacity:1;transform:none}}\n\n/* 改一笔：一页放下，分类区自己滚，保存按钮固定在底部 */\n.sheet.edsh{display:flex;flex-direction:column;overflow:hidden;overscroll-behavior:contain;height:88vh;height:88dvh;max-height:88dvh;padding-bottom:0}\n.edsh h3{flex:0 0 auto;margin-bottom:8px}\n.edsh #eb{display:flex;flex-direction:column;flex:1 1 auto;min-height:0}\n.edsh #eb>*{flex:0 0 auto}\n.edsh #eb>.ecg{flex:1 1 0;min-height:96px;overflow-y:auto;overscroll-behavior:contain;touch-action:pan-y}\n.edsh .lbl{margin:7px 0 3px;font-size:12px}\n.edsh .field{padding:9px 11px}\n.edsh .seg button{padding:6px 14px}\n.edsh .ecg{overflow:auto;-webkit-overflow-scrolling:touch;display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:4px 2px;align-content:start;margin:0 -4px;padding:2px 4px 8px}\n.ecg button{border:0;background:transparent;display:flex;flex-direction:column;align-items:center;gap:3px;padding:5px 0 4px;border-radius:13px;cursor:pointer;color:var(--ink);font-size:11px;min-width:0}\n.ecg .cn{max-width:100%;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}\n.ecg button.on{background:var(--acc2);box-shadow:inset 0 0 0 2px var(--acc)}\n.ecg button.on .cn{color:var(--acc);font-weight:600}\n.edft{display:flex;gap:10px;padding:10px 0 calc(env(safe-area-inset-bottom) + 12px);border-top:1px solid var(--line);background:var(--bg)}\n.edft .btn{margin:0;height:48px}\n.edft #dl{flex:0 0 96px;background:var(--chip)}\n.edft #sv{flex:1}\n.edrow .edd{flex:0 0 40%}.edrow .edt{flex:0 0 24%}\n.edrow .field{padding-left:9px;padding-right:6px}\n.edsh .row2>*{min-width:0}\n/* 管理页：登录设备 */\n.accrow{display:flex;justify-content:space-between;align-items:center;gap:8px;width:100%;margin-top:8px;padding:9px 12px;border:0;border-radius:12px;background:var(--chip);color:var(--sub);font-size:13px;text-align:left;cursor:pointer;line-height:1.45}\n.accrow>span:last-child{font-size:18px;opacity:.5;flex:none}\n.acctx{min-width:0}\n.accbad{display:inline-block;margin-left:6px;color:var(--bad);font-weight:600}\n.acci{padding:10px 0;border-top:1px solid var(--line);font-size:14px;line-height:1.5}\n.acci .row{align-items:flex-start}\n.acci.bad .acct{color:var(--bad)}\n.acct{font-weight:600}.accd{color:var(--ink)}.accw{color:var(--faint);font-size:13px;word-break:break-all}\n.acci .link{font-size:14px;padding:4px 0 0}\n.acctag{font-size:12px;font-weight:500;color:var(--bad);background:rgba(214,69,61,.1);padding:2px 8px;border-radius:10px}\n\n.lockrow{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-top:6px;padding:8px 12px;border-radius:12px;background:#FDECEC;color:#B3261E;font-size:13px}.lockrow .link{color:#B3261E;font-weight:600;flex:none}\n";
const APP_JS = "\"use strict\";\nconst $ = s => document.querySelector(s);\nconst app = $(\"#app\");\nconst esc = s => String(s ?? \"\").replace(/[&<>\"']/g, c => ({ \"&\": \"&amp;\", \"<\": \"&lt;\", \">\": \"&gt;\", '\"': \"&quot;\", \"'\": \"&#39;\" })[c]);\nconst DAY = 864e5, WK = \"日一二三四五六\";\n// 分类颜色：按用途分几组\nconst PAL = {};\nfor (const [cs, col] of [\n  [\"餐饮 零食 水果 酒水饮料 烟酒\", [\"#FFF1E6\", \"#E0661B\"]], [\"买菜 蔬菜 工资 兼职 理财 薅羊毛\", [\"#E7F6EC\", \"#1F9254\"]],\n  [\"交通 汽车 加油 汽车用品 旅行\", [\"#E8F0FF\", \"#2F66D6\"]], [\"购物 服饰 美容\", [\"#FDE8F2\", \"#C2367A\"]],\n  [\"日用 居家 快递 液化气 水电\", [\"#E2F5F5\", \"#13858A\"]], [\"住房 维修 电器 数码\", [\"#EFEAFF\", \"#6A45CF\"]],\n  [\"医疗 捐赠 党费\", [\"#FDECEC\", \"#D23B3B\"]], [\"孩子 学习 书籍 办公\", [\"#FFF6D9\", \"#B07D00\"]],\n  [\"亲友 礼金 礼物 长辈 社交 社团\", [\"#FFE8EA\", \"#D0384E\"]], [\"娱乐 运动 彩票\", [\"#ECEBFF\", \"#5049D6\"]],\n  [\"通讯 花呗 京东白条\", [\"#E4F2FD\", \"#1F73C2\"]], [\"其它\", [\"#EEF0F4\", \"#5B6080\"]],\n]) for (const c of cs.split(\" \")) PAL[c] = col;\nconst PAL2 = [[\"#FFF1E6\", \"#C25E14\"], [\"#E8EFFF\", \"#2F5BD3\"], [\"#E5F6EE\", \"#1E7F50\"], [\"#FDE7F3\", \"#B0306E\"], [\"#EFEAFF\", \"#6440C8\"], [\"#FFF8DB\", \"#8A6A00\"], [\"#E3F5F5\", \"#16797A\"]];\nfunction colOf(c) {\n  if (PAL[c]) return PAL[c];\n  let h = 0; for (const ch of String(c)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;\n  return PAL2[h % PAL2.length];\n}\n// 分类图标：自己画的线条图（主题 A、C）和表情（主题 B）。自己加的分类没有图标，就用第一个字\nconst CICON = {\n  买菜: '<path d=\"M4 9.5h16l-1.6 9.2a2 2 0 0 1-2 1.8H7.6a2 2 0 0 1-2-1.8z\"/><path d=\"M8.5 9.5l3.5-5 3.5 5M10 14v3M14 14v3\"/>',\n  餐饮: '<path d=\"M5 3v5a2 2 0 0 0 4 0V3M7 3v18\"/><path d=\"M17 21v-8M17 13c-1.8 0-3-2.2-3-5s1.2-5 3-5 3 2.2 3 5-1.2 5-3 5z\"/>',\n  花呗: '<circle cx=\"12\" cy=\"12\" r=\"2.4\"/><path d=\"M12 9.6c-2-3-1-6 0-6.6 1 .6 2 3.6 0 6.6zM14.4 12c3-2 6-1 6.6 0-.6 1-3.6 2-6.6 0zM12 14.4c2 3 1 6 0 6.6-1-.6-2-3.6 0-6.6zM9.6 12c-3 2-6 1-6.6 0 .6-1 3.6-2 6.6 0z\"/>',\n  京东白条: '<rect x=\"3\" y=\"6\" width=\"18\" height=\"12\" rx=\"2.5\"/><path d=\"M3 10h18M7 14.5h4\"/>',\n  通讯: '<path d=\"M5.5 4h3l1.5 4-2 1.5a11 11 0 0 0 6.5 6.5l1.5-2 4 1.5v3a2 2 0 0 1-2 2A15.5 15.5 0 0 1 3.5 6a2 2 0 0 1 2-2z\"/>',\n  服饰: '<path d=\"M8.5 3.5l-5 3 2 3.5 2-1v11.5h9V9l2 1 2-3.5-5-3a3.5 3.5 0 0 1-7 0z\"/>',\n  住房: '<path d=\"M3.5 11L12 4l8.5 7\"/><path d=\"M5.5 9.5V20h13V9.5\"/><path d=\"M10 20v-5.5h4V20\"/>',\n  水电: '<path d=\"M13 3L6 13.5h5L10 21l7-10.5h-5z\"/>',\n  亲友: '<circle cx=\"9\" cy=\"8\" r=\"3\"/><path d=\"M3.5 20a5.5 5.5 0 0 1 11 0\"/><circle cx=\"16.5\" cy=\"9\" r=\"2.5\"/><path d=\"M15.5 14.1a4.5 4.5 0 0 1 5.5 4.4\"/>',\n  礼金: '<rect x=\"5\" y=\"3\" width=\"14\" height=\"18\" rx=\"2.5\"/><path d=\"M5 8.5c3 2 11 2 14 0\"/><circle cx=\"12\" cy=\"13\" r=\"2.2\"/>',\n  汽车: '<path d=\"M5 15.5V11l2-4.5h10l2 4.5v4.5\"/><rect x=\"3\" y=\"11\" width=\"18\" height=\"6\" rx=\"2\"/><circle cx=\"7.5\" cy=\"17.5\" r=\"1.6\"/><circle cx=\"16.5\" cy=\"17.5\" r=\"1.6\"/>',\n  加油: '<rect x=\"4\" y=\"4\" width=\"10\" height=\"16\" rx=\"1.5\"/><path d=\"M4 10h10M14 9h2.5a1.5 1.5 0 0 1 1.5 1.5V17a1.5 1.5 0 0 0 3 0V8l-3-3M2.5 20h13\"/>',\n  交通: '<rect x=\"5\" y=\"3\" width=\"14\" height=\"15\" rx=\"2.5\"/><path d=\"M5 11h14M8 18v2.5M16 18v2.5\"/><circle cx=\"8.5\" cy=\"14.5\" r=\".9\"/><circle cx=\"15.5\" cy=\"14.5\" r=\".9\"/>',\n  党费: '<path d=\"M5 21V4M5 4h12l-2.5 3.5L17 11H5\"/>',\n  水果: '<path d=\"M12 7.5c-1.5-1-5-1.5-6.5 1.5S5 17 8 19.5c1.5 1.2 2.8.5 4 .5s2.5.7 4-.5c3-2.5 4-7.5 2.5-10.5S13.5 6.5 12 7.5z\"/><path d=\"M12 7.5c0-2 1-3.5 3-4\"/>',\n  零食: '<ellipse cx=\"12\" cy=\"12\" rx=\"4.5\" ry=\"3.5\"/><path d=\"M7.5 12L3 8.5v7zM16.5 12L21 8.5v7z\"/>',\n  居家: '<path d=\"M5 11V8a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v3\"/><path d=\"M3 13a2 2 0 0 1 4 0v2h10v-2a2 2 0 0 1 4 0v5H3z\"/><path d=\"M5 18v2M19 18v2\"/>',\n  购物: '<path d=\"M5 8h14l-1 12.5H6z\"/><path d=\"M9 10V6.5a3 3 0 0 1 6 0V10\"/>',\n  日用: '<path d=\"M12 3.5s6 6.4 6 10.6a6 6 0 0 1-12 0c0-4.2 6-10.6 6-10.6z\"/><path d=\"M9.5 14.5a2.5 2.5 0 0 0 2.5 2.5\"/>',\n  液化气: '<rect x=\"6\" y=\"7\" width=\"12\" height=\"14\" rx=\"4\"/><path d=\"M9 7V4h6v3M6 13h12\"/>',\n  快递: '<path d=\"M3.5 7.5L12 3l8.5 4.5v9L12 21l-8.5-4.5z\"/><path d=\"M3.5 7.5L12 12l8.5-4.5M12 12v9\"/>',\n  汽车用品: '<circle cx=\"12\" cy=\"12\" r=\"8.5\"/><circle cx=\"12\" cy=\"12\" r=\"2\"/><path d=\"M3.5 12H10M14 12h6.5M12 14v6.5\"/>',\n  医疗: '<rect x=\"4\" y=\"4\" width=\"16\" height=\"16\" rx=\"4.5\"/><path d=\"M12 8.5v7M8.5 12h7\"/>',\n  旅行: '<rect x=\"4\" y=\"7\" width=\"16\" height=\"13\" rx=\"2.5\"/><path d=\"M9 7V4.5h6V7M9 7v13M15 7v13\"/>',\n  运动: '<path d=\"M6.5 6.5v11M17.5 6.5v11M3.5 9v6M20.5 9v6M6.5 12h11\"/>',\n  娱乐: '<rect x=\"3\" y=\"6\" width=\"18\" height=\"12\" rx=\"2.5\"/><path d=\"M10 9.5v5l4.5-2.5z\"/>',\n  学习: '<path d=\"M2 9.5L12 5l10 4.5-10 4.5z\"/><path d=\"M6 11.5V16c1.5 1.5 3.5 2 6 2s4.5-.5 6-2v-4.5M22 9.5V15\"/>',\n  办公: '<rect x=\"5\" y=\"3\" width=\"14\" height=\"18\" rx=\"2\"/><path d=\"M9 8h6M9 12h6M9 16h3\"/>',\n  美容: '<path d=\"M11 3l1.8 4.7 4.7 1.8-4.7 1.8L11 16l-1.8-4.7-4.7-1.8 4.7-1.8z\"/><path d=\"M18 14.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z\"/>',\n  孩子: '<circle cx=\"12\" cy=\"12.5\" r=\"7.5\"/><path d=\"M9.2 14.6a3.4 3.4 0 0 0 5.6 0\"/><path d=\"M9.5 11h.01M14.5 11h.01\"/><path d=\"M12 5c0-1.2 1-2 2-1.5\"/>',\n  长辈: '<circle cx=\"10\" cy=\"5\" r=\"2.2\"/><path d=\"M10 8.5v5.5l-3 7M10 14l2.5 7M10 9.5l-3 3.5M10 9.5l4 2.5M16.5 12v9M16.5 12c0-1.5 2.5-1.5 2.5 0\"/>',\n  社交: '<path d=\"M4 4.5h11a1.5 1.5 0 0 1 1.5 1.5v6a1.5 1.5 0 0 1-1.5 1.5H9l-4 3v-3H4A1.5 1.5 0 0 1 2.5 12V6A1.5 1.5 0 0 1 4 4.5z\"/><path d=\"M19.5 8.5h.5a1.5 1.5 0 0 1 1.5 1.5v6a1.5 1.5 0 0 1-1.5 1.5h-1v3l-4-3h-4\"/>',\n  烟酒: '<path d=\"M7 3h10l-.5 5a4.5 4.5 0 0 1-9 0z\"/><path d=\"M12 12.5V20M8 20.5h8M7.3 6.5h9.4\"/>',\n  数码: '<rect x=\"4\" y=\"5\" width=\"16\" height=\"11\" rx=\"1.5\"/><path d=\"M2 19h20\"/>',\n  书籍: '<path d=\"M12 6c-2-1.5-5-2-8.5-1.5V19c3.5-.5 6.5 0 8.5 1.5 2-1.5 5-2 8.5-1.5V4.5C17 4 14 4.5 12 6zM12 6v14.5\"/>',\n  礼物: '<rect x=\"4\" y=\"10\" width=\"16\" height=\"10\" rx=\"1.5\"/><path d=\"M3 10h18M12 10v10\"/><path d=\"M12 10c-1.5-4-6-4.5-6-2s6 2 6 2zM12 10c1.5-4 6-4.5 6-2s-6 2-6 2z\"/>',\n  彩票: '<circle cx=\"8\" cy=\"9\" r=\"4\"/><circle cx=\"16\" cy=\"9\" r=\"4\"/><circle cx=\"12\" cy=\"16\" r=\"4\"/>',\n  捐赠: '<path d=\"M12 20s-7.5-4.5-7.5-10A4.2 4.2 0 0 1 12 7.5 4.2 4.2 0 0 1 19.5 10c0 5.5-7.5 10-7.5 10z\"/>',\n  社团: '<path d=\"M12 3l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.4l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z\"/>',\n  电器: '<rect x=\"3\" y=\"6\" width=\"18\" height=\"12\" rx=\"2\"/><path d=\"M8 21h8M9 3l3 3 3-3\"/>',\n  蔬菜: '<path d=\"M15 9L5 19.5c-.5.5-1.2 0-1-.6L8.5 8.5A4 4 0 0 1 15 9z\"/><path d=\"M14 6.5L16 3M15.5 8l4-1M8 12l2 2M6.5 15.5L8 17\"/>',\n  维修: '<path d=\"M15 4a4.5 4.5 0 0 0-4.3 5.9L4 16.6V20h3.4l6.7-6.7A4.5 4.5 0 0 0 20 9l-3 1-2-2 1-3z\"/>',\n  酒水饮料: '<path d=\"M10 2.5h4M10.5 2.5V6L8 9v11.5h8V9l-2.5-3V2.5M8 13h8\"/>',\n  其它: '<circle cx=\"6\" cy=\"12\" r=\"1.2\"/><circle cx=\"12\" cy=\"12\" r=\"1.2\"/><circle cx=\"18\" cy=\"12\" r=\"1.2\"/>',\n  工资: '<rect x=\"3\" y=\"7\" width=\"18\" height=\"13\" rx=\"2.5\"/><path d=\"M3 11h18\"/><path d=\"M16 15.5h2\"/><path d=\"M6 7l9-3.5 1.5 3.5\"/>',\n  兼职: '<circle cx=\"12\" cy=\"12\" r=\"8.5\"/><path d=\"M12 7.5V12l3 2\"/>',\n  理财: '<path d=\"M3 20h18\"/><path d=\"M4 16l5-5 4 3 7-7\"/><path d=\"M15 7h5v5\"/>',\n  薅羊毛: '<path d=\"M4 7h16v3a2 2 0 0 0 0 4v3H4v-3a2 2 0 0 0 0-4z\"/><path d=\"M9.5 14.5l5-5M10 10h.01M14 14h.01\"/>',\n};\nconst CEMOJI = { 买菜: \"🥬\", 餐饮: \"🍜\", 花呗: \"🌸\", 京东白条: \"💳\", 通讯: \"📱\", 服饰: \"👕\", 住房: \"🏠\", 水电: \"⚡\", 亲友: \"👨‍👩‍👧\", 礼金: \"🧧\", 汽车: \"🚗\", 加油: \"⛽\", 交通: \"🚌\", 党费: \"🚩\", 水果: \"🍎\", 零食: \"🍬\", 居家: \"🛋️\", 购物: \"🛍️\", 日用: \"🧻\", 液化气: \"🔥\", 快递: \"📦\", 汽车用品: \"🛞\", 医疗: \"💊\", 旅行: \"🧳\", 运动: \"🏋️\", 娱乐: \"🎬\", 学习: \"🎓\", 办公: \"📄\", 美容: \"💄\", 孩子: \"🧸\", 长辈: \"👵\", 社交: \"💬\", 烟酒: \"🍷\", 数码: \"💻\", 书籍: \"📖\", 礼物: \"🎁\", 彩票: \"🎱\", 捐赠: \"❤️\", 社团: \"⭐\", 电器: \"📺\", 蔬菜: \"🥕\", 维修: \"🔧\", 酒水饮料: \"🥤\", 其它: \"▫️\", 工资: \"💰\", 兼职: \"⏰\", 理财: \"📈\", 薅羊毛: \"🎟️\" };\n// 主题：[代号, 名字, 底色, 主色, 版式]。版式 a 清新卡片 / b 手账（表情图标）/ c 彩色头部；同一个版式可以配不同颜色\nconst THEMES = [\n  [\"a\", \"清新\", \"#EEF0FA\", \"#5B5BD6\", \"a\"], [\"b\", \"暖色手账\", \"#FBF5EC\", \"#D9622B\", \"b\"], [\"c\", \"深色头部\", \"#3E3FB8\", \"#8E5BE0\", \"c\"],\n  [\"d\", \"鲨鱼黄\", \"#F6F6F3\", \"#F5C518\", \"a\"], [\"e\", \"薄荷绿\", \"#EDF6F2\", \"#1E9468\", \"a\"], [\"f\", \"樱花手账\", \"#FDF2F5\", \"#D2456F\", \"b\"],\n  [\"g\", \"海蓝头部\", \"#1F6FD1\", \"#1FA8C9\", \"c\"], [\"h\", \"黑金头部\", \"#1E1E22\", \"#C9A24B\", \"c\"],\n];\nconst THM = Object.fromEntries(THEMES.map(x => [x[0], x]));\nconst theme = () => THM[S?.theme] ? S.theme : THM[store(\"jz_theme\")] ? store(\"jz_theme\") : \"a\";\nconst lay = (t = theme()) => (THM[t] || THM.a)[4];\nfunction applyTheme(t) {\n  t = t || theme();\n  document.documentElement.dataset.theme = t;\n  document.documentElement.dataset.lay = lay(t);\n  const m = document.querySelector('meta[name=\"theme-color\"]');\n  if (m) m.content = getComputedStyle(document.documentElement).getPropertyValue(\"--bg\").trim() || \"#EEF0FA\";\n}\nconst svgOf = (path, color, size = 22, sw = 1.9) => `<svg width=\"${size}\" height=\"${size}\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"${color}\" stroke-width=\"${sw}\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\">${path}</svg>`;\n// 一个分类的小图标块：按主题换画法\nfunction icHtml(c, size = 40) {\n  const [bg, fg] = colOf(c), t = lay(), r = t === \"a\" ? Math.round(size / 3.1) : size / 2, isz = Math.round(size * 0.52);\n  const box = (b, inner) => `<div class=\"ic\" style=\"width:${size}px;height:${size}px;border-radius:${r}px;background:${b};color:${fg}\">${inner}</div>`;\n  // 花呗：中间一个「花」字，底色和其他分类一样跟着主题走\n  if (c === \"花呗\") { const w = `<b style=\"font-size:${Math.round(size * 0.46)}px;line-height:1;font-weight:700\">花</b>`; return t === \"b\" ? box(\"var(--acc2)\", w) : t === \"c\" ? box(fg, `<span style=\"color:#fff\">${w}</span>`) : box(bg, w); }\n  if (t === \"b\") return box(\"var(--acc2)\", CEMOJI[c] ? `<span style=\"font-size:${Math.round(size * 0.5)}px;line-height:1\">${CEMOJI[c]}</span>` : esc(String(c).slice(0, 1)));\n  if (t === \"c\") return CICON[c] ? box(fg, svgOf(CICON[c], \"#fff\", isz, 2)) : box(fg, `<span style=\"color:#fff\">${esc(String(c).slice(0, 1))}</span>`);\n  return CICON[c] ? box(bg, svgOf(CICON[c], fg, isz)) : box(bg, esc(String(c).slice(0, 1)));\n}\n// 圆环图\nfunction donutSvg(cats, size, sw, colors, track) {\n  const r = (size - sw) / 2, cx = size / 2, C = 2 * Math.PI * r, total = cats.reduce((a, x) => a + x[1], 0);\n  let off = 0, segs = \"\";\n  if (total) for (const [c, a] of cats) {\n    const L = a / total * C, gap = cats.length > 1 ? Math.min(3, L * 0.3) : 0;\n    segs += `<circle cx=\"${cx}\" cy=\"${cx}\" r=\"${r}\" fill=\"none\" stroke=\"${colors(c)}\" stroke-width=\"${sw}\" stroke-dasharray=\"${Math.max(0.1, L - gap)} ${C}\" stroke-dashoffset=\"${-off}\" transform=\"rotate(-90 ${cx} ${cx})\"/>`;\n    off += L;\n  }\n  return `<svg width=\"${size}\" height=\"${size}\" viewBox=\"0 0 ${size} ${size}\" aria-hidden=\"true\"><circle cx=\"${cx}\" cy=\"${cx}\" r=\"${r}\" fill=\"none\" stroke=\"${track}\" stroke-width=\"${sw}\"/>${segs}</svg>`;\n}\n// 前 5 类 + 剩下的合成「其它」\nfunction topCats(list, n = 5) {\n  const m = {}; for (const e of list) if (e.k === \"out\") m[e.c] = (m[e.c] || 0) + e.a;\n  const arr = Object.entries(m).sort((a, b) => b[1] - a[1]);\n  if (arr.length <= n + 1) return arr;\n  return [...arr.slice(0, n), [\"其余\", arr.slice(n).reduce((a, x) => a + x[1], 0)]];\n}\nconst SVG_N = {\n  chart: '<path d=\"M3 20h18\"/><path d=\"M4 15l5-5 4 3 7-7\"/>',\n  budget: '<circle cx=\"12\" cy=\"12\" r=\"8.5\"/><path d=\"M12 3.5V12l6 6\"/>',\n  month: '<path d=\"M4 20V10M10 20V4M16 20v-7M22 20H2\"/>',\n  year: '<rect x=\"3\" y=\"5\" width=\"18\" height=\"16\" rx=\"3\"/><path d=\"M3 10h18M8 3v4M16 3v4\"/>',\n  all: '<circle cx=\"11\" cy=\"11\" r=\"6.5\"/><path d=\"m16 16 5 5\"/>',\n  set: '<path d=\"M4 7h10M18 7h2M4 17h4M12 17h8\"/><circle cx=\"16\" cy=\"7\" r=\"2\"/><circle cx=\"10\" cy=\"17\" r=\"2\"/>',\n};\nconst SVG = {\n  month: '<svg viewBox=\"0 0 24 24\" fill=\"none\" stroke-width=\"1.8\" stroke-linecap=\"round\"><path d=\"M4 20V10M10 20V4M16 20v-7M22 20H2\"/></svg>',\n  year: '<svg viewBox=\"0 0 24 24\" fill=\"none\" stroke-width=\"1.8\" stroke-linecap=\"round\"><rect x=\"3\" y=\"5\" width=\"18\" height=\"16\" rx=\"3\"/><path d=\"M3 10h18M8 3v4M16 3v4\"/></svg>',\n  all: '<svg viewBox=\"0 0 24 24\" fill=\"none\" stroke-width=\"1.8\" stroke-linecap=\"round\"><circle cx=\"11\" cy=\"11\" r=\"6.5\"/><path d=\"m16 16 5 5\"/></svg>',\n  set: '<svg viewBox=\"0 0 24 24\" fill=\"none\" stroke-width=\"1.8\" stroke-linecap=\"round\"><path d=\"M4 7h10M18 7h2M4 17h4M12 17h8\"/><circle cx=\"16\" cy=\"7\" r=\"2\"/><circle cx=\"10\" cy=\"17\" r=\"2\"/></svg>',\n  mic: '<svg viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\"><rect x=\"9\" y=\"3\" width=\"6\" height=\"11\" rx=\"3\"/><path d=\"M5 11a7 7 0 0 0 14 0M12 18v3\"/></svg>',\n  stop: '<svg viewBox=\"0 0 24 24\" fill=\"currentColor\"><rect x=\"7\" y=\"7\" width=\"10\" height=\"10\" rx=\"2\"/></svg>',\n  cam: '<svg viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.9\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M4 8h3l2-3h6l2 3h3v11H4z\"/><circle cx=\"12\" cy=\"13\" r=\"3.5\"/></svg>',\n};\n\nlet S = null, VIEW = \"home\", V = {}, BUSY = false;\n\nfunction toast(msg, bad) {\n  const t = $(\"#toast\");\n  t.textContent = msg;\n  t.className = \"show\" + (bad ? \" bad\" : \"\");\n  clearTimeout(t._h);\n  t._h = setTimeout(() => (t.className = bad ? \"bad\" : \"\"), Math.min(7000, Math.max(bad ? 4000 : 2600, String(msg).length * 110)));\n}\n// 告诉服务器这是什么设备（屏幕大小、是不是从主屏幕图标打开、安卓型号），管理页的「登录设备」用\nlet DEVH = null;\nasync function devHeader() {\n  if (DEVH) return DEVH;\n  const h = { s: `${screen.width}x${screen.height}@${Math.round((devicePixelRatio || 1) * 10) / 10}`, pwa: (navigator.standalone || matchMedia(\"(display-mode: standalone)\").matches) ? 1 : 0, tp: navigator.maxTouchPoints || 0 };\n  try { if (navigator.userAgentData && navigator.userAgentData.getHighEntropyValues) { const v = await Promise.race([navigator.userAgentData.getHighEntropyValues([\"model\"]), new Promise(r => setTimeout(r, 300))]); if (v && v.model) h.model = v.model; } } catch {}\n  return (DEVH = encodeURIComponent(JSON.stringify(h)));\n}\nasync function api(path, data) {\n  const dh = { \"x-jz-dev\": await devHeader() };\n  const opt = data === undefined ? { headers: dh } : { method: \"POST\", headers: { \"content-type\": \"application/json\", ...dh }, body: JSON.stringify(data) };\n  let res, j;\n  try { res = await fetch(path, opt); j = await res.json(); } catch { throw new Error(\"网络不通，稍后再试\"); }\n  if (res.status === 401 && j.error === \"login\") { const e = new Error(\"login\"); e.login = true; throw e; }\n  if (!res.ok || j.error) throw new Error(j.error || \"出错了\");\n  // 记了、改了、删了、导入了：「全部账单」存的上一份就不准了，扔掉\n  if (/\\/(del|import|save|shot|settings)$/.test(path)) dropCache();\n  return j;\n}\nfunction fail(e) { if (e.login) return (MODE === \"admin\" ? adminLogin() : userLogin()); toast(e.message, true); }\nfunction store(k, v) { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch { return null; } }\nfunction rid(n = 10) { const a = \"abcdefghijkmnpqrstuvwxyz23456789\"; return [...crypto.getRandomValues(new Uint8Array(n))].map(x => a[x % a.length]).join(\"\"); }\nconst sum = (list, k = \"out\") => list.filter(e => e.k === k).reduce((a, e) => a + e.a, 0);\nconst ymName = ym => { const [y, m] = ym.split(\"-\").map(Number); return y === localParts(Date.now()).y ? `${m} 月` : `${y} 年 ${m} 月`; };\nconst shiftYM = (ym, n) => { let [y, m] = ym.split(\"-\").map(Number); m += n; while (m < 1) { m += 12; y--; } while (m > 12) { m -= 12; y++; } return `${y}-${String(m).padStart(2, \"0\")}`; };\nfunction dayName(d) {\n  const t = localParts(Date.now()), y = localParts(Date.now() - DAY);\n  const w = \"星期\" + WK[new Date(d + \"T00:00:00Z\").getUTCDay()];\n  const [yy, m, dd] = d.split(\"-\").map(Number);\n  const tag = d === t.ymd ? \"今天 \" : d === y.ymd ? \"昨天 \" : \"\";\n  return tag + (yy === t.y ? \"\" : yy + \"年\") + `${String(m).padStart(2, \"0\")}月${String(dd).padStart(2, \"0\")}日 ${w}`;\n}\nfunction sheet(title, body, mount) {\n  const m = document.createElement(\"div\");\n  m.className = \"mask\";\n  m.innerHTML = `<div class=\"sheet\"><h3><span>${title}</span><button class=\"link\" data-close>关闭</button></h3>${body}</div>`;\n  document.body.appendChild(m);\n  const close = () => m.remove();\n  m.onclick = e => { if (e.target === m || e.target.hasAttribute(\"data-close\")) close(); };\n  mount && mount(m, close);\n  return m;\n}\nasync function copy(s, what) {\n  try { await navigator.clipboard.writeText(s); toast((what || \"内容\") + \"已复制\"); }\n  catch { prompt(\"复制这个：\", s); }\n}\nconst catsOf = k => (S?.cats || []).filter(c => c.k === k).map(c => c.n);\n\n/* ======================= 用户页 ======================= */\nconst UB = \"/api/u/\" + CODE;\n// 快捷指令刚回过的话（记好了 / 记过了 / 没认出 / 出错），打开记账本时在页面上弹一次，每条只弹一次\nfunction showLast(j) {\n  const L = j && j.last, k = \"jzlast:\" + CODE;\n  if (!L || !L.at || !L.msg) return false;\n  try { if (Number(localStorage.getItem(k) || 0) >= L.at) return false; localStorage.setItem(k, String(L.at)); } catch {}\n  toast(\"快捷指令：\" + String(L.msg).replace(/\\n这个月已花[\\s\\S]*$/, \"\"), !L.ok);\n  return true;\n}\n/* ---------- 页面存在手机里（Service Worker），下次打开更快 ---------- */\nasync function dropShell() { try { if (window.caches) for (const k of await caches.keys()) if (/-shell$/.test(k)) await caches.delete(k); } catch {} }\n// 服务器换了新版本：先扔掉手机里存的旧页面再刷新（15 秒内只刷一次，免得来回刷）\nfunction freshReload() {\n  try { const t = Number(sessionStorage.getItem(\"fr\") || 0); if (Date.now() - t < 15000) return false; sessionStorage.setItem(\"fr\", String(Date.now())); } catch {}\n  dropShell().finally(() => location.reload());\n  return true;\n}\nif (MODE === \"user\" && \"serviceWorker\" in navigator) {\n  if (window.SWON) navigator.serviceWorker.register(\"/sw.js\", { scope: \"/u/\" }).catch(() => {});\n  else { navigator.serviceWorker.getRegistrations().then(rs => rs.forEach(r => r.unregister())).catch(() => {}); dropShell(); }\n}\nconst LAST_KEY = \"jz_last_\" + (window.CODE || \"\");\nfunction saveLast(j) { try { localStorage.setItem(LAST_KEY, JSON.stringify(j)); } catch {} }\nfunction readLast() { try { const c = JSON.parse(localStorage.getItem(LAST_KEY) || \"null\"); return c && c.v === window.APPV ? c : null; } catch { return null; } }\nfunction dropLast() { try { localStorage.removeItem(LAST_KEY); } catch {} }\nasync function userLoad(quiet) {\n  let j, fromLast = false;\n  // 刚打开：先画出上次的账（存在手机里的），新的拿回来再换上\n  if (!quiet && !S) { const c = readLast(); if (c) { try { S = c; PINAT = 0; fromLast = true; render(); } catch { S = null; fromLast = false; } } }\n  try { j = await api(UB); } catch (e) {\n    if (e.login) dropLast();\n    if (fromLast && !e.login) { toast(\"网络不通，先显示上次的账\", true); return; }\n    return quiet ? null : fail(e);\n  }\n  if (j.v && window.APPV && j.v !== window.APPV && freshReload()) return;\n  saveLast(j);\n  if (fromLast) S = null;   // 上次的只是先给你看看，不拿来比较\n  // 别的地方（快捷指令、另一台手机）记了账：存着的月报、年报、全部账单都作废\n  const sig = x => x ? JSON.stringify(x.months || {}) + \"|\" + (x.list || []).map(e => e.id + e.a + e.c + e.d).join(\",\") : \"\";\n  if (S && sig(S) !== sig(j)) dropCache();\n  S = j;\n  pinSync();\n  if ((quiet || fromLast) && busy()) { showLast(j); return; }\n  render();\n  showLast(j);\n}\nfunction userLogin() {\n  app.innerHTML = `<div class=\"login\"><img class=\"ic\" src=\"/icon180.png\" alt=\"\"><h1>记账本</h1><div class=\"s13\">这是你的私人账本，输入密码打开</div>\n    <input class=\"field\" id=\"pw\" type=\"password\" placeholder=\"密码\" autocomplete=\"current-password\"><button class=\"btn pri\" id=\"go\">打开</button></div>`;\n  const go = async () => {\n    try { await api(UB + \"/login\", { pass: $(\"#pw\").value }); userLoad(); } catch (e) { toast(e.message, true); }\n  };\n  $(\"#go\").onclick = go;\n  $(\"#pw\").onkeydown = e => { if (e.key === \"Enter\") go(); };\n}\nconst busy = () => BUSY || REC || SEL || document.querySelector(\".mask\") || document.activeElement?.id === \"say\" || [\"set\", \"import\", \"short\"].includes(VIEW);\nfunction go(view, opts = {}) { endSel(); if (view !== \"home\") OLD = null; VIEW = view; V = opts; scrollTo(0, 0); render(); if (window.__topUpd) window.__topUpd(); }\nfunction render() {\n  if (!S) return;\n  applyTheme();\n  if (S.theme) store(\"jz_theme\", S.theme);\n  ({ home: renderHome, chart: renderChart, budget: renderBudget, month: renderMonth, year: renderYear, all: renderAll, set: renderSet, import: renderImport, short: renderShort }[VIEW] || renderHome)();\n}\n\n// 圆环中间的数字：按字数缩小字号，保证放得进圈里不压到圆环\nfunction fitPx(t, w, max) { let u = 0; for (const ch of String(t)) u += /[\\d¥]/.test(ch) ? 0.6 : /[.,]/.test(ch) ? 0.3 : 1; return Math.max(10, Math.min(max, Math.floor(w / Math.max(1, u)))); }\n\n/* ---------- 列表 ---------- */\n// 两种排法（设置里选）：按记账先后（新记的在最上面）／按账上的日期时间（按天分组）\nconst shortDay = d => { const t = localParts(Date.now()), y = localParts(Date.now() - DAY), [yy, m, dd] = d.split(\"-\").map(Number); return d === t.ymd ? \"今天\" : d === y.ymd ? \"昨天\" : (yy === t.y ? \"\" : yy + \"年\") + `${m}月${dd}日`; };\nconst srcTag = e => e.s === \"shot\" ? \" · 截图\" : e.s === \"import\" ? \" · 导入\" : e.s === \"siri\" ? \" · Siri\" : \"\";\n// 一行账：向左滑露出「删除」，点开可以改\nfunction rowHtml(e, when) {\n  return `<div class=\"rw\"><button class=\"rdel\" data-del=\"${e.id}\">删除</button><div class=\"it${e.q ? \" q\" : \"\"}\" data-id=\"${e.id}\" data-ym=\"${e.d.slice(0, 7)}\"><span class=\"ck\"></span>${icHtml(e.c)}<div class=\"tx\"><div class=\"nm\">${esc(e.n)}${e.q ? '<span class=\"qtag\">分类待确认</span>' : \"\"}</div><div class=\"sb\">${esc(e.c)} · ${when}${e.m ? \" · \" + esc(e.m) : \"\"}${srcTag(e)}</div></div><div class=\"am${e.k === \"in\" ? \" in\" : \"\"}\">${e.k === \"in\" ? \"+\" : \"-\"}${yuan(e.a)}</div></div></div>`;\n}\nfunction listHtml(list, max, byTime) {\n  if (!list.length) return \"\";\n  return `<div class=\"lsel\"><button class=\"link\" data-selmode>多选</button></div>` + listBody(list, max, byTime);\n}\nfunction listBody(list, max, byTime) {\n  // 和鲨鱼记账一样：新的日期在最上面，每天一组（几月几日 星期几 + 当天收支），每笔下面小字写分类和时间\n  if (false) {\n    const arr = list.slice().sort((a, b) => (b.at || 0) - (a.at || 0) || (b.d + b.t).localeCompare(a.d + a.t));\n    const shown = max ? arr.slice(0, max) : arr;\n    return `<div class=\"dayh\"><span>新记的在最上面</span><span>向左滑可以删除</span></div><div class=\"list\">` + shown.map(e => rowHtml(e, `${shortDay(e.d)} ${e.t}`)).join(\"\") + \"</div>\";\n  }\n  let h = \"\", last = \"\";\n  const shown = max ? list.slice(0, max) : list;\n  const daySum = {}, dayIn = {};\n  for (const e of list) { const o = e.k === \"out\" ? daySum : dayIn; o[e.d] = (o[e.d] || 0) + e.a; }\n  const tot = d => [dayIn[d] ? \"收入：\" + yuan(dayIn[d]) : \"\", daySum[d] ? \"支出：\" + yuan(daySum[d]) : \"\"].filter(Boolean).join(\"　\");\n  for (const e of shown) {\n    if (e.d !== last) { if (last) h += \"</div>\"; h += `<div class=\"dayh\" data-day=\"${e.d}\"><span>${dayName(e.d)}</span><span>${tot(e.d)}</span></div><div class=\"list\">`; last = e.d; }\n    h += rowHtml(e, e.t);\n  }\n  return h + \"</div>\";\n}\n/* 多选：点「多选」后每行前面出现圆圈，点一行勾上/取消，底部一条：全选、删除、完成 */\nlet SEL = null;\nfunction endSel() {\n  SEL = null;\n  document.body.classList.remove(\"selecting\");\n  document.querySelector(\".selbar\")?.remove();\n  app.querySelectorAll(\".it.on\").forEach(x => x.classList.remove(\"on\"));\n}\nfunction startSel(list, after) {\n  endSel();\n  SEL = new Set();\n  app.querySelectorAll(\".rw.open\").forEach(o => o.classList.remove(\"open\"));\n  document.body.classList.add(\"selecting\");\n  const bar = document.createElement(\"div\");\n  bar.className = \"selbar\";\n  document.body.appendChild(bar);\n  const rows = () => [...app.querySelectorAll(\".it[data-id]\")];\n  const draw = () => {\n    const all = rows(), picked = list.filter(e => SEL.has(e.id));\n    const allOn = all.length && all.every(x => SEL.has(x.dataset.id));\n    all.forEach(x => x.classList.toggle(\"on\", SEL.has(x.dataset.id)));\n    bar.innerHTML = `<button class=\"link\" id=\"sa\">${allOn ? \"取消全选\" : \"全选\"}</button>\n      <span class=\"s13\">已选 <b>${picked.length}</b> 笔${picked.length ? ` · ¥${yuan(picked.reduce((a, e) => a + e.a, 0))}` : \"\"}</span>\n      <button class=\"btn sdel\" id=\"sd\"${picked.length ? \"\" : \" disabled\"}>删除</button><button class=\"link\" id=\"sx\">完成</button>`;\n    bar.querySelector(\"#sx\").onclick = endSel;\n    bar.querySelector(\"#sa\").onclick = () => { if (allOn) SEL.clear(); else all.forEach(x => SEL.add(x.dataset.id)); draw(); };\n    bar.querySelector(\"#sd\").onclick = async () => {\n      if (!picked.length || !confirm(`删除选中的 ${picked.length} 笔？删了就找不回来了。`)) return;\n      const byYM = {};\n      for (const e of picked) (byYM[e.d.slice(0, 7)] = byYM[e.d.slice(0, 7)] || []).push(e.id);\n      bar.querySelector(\"#sd\").disabled = true;\n      try {\n        const j = await api(UB + \"/del\", { groups: byYM }); S.list = j.list;\n        endSel();\n        toast(`已删除 ${picked.length} 笔`);\n        after ? after() : render();\n      } catch (er) { fail(er); draw(); }\n    };\n  };\n  SEL.draw = draw;\n  draw();\n}\nfunction bindList(list, after, root = app) {\n  root.querySelectorAll(\"[data-selmode]\").forEach(b => b.onclick = () => startSel(list, after));\n  const closeAll = except => app.querySelectorAll(\".rw.open\").forEach(o => o !== except && o.classList.remove(\"open\"));\n  root.querySelectorAll(\".rw\").forEach(rw => {\n    const el = rw.querySelector(\".it[data-id]\");\n    if (!el || rw.dataset.b) return;\n    rw.dataset.b = \"1\";\n    let sx = null, sy = 0, base = 0, dx = 0, moved = false, skip = false;\n    el.addEventListener(\"pointerdown\", e => { if (SEL) return; sx = e.clientX; sy = e.clientY; dx = 0; moved = false; base = rw.classList.contains(\"open\") ? -84 : 0; });\n    el.addEventListener(\"pointermove\", e => {\n      if (sx === null) return;\n      dx = e.clientX - sx;\n      if (!moved && Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(e.clientY - sy)) {\n        moved = true; rw.classList.add(\"drag\");\n        try { el.setPointerCapture(e.pointerId); } catch {}\n        closeAll(rw);\n      }\n      if (moved) el.style.transform = `translateX(${Math.max(-110, Math.min(0, base + dx))}px)`;\n    });\n    const up = () => {\n      if (sx === null) return;\n      sx = null;\n      if (moved) { skip = true; rw.classList.remove(\"drag\"); el.style.transform = \"\"; rw.classList.toggle(\"open\", base + dx < -40); }\n    };\n    el.addEventListener(\"pointerup\", up);\n    el.addEventListener(\"pointercancel\", up);\n    el.addEventListener(\"click\", () => {\n      if (SEL) { const id = el.dataset.id; SEL.has(id) ? SEL.delete(id) : SEL.add(id); return SEL.draw(); }\n      if (skip) { skip = false; return; }\n      if (rw.classList.contains(\"open\")) return rw.classList.remove(\"open\");\n      if (app.querySelector(\".rw.open\")) return closeAll();\n      const e = list.find(x => x.id === el.dataset.id);\n      if (e) editSheet(e, after);\n    });\n    rw.querySelector(\"[data-del]\").onclick = async ev => {\n      ev.stopPropagation();\n      const e = list.find(x => x.id === el.dataset.id);\n      if (!e) return;\n      rw.classList.add(\"gone\");\n      try {\n        const j = await api(UB + \"/del\", { id: e.id, ym: e.d.slice(0, 7) });\n        S.list = j.list;\n        toast(`已删除：${e.n} ¥${yuan(e.a)}`);\n        after ? after() : render();\n      } catch (er) { rw.classList.remove(\"gone\"); fail(er); }\n    };\n  });\n}\n// 跳到某一天那组账：滚到日期那行（留出顶部状态栏），那天的每笔闪一下；页面上没有这一天就返回 false\nfunction jumpDay(ymd) {\n  const h = [...app.querySelectorAll(\".dayh[data-day]\")].find(x => x.dataset.day === ymd && !x.closest(\".cdet\"));\n  if (!h) return false;\n  scrollTo({ top: Math.max(0, h.getBoundingClientRect().top + scrollY - 64), behavior: \"smooth\" });\n  const box = h.nextElementSibling;\n  if (box) box.querySelectorAll(\".it\").forEach(el => { el.classList.remove(\"hl\"); void el.offsetWidth; el.classList.add(\"hl\"); });\n  return true;\n}\nfunction flash(ids) {\n  for (const id of ids) { const el = app.querySelector(`.it[data-id=\"${id}\"]`); if (el) { el.classList.add(\"hl\"); el.scrollIntoView({ block: \"nearest\" }); } }\n}\n\n/* ---------- 首页：三种主题（设置里切换） ---------- */\nconst NAV = [[\"chart\", \"图表\", SVG_N.chart], [\"budget\", \"预算\", SVG_N.budget], [\"month\", \"月报\", SVG_N.month], [\"year\", \"年报\", SVG_N.year], [\"all\", \"全部\", SVG_N.all], [\"set\", \"设置\", SVG_N.set]];\nfunction homeData() {\n  const now = localParts(Date.now()), list = S.list || [];\n  const out = sum(list), inc = sum(list, \"in\"), b = S.budget;\n  const daysLeft = new Date(Date.UTC(now.y, now.m, 0)).getUTCDate() - now.d + 1;\n  const today = list.filter(e => e.d === now.ymd && e.k === \"out\").reduce((a, e) => a + e.a, 0);\n  return { now, list, out, inc, b, daysLeft, today, cats: topCats(list) };\n}\nfunction budgetLine(d) {\n  if (!d.b) return d.list.length ? `记了 ${d.list.length} 笔` : \"\";\n  return d.out > d.b ? `超预算 ¥${yuan(d.out - d.b)}` : `预算还剩 ¥${yuan(d.b - d.out)}${d.daysLeft > 0 ? ` · 每天 ¥${yuan(Math.floor((d.b - d.out) / d.daysLeft / 100) * 100)}` : \"\"}`;\n}\n/* 刚截图识别的账：这次打开页面时先排在最上面，方便马上核对；下次重新打开（或点「对好了」）就回到它自己的日期里 */\nlet PINAT = 0;\nfunction pinSync() {\n  const f = S && S.fresh, k = \"jzfresh:\" + CODE;\n  if (!f || !f.at || !f.list || !f.list.length) { PINAT = 0; return; }\n  if (f.at === PINAT) return;\n  let seen = 0; try { seen = Number(localStorage.getItem(k) || 0); } catch {}\n  if (f.at > seen) { PINAT = f.at; try { localStorage.setItem(k, String(f.at)); } catch {} }\n  else PINAT = 0;\n}\nconst pinned = () => PINAT && S && S.fresh && S.fresh.at === PINAT ? S.fresh.list : [];\nconst unpin = list => { const p = pinned(); if (!p.length) return list; const ids = new Set(p.map(e => e.id)); return list.filter(e => !ids.has(e.id)); };\nfunction pinHtml() {\n  const p = pinned();\n  return p.length ? `<div class=\"pinb\"><div class=\"list\">${p.map(e => rowHtml(e, `${shortDay(e.d)} ${e.t}`)).join(\"\")}</div></div>` : \"\";\n}\nfunction listPart(d) {\n  const older = `<div id=\"olderBox\"></div><div id=\"older\" class=\"older\"></div>`;\n  const rest = unpin(d.list), ph = pinHtml();\n  if (ph) return `<div class=\"lsel\"><button class=\"link\" data-selmode>多选</button></div>` + ph + (rest.length ? listBody(rest) : \"\") + older;\n  if (d.list.length) return listHtml(d.list) + older;\n  if (olderYMs(d.now.ym).length) return `<div class=\"lsel\"><button class=\"link\" data-selmode>多选</button></div><div class=\"s13\" style=\"text-align:center;margin:14px 0 4px\">这个月还没记账</div>` + older;\n  return `<div class=\"empty\">还没有账。<br>在下面说一句或打字，比如「<b>午饭 25</b>」<br>一句话说几笔也行：「早上包子八块，打车二十三」${S.ai ? \"\" : \"<br><br>（管理员还没开 AI，现在只认「名称 金额」这种）\"}</div>`;\n}\n/* 首页一直往下滑：这个月的账后面接着上个月、再上个月……直到最早一笔 */\nlet OLD = null;   // { cur, yms: [已经加载的月份], lists: {月份: 账} }，离开首页就清掉\nfunction olderYMs(cur) { return Object.keys(S.months || {}).filter(k => /^\\d{4}-\\d\\d$/.test(k) && k < cur && S.months[k] > 0).sort().reverse(); }\nconst ymLong = ym => { const [y, m] = ym.split(\"-\").map(Number); return y === localParts(Date.now()).y ? `${m} 月` : `${y} 年 ${m} 月`; };\nfunction monthDiv(ym, list) {\n  const o = sum(list), i = sum(list, \"in\");\n  return `<div class=\"mdiv\"><b>${ymLong(ym)}</b><span>${list.length} 笔 · 支出 ¥${yuan(o)}${i ? ` · 收入 ¥${yuan(i)}` : \"\"}</span></div>`;\n}\nasync function refreshOld() {\n  if (!OLD || !OLD.yms.length) return;\n  const r = await Promise.all(OLD.yms.map(ym => api(UB + \"/month\", { ym }).catch(() => null)));\n  OLD.yms.forEach((ym, i) => { if (r[i]) OLD.lists[ym] = r[i].list; });\n}\nfunction setupOlder(d, all, after) {\n  const box = $(\"#olderBox\"), sen = $(\"#older\");\n  if (window.__oldIO) { window.__oldIO.disconnect(); window.__oldIO = null; }\n  if (!box || !sen) return;\n  if (!OLD || OLD.cur !== d.now.ym) OLD = { cur: d.now.ym, yms: [], lists: {} };\n  const todo = olderYMs(d.now.ym);\n  const put = ym => {\n    const list = OLD.lists[ym] || [], rest = unpin(list);\n    if (!list.length) return;\n    all.push(...rest);\n    const sec = document.createElement(\"section\");\n    sec.className = \"oldm\"; sec.dataset.ym = ym;\n    sec.innerHTML = monthDiv(ym, list) + (rest.length ? listBody(rest) : \"\");\n    box.appendChild(sec);\n    bindList(all, after, sec);\n    if (SEL) SEL.draw();\n  };\n  OLD.yms.forEach(put);\n  const left = () => todo.filter(y => !OLD.yms.includes(y));\n  const tail = () => {\n    sen.onclick = null;\n    if (left().length) sen.innerHTML = `<span class=\"spin\"></span>往下滑，接着看 ${ymLong(left()[0])}`;\n    else sen.innerHTML = todo.length || d.list.length ? `<i></i><span>到底了${todo.length ? `，最早的账在 ${ymLong(todo[todo.length - 1])}` : \"\"}</span><i></i>` : \"\";\n  };\n  let loading = false;\n  const more = async () => {\n    const l = left();\n    if (loading || !l.length) return;\n    loading = true;\n    const ym = l[0];\n    try {\n      const j = DC[\"m:\" + ym] || await dcFetch(\"m:\" + ym);\n      if (VIEW !== \"home\" || !document.body.contains(box)) return;\n      OLD.lists[ym] = j.list; OLD.yms.push(ym); put(ym);\n    } catch (e) {\n      loading = false;\n      sen.innerHTML = \"没加载出来，点这里再试一次\";\n      sen.onclick = () => more();\n      return;\n    }\n    loading = false; tail();\n    if (sen.getBoundingClientRect().top < innerHeight + 800) more();\n  };\n  tail();\n  if (!left().length) return;\n  const io = new IntersectionObserver(es => { if (es.some(e => e.isIntersecting)) more(); }, { rootMargin: \"0px 0px 800px 0px\" });\n  io.observe(sen); window.__oldIO = io;\n}\n\n/* 回到顶部：滑下去一段后，底部中间浮出一个小胶囊，写着现在看到的是几月，点一下回到最上面 */\n(function backToTop() {\n  const b = document.createElement(\"button\");\n  b.id = \"totop\"; b.type = \"button\"; b.setAttribute(\"aria-label\", \"回到顶部\");\n  document.body.appendChild(b);\n  let raf = 0, last = null;\n  const arrow = `<i><svg width=\"14\" height=\"14\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"3\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M12 19V5M5 12l7-7 7 7\"/></svg></i>`;\n  const upd = () => {\n    raf = 0;\n    const show = scrollY > 650 && !document.querySelector(\".mask\");\n    b.classList.toggle(\"on\", show);\n    b.classList.toggle(\"hi\", !!document.querySelector(\".dock,.dockB,.selbar\"));\n    if (!show) return;\n    // 找屏幕顶上那一天属于哪个月（二分查找，几百个日期也不卡）\n    const hs = [...app.querySelectorAll(\".dayh[data-day]\")].filter(h => !h.closest(\".cdet\"));\n    let lo = 0, hi = hs.length - 1, at = -1;\n    while (lo <= hi) { const mid = (lo + hi) >> 1; if (hs[mid].getBoundingClientRect().top < 110) { at = mid; lo = mid + 1; } else hi = mid - 1; }\n    const ym = at >= 0 ? hs[at].dataset.day.slice(0, 7) : \"\";\n    if (ym === last) return;\n    last = ym;\n    b.innerHTML = arrow + (ym ? `<b>${ymLong(ym)}</b><span>回到顶部</span>` : `<span>回到顶部</span>`);\n  };\n  addEventListener(\"scroll\", () => { if (!raf) raf = requestAnimationFrame(upd); }, { passive: true });\n  b.onclick = () => scrollTo({ top: 0, behavior: \"smooth\" });\n  window.__topUpd = () => { last = null; upd(); };\n})();\nconst catCol = c => c === \"其余\" ? \"#B8BCCF\" : colOf(c)[1];\nconst DARK = [\"#FFD166\", \"#7EE0B5\", \"#8EC5FF\", \"#FF9EC4\", \"#C7B8FF\", \"rgba(255,255,255,.5)\"];\nfunction homeA(d) {\n  const legend = d.cats.slice(0, 4).map(([c, a]) => `<div class=\"lg\"><i style=\"background:${catCol(c)}\"></i>${esc(c)}<span>${Math.round(a / d.out * 100)}%</span></div>`).join(\"\");\n  return `\n    <div class=\"top\"><div><div class=\"kicker\">${d.now.m}月${d.now.d}日 · 周${WK[new Date(d.now.ymd + \"T00:00:00Z\").getUTCDay()]}</div><div class=\"hname\">${esc(S.name)}的账本</div></div><div class=\"lock\">🔒 只有你能看</div></div>\n    <div class=\"card sumA\">\n      <div class=\"dn\">${donutSvg(d.cats, 112, 13, catCol, \"var(--bg)\")}<div class=\"dnc\"><small>${d.now.m} 月已花</small><b style=\"font-size:${fitPx(\"¥\" + yuan(d.out), 76, 20)}px\">¥${yuan(d.out)}</b></div></div>\n      <div class=\"sumR\">${legend || '<div class=\"s13\">还没有支出</div>'}\n        ${d.b ? `<div class=\"barbg${d.out > d.b ? \" over\" : \"\"}\"><div style=\"width:${Math.min(100, Math.round(d.out / d.b * 100))}%\"></div></div>` : \"\"}\n        <div class=\"s12\">${budgetLine(d)}${d.inc ? ` · 收入 ¥${yuan(d.inc)}` : \"\"}</div></div>\n    </div>\n    <div class=\"nav\">${NAV.map(([v, n, p]) => `<button data-v=\"${v}\">${svgOf(p, \"var(--acc)\", 21, 1.8)}${n}</button>`).join(\"\")}</div>\n    ${listPart(d)}\n    <div class=\"dockfade\"></div>\n    <div class=\"dock\">\n      <button class=\"rb mic\" id=\"mic\" aria-label=\"说一句\">${SVG.mic}</button>\n      <input id=\"say\" placeholder=\"说一句或打字\" enterkeyhint=\"done\" autocomplete=\"off\" value=\"${esc(store(\"jz_say\") || \"\")}\">\n      <button class=\"go\" id=\"add\">记一笔</button>\n      ${S.shot ? `<button class=\"rb cam\" id=\"cam\" aria-label=\"截图识别\">${SVG.cam}</button>` : \"\"}\n    </div>`;\n}\nfunction homeB(d) {\n  // 这周每天花了多少（周一到周日）：这个月的从账单算，上个月的用服务器给的\n  const mon = Date.now() - (d.now.dow - 1) * DAY, wk = [];\n  for (let i = 0; i < 7; i++) {\n    const p = localParts(mon + i * DAY);\n    const a = p.ym === d.now.ym ? d.list.filter(e => e.d === p.ymd && e.k === \"out\").reduce((x, e) => x + e.a, 0) : ((S.week || []).find(w => w.d === p.ymd) || {}).out || 0;\n    wk.push({ n: \"一二三四五六日\"[i], a, d: p.ymd, today: p.ymd === d.now.ymd, future: p.ymd > d.now.ymd });\n  }\n  const mx = Math.max(1, ...wk.map(w => w.a));\n  const top = d.cats.filter(([c]) => c !== \"其余\").slice(0, 6);\n  return `\n    <div class=\"topB\"><div><div class=\"kicker\">${d.now.m} 月 · 已经花了</div><div class=\"bigB\">¥${yuan(d.out)}${d.b ? `<span> / ${yuan(d.b)}</span>` : \"\"}</div></div><div class=\"lock\">🔒 只有你能看</div></div>\n    ${d.b || d.inc ? `<div class=\"s13\" style=\"margin:-6px 2px 10px\">${d.b ? budgetLine(d) : \"\"}${d.inc ? `${d.b ? \" · \" : \"\"}收入 ¥${yuan(d.inc)}` : \"\"}</div>` : \"\"}\n    <div class=\"card\"><div class=\"row s13\"><span>这周每天 · 点柱子看那天</span><span id=\"wkday\">今天 <b style=\"color:var(--ink)\">¥${yuan(d.today)}</b></span></div>\n      <div class=\"wk\">${wk.map(w => `<button class=\"wd\" data-day=\"${w.d}\" data-a=\"${w.a}\" data-n=\"${w.n}\"><div class=\"wb\"><i style=\"height:${w.a ? Math.max(4, Math.round(w.a / mx * 56)) : 3}px;${w.today ? \"background:var(--acc);opacity:1\" : w.a ? \"\" : \"background:var(--line);opacity:1\"}\"></i></div><span class=\"${w.today ? \"on\" : \"\"}\">${w.n}</span></button>`).join(\"\")}</div></div>\n    ${top.length ? `<div class=\"topcats\">${top.map(([c, a]) => `<button data-c=\"${esc(c)}\">${icHtml(c, 46)}<span>${esc(c)}</span><small>¥${yuan(a)}</small></button>`).join(\"\")}</div>` : \"\"}\n    <div class=\"navB\">${NAV.map(([v, n, p]) => `<button data-v=\"${v}\">${svgOf(p, \"var(--acc)\", 17, 2)}${n}</button>`).join(\"\")}</div>\n    ${listPart(d)}\n    <div class=\"dockfade\"></div>\n    <div class=\"dockB\">\n      <div class=\"pill\"><input id=\"say\" placeholder=\"说一句或打字：午饭 25\" enterkeyhint=\"done\" autocomplete=\"off\" value=\"${esc(store(\"jz_say\") || \"\")}\">${S.shot ? `<button class=\"rb cam\" id=\"cam\" aria-label=\"截图识别\">${SVG.cam}</button>` : \"\"}</div>\n      <button class=\"rb mic big\" id=\"mic\" aria-label=\"说一句\">${SVG.mic}</button>\n    </div>`;\n}\nfunction homeC(d) {\n  const col = c => c === \"其余\" ? DARK[5] : DARK[d.cats.findIndex(x => x[0] === c) % 5];\n  return `\n    <div class=\"hdrC\">\n      <div class=\"row\" style=\"color:rgba(255,255,255,.8);font-size:14px\"><span>${d.now.m} 月 · ${esc(S.name)}</span><span>🔒 只有你能看</span></div>\n      <div class=\"row\" style=\"margin-top:12px;align-items:center\">\n        <div><div style=\"font-size:13px;opacity:.75\">这个月花了</div><div class=\"bigC\">¥${yuan(d.out)}</div>\n          <div style=\"font-size:12px;opacity:.75\">${S.prevOut ? `上个月 ¥${yuan(S.prevOut)}` : \"\"}${S.prevOut && (d.b || d.inc) ? \" · \" : \"\"}${d.b ? budgetLine(d) : d.inc ? `收入 ¥${yuan(d.inc)}` : \"\"}</div></div>\n        <div style=\"flex:none\">${donutSvg(d.cats, 92, 12, col, \"rgba(255,255,255,.15)\")}</div></div>\n      ${d.cats.length ? `<div class=\"lgC\">${d.cats.slice(0, 4).map(([c, a]) => `<div><i style=\"background:${col(c)}\"></i>${esc(c)} ¥${yuan(a)}</div>`).join(\"\")}</div>` : \"\"}\n      <div class=\"navC\">${NAV.map(([v, n, p]) => `<button data-v=\"${v}\"><b>${svgOf(p, \"#fff\", 21, 1.8)}</b>${n}</button>`).join(\"\")}</div>\n    </div>\n    <div class=\"bodyC\">${listPart(d)}</div>\n    <div class=\"dockfade\"></div>\n    <div class=\"dock dockC\">\n      <button class=\"rb mic\" id=\"mic\" aria-label=\"说一句\">${SVG.mic}</button>\n      <input id=\"say\" placeholder=\"说一句或打字\" enterkeyhint=\"done\" autocomplete=\"off\" value=\"${esc(store(\"jz_say\") || \"\")}\">\n      ${S.shot ? `<button class=\"rb cam\" id=\"cam\" aria-label=\"截图识别\">${SVG.cam}</button>` : \"\"}\n      <button class=\"go\" id=\"add\">记一笔</button>\n    </div>`;\n}\nfunction renderHome() {\n  const d = homeData(), t = lay();\n  applyTheme();\n  app.innerHTML = (t === \"b\" ? homeB : t === \"c\" ? homeC : homeA)(d);\n  app.querySelectorAll(\"[data-v]\").forEach(x => x.onclick = () => go(x.dataset.v, x.dataset.v === \"month\" ? { ym: d.now.ym } : x.dataset.v === \"year\" ? { y: d.now.y } : {}));\n  app.querySelectorAll(\".topcats [data-c]\").forEach(x => x.onclick = () => go(\"month\", { ym: d.now.ym, cat: x.dataset.c }));\n  const more = $(\"#more\"); if (more) more.onclick = () => go(\"month\", { ym: d.now.ym });\n  // 这周每天：点哪天的柱子，就跳到那天的账（这页没显示到的、或者是上个月的，就去那个月的月报里找）\n  app.querySelectorAll(\".wk .wd\").forEach(x => x.onclick = () => {\n    const ymd = x.dataset.day, a = +x.dataset.a;\n    app.querySelectorAll(\".wk .wd.pick\").forEach(y => y.classList.remove(\"pick\"));\n    x.classList.add(\"pick\");\n    const lab = $(\"#wkday\");\n    if (lab) lab.innerHTML = `${ymd === d.now.ymd ? \"今天\" : \"周\" + x.dataset.n} <b style=\"color:var(--ink)\">¥${yuan(a)}</b>`;\n    if (jumpDay(ymd)) return;\n    if (ymd > d.now.ymd) return toast(\"那天还没到\", true);\n    if (ymd.slice(0, 7) !== d.now.ym || d.list.some(e => e.d === ymd)) return go(\"month\", { ym: ymd.slice(0, 7), day: ymd });\n    toast(`${dayName(ymd)}没记账`, true);\n  });\n  // 首页上的账（这个月 + 往下滑加载的更早月份）放在同一个数组里，多选、点开改、删除都认得\n  const all = unpin(d.list).concat(pinned()), after = async () => { await refreshOld(); userLoad(true); };\n  bindList(all, after);\n  setupOlder(d, all, after);\n  setTimeout(prefetchAll, 1200);\n  const say = $(\"#say\");\n  say.oninput = () => { store(\"jz_say\", say.value); bigSync(); };\n  say.onkeydown = e => { if (e.key === \"Enter\") { e.preventDefault(); addSay(); } };\n  const add = $(\"#add\"); if (add) add.onclick = () => addSay();\n  // 主题 B 没有「记一笔」按钮：打了字，大圆按钮就变成「记」\n  $(\"#mic\").onclick = () => REC ? stopRec() : ($(\"#mic\").classList.contains(\"send\") ? addSay() : startMR());\n  const cam = $(\"#cam\"); if (cam) cam.onclick = pickShot;\n  bigSync();\n  if (window.__hl) { flash(window.__hl); window.__hl = null; }\n}\nfunction bigSync() {\n  const m = $(\"#mic.big\"), say = $(\"#say\");\n  if (!m || REC || BUSY) return;\n  const send = !!say.value.trim();\n  m.classList.toggle(\"send\", send);\n  m.innerHTML = send ? \"记\" : SVG.mic;\n}\nasync function addSay(fromVoice) {\n  const say = $(\"#say\"), v = say.value.trim();\n  if (!v) return toast(\"先说一句或打字，比如：午饭 25\", true);\n  if (BUSY) return;\n  BUSY = true;\n  const btn = $(\"#add\") || $(\"#mic.big\"); if (btn) { btn.disabled = true; btn.textContent = \"认…\"; }\n  try {\n    const j = await api(UB + \"/parse\", { say: v, voice: !!fromVoice });\n    const items = j.items.map(x => ({ ...x, id: rid() }));\n    say.value = \"\"; store(\"jz_say\", \"\");\n    if (items.length === 1) await saveItems(items, [], true);\n    else confirmSheet(items, `听出了 ${items.length} 笔，对一下`);\n  } catch (e) { fail(e); }\n  BUSY = false;\n  const b2 = $(\"#add\"); if (b2) { b2.disabled = false; b2.textContent = \"记一笔\"; }\n  const b3 = $(\"#mic.big\"); if (b3) { b3.disabled = false; b3.classList.remove(\"send\"); bigSync(); }\n}\nasync function saveItems(items, learn, single) {\n  const j = await api(UB + \"/save\", { items, learn });\n  S.list = j.list;\n  if (\"fresh\" in j) { S.fresh = j.fresh; pinSync(); }\n  window.__hl = j.items.map(e => e.id);\n  if (VIEW === \"home\") render(); else userLoad(true);\n  const dup = j.dup || [], dupT = dup.length ? `${dup.map(x => `${x.n} ¥${yuan(x.a)}`).join(\"；\")} 之前记过，没再记` : \"\";\n  if (!j.items.length) { toast(\"这笔已经记过了：\" + dupT.replace(/ 之前记过，没再记$/, \"\"), true); return j; }\n  const e = j.items[0];\n  if (dupT) toast(`✓ 记好了 ${j.items.length} 笔\\n（${dupT}）`);\n  else if (single || j.items.length === 1) toast(e.q ? `记好了：${e.n} ¥${yuan(e.a)}\\n分类拿不准，点它选一下` : `✓ ${e.c} · ${e.n}${e.m ? \" \" + e.m : \"\"} ¥${yuan(e.a)}`);\n  else toast(`✓ 记好了 ${j.items.length} 笔，共 ¥${yuan(j.items.reduce((a, x) => a + (x.k === \"out\" ? x.a : 0), 0))}`);\n  return j;\n}\n// 一句话说了几笔 / 截图：先对一下再记\nfunction confirmSheet(items, title) {\n  const orig = items.map(e => e.c);\n  const rowHtml = (e, i) => {\n    const cats = catsOf(e.k);\n    return `<div class=\"pitem\" data-i=\"${i}\">\n      <div class=\"row2\"><input data-f=\"n\" value=\"${esc(e.n)}\" placeholder=\"花在什么上\"><input data-f=\"a\" value=\"${yuan(e.a).replace(/,/g, \"\")}\" inputmode=\"decimal\" style=\"flex:0 0 96px;text-align:right\"><button class=\"x\" data-del title=\"删掉这笔\">✕</button></div>\n      <div class=\"row2\" style=\"margin-top:8px\"><select data-f=\"c\">${cats.map(c => `<option${c === e.c ? \" selected\" : \"\"}>${esc(c)}</option>`).join(\"\")}</select><select data-f=\"k\" style=\"flex:0 0 80px\"><option value=\"out\"${e.k === \"out\" ? \" selected\" : \"\"}>支出</option><option value=\"in\"${e.k === \"in\" ? \" selected\" : \"\"}>收入</option></select><input data-f=\"d\" type=\"date\" value=\"${e.d || localParts(Date.now()).ymd}\" style=\"flex:0 0 140px\"></div>\n      ${e.q ? '<div class=\"s12\" style=\"margin-top:6px;color:#8A6A00\">分类拿不准，看一下对不对</div>' : \"\"}\n    </div>`;\n  };\n  sheet(title, `<div id=\"pl\"></div><button class=\"btn pri\" id=\"ok\">都记上</button>`, (m, close) => {\n    const pl = m.querySelector(\"#pl\");\n    const draw = () => { pl.innerHTML = items.map(rowHtml).join(\"\") || '<div class=\"empty\">都删掉了</div>'; };\n    draw();\n    pl.oninput = pl.onchange = ev => {\n      const box = ev.target.closest(\".pitem\"); if (!box) return;\n      const e = items[+box.dataset.i], f = ev.target.dataset.f;\n      if (f === \"a\") e.a = Math.round(parseFloat(ev.target.value) * 100) || 0;\n      else if (f === \"k\") { e.k = ev.target.value; e.c = catsOf(e.k).slice(-1)[0]; draw(); }\n      else if (f === \"c\") { e.c = ev.target.value; e.q = 0; }\n      else e[f] = ev.target.value;\n    };\n    pl.onclick = ev => { if (ev.target.hasAttribute(\"data-del\")) { const i = +ev.target.closest(\".pitem\").dataset.i; items.splice(i, 1); orig.splice(i, 1); draw(); } };\n    m.querySelector(\"#ok\").onclick = async ev => {\n      if (!items.length) return close();\n      if (items.some(e => !(e.a > 0))) return toast(\"有一笔金额不对\", true);\n      ev.target.disabled = true;\n      const learn = items.filter((e, i) => e.c !== orig[i]).map(e => e.id);\n      items.forEach(e => { e.q = 0; });\n      try { await saveItems(items, learn); close(); } catch (er) { fail(er); ev.target.disabled = false; }\n    };\n  });\n}\n// 改一笔\nfunction editSheet(e0, after) {\n  const e = { ...e0 }, fromYM = e0.d.slice(0, 7);\n  const body = () => `\n    <div class=\"seg\" style=\"margin-bottom:4px\"><button data-k=\"out\" class=\"${e.k === \"out\" ? \"on\" : \"\"}\">支出</button><button data-k=\"in\" class=\"${e.k === \"in\" ? \"on\" : \"\"}\">收入</button></div>\n    <div class=\"row2\"><div><div class=\"lbl\">花在什么上</div><input class=\"field\" id=\"en\" value=\"${esc(e.n)}\"></div><div style=\"flex:0 0 120px\"><div class=\"lbl\">金额（元）</div><input class=\"field\" id=\"ea\" inputmode=\"decimal\" value=\"${yuan(e.a).replace(/,/g, \"\")}\"></div></div>\n    <div class=\"row2 edrow\"><div class=\"edd\"><div class=\"lbl\">日期</div><input class=\"field\" id=\"ed\" type=\"date\" value=\"${e.d}\"></div><div class=\"edt\"><div class=\"lbl\">时间</div><input class=\"field\" id=\"et\" type=\"time\" value=\"${e.t}\"></div><div><div class=\"lbl\">备注</div><input class=\"field\" id=\"em\" value=\"${esc(e.m || \"\")}\" placeholder=\"可不填\"></div></div>\n    <div class=\"lbl\">分类${e0.q ? '（AI 拿不准，选一个，以后同样的就记住了）' : \"（改了以后，同样的名字会自动记住）\"}</div>\n    <div class=\"ecg\" id=\"ec\">${catsOf(e.k).map(c => `<button data-c=\"${esc(c)}\" class=\"${c === e.c ? \"on\" : \"\"}\">${icHtml(c, 32)}<span class=\"cn\">${esc(c)}</span></button>`).join(\"\")}</div>\n    <div class=\"edft\"><button class=\"btn del\" id=\"dl\">删除</button><button class=\"btn pri\" id=\"sv\">保存</button></div>`;\n  sheet(\"改一笔\", `<div id=\"eb\"></div>`, (m, close) => {\n    const sh = m.querySelector(\".sheet\");\n    sh.classList.add(\"edsh\");   // 一页放下：分类在中间自己滚，保存按钮一直在底部\n    const eb = m.querySelector(\"#eb\");\n    // 保险：万一浏览器没把分类区压小，量一下超出多少，直接给分类区定高度，保证底部的保存按钮在屏幕里\n    const fit = () => { const box = eb.querySelector(\"#ec\"); if (!box) return; box.style.maxHeight = \"\"; const over = sh.scrollHeight - sh.clientHeight; if (over > 0) box.style.maxHeight = Math.max(96, box.clientHeight - over) + \"px\"; };\n    const onRs = () => { if (!document.body.contains(m)) { removeEventListener(\"resize\", onRs); window.visualViewport && visualViewport.removeEventListener(\"resize\", onRs); return; } fit(); };\n    addEventListener(\"resize\", onRs); window.visualViewport && visualViewport.addEventListener(\"resize\", onRs);\n    const keep = () => { e.n = m.querySelector(\"#en\").value; e.a = Math.round(parseFloat(m.querySelector(\"#ea\").value) * 100) || 0; e.d = m.querySelector(\"#ed\").value; e.t = m.querySelector(\"#et\").value; e.m = m.querySelector(\"#em\").value; };\n    const draw = () => {\n      eb.innerHTML = body();\n      eb.querySelectorAll(\"[data-k]\").forEach(b => b.onclick = () => { keep(); e.k = b.dataset.k; if (!catsOf(e.k).includes(e.c)) e.c = catsOf(e.k).slice(-1)[0]; draw(); });\n      eb.querySelectorAll(\"#ec button\").forEach(b => b.onclick = () => { e.c = b.dataset.c; eb.querySelectorAll(\"#ec button\").forEach(x => x.classList.toggle(\"on\", x === b)); });\n      fit();\n      const on = eb.querySelector(\"#ec button.on\"), box = eb.querySelector(\"#ec\");\n      if (on && box) box.scrollTop = Math.max(0, on.offsetTop - box.offsetTop - box.clientHeight / 2 + on.offsetHeight / 2);\n      eb.querySelector(\"#sv\").onclick = async ev => {\n        keep();\n        if (!(e.a > 0)) return toast(\"金额不对\", true);\n        if (!e.d) return toast(\"选一个日期\", true);\n        ev.target.disabled = true;\n        const learn = e.c !== e0.c || e0.q ? [e.id] : [];\n        try {\n          const j = await api(UB + \"/save\", { items: [{ ...e, q: 0 }], learn, from: fromYM });\n          S.list = j.list;\n          if (\"fresh\" in j) S.fresh = j.fresh;\n          close(); toast(\"已保存\" + (learn.length && e.c !== e0.c ? `，以后「${e.n.slice(0, 12)}」都记到${e.c}` : \"\"));\n          after ? after() : render();\n        } catch (er) { fail(er); ev.target.disabled = false; }\n      };\n      eb.querySelector(\"#dl\").onclick = async () => {\n        if (!confirm(`删除「${e0.n} ¥${yuan(e0.a)}」？`)) return;\n        try { const j = await api(UB + \"/del\", { id: e0.id, ym: fromYM }); S.list = j.list; close(); toast(\"已删除\"); after ? after() : render(); } catch (er) { fail(er); }\n      };\n    };\n    draw();\n  });\n}\n\n/* ---------- 截图 / 照片识别 ---------- */\n// 选文件：输入框放进页面里再点（iPhone 上不放进页面，第二次选图常常没反应），每次用完清空，同一张图也能再选\nfunction pickFile(accept, cb) {\n  let inp = document.getElementById(\"filepick\");\n  if (!inp) { inp = document.createElement(\"input\"); inp.type = \"file\"; inp.id = \"filepick\"; inp.style.cssText = \"position:fixed;left:-9999px;top:0;opacity:0\"; document.body.appendChild(inp); }\n  inp.accept = accept;\n  inp.value = \"\";\n  inp.onchange = () => { const f = inp.files && inp.files[0]; inp.value = \"\"; if (f) cb(f); };\n  inp.click();\n}\nfunction pickShot() {\n  if (BUSY) return toast(\"上一张还在认，稍等一下\");\n  pickFile(\"image/*\", sendShot);\n}\nasync function shrink(file, max = 1280) {\n  const url = URL.createObjectURL(file);\n  try {\n    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error(\"这张图打不开，换一张试试（或者先截个屏再选截屏）\")); i.src = url; });\n    const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));\n    const c = document.createElement(\"canvas\");\n    c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);\n    c.getContext(\"2d\").drawImage(img, 0, 0, c.width, c.height);\n    return c.toDataURL(\"image/jpeg\", 0.82).split(\",\")[1];\n  } finally { URL.revokeObjectURL(url); }\n}\nasync function sendShot(file) {\n  if (BUSY) return toast(\"上一张还在认，稍等一下\");\n  BUSY = true;\n  const cam = $(\"#cam\"), t0 = Date.now();\n  if (cam) { cam.disabled = true; cam.innerHTML = \"⏳\"; }\n  // 看图要几秒到十几秒：一直显示，别让人以为没反应\n  const tip = () => { const t = $(\"#toast\"); t.textContent = `⏳ 正在看图… ${Math.floor((Date.now() - t0) / 1000)} 秒`; t.className = \"show\"; clearTimeout(t._h); };\n  tip();\n  const tick = setInterval(tip, 1000);\n  try {\n    const image = await shrink(file);\n    const j = await api(UB + \"/shot\", { image, mime: \"image/jpeg\" });\n    clearInterval(tick); $(\"#toast\").className = \"\";\n    // 认出来就直接记上，排在首页最上面（红框）；哪笔不对，点它改\n    await saveItems(j.items.map(x => ({ ...x, id: rid() })), []);\n  } catch (e) { clearInterval(tick); fail(e.message === \"Failed to fetch\" ? new Error(\"网络不通，稍后再试\") : e); }\n  clearInterval(tick);\n  BUSY = false;\n  const c2 = $(\"#cam\"); if (c2) { c2.disabled = false; c2.innerHTML = SVG.cam; }\n}\n\n/* ---------- 语音：每次录音都重新开麦克风，录完马上关，交给服务器听写 ---------- */\nlet REC = null;\nconst MIC = { stream: null };\nfunction stopMic() { if (MIC.stream) { MIC.stream.getTracks().forEach(t => t.stop()); MIC.stream = null; } }\ndocument.addEventListener(\"visibilitychange\", () => { if (document.hidden && REC) stopRec(true); });\nfunction micUI(on, busy) {\n  const m = $(\"#mic\"), say = $(\"#say\");\n  if (m) { m.classList.toggle(\"on\", !!on); m.classList.remove(\"send\"); m.innerHTML = busy ? \"⏳\" : on ? SVG.stop : SVG.mic; m.disabled = !!busy; }\n  if (say) say.placeholder = on ? \"🔴 正在录音 0 秒…说完点 ■\" : busy ? \"⏳ 正在转成文字…\" : \"说一句或打字\";\n}\nasync function startMR() {\n  if (!S.asr) return toast(\"管理员还没开语音听写。可以点输入框，用键盘上的话筒说\", true);\n  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.MediaRecorder) return toast(\"这个浏览器不能录音，可以点输入框，用键盘上的话筒说\", true);\n  if (REC) return;\n  stopMic();\n  let stream;\n  try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }); }\n  catch { return toast(\"没有麦克风权限。到 设置 里允许这个网站（或 Safari）用麦克风\", true); }\n  MIC.stream = stream;\n  let mr;\n  try { mr = new MediaRecorder(stream); } catch { stopMic(); return toast(\"录音没开起来，再点一次\", true); }\n  const chunks = [];\n  let cancel = false;\n  mr.ondataavailable = e => e.data && e.data.size && chunks.push(e.data);\n  mr.onstop = () => { stopMic(); if (!cancel) sendVoice(new Blob(chunks, { type: mr.mimeType || \"audio/mp4\" })); else micUI(false); };\n  try { mr.start(); } catch { stopMic(); return toast(\"录音没开起来，再点一次\", true); }\n  REC = { mr, t0: Date.now(), timer: setTimeout(stopRec, 30000), cancel: () => { cancel = true; } };\n  REC.tick = setInterval(() => { const say = $(\"#say\"); if (say && REC) say.placeholder = `🔴 正在录音 ${Math.floor((Date.now() - REC.t0) / 1000)} 秒…说完点 ■`; }, 250);\n  const say = $(\"#say\"); if (say) say.value = \"\";\n  micUI(true);\n}\nfunction stopRec(cancel) {\n  if (!REC) return;\n  const r = REC; REC = null;\n  clearTimeout(r.timer); clearInterval(r.tick);\n  if (cancel) r.cancel();\n  if (r.mr.state !== \"inactive\") r.mr.stop(); else stopMic();\n  micUI(false, !cancel);\n}\nasync function toWav16k(blob) {\n  const AC = window.AudioContext || window.webkitAudioContext, ctx = new AC();\n  const ab = await blob.arrayBuffer();\n  const buf = await new Promise((res, rej) => { const p = ctx.decodeAudioData(ab, res, rej); if (p && p.then) p.then(res, rej); });\n  try { ctx.close(); } catch {}\n  const len = Math.max(1, Math.ceil(buf.duration * 16000));\n  const OC = window.OfflineAudioContext || window.webkitOfflineAudioContext, off = new OC(1, len, 16000);\n  const src = off.createBufferSource(); src.buffer = buf; src.connect(off.destination); src.start(0);\n  const out = await off.startRendering(), pcm = out.getChannelData(0);\n  const dv = new DataView(new ArrayBuffer(44 + pcm.length * 2)), w = (o, str) => [...str].forEach((c, i) => dv.setUint8(o + i, c.charCodeAt(0)));\n  w(0, \"RIFF\"); dv.setUint32(4, 36 + pcm.length * 2, true); w(8, \"WAVE\"); w(12, \"fmt \"); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);\n  dv.setUint32(24, 16000, true); dv.setUint32(28, 32000, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true); w(36, \"data\"); dv.setUint32(40, pcm.length * 2, true);\n  for (let i = 0; i < pcm.length; i++) { const v = Math.max(-1, Math.min(1, pcm[i])); dv.setInt16(44 + i * 2, v < 0 ? v * 0x8000 : v * 0x7fff, true); }\n  const u8 = new Uint8Array(dv.buffer);\n  let bin = \"\";\n  for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));\n  return btoa(bin);\n}\nasync function sendVoice(blob) {\n  let ok = false;\n  try {\n    if (blob.size < 1500) throw new Error(\"没录到声音，再说一次\");\n    const audio = await toWav16k(blob);\n    const j = await api(UB + \"/voice\", { audio });\n    const say = $(\"#say\"); if (say) say.value = j.text;\n    ok = true;\n  } catch (e) { fail(e); }\n  micUI(false);\n  if (ok) addSay(true);\n}\n\n/* ---------- 滚轮选年月 ---------- */\n// 两列滚轮（年、月），像手机上的日期滚轮；不能选到以后的月份\nfunction wheelCol(items, idx) {\n  return `<div class=\"whc\"><div class=\"whs\">${items.map((t, i) => `<div class=\"whi\" data-i=\"${i}\">${t}</div>`).join(\"\")}</div></div>`;\n}\nfunction pickYM(ym, done) {\n  const now = localParts(Date.now()), keys = Object.keys(S.months || {}).filter(k => /^\\d{4}-\\d{2}$/.test(k)).sort();\n  const y0 = Math.min(keys.length ? +keys[0].slice(0, 4) : now.y, now.y - 5, +ym.slice(0, 4));\n  const years = []; for (let y = y0; y <= now.y; y++) years.push(y);\n  const months = Array.from({ length: 12 }, (_, i) => i + 1);\n  let sy = +ym.slice(0, 4), sm = +ym.slice(5, 7);\n  sheet(\"选择月份\", `<div class=\"wheel\">${wheelCol(years.map(y => y + \"年\"))}${wheelCol(months.map(m => m + \"月\"))}<div class=\"whband\"></div></div>\n    <button class=\"btn pri\" id=\"ok\">确定</button>`, (m, close) => {\n    const [cy, cm] = m.querySelectorAll(\".whs\"), H = 44;\n    const mark = () => {\n      cy.querySelectorAll(\".whi\").forEach((x, i) => x.classList.toggle(\"on\", years[i] === sy));\n      cm.querySelectorAll(\".whi\").forEach((x, i) => { x.classList.toggle(\"on\", months[i] === sm); x.classList.toggle(\"off\", sy === now.y && months[i] > now.m); });\n    };\n    const to = (el, i, smooth) => el.scrollTo({ top: i * H, behavior: smooth ? \"smooth\" : \"auto\" });\n    const watch = (el, onPick) => {\n      let t = 0;\n      el.addEventListener(\"scroll\", () => { clearTimeout(t); t = setTimeout(() => onPick(Math.round(el.scrollTop / H)), 90); });\n      el.querySelectorAll(\".whi\").forEach(x => x.onclick = () => to(el, +x.dataset.i, true));\n    };\n    watch(cy, i => { i = Math.max(0, Math.min(years.length - 1, i)); sy = years[i]; if (sy === now.y && sm > now.m) { sm = now.m; to(cm, sm - 1, true); } mark(); });\n    watch(cm, i => { i = Math.max(0, Math.min(11, i)); sm = months[i]; if (sy === now.y && sm > now.m) { sm = now.m; to(cm, sm - 1, true); } mark(); });\n    requestAnimationFrame(() => { to(cy, years.indexOf(sy)); to(cm, sm - 1); mark(); });\n    m.querySelector(\"#ok\").onclick = () => { close(); done(`${sy}-${String(sm).padStart(2, \"0\")}`); };\n  });\n}\n\n// 一列滚轮选年份（年报）\nfunction pickY(y, done) {\n  const now = localParts(Date.now()), years = stripItems(\"year\", y).map(x => x.v);\n  let sy = y;\n  sheet(\"选择年份\", `<div class=\"wheel\">${wheelCol(years.map(v => v + \"年\"))}<div class=\"whband\"></div></div><button class=\"btn pri\" id=\"ok\">确定</button>`, (m, close) => {\n    const cy = m.querySelector(\".whs\"), H = 44;\n    const mark = () => cy.querySelectorAll(\".whi\").forEach((x, i) => x.classList.toggle(\"on\", years[i] === sy));\n    const to = (i, smooth) => cy.scrollTo({ top: i * H, behavior: smooth ? \"smooth\" : \"auto\" });\n    let t = 0;\n    cy.addEventListener(\"scroll\", () => { clearTimeout(t); t = setTimeout(() => { sy = years[Math.max(0, Math.min(years.length - 1, Math.round(cy.scrollTop / H)))]; mark(); }, 90); });\n    cy.querySelectorAll(\".whi\").forEach(x => x.onclick = () => to(+x.dataset.i, true));\n    requestAnimationFrame(() => { to(Math.max(0, years.indexOf(sy))); mark(); });\n    m.querySelector(\"#ok\").onclick = () => { close(); done(sy); };\n  });\n}\n\n/* ---------- 横向滑动选时间（图表、年报） ---------- */\n// 一排可以左右滑的月份 / 年份 / 周，点一下就切过去；打开时把选中的那个滚到中间\nfunction firstYM() {\n  const now = localParts(Date.now()), keys = Object.keys(S.months || {}).filter(k => /^\\d{4}-\\d{2}$/.test(k) && (S.months[k] || 0) > 0).sort();\n  return keys.length && keys[0] < now.ym ? keys[0] : now.ym;\n}\nfunction stripItems(per, sel) {\n  const now = localParts(Date.now()), out = [];\n  if (per === \"year\") {\n    const y0 = Math.min(+firstYM().slice(0, 4), now.y - 1, +sel);\n    for (let y = y0; y <= now.y; y++) out.push({ v: y, l: y === now.y ? \"今年\" : y === now.y - 1 ? \"去年\" : y + \"年\" });\n  } else if (per === \"month\") {\n    let m = [firstYM(), shiftYM(now.ym, -1), sel].sort()[0];\n    for (; m <= now.ym; m = shiftYM(m, 1)) out.push({ v: m, l: m === now.ym ? \"本月\" : m === shiftYM(now.ym, -1) ? \"上月\" : `${m}月` });\n  } else {\n    const thisMon = mondayOf(now.ymd);\n    let w = [mondayOf(firstYM() + \"-01\"), addDays(thisMon, -7), sel].sort()[0];\n    for (; w <= thisMon; w = addDays(w, 7)) {\n      const e = addDays(w, 6), md = d => `${+d.slice(5, 7)}.${+d.slice(8)}`;\n      out.push({ v: w, l: w === thisMon ? \"本周\" : w === addDays(thisMon, -7) ? \"上周\" : `${w.slice(0, 4) === now.ymd.slice(0, 4) ? \"\" : w.slice(0, 4) + \".\"}${md(w)}-${md(e)}` });\n    }\n  }\n  return out;\n}\nfunction stripHtml(items, sel) {\n  return `<div class=\"hs\" id=\"hs\">${items.map(x => `<button data-hv=\"${x.v}\"${String(x.v) === String(sel) ? ' class=\"on\"' : \"\"}>${x.l}</button>`).join(\"\")}</div>`;\n}\nfunction bindStrip(onPick) {\n  const h = $(\"#hs\"); if (!h) return;\n  const on = h.querySelector(\".on\");\n  if (on) h.scrollLeft = Math.max(0, on.offsetLeft - h.offsetLeft - (h.clientWidth - on.offsetWidth) / 2);\n  h.querySelectorAll(\"[data-hv]\").forEach(b => b.onclick = () => onPick(b.dataset.hv));\n}\n\n/* ---------- 月报 ---------- */\nfunction catBars(cats, total, sel, detail) {\n  const arr = Object.entries(cats).sort((a, b) => b[1] - a[1]);\n  if (!arr.length) return '<div class=\"s13\">还没有支出</div>';\n  const max = arr[0][1];\n  return arr.map(([c, a]) => `<div class=\"cbar${sel === c ? \" on\" : \"\"}\" data-c=\"${esc(c)}\"><div class=\"row\"><span style=\"display:flex;align-items:center;gap:8px\">${icHtml(c, 26)}${esc(c)}</span><span>¥${yuan(a)} <span class=\"s12\">${Math.round(a / total * 100)}%</span></span></div><div class=\"barbg\"><div style=\"width:${Math.max(2, a / max * 100)}%;background:${colOf(c)[1]}\"></div></div></div>${sel === c && detail ? `<div class=\"cdet\">${detail}</div>` : \"\"}`).join(\"\");\n}\nfunction sumCats(list, k = \"out\") { const r = {}; for (const e of list) if (e.k === k) r[e.c] = (r[e.c] || 0) + e.a; return r; }\nasync function renderMonth() {\n  const ym = V.ym || localParts(Date.now()).ym, cur = localParts(Date.now()).ym;\n  if (!V.data || V.data.ym !== ym) {\n    if (!DC[\"m:\" + ym]) {\n      app.innerHTML = `<button class=\"back\" id=\"bk\">‹ 返回</button><div class=\"boot\">加载中…</div>`;\n      $(\"#bk\").onclick = () => go(\"home\");\n    }\n    try { V.data = DC[\"m:\" + ym] || await dcFetch(\"m:\" + ym); } catch (e) { return fail(e); }\n    if (VIEW !== \"month\" || V.ym !== ym && V.ym) return;\n  }\n  setTimeout(() => prefetchNear(ym), 300);\n  const d = V.data, list = d.list, out = sum(list), inc = sum(list, \"in\"), cats = sumCats(list);\n  const shown = V.cat ? list.filter(e => e.c === V.cat) : list;\n  const diff = out - d.prevOut;\n  app.innerHTML = `\n    <div class=\"hdr\"><button class=\"back\" id=\"pv\">‹ 返回</button><h1 style=\"margin:6px 0\"><button class=\"ympk\" id=\"ymp\">${+ym.slice(0, 4) === localParts(Date.now()).y ? ymName(ym) : `${ym.slice(0, 4)}年${+ym.slice(5)}月`}<i class=\"dd\"><svg width=\"12\" height=\"12\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"3\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M6 9l6 6 6-6\"/></svg></i></button></h1><span style=\"width:48px\"></span></div>\n    ${stripHtml(stripItems(\"month\", ym), ym)}\n    <div class=\"card\">\n      <div class=\"s13\">支出</div><div class=\"big\">¥${yuan(out)}</div>\n      <div class=\"row s13\" style=\"margin-top:6px\"><span>${d.prevOut ? `比上个月${diff >= 0 ? \"多\" : \"少\"} ¥${yuan(Math.abs(diff))}` : \"上个月没记账\"}</span><span>${list.length} 笔${inc ? ` · 收入 <b style=\"color:var(--ok)\">¥${yuan(inc)}</b>` : \"\"}</span></div>\n    </div>\n    <div class=\"card\"><div class=\"row\" style=\"margin-bottom:4px\"><b>花在哪了</b><span class=\"s12\">${V.cat ? \"再点一下收起\" : \"点一项展开明细\"}</span></div>${catBars(cats, out, V.cat, V.cat ? listBody(shown) : \"\")}</div>\n    <div class=\"card\"><div class=\"row\"><b>✨ AI 小结</b><button class=\"link\" id=\"ai\">${d.summary ? \"重新生成\" : \"生成\"}</button></div>\n      <div class=\"ai\" id=\"ait\">${d.summary ? esc(d.summary.text) : list.length ? '<span class=\"s13\">点「生成」，AI 帮你看看这个月钱花哪了、怎么省</span>' : '<span class=\"s13\">这个月还没账</span>'}</div></div>\n    <h2>这个月的账</h2>\n    ${listHtml(list) || '<div class=\"empty\">没有</div>'}\n    <button class=\"btn out\" id=\"bk2\">返回首页</button>`;\n  $(\"#pv\").onclick = () => go(\"home\");\n  $(\"#ymp\").onclick = () => pickYM(ym, v => { if (v !== ym) go(\"month\", { ym: v }); });\n  bindStrip(v => { if (v !== ym) go(\"month\", { ym: v }); });\n  $(\"#bk2\").onclick = () => go(\"home\");\n  app.querySelectorAll(\".cbar\").forEach(x => x.onclick = () => {\n    const keep = x.getBoundingClientRect().top;\n    V.cat = V.cat === x.dataset.c ? \"\" : x.dataset.c; renderMonth();\n    // 点的那一项留在原来的位置，明细就在它下面展开\n    const nx = [...app.querySelectorAll(\".cbar\")].find(y => y.dataset.c === x.dataset.c);\n    if (nx) scrollBy(0, nx.getBoundingClientRect().top - keep);\n  });\n  bindList(list, () => { V.data = null; renderMonth(); });\n  // 从首页「这周每天」点过来的：跳到那一天\n  if (V.day) { const dd = V.day; V.day = \"\"; if (!jumpDay(dd)) toast(`${dayName(dd)}没记账`, true); }\n  $(\"#ai\").onclick = async ev => {\n    if (!list.length) return toast(\"这个月还没账\", true);\n    ev.target.disabled = true; $(\"#ait\").innerHTML = '<span class=\"s13\">⏳ AI 正在看…</span>';\n    try { const j = await api(UB + \"/summary\", { ym }); d.summary = j.summary; } catch (e) { fail(e); }\n    renderMonth();\n  };\n}\n\n/* ---------- 年报 ---------- */\nasync function renderYear() {\n  const y = V.y || localParts(Date.now()).y, cy = localParts(Date.now()).y;\n  if (!V.data || V.data.y !== y) {\n    if (!DC[\"y:\" + y]) {\n      app.innerHTML = `<button class=\"back\" id=\"bk\">‹ 返回</button><div class=\"boot\">加载中…</div>`;\n      $(\"#bk\").onclick = () => go(\"home\");\n    }\n    try { V.data = DC[\"y:\" + y] || await dcFetch(\"y:\" + y); } catch (e) { return fail(e); }\n    if (VIEW !== \"year\") return;\n  }\n  const d = V.data, max = Math.max(1, ...d.months.map(m => m.out));\n  const done = d.months.filter(m => m.n);\n  const avg = done.length ? Math.round(d.out / done.length) : 0;\n  const hi = done.slice().sort((a, b) => b.out - a.out)[0];\n  // 点了某个分类：那一年这类的账（第一次点要去拿，拿到前先显示「加载中」）\n  const yk = V.cat ? `yc:${y}:${V.cat}` : \"\", yl = yk ? DC[yk] : null;\n  if (yk && !yl) yearCat(y, V.cat);\n  app.innerHTML = `\n    <div class=\"hdr\"><button class=\"back\" id=\"bk\">‹ 返回</button><h1 style=\"margin:6px 0\"><button class=\"ympk\" id=\"ypk\">${y} 年<i class=\"dd\"><svg width=\"12\" height=\"12\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"3\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M6 9l6 6 6-6\"/></svg></i></button></h1><span style=\"width:48px\"></span></div>\n    ${stripHtml(stripItems(\"year\", y), y)}\n    <div class=\"card\">\n      <div class=\"s13\">一年花了</div><div class=\"big\">¥${yuan(d.out)}</div>\n      <div class=\"row s13\" style=\"margin-top:6px\"><span>收入 <b style=\"color:var(--ok)\">¥${yuan(d.inc)}</b>${d.inc ? ` · 结余 ¥${yuan(d.inc - d.out)}` : \"\"}</span><span>${d.n} 笔</span></div>\n      <div class=\"row s13\"><span>${avg ? `平均每月 ¥${yuan(avg)}` : \"\"}</span><span>${d.lastOut ? `去年 ¥${yuan(d.lastOut)}` : \"\"}</span></div>\n      <div class=\"bars\">${d.months.map((m, i) => `<div data-ym=\"${m.ym}\"><i style=\"height:${Math.max(2, m.out / max * 90)}px;${hi && hi.ym === m.ym ? \"background:var(--bad)\" : m.n ? \"\" : \"background:#DADCEB\"}\"></i><span>${i + 1}</span></div>`).join(\"\")}</div>\n      ${hi ? `<div class=\"s12\" style=\"margin-top:6px\">花得最多是 ${+hi.ym.slice(5)} 月 ¥${yuan(hi.out)} · 点柱子看那个月</div>` : \"\"}\n    </div>\n    <div class=\"card\"><div class=\"row\" style=\"margin-bottom:4px\"><b>花在哪了</b><span class=\"s12\">${V.cat ? \"再点一下收起\" : \"点一项展开明细\"}</span></div>${catBars(d.cats, d.out, V.cat, V.cat ? (yl ? listBody(yl) || '<div class=\"s13\" style=\"padding:8px 0\">没有</div>' : '<div class=\"s13\" style=\"padding:10px 4px\">加载中…</div>') : \"\")}</div>\n    ${d.topNames.length ? `<div class=\"card\"><b>最常花钱的</b><div class=\"kv\" style=\"margin-top:8px\">${d.topNames.map(x => `<div class=\"row\"><span>${esc(x.n)}</span><span class=\"s13\">${x.c} 次 · ¥${yuan(x.a)}</span></div>`).join(\"\")}</div></div>` : \"\"}\n    <div class=\"card\"><div class=\"row\"><b>✨ AI 年度小结</b><button class=\"link\" id=\"ai\">${d.summary ? \"重新生成\" : \"生成\"}</button></div>\n      <div class=\"ai\" id=\"ait\">${d.summary ? esc(d.summary.text) : d.n ? '<span class=\"s13\">点「生成」，AI 帮你回顾这一年</span>' : '<span class=\"s13\">这一年还没账</span>'}</div></div>\n    <button class=\"btn out\" id=\"bk2\">返回首页</button>`;\n  $(\"#bk\").onclick = () => go(\"home\");\n  bindStrip(v => { if (+v !== y) go(\"year\", { y: +v }); });\n  $(\"#ypk\").onclick = () => pickY(y, v => { if (v !== y) go(\"year\", { y: v }); });\n  $(\"#bk2\").onclick = () => go(\"home\");\n  app.querySelectorAll(\".bars [data-ym]\").forEach(x => x.onclick = () => go(\"month\", { ym: x.dataset.ym }));\n  app.querySelectorAll(\".cbar\").forEach(x => x.onclick = () => {\n    V.cat = V.cat === x.dataset.c ? \"\" : x.dataset.c; keepYear(x.dataset.c, x.getBoundingClientRect().top);\n  });\n  if (yl) bindList(yl, () => { V.data = null; renderYear(); });\n  $(\"#ai\").onclick = async ev => {\n    if (!d.n) return toast(\"这一年还没账\", true);\n    ev.target.disabled = true; $(\"#ait\").innerHTML = '<span class=\"s13\">⏳ AI 正在看…</span>';\n    try { const j = await api(UB + \"/summary\", { y }); d.summary = j.summary; } catch (e) { fail(e); }\n    renderYear();\n  };\n}\n\n// 年报重画时，点的那一项留在原来的位置，明细就在它下面展开\nfunction keepYear(c, keep) {\n  renderYear();\n  const nx = [...app.querySelectorAll(\".cbar\")].find(y => y.dataset.c === c);\n  if (nx) scrollBy(0, nx.getBoundingClientRect().top - keep);\n}\nasync function yearCat(y, c) {\n  const k = `yc:${y}:${c}`;\n  if (DCP[k]) return;\n  try {\n    DCP[k] = api(UB + \"/all\", { q: \"\", y: String(y), c, k: \"out\", full: 1 });\n    DC[k] = (await DCP[k]).list;\n  } catch (e) { V.cat = \"\"; fail(e); }\n  finally { delete DCP[k]; }\n  if (VIEW !== \"year\" || (V.y || localParts(Date.now()).y) !== y || V.cat !== c) return;\n  const nx = [...app.querySelectorAll(\".cbar\")].find(x => x.dataset.c === c);\n  keepYear(c, nx ? nx.getBoundingClientRect().top : 0);\n}\n\n/* ---------- 图表：支出/收入，周 / 月 / 年，折线 + 平均线 + 排行榜 ---------- */\nconst mondayOf = ymd => { const t = new Date(ymd + \"T00:00:00Z\"), dow = t.getUTCDay() || 7; return new Date(t.getTime() - (dow - 1) * DAY).toISOString().slice(0, 10); };\nconst addDays = (ymd, n) => new Date(new Date(ymd + \"T00:00:00Z\").getTime() + n * DAY).toISOString().slice(0, 10);\nconst daysIn = ym => { const [y, m] = ym.split(\"-\").map(Number); return new Date(Date.UTC(y, m, 0)).getUTCDate(); };\n/* 月报、年报、图表、预算共用一份缓存：看过一次的月份/年份再打开马上就有；\n   首页打开后空闲时先悄悄拿好今年和这个月；记账、改账、删账、导入后整份扔掉 */\nconst DC = {}, DCP = {};   // \"m:2026-11\" → /month 的结果，\"y:2026\" → /year 的结果；DCP 是正在拿的\nfunction dropCache() { for (const k in DC) delete DC[k]; if (typeof ALLC === \"object\") for (const k in ALLC) delete ALLC[k]; }\nfunction dcFetch(key) {\n  if (DCP[key]) return DCP[key];\n  const t = key[0], v = key.slice(2);\n  return DCP[key] = api(UB + (t === \"m\" ? \"/month\" : \"/year\"), t === \"m\" ? { ym: v } : { y: +v })\n    .then(j => (DC[key] = j)).finally(() => { delete DCP[key]; });\n}\nconst dcHas = key => !!DC[key];\n// 某个月有没有账（账本目录里没有的月份不用去服务器拿）\nconst hasMonth = ym => !!(S.months || {})[ym];\nfunction prefetchNear(ym) {\n  const p = shiftYM(ym, -1);\n  if (hasMonth(p) && !DC[\"m:\" + p] && !DCP[\"m:\" + p]) dcFetch(\"m:\" + p).catch(() => {});\n}\nasync function monthList(ym) {\n  if (ym === localParts(Date.now()).ym && S.list) return S.list;\n  if (!hasMonth(ym)) return [];\n  if (!DC[\"m:\" + ym]) await dcFetch(\"m:\" + ym);\n  return DC[\"m:\" + ym].list;\n}\nconst monthReady = ym => ym === localParts(Date.now()).ym || !hasMonth(ym) || dcHas(\"m:\" + ym);\n// 折线图：pts=[{l:标签, a:金额, f:还没到}]，avg 画虚线\nfunction lineSvg(pts, avg, sel, ticks) {\n  const W = 340, H = 150, L = 8, R = 8, T = 22, B = 24, n = pts.length;\n  const max = Math.max(1, ...pts.map(p => p.a)), x = i => L + (n > 1 ? i * (W - L - R) / (n - 1) : (W - L - R) / 2), y = a => T + (1 - a / max) * (H - T - B);\n  const live = pts.map((p, i) => [p, i]).filter(([p]) => !p.f);\n  const path = live.map(([p, i], k) => `${k ? \"L\" : \"M\"}${x(i).toFixed(1)} ${y(p.a).toFixed(1)}`).join(\"\");\n  let h = `<svg class=\"lc\" viewBox=\"0 0 ${W} ${H}\" aria-hidden=\"true\">`;\n  h += `<line x1=\"${L}\" x2=\"${W - R}\" y1=\"${T}\" y2=\"${T}\" class=\"lc-g\"/><line x1=\"${L}\" x2=\"${W - R}\" y1=\"${H - B}\" y2=\"${H - B}\" class=\"lc-g\"/>`;\n  h += `<text x=\"${W - R}\" y=\"${T - 7}\" text-anchor=\"end\" class=\"lc-t\">${yuan(max)}</text>`;\n  if (avg) h += `<line x1=\"${L}\" x2=\"${W - R}\" y1=\"${y(avg).toFixed(1)}\" y2=\"${y(avg).toFixed(1)}\" class=\"lc-avg\"/>`;\n  if (path) h += `<path d=\"${path}\" class=\"lc-l\"/>`;\n  for (const [p, i] of live) h += `<circle cx=\"${x(i).toFixed(1)}\" cy=\"${y(p.a).toFixed(1)}\" r=\"${sel === i ? 4.6 : n > 12 ? 2.2 : 3.4}\" class=\"lc-p${sel === i ? \" on\" : \"\"}\"/>`;\n  for (const i of ticks) h += `<text x=\"${x(i).toFixed(1)}\" y=\"${H - 6}\" text-anchor=\"${i === 0 ? \"start\" : i === n - 1 ? \"end\" : \"middle\"}\" class=\"lc-t\">${pts[i].l}</text>`;\n  for (const [p, i] of live) h += `<rect x=\"${(x(i) - (W - L - R) / Math.max(1, n - 1) / 2).toFixed(1)}\" y=\"0\" width=\"${((W - L - R) / Math.max(1, n - 1)).toFixed(1)}\" height=\"${H}\" fill=\"transparent\" data-pt=\"${i}\"/>`;\n  return h + \"</svg>\";\n}\nfunction rankHtml(cats, total, kind, detail) {\n  const arr = Object.entries(cats).sort((a, b) => b[1] - a[1]);\n  if (!arr.length) return `<div class=\"empty\" style=\"padding:24px 0\">这段时间没有${kind === \"in\" ? \"收入\" : \"支出\"}</div>`;\n  const max = arr[0][1];\n  return arr.map(([c, a]) => `<div class=\"rk${V.sel === c ? \" on\" : \"\"}\" data-c=\"${esc(c)}\">${icHtml(c, 38)}<div class=\"rkr\"><div class=\"row\"><span><b>${esc(c)}</b> <span class=\"s12\">${(a / total * 100).toFixed(1)}%</span></span><span>${yuan(a)}</span></div><div class=\"rkb\"><i style=\"width:${Math.max(1.5, a / max * 100)}%\"></i></div></div></div>${V.sel === c && detail ? `<div class=\"cdet\">${detail}</div>` : \"\"}`).join(\"\");\n}\nasync function renderChart() {\n  const now = localParts(Date.now());\n  V.kind = V.kind || \"out\"; V.per = V.per || \"month\";\n  if (!V.at) V.at = { week: mondayOf(now.ymd), month: now.ym, year: now.y };\n  const k = V.kind, per = V.per, at = V.at[per];\n  let pts = [], list = null, total = 0, cats = {}, label = \"\", nextOk = true, ticks = [];\n  const loading = () => { app.innerHTML = `<button class=\"back\" id=\"bk\">‹ 返回</button><div class=\"boot\">加载中…</div>`; $(\"#bk\").onclick = () => go(\"home\"); };\n  try {\n    if (per === \"year\") {\n      if (!DC[\"y:\" + at]) { loading(); await dcFetch(\"y:\" + at); if (VIEW !== \"chart\") return; }\n      const d = DC[\"y:\" + at];\n      pts = d.months.map((m, i) => ({ l: `${i + 1}月`, a: k === \"in\" ? m.inc : m.out, f: m.ym > now.ym, ym: m.ym }));\n      cats = k === \"in\" ? d.catsIn : d.cats; total = k === \"in\" ? d.inc : d.out;\n      label = at === now.y ? \"今年\" : at === now.y - 1 ? \"去年\" : `${at} 年`; nextOk = at < now.y; ticks = [0, 2, 5, 8, 11];\n    } else if (per === \"month\") {\n      if (!monthReady(at)) { loading(); await monthList(at); if (VIEW !== \"chart\") return; }\n      setTimeout(() => prefetchNear(at), 300);\n      list = (await monthList(at)).filter(e => e.k === k);\n      const n = daysIn(at);\n      for (let i = 1; i <= n; i++) { const ymd = `${at}-${String(i).padStart(2, \"0\")}`; pts.push({ l: `${i}日`, a: list.filter(e => e.d === ymd).reduce((s, e) => s + e.a, 0), f: ymd > now.ymd, d: ymd }); }\n      label = ymName(at); nextOk = at < now.ym; ticks = [0, 4, 9, 14, 19, 24, n - 1];\n    } else {\n      const end = addDays(at, 6), yms = [...new Set([at.slice(0, 7), end.slice(0, 7)])];\n      if (yms.some(ym => !monthReady(ym))) { loading(); await Promise.all(yms.map(monthList)); if (VIEW !== \"chart\") return; }\n      list = [];\n      for (const ym of yms) list.push(...(await monthList(ym)).filter(e => e.k === k && e.d >= at && e.d <= end));\n      for (let i = 0; i < 7; i++) { const ymd = addDays(at, i); pts.push({ l: \"周\" + \"一二三四五六日\"[i], a: list.filter(e => e.d === ymd).reduce((s, e) => s + e.a, 0), f: ymd > now.ymd, d: ymd }); }\n      const thisMon = mondayOf(now.ymd);\n      label = at === thisMon ? \"本周\" : at === addDays(thisMon, -7) ? \"上周\" : `${+at.slice(5, 7)}月${+at.slice(8)}日那周`;\n      nextOk = at < thisMon; ticks = [0, 1, 2, 3, 4, 5, 6];\n    }\n  } catch (e) { return fail(e); }\n  if (list) { for (const e of list) cats[e.c] = (cats[e.c] || 0) + e.a; total = list.reduce((s, e) => s + e.a, 0); }\n  const live = pts.filter(p => !p.f), avg = live.length ? Math.round(total / live.length) : 0;\n  const word = k === \"in\" ? \"收入\" : \"支出\", unit = per === \"year\" ? \"每月\" : \"每天\";\n  const sp = Number.isInteger(V.pt) && pts[V.pt] && !pts[V.pt].f ? pts[V.pt] : null;\n  const shown = list && V.sel ? list.filter(e => e.c === V.sel) : null;\n  app.innerHTML = `\n    <div class=\"hdr\"><button class=\"back\" id=\"bk\">‹ 返回</button><div class=\"seg ksw\"><button data-k=\"out\" class=\"${k === \"out\" ? \"on\" : \"\"}\">支出</button><button data-k=\"in\" class=\"${k === \"in\" ? \"on\" : \"\"}\">收入</button></div><span style=\"width:48px\"></span></div>\n    <div class=\"seg per\"><button data-p=\"week\" class=\"${per === \"week\" ? \"on\" : \"\"}\">周</button><button data-p=\"month\" class=\"${per === \"month\" ? \"on\" : \"\"}\">月</button><button data-p=\"year\" class=\"${per === \"year\" ? \"on\" : \"\"}\">年</button></div>\n    ${stripHtml(stripItems(per, at), at)}\n    <div class=\"card\">\n      <div class=\"s13\">${label} · 总${word}：<b style=\"color:var(--ink);font-size:17px\">${yuan(total)}</b></div>\n      <div class=\"s12\">${unit}平均：${yuan(avg)}</div>\n      ${lineSvg(pts, avg, sp ? V.pt : -1, ticks)}\n      <div class=\"s12\" style=\"min-height:18px\">${sp ? `${per === \"year\" ? sp.l : dayName(sp.d)}：${word} ¥${yuan(sp.a)}${per === \"year\" ? ` · <button class=\"link\" id=\"gom\" style=\"font-size:12px;padding:0\">看这个月 ›</button>` : \"\"}` : \"点图上的某一天看金额，虚线是平均值\"}</div>\n    </div>\n    <h2>${word}排行榜</h2>\n    <div class=\"card rank\">${rankHtml(cats, total, k, shown ? listBody(shown, 0, true) : \"\")}</div>\n    <button class=\"btn out\" id=\"bk2\">返回首页</button>`;\n  const re = (o = {}) => { Object.assign(V, o); scrollTo(0, 0); renderChart(); };\n  $(\"#bk\").onclick = $(\"#bk2\").onclick = () => go(\"home\");\n  app.querySelectorAll(\"[data-k]\").forEach(b => b.onclick = () => re({ kind: b.dataset.k, sel: \"\", pt: null }));\n  app.querySelectorAll(\"[data-p]\").forEach(b => b.onclick = () => re({ per: b.dataset.p, sel: \"\", pt: null }));\n  bindStrip(v => { if (v === String(at)) return; V.at[per] = per === \"year\" ? +v : v; re({ sel: \"\", pt: null }); });\n  app.querySelectorAll(\"[data-pt]\").forEach(r => r.onclick = () => { V.pt = +r.dataset.pt; renderChart(); });\n  const gm = $(\"#gom\"); if (gm) gm.onclick = () => { V.at.month = sp.ym; re({ per: \"month\", sel: \"\", pt: null }); };\n  app.querySelectorAll(\".rk[data-c]\").forEach(r => r.onclick = () => {\n    const c = r.dataset.c;\n    if (per === \"year\") return go(\"all\", { f: { q: \"\", y: String(at), c, k } });\n    const keep = r.getBoundingClientRect().top;\n    V.sel = V.sel === c ? \"\" : c; renderChart();\n    const nx = [...app.querySelectorAll(\".rk[data-c]\")].find(y => y.dataset.c === c);\n    if (nx) scrollBy(0, nx.getBoundingClientRect().top - keep);\n  });\n  if (shown) bindList(shown, () => { dropCache(); userLoad(true).then(() => VIEW === \"chart\" && renderChart()); });\n}\n\n/* ---------- 预算：月总预算圆环 + 分类预算 ---------- */\nfunction ringSvg(frac, over, size = 110, sw = 11) {\n  const r = (size - sw) / 2, c = size / 2, C = 2 * Math.PI * r, L = over ? 0 : Math.max(0, Math.min(1, frac)) * C;\n  return `<svg width=\"${size}\" height=\"${size}\" viewBox=\"0 0 ${size} ${size}\" aria-hidden=\"true\"><circle cx=\"${c}\" cy=\"${c}\" r=\"${r}\" fill=\"none\" stroke=\"var(--bg)\" stroke-width=\"${sw}\"/>${L ? `<circle cx=\"${c}\" cy=\"${c}\" r=\"${r}\" fill=\"none\" stroke=\"var(--acc)\" stroke-width=\"${sw}\" stroke-linecap=\"round\" stroke-dasharray=\"${L} ${C}\" transform=\"rotate(-90 ${c} ${c})\"/>` : \"\"}</svg>`;\n}\nasync function renderBudget() {\n  const now = localParts(Date.now()), ym = V.ym || now.ym;\n  let list;\n  if (!monthReady(ym)) { app.innerHTML = `<button class=\"back\" id=\"bk\">‹ 返回</button><div class=\"boot\">加载中…</div>`; $(\"#bk\").onclick = () => go(\"home\"); }\n  setTimeout(() => prefetchNear(ym), 300);\n  try { list = await monthList(ym); } catch (e) { return fail(e); }\n  if (VIEW !== \"budget\") return;\n  const b = S.budget || 0, cb = S.cb || {}, out = sum(list), cats = sumCats(list), m = +ym.slice(5);\n  const left = b - out, over = b && out > b;\n  const daysLeft = ym === now.ym ? daysIn(ym) - now.d + 1 : 0;\n  const rows = Object.entries(cb).filter(([c]) => catsOf(\"out\").includes(c)).sort((x, y) => y[1] - x[1]);\n  const cbSum = rows.reduce((s, [, a]) => s + a, 0);\n  app.innerHTML = `\n    <div class=\"hdr\"><button class=\"back\" id=\"pv\">‹ 返回</button><h1 style=\"margin:6px 0\">${ymName(ym)}预算</h1><span style=\"width:48px\"></span></div>\n    ${stripHtml(stripItems(\"month\", ym), ym)}\n    <div class=\"card\">\n      <div class=\"row\"><b>${m}月总预算</b><button class=\"link\" id=\"ed\">编辑</button></div>\n      <div class=\"bgt\">\n        <div class=\"bgr\">${ringSvg(b ? left / b : 0, over)}<div class=\"bgc\">${!b ? '<span class=\"s13\">没设预算</span>' : over ? '<b style=\"color:var(--bad)\">已超支</b>' : `<small>剩余</small><b>${Math.round(left / b * 100)}%</b>`}</div></div>\n        <div class=\"bgk\">\n          <div class=\"row bgl\"><span>剩余预算：</span><b style=\"${over ? \"color:var(--bad)\" : \"\"}\">${b ? (left < 0 ? \"-\" : \"\") + yuan(Math.abs(left)) : \"—\"}</b></div>\n          <div class=\"row s13\"><span>本月预算：</span><span>${b ? yuan(b) : \"没设\"}</span></div>\n          <div class=\"row s13\"><span>本月支出：</span><span>${yuan(out)}</span></div>\n          ${daysLeft && b && !over ? `<div class=\"s12\" style=\"margin-top:4px\">还剩 ${daysLeft} 天，每天能花 ¥${yuan(Math.floor(left / daysLeft))}</div>` : \"\"}\n        </div>\n      </div>\n    </div>\n    <h2>分类预算${rows.length ? `<small>共 ¥${yuan(cbSum)}${b && cbSum > b ? \" · 超过总预算了\" : \"\"}</small>` : \"\"}</h2>\n    ${rows.length ? `<div class=\"card rank\">${rows.map(([c, a]) => { const sp = cats[c] || 0, ov = sp > a; return `<div class=\"rk\" data-cb=\"${esc(c)}\">${icHtml(c, 38)}<div class=\"rkr\"><div class=\"row\"><b>${esc(c)}</b><span class=\"${ov ? \"bad\" : \"\"}\">${ov ? \"超支 \" + yuan(sp - a) : \"剩余 \" + yuan(a - sp)}</span></div><div class=\"rkb${ov ? \" over\" : \"\"}\"><i style=\"width:${Math.min(100, Math.max(1.5, sp / a * 100))}%\"></i></div><div class=\"row s12\" style=\"margin-top:4px\"><span>预算 ${yuan(a)}</span><span>已花 ${yuan(sp)}</span></div></div></div>`; }).join(\"\")}</div>`\n      : `<div class=\"empty\">${svgOf('<path d=\"M7 3h9a2 2 0 0 1 2 2v14l-3-2-3 2-3-2-3 2V5a2 2 0 0 1 2-2z\"/><path d=\"M9 8h6M9 12h4\"/>', \"var(--faint)\", 46, 1.4)}<br>还没设分类预算<br><span class=\"s13\">比如给「餐饮」「零食」各定个数，超了会标红</span></div>`}\n    <button class=\"btn acc\" id=\"addcb\">＋ 添加分类预算</button>\n    <button class=\"btn out\" id=\"bk2\">返回首页</button>`;\n  $(\"#bk2\").onclick = () => go(\"home\");\n  $(\"#pv\").onclick = () => go(\"home\");\n  bindStrip(v => { if (v !== ym) { V.ym = v; renderBudget(); } });\n  const save = async (data, msg) => { try { const j = await api(UB + \"/settings\", data); Object.assign(S, j); delete S.ok; toast(msg); renderBudget(); } catch (e) { fail(e); } };\n  $(\"#ed\").onclick = () => sheet(\"每月总预算\", `<input class=\"field\" id=\"bv\" inputmode=\"decimal\" placeholder=\"比如 3000，空着就是不设\" value=\"${b ? b / 100 : \"\"}\"><button class=\"btn pri\" id=\"ok\">保存</button><div class=\"help\" style=\"margin-top:8px\">每个月都按这个数算，首页也会显示还剩多少。</div>`, (mm, close) => {\n    mm.querySelector(\"#ok\").onclick = () => { close(); save({ budget: Math.round((parseFloat(mm.querySelector(\"#bv\").value) || 0) * 100) }, \"总预算已保存\"); };\n    setTimeout(() => mm.querySelector(\"#bv\").focus(), 50);\n  });\n  const catSheet = c0 => {\n    let pick = c0 || \"\";\n    const choices = catsOf(\"out\").filter(c => c === c0 || !cb[c]);\n    sheet(c0 ? `「${esc(c0)}」的预算` : \"添加分类预算\", `\n      ${c0 ? \"\" : `<div class=\"lbl\">选一个分类</div><div class=\"catgrid pickg\">${choices.map(c => `<button data-pc=\"${esc(c)}\">${icHtml(c, 40)}${esc(c)}</button>`).join(\"\")}</div>`}\n      <div class=\"lbl\">每月预算（元）</div><input class=\"field\" id=\"cv\" inputmode=\"decimal\" placeholder=\"比如 800\" value=\"${c0 && cb[c0] ? cb[c0] / 100 : \"\"}\">\n      <button class=\"btn pri\" id=\"ok\">保存</button>${c0 ? '<button class=\"btn del\" id=\"rm\">不设这个分类的预算了</button>' : \"\"}`, (mm, close) => {\n      mm.querySelectorAll(\"[data-pc]\").forEach(x => x.onclick = () => { pick = x.dataset.pc; mm.querySelectorAll(\"[data-pc]\").forEach(y => y.classList.toggle(\"on\", y === x)); mm.querySelector(\"#cv\").focus(); });\n      mm.querySelector(\"#ok\").onclick = () => {\n        const a = Math.round((parseFloat(mm.querySelector(\"#cv\").value) || 0) * 100);\n        if (!pick) return toast(\"先选一个分类\", true);\n        if (!a) return toast(\"填一下金额\", true);\n        close(); save({ cb: { [pick]: a } }, `「${pick}」预算已保存`);\n      };\n      const rm = mm.querySelector(\"#rm\"); if (rm) rm.onclick = () => { close(); save({ cb: { [c0]: 0 } }, \"已去掉\"); };\n    });\n  };\n  $(\"#addcb\").onclick = () => catSheet(\"\");\n  app.querySelectorAll(\"[data-cb]\").forEach(r => r.onclick = () => catSheet(r.dataset.cb));\n}\n\n/* ---------- 全部：搜索、筛选、导出 ---------- */\n/* 全部账单：上次看到的先显示出来（马上就有），后台再去拿最新的，有变化再换上。首页打开后也会悄悄先拿一份 */\nconst ALLC = {};   // 筛选条件 → 上次拿到的结果\nconst allKey = f => JSON.stringify([f.q || \"\", f.y || \"\", f.c || \"\", f.k || \"\"]);\nlet ALLP = null;\nfunction prefetchAll() {\n  const now = localParts(Date.now());\n  const rest = () => { if (!DC[\"y:\" + now.y]) dcFetch(\"y:\" + now.y).catch(() => {}); if (!DC[\"m:\" + now.ym]) dcFetch(\"m:\" + now.ym).catch(() => {}); };\n  if (ALLP || ALLC[allKey({})]) return rest();\n  ALLP = api(UB + \"/all\", { q: \"\", y: \"\", c: \"\", k: \"\" }).then(j => { ALLC[allKey({})] = j; }).catch(() => {}).finally(() => { ALLP = null; rest(); });\n}\nasync function renderAll() {\n  V.f = V.f || { q: \"\", y: \"\", c: \"\", k: \"\" };\n  const f = V.f, key = allKey(f);\n  if (!V.data && ALLC[key]) { V.data = ALLC[key]; V.stale = true; }\n  if (!V.data) {\n    if (!app.querySelector(\".search\")) {\n      app.innerHTML = `<div class=\"hdr\"><button class=\"back\" id=\"bk\">‹ 返回</button><h1>全部账单</h1><span style=\"width:48px\"></span></div><div class=\"boot\">加载中…</div>`;\n      $(\"#bk\").onclick = () => go(\"home\");\n    } else { const st = app.querySelector(\".stat\"); if (st) st.innerHTML = '<span class=\"spin\"></span> 正在找…'; }\n    try { V.data = ALLP && key === allKey({}) ? (await ALLP, ALLC[key]) || await api(UB + \"/all\", f) : await api(UB + \"/all\", f); } catch (e) { return fail(e); }\n    if (VIEW !== \"all\" || allKey(V.f) !== key) return;\n    ALLC[key] = V.data;\n  } else if (V.stale) {\n    // 先用上次的显示，后台拿最新的；笔数或金额变了才重画（保留滚动位置）\n    V.stale = false;\n    api(UB + \"/all\", f).then(j => {\n      ALLC[key] = j;\n      if (VIEW !== \"all\" || allKey(V.f) !== key || SEL) return;\n      const o = V.data;\n      if (o.total === j.total && o.out === j.out && o.inc === j.inc && JSON.stringify(o.list.slice(0, 50)) === JSON.stringify(j.list.slice(0, 50))) return;\n      const y = scrollY; V.data = j; renderAll().then(() => scrollTo(0, y));\n    }).catch(() => {});\n  }\n  const d = V.data, cats = [...new Set((S.cats || []).map(c => c.n))];\n  app.innerHTML = `\n    <div class=\"hdr\"><button class=\"back\" id=\"bk\">‹ 返回</button><h1>全部账单</h1><span style=\"width:48px\"></span></div>\n    <div class=\"search\">${SVG.all.replace(\"<svg\", '<svg width=\"18\" height=\"18\" stroke=\"#8A8FAA\"')}<input id=\"q\" placeholder=\"搜名字、备注，比如：火锅\" value=\"${esc(f.q)}\" enterkeyhint=\"search\"></div>\n    <div class=\"filters\">\n      <select id=\"fy\"><option value=\"\">全部年份</option>${(d.years || []).map(y => `<option${f.y === y ? \" selected\" : \"\"}>${y}</option>`).join(\"\")}</select>\n      <select id=\"fc\"><option value=\"\">全部分类</option>${cats.map(c => `<option${f.c === c ? \" selected\" : \"\"}>${esc(c)}</option>`).join(\"\")}</select>\n      <select id=\"fk\"><option value=\"\">收支都看</option><option value=\"out\"${f.k === \"out\" ? \" selected\" : \"\"}>只看支出</option><option value=\"in\"${f.k === \"in\" ? \" selected\" : \"\"}>只看收入</option></select>\n    </div>\n    <div class=\"row\" style=\"justify-content:flex-end;margin:-4px 2px 6px\"><button class=\"link\" id=\"rep\" style=\"font-size:13px\">${f.q ? `把名字里的「${esc(f.q.trim().slice(0, 10))}」换成…` : \"批量改名字\"}</button></div>\n    <div class=\"stat\">找到 <b>${d.total}</b> 笔 · 支出 <b>¥${yuan(d.out)}</b>${d.inc ? ` · 收入 <b>¥${yuan(d.inc)}</b>` : \"\"}${d.total > d.list.length ? `<br>只显示最近 ${d.list.length} 笔，导出能拿到全部` : \"\"}</div>\n    ${listHtml(d.list, 0, true) || '<div class=\"empty\">没找到</div>'}\n    <button class=\"btn acc\" id=\"ex\">导出成表格（Excel 能打开）</button>\n    <div class=\"s12\" style=\"text-align:center;margin-top:6px\">按上面的筛选条件导出</div>`;\n  $(\"#bk\").onclick = () => go(\"home\");\n  const refetch = () => { V.qFocus = document.activeElement?.id === \"q\"; V.data = null; renderAll(); };\n  if (V.qFocus) { V.qFocus = false; const qi = $(\"#q\"); qi.focus(); qi.setSelectionRange(qi.value.length, qi.value.length); }\n  let tm;\n  $(\"#q\").oninput = e => { f.q = e.target.value; clearTimeout(tm); tm = setTimeout(refetch, 500); };\n  $(\"#q\").onkeydown = e => { if (e.key === \"Enter\") { e.target.blur(); clearTimeout(tm); refetch(); } };\n  $(\"#fy\").onchange = e => { f.y = e.target.value; refetch(); };\n  $(\"#fc\").onchange = e => { f.c = e.target.value; refetch(); };\n  $(\"#fk\").onchange = e => { f.k = e.target.value; refetch(); };\n  bindList(d.list, refetch);\n  $(\"#ex\").onclick = () => exportCSV(f);\n  $(\"#rep\").onclick = () => replaceSheet(f, refetch);\n}\n/* 批量改名字：名字里的某几个字统一换掉。按当前选的年份、分类、收支来改；先数一下有几笔、给几个例子，点确认才改 */\nfunction replaceSheet(f, after) {\n  const scope = [f.y ? f.y + \" 年\" : \"\", f.c ? `「${esc(f.c)}」分类` : \"\", f.k === \"out\" ? \"支出\" : f.k === \"in\" ? \"收入\" : \"\"].filter(Boolean).join(\"、\");\n  sheet(\"批量改名字\", `<div class=\"lbl\">名字里有这几个字</div><input class=\"field\" id=\"rf\" maxlength=\"40\" placeholder=\"比如：阿波\" value=\"${esc((f.q || \"\").trim())}\">\n    <div class=\"lbl\">换成</div><input class=\"field\" id=\"rt\" maxlength=\"40\" placeholder=\"想要的名字；空着就是把这几个字去掉\">\n    <div class=\"help\" style=\"margin-top:6px\">${scope ? `只改${scope}的账（上面筛选选的）。` : \"所有年份、所有分类都会改。\"}只改名字，金额、分类、备注不动。</div>\n    <div id=\"rv\"></div><button class=\"btn pri\" id=\"rn\">先看看会改几笔</button>`, (m, close) => {\n    const btn = m.querySelector(\"#rn\"), rv = m.querySelector(\"#rv\");\n    let ready = null;\n    const val = () => ({ from: m.querySelector(\"#rf\").value.trim(), to: m.querySelector(\"#rt\").value.trim(), y: f.y, c: f.c, k: f.k });\n    m.querySelectorAll(\"input\").forEach(i => i.oninput = () => { ready = null; rv.innerHTML = \"\"; btn.textContent = \"先看看会改几笔\"; btn.classList.remove(\"del\"); });\n    btn.onclick = async () => {\n      const v = val();\n      if (!v.from) return toast(\"先填要找的字\", true);\n      if (v.from === v.to) return toast(\"换成的和原来一样\", true);\n      btn.disabled = true;\n      try {\n        if (!ready) {\n          const j = await api(UB + \"/replace\", v);\n          if (!j.n) { rv.innerHTML = `<div class=\"s13\" style=\"margin:10px 2px\">没有名字里带「${esc(v.from)}」的账</div>`; return; }\n          rv.innerHTML = `<div class=\"s13\" style=\"margin:10px 2px 4px\">有 <b>${j.n}</b> 笔会改，比如：</div><div class=\"kv\">${j.samples.map(x => `<div class=\"row\"><span>${esc(x.from)} → <b>${esc(x.to || \"（用分类名）\")}</b></span><span class=\"s12\">${x.n} 笔</span></div>`).join(\"\")}</div>`;\n          ready = j.n; btn.textContent = `确认改这 ${j.n} 笔`;\n        } else {\n          const j = await api(UB + \"/replace\", { ...v, commit: 1 });\n          dropCache(); if (j.list) S.list = j.list;\n          close(); toast(`改好了 ${j.n} 笔`);\n          if (f.q && f.q.trim() === v.from) f.q = v.to;\n          after();\n        }\n      } catch (e) { fail(e); } finally { btn.disabled = false; }\n    };\n  });\n}\nasync function exportCSV(f) {\n  let j;\n  try { j = await api(UB + \"/all\", { ...f, full: 1 }); } catch (e) { return fail(e); }\n  if (!j.list.length) return toast(\"没有可导出的\", true);\n  const q = s => /[\",\\n]/.test(s) ? `\"${String(s).replace(/\"/g, '\"\"')}\"` : s;\n  const rows = [[\"日期\", \"时间\", \"收支\", \"分类\", \"名称\", \"金额\", \"备注\"]].concat(j.list.map(e => [e.d, e.t, e.k === \"in\" ? \"收入\" : \"支出\", e.c, e.n, (e.a / 100).toFixed(2), e.m || \"\"]));\n  const csv = \"\\uFEFF\" + rows.map(r => r.map(x => q(String(x))).join(\",\")).join(\"\\r\\n\");\n  const name = `记账本_${f.y || \"全部\"}${f.c ? \"_\" + f.c : \"\"}_${localParts(Date.now()).ymd}.csv`;\n  const file = new File([csv], name, { type: \"text/csv\" });\n  if (navigator.canShare && navigator.canShare({ files: [file] })) {\n    try { await navigator.share({ files: [file], title: name }); return; } catch (e) { if (e.name === \"AbortError\") return; }\n  }\n  const a = document.createElement(\"a\");\n  a.href = URL.createObjectURL(file); a.download = name;\n  document.body.appendChild(a); a.click(); a.remove();\n  setTimeout(() => URL.revokeObjectURL(a.href), 5000);\n  toast(`已导出 ${j.list.length} 笔`);\n}\n\n/* ---------- 设置：预算、分类、记住的改法 ---------- */\nfunction renderSet() {\n  const outs = catsOf(\"out\"), ins = catsOf(\"in\"), rules = Object.entries(S.rules || {});\n  const grid = (arr, k) => `<div class=\"catgrid\">${arr.map(c => `<button data-c=\"${esc(c)}\" data-k=\"${k}\">${icHtml(c, 46)}${esc(c)}</button>`).join(\"\")}<button class=\"add\" data-add=\"${k}\"><b>＋</b>加一个</button></div>`;\n  app.innerHTML = `\n    <div class=\"hdr\"><button class=\"back\" id=\"bk\">‹ 返回</button><h1>设置</h1><span style=\"width:48px\"></span></div>\n    <div class=\"card\"><b>主题</b><div class=\"s12\" style=\"margin:2px 0 10px\">点一下马上换，每台手机都会跟着变</div>\n      <div class=\"themes\">${THEMES.map(([k, n, bg, ac, l]) => `<button data-th=\"${k}\" class=\"${theme() === k ? \"on\" : \"\"}\"><b style=\"background:${l === \"c\" ? `linear-gradient(150deg,${bg},${ac})` : bg}\"><i style=\"background:${l === \"c\" ? \"#fff\" : ac}\"></i><i style=\"background:${l === \"c\" ? \"rgba(255,255,255,.5)\" : ac};opacity:.45\"></i><em>${l === \"b\" ? (k === \"f\" ? \"🌸\" : \"🍜\") : svgOf(CICON[\"餐饮\"], l === \"c\" ? \"#fff\" : ac, 18)}</em></b>${n}</button>`).join(\"\")}</div></div>\n    <div class=\"card\"><div class=\"row\"><b>每月预算</b><span class=\"s13\">${S.budget ? \"¥\" + yuan(S.budget) : \"没设\"}</span></div>\n      <div class=\"row2\" style=\"margin-top:8px\"><input class=\"field\" id=\"bd\" inputmode=\"numeric\" placeholder=\"比如 5000，不想设就空着\" value=\"${S.budget ? S.budget / 100 : \"\"}\"><button class=\"btn pri\" id=\"bds\" style=\"flex:0 0 90px;margin:0;height:46px\">保存</button></div></div>\n    <div class=\"card\"><b>支出分类</b><div class=\"s12\" style=\"margin:2px 0 12px\">点一个可以改名或删掉</div>${grid(outs, \"out\")}\n      <div style=\"margin-top:16px\"><b>收入分类</b></div><div style=\"margin-top:10px\">${grid(ins, \"in\")}</div></div>\n    <div class=\"card\"><b>记住的改法</b><div class=\"s12\" style=\"margin:2px 0 8px\">你改过一笔的分类，就记下来，以后同样的名字自动这样分。名字里要是还写了更具体的字，按更具体的分：比如「美团 → 买菜」，记「美团外卖」还是算餐饮。不对就删掉。</div>\n      ${rules.length ? `<div class=\"kv\">${rules.map(([k, c]) => `<div class=\"row\"><span>「${esc(k)}」→ ${esc(c)}</span><button class=\"link\" data-rk=\"${esc(k)}\">删掉</button></div>`).join(\"\")}</div>` : '<div class=\"s13\">还没有。在账单上点一笔改分类，就会记到这里</div>'}</div>\n    <div class=\"card\" style=\"padding:4px 18px\">\n      <div class=\"it\" id=\"gimp\"><div class=\"ic\" style=\"background:#FFF1E6;color:#C25E14\">⇩</div><div class=\"tx\"><div class=\"nm\">导入账单</div><div class=\"sb\">支付宝、微信导出的账单，或别的记账软件的表格</div></div><span class=\"s13\">›</span></div>\n      <div class=\"it\" id=\"gsc\"><div class=\"ic\" style=\"background:#ECECFB;color:#5B5BD6\">⌘</div><div class=\"tx\"><div class=\"nm\">快捷指令 / Siri / 截图记账 / 备份</div><div class=\"sb\">说一句就记上；轻点背面截图记账；每周自动备份到手机</div></div><span class=\"s13\">›</span></div>\n      <div class=\"it\" id=\"gpw\"><div class=\"ic\" style=\"background:#EEF0F4;color:#5B6080\">🔑</div><div class=\"tx\"><div class=\"nm\">改密码</div></div><span class=\"s13\">›</span></div>\n      <div class=\"it\" id=\"glo\"><div class=\"ic\" style=\"background:#FDECEC;color:#C0392B\">⎋</div><div class=\"tx\"><div class=\"nm\">退出登录</div><div class=\"sb\">这台手机上要重新输密码才能看</div></div></div>\n    </div>\n    <div class=\"s12\" style=\"text-align:center;margin:16px 0\">记账本 ${esc(window.APPV)} · 账只有你自己能看，管理员也看不到</div>`;\n  $(\"#bk\").onclick = () => go(\"home\");\n  const saveSet = async (data, msg) => {\n    try { const j = await api(UB + \"/settings\", data); Object.assign(S, j); delete S.ok; toast(msg || \"已保存\"); renderSet(); } catch (e) { fail(e); }\n  };\n  app.querySelectorAll(\"[data-th]\").forEach(b => b.onclick = async () => {\n    const t = b.dataset.th; if (t === theme()) return;\n    S.theme = t; store(\"jz_theme\", t); applyTheme(t); renderSet(); toast(\"换好了，回首页看看\");\n    try { await api(UB + \"/settings\", { theme: t }); } catch (e) { fail(e); }\n  });\n  $(\"#bds\").onclick = () => saveSet({ budget: Math.round((parseFloat($(\"#bd\").value) || 0) * 100) }, \"预算已保存\");\n  app.querySelectorAll(\".catgrid [data-c]\").forEach(b => b.onclick = () => {\n    const c = b.dataset.c, k = b.dataset.k;\n    sheet(`分类「${esc(c)}」`, `<div class=\"lbl\">改名（以前的账也会跟着改）</div><input class=\"field\" id=\"cn\" value=\"${esc(c)}\" maxlength=\"8\"><button class=\"btn pri\" id=\"cs\">改名</button><button class=\"btn del\" id=\"cd\">删掉这个分类</button><div class=\"help\">删掉后，以前记在「${esc(c)}」的账还在，只是以后选不到它。</div>`, (m, close) => {\n      m.querySelector(\"#cs\").onclick = () => {\n        const n = m.querySelector(\"#cn\").value.trim();\n        if (!n || n === c) return close();\n        if (S.cats.some(x => x.n === n && x.k === k)) return toast(\"已经有这个分类了\", true);\n        close(); saveSet({ cats: S.cats.map(x => x.n === c && x.k === k ? { n, k } : x), rename: { from: c, to: n, k } }, \"已改名\");\n      };\n      m.querySelector(\"#cd\").onclick = () => { close(); saveSet({ cats: S.cats.filter(x => !(x.n === c && x.k === k)) }, \"已删掉\"); };\n    });\n  });\n  app.querySelectorAll(\".catgrid [data-add]\").forEach(b => b.onclick = () => {\n    const k = b.dataset.add;\n    const n = (prompt(k === \"in\" ? \"新的收入分类叫什么？（最多 8 个字）\" : \"新的支出分类叫什么？（最多 8 个字，比如：宠物）\") || \"\").trim().slice(0, 8);\n    if (!n) return;\n    if (S.cats.some(x => x.n === n && x.k === k)) return toast(\"已经有这个分类了\", true);\n    saveSet({ cats: [...S.cats, { n, k }] }, \"加好了\");\n  });\n  app.querySelectorAll(\"[data-rk]\").forEach(b => b.onclick = () => { const r = { ...S.rules }; delete r[b.dataset.rk]; saveSet({ rules: r }, \"已删掉\"); });\n  $(\"#gimp\").onclick = () => go(\"import\");\n  $(\"#gsc\").onclick = () => go(\"short\");\n  $(\"#gpw\").onclick = () => sheet(\"改密码\", `<input class=\"field\" id=\"np\" type=\"password\" placeholder=\"新密码，至少 4 位\" autocomplete=\"new-password\"><button class=\"btn pri\" id=\"ok\">保存</button><div class=\"help\" style=\"margin-top:8px\">改了以后，别的手机上要用新密码重新登录。</div>`, (m, close) => {\n    m.querySelector(\"#ok\").onclick = async () => { try { await api(UB + \"/pass\", { pass: m.querySelector(\"#np\").value }); close(); toast(\"密码已改\"); } catch (e) { fail(e); } };\n  });\n  $(\"#glo\").onclick = async () => { if (!confirm(\"退出登录？\")) return; await api(\"/api/ulogout\", {}).catch(() => {}); dropLast(); location.reload(); };\n}\n\n/* ---------- 导入账单 ---------- */\nconst SRC = [\n  [\"ali\", \"支付宝\", \"#E8EFFF\", \"#1677FF\", \"支\", \"CSV 文件\"],\n  [\"wx\", \"微信\", \"#E5F6EE\", \"#07C160\", \"微\", \"Excel 文件\"],\n  [\"other\", \"其它\", \"#EEF0F4\", \"#5B6080\", \"表\", \"CSV / Excel\"],\n];\nconst HOWTO = {\n  ali: `<ol class=\"steps\"><li>打开支付宝 → <b>我的</b> → <b>账单</b></li><li>右上角 <b>…</b> → <b>开具交易流水证明</b> → <b>用于个人对账</b></li><li>选时间范围，填邮箱，申请</li><li>邮件里的压缩包解压（密码在支付宝通知里），里面的 <b>.csv</b> 文件存到「文件」App</li><li>回到这里点下面的按钮，选这个文件</li></ol>`,\n  wx: `<ol class=\"steps\"><li>打开微信 → <b>我</b> → <b>服务</b> → <b>钱包</b> → <b>账单</b></li><li>右上角 <b>…</b> → <b>下载账单</b> → <b>用于个人对账</b></li><li>选时间，发到邮箱</li><li>邮件里的压缩包解压（密码在微信支付公众号里），里面的 <b>.xlsx</b> 文件存到「文件」App</li><li>回到这里点下面的按钮，选这个文件</li></ol>`,\n  other: `<div class=\"help\" style=\"margin:8px 0\">鲨鱼记账、随手记、钱迹等记账软件导出的 CSV 或 Excel（.xlsx）都行，只要表头里有「日期/时间」和「金额」。记账本的分类和鲨鱼记账一样，原来的类别（买菜、餐饮、亲友…）按名字直接对上；这里没有的分类（比如你在鲨鱼里自己加的）会自动新建。本记账本「全部 → 导出」的表格也能导回来。<br>老的 .xls 格式要先用 Excel 或 Numbers 另存成 .xlsx。</div>`,\n};\nfunction renderImport() {\n  V.src = V.src || \"ali\";\n  const r = V.res;\n  app.innerHTML = `\n    <div class=\"hdr\"><button class=\"back\" id=\"bk\">‹ 返回</button><h1>导入账单</h1><span style=\"width:48px\"></span></div>\n    <div class=\"src\">${SRC.map(([k, n, bg, fg, g, sub]) => `<button data-s=\"${k}\" class=\"${V.src === k ? \"on\" : \"\"}\"><b style=\"background:${bg};color:${fg}\">${g}</b>${n}<small>${sub}</small></button>`).join(\"\")}</div>\n    ${HOWTO[V.src]}\n    <button class=\"btn acc\" id=\"pick\">${V.busy ? \"⏳ 正在读…\" : \"选账单文件\"}</button>\n    ${r ? `<div class=\"card\" style=\"margin-top:14px\">\n      <div class=\"row\"><b>${esc(V.fname || \"\")}</b></div>\n      <div class=\"s13\" style=\"margin:4px 0 10px\">${r.from ? `${r.from} 到 ${r.to}` : \"\"}</div>\n      <div class=\"kv\">\n        <div class=\"row\"><span>读到</span><b>${r.read + (V.refund || 0)} 笔</b></div>\n        <div class=\"row\"><span>要导入</span><b style=\"color:var(--acc)\">${r.fresh} 笔</b></div>\n        ${r.skip.dup ? `<div class=\"row\"><span>已经记过的（同一天同金额）</span>${r.dups && r.dups.length ? `<button class=\"link\" id=\"dupsw\">跳过 ${r.skip.dup} · ${V.showDup ? \"收起\" : \"看看\"}</button>` : `<span>跳过 ${r.skip.dup}</span>`}</div>` : \"\"}\n        ${r.skip.self ? `<div class=\"row\"><span>转给自己 / 提现 / 理财，不算花钱</span><span>跳过 ${r.skip.self}</span></div>` : \"\"}\n        ${V.refund ? `<div class=\"row\"><span>退款（已从原来那笔里扣掉）</span><span>${V.refund}</span></div>` : \"\"}\n        ${r.skip.bad ? `<div class=\"row\"><span>失败 / 关闭的交易</span><span>跳过 ${r.skip.bad}</span></div>` : \"\"}\n        <div class=\"row\"><span>支出 / 收入</span><span>¥${yuan(r.out)} / ¥${yuan(r.inc)}</span></div>\n      </div>\n      ${V.showDup && r.dups && r.dups.length ? dupHtml(r) : \"\"}\n      ${r.newCats && r.newCats.length ? `<div class=\"note\">这些分类记账本里还没有，${r.dry ? \"导入时会\" : \"已经\"}新建：${r.newCats.map(c => esc(c.n) + (c.k === \"in\" ? \"（收入）\" : \"\")).join(\"、\")}</div>` : \"\"}\n      ${r.unknown ? `<div class=\"note\">有 ${r.unknown} 个商家分不出类，导入时交给 AI 分；还分不出的放「其它」，标黄让你确认</div>` : \"\"}\n      ${r.dry ? `${r.sample.length ? `<div class=\"lbl\">前几笔看一下</div><div class=\"list\">${r.sample.map(e => `<div class=\"it\">${icHtml(e.c)}<div class=\"tx\"><div class=\"nm\">${esc(e.n)}</div><div class=\"sb\">${esc(e.c)} · ${e.d} ${e.t}</div></div><div class=\"am${e.k === \"in\" ? \" in\" : \"\"}\">${e.k === \"in\" ? \"+\" : \"-\"}${yuan(e.a)}</div></div>`).join(\"\")}</div>` : \"\"}\n        ${r.fresh ? `<button class=\"btn pri\" id=\"doit\">导入这 ${r.fresh} 笔</button>` : '<div class=\"note ok-note\">没有新的账要导入</div>'}`\n      : `<div class=\"note ok-note\">✓ 导入好了 ${r.fresh} 笔</div><button class=\"btn pri\" id=\"home\">回首页看看</button>`}\n    </div>` : \"\"}`;\n  $(\"#bk\").onclick = () => go(\"set\");\n  app.querySelectorAll(\"[data-s]\").forEach(b => b.onclick = () => { V.src = b.dataset.s; renderImport(); });\n  $(\"#pick\").onclick = () => {\n    if (V.busy) return;\n    pickFile(\".csv,.xlsx,.xls,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet\", readBill);\n  };\n  const dsw = $(\"#dupsw\"); if (dsw) dsw.onclick = () => { V.showDup = !V.showDup; renderImport(); };\n  const doit = $(\"#doit\");\n  if (doit) doit.onclick = async () => {\n    doit.disabled = true; doit.textContent = \"⏳ 正在导入（AI 在分类，可能要几十秒）…\";\n    try { V.res = await api(UB + \"/import\", { rows: V.rows, commit: 1 }); V.res.dry = false; V.rows = null; } catch (e) { fail(e); }\n    renderImport();\n  };\n  const h = $(\"#home\"); if (h) h.onclick = () => { go(\"home\"); userLoad(true); };\n}\n// 跳过的重复：每对上面是文件里的那笔，下面是账本里已经有的那笔\nfunction dupHtml(r) {\n  const one = (e, tag) => `<div class=\"dpr\"><span class=\"dtag\">${tag}</span>${icHtml(e.c || \"其它\", 30)}<div class=\"tx\"><div class=\"nm\">${esc(e.n)}</div><div class=\"sb\">${esc(e.c || \"未分类\")} · ${e.d}${e.t ? \" \" + e.t : \"\"}${e.m ? \" · \" + esc(e.m) : \"\"}${e.s ? srcTag(e) : \"\"}</div></div><div class=\"am${e.k === \"in\" ? \" in\" : \"\"}\">${e.k === \"in\" ? \"+\" : \"-\"}${yuan(e.a)}</div></div>`;\n  return `<div class=\"dups\"><div class=\"s12\" style=\"margin:2px 2px 8px\">每组上面是文件里的，下面是记账本里已经有的。不是重复的话，导入后在首页手动补记一笔就行。</div>${r.dups.map(p => `<div class=\"dpair\">${one(p.f, \"文件\")}${one(p.h, \"已有\")}</div>`).join(\"\")}${r.skip.dup > r.dups.length ? `<div class=\"s12\" style=\"text-align:center;margin-top:6px\">只列了前 ${r.dups.length} 组，一共 ${r.skip.dup} 笔</div>` : \"\"}</div>`;\n}\nasync function readBill(file) {\n  V.busy = true; V.res = null; V.showDup = false; V.fname = file.name; renderImport();\n  try {\n    let table;\n    if (/\\.xlsx$/i.test(file.name)) table = await readXlsx(await file.arrayBuffer());\n    else if (/\\.xls$/i.test(file.name)) throw new Error(\"老的 .xls 格式读不了：用 Excel 或 Numbers 打开，另存为 .xlsx 或 .csv 再导入\");\n    else table = parseCSV(decodeText(await file.arrayBuffer()));\n    const { rows, refund } = billRows(table);\n    if (!rows.length) throw new Error(\"没在文件里找到账单（要有「时间」「金额」这样的表头）\");\n    V.rows = rows; V.refund = refund;\n    V.res = await api(UB + \"/import\", { rows });\n  } catch (e) { fail(e); }\n  V.busy = false;\n  renderImport();\n}\n// 支付宝的 CSV 是 GBK 编码，别的多半是 UTF-8\n// 鲨鱼记账导出的 CSV 是 UTF-16（开头两个字节 FF FE），用制表符分列\nfunction decodeText(buf) {\n  const b = new Uint8Array(buf.slice ? buf.slice(0, 4) : buf);\n  if (b[0] === 0xFF && b[1] === 0xFE) return new TextDecoder(\"utf-16le\").decode(buf).replace(/^\\uFEFF/, \"\");\n  if (b[0] === 0xFE && b[1] === 0xFF) return new TextDecoder(\"utf-16be\").decode(buf).replace(/^\\uFEFF/, \"\");\n  if (b.length >= 4 && b[1] === 0 && b[3] === 0 && b[0] && b[2]) return new TextDecoder(\"utf-16le\").decode(buf);\n  const u = new TextDecoder(\"utf-8\").decode(buf);\n  if (!u.includes(\"\\uFFFD\")) return u.replace(/^\\uFEFF/, \"\");\n  try { return new TextDecoder(\"gbk\").decode(buf); } catch { return u; }\n}\nfunction parseCSV(s) {\n  const first = (s.split(/\\r?\\n/).find(l => l.trim()) || \"\");\n  const sep = (first.match(/\\t/g) || []).length > (first.match(/,/g) || []).length ? \"\\t\" : \",\";\n  const rows = []; let row = [], f = \"\", q = false;\n  for (let i = 0; i < s.length; i++) {\n    const c = s[i];\n    if (q) { if (c === '\"') { if (s[i + 1] === '\"') { f += '\"'; i++; } else q = false; } else f += c; continue; }\n    if (c === '\"') q = true;\n    else if (c === sep) { row.push(f); f = \"\"; }\n    else if (c === \"\\n\" || c === \"\\r\") { if (c === \"\\r\" && s[i + 1] === \"\\n\") i++; row.push(f); rows.push(row); row = []; f = \"\"; }\n    else f += c;\n  }\n  if (f || row.length) { row.push(f); rows.push(row); }\n  return rows.map(r => r.map(x => x.trim().replace(/^\\t+|\\t+$/g, \"\")));\n}\n// 读 .xlsx（其实是个 zip 压缩包）：只取第一张表\nasync function readXlsx(buf) {\n  const u8 = new Uint8Array(buf), dv = new DataView(buf);\n  let eocd = -1;\n  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 70000); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }\n  if (eocd < 0) throw new Error(\"这个 Excel 文件打不开\");\n  const n = dv.getUint16(eocd + 10, true);\n  let p = dv.getUint32(eocd + 16, true);\n  const files = {};\n  for (let k = 0; k < n; k++) {\n    const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true), nl = dv.getUint16(p + 28, true), el = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true), off = dv.getUint32(p + 42, true);\n    const name = new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nl));\n    files[name] = { method, csize, off };\n    p += 46 + nl + el + cl;\n  }\n  const read = async name => {\n    const f = files[name]; if (!f) return \"\";\n    const lp = f.off, start = lp + 30 + dv.getUint16(lp + 26, true) + dv.getUint16(lp + 28, true);\n    const data = u8.subarray(start, start + f.csize);\n    if (f.method === 0) return new TextDecoder().decode(data);\n    if (!window.DecompressionStream) throw new Error(\"这个浏览器读不了 Excel，请先另存为 CSV 再导入\");\n    const ds = new Blob([data]).stream().pipeThrough(new DecompressionStream(\"deflate-raw\"));\n    return await new Response(ds).text();\n  };\n  const xml = s => new DOMParser().parseFromString(s, \"application/xml\");\n  const ss = [];\n  const sst = await read(\"xl/sharedStrings.xml\");\n  if (sst) for (const si of xml(sst).getElementsByTagName(\"si\")) ss.push([...si.getElementsByTagName(\"t\")].map(t => t.textContent).join(\"\"));\n  const sheetName = Object.keys(files).filter(x => /^xl\\/worksheets\\/sheet\\d+\\.xml$/.test(x)).sort()[0];\n  if (!sheetName) throw new Error(\"Excel 里没找到表格\");\n  const doc = xml(await read(sheetName)), out = [];\n  const colIdx = ref => { let c = 0; for (const ch of ref.replace(/\\d+/g, \"\")) c = c * 26 + ch.charCodeAt(0) - 64; return c - 1; };\n  for (const r of doc.getElementsByTagName(\"row\")) {\n    const row = [];\n    for (const c of r.getElementsByTagName(\"c\")) {\n      const t = c.getAttribute(\"t\"), v = c.getElementsByTagName(\"v\")[0]?.textContent ?? \"\";\n      let val = t === \"s\" ? ss[+v] ?? \"\" : t === \"inlineStr\" ? [...c.getElementsByTagName(\"t\")].map(x => x.textContent).join(\"\") : v;\n      row[colIdx(c.getAttribute(\"r\") || \"A\")] = String(val).trim();\n    }\n    out.push([...row].map(x => x ?? \"\"));\n  }\n  return out;\n}\nfunction parseTime(s) {\n  s = String(s || \"\").trim();\n  if (/^\\d{5}(\\.\\d+)?$/.test(s)) { const t = new Date((parseFloat(s) - 25569) * DAY); const p = n => String(n).padStart(2, \"0\"); return { d: `${t.getUTCFullYear()}-${p(t.getUTCMonth() + 1)}-${p(t.getUTCDate())}`, t: /\\.\\d*[1-9]/.test(s) ? `${p(t.getUTCHours())}:${p(t.getUTCMinutes())}` : \"\" }; }\n  const m = s.match(/(\\d{4})[-/.年](\\d{1,2})[-/.月](\\d{1,2})日?(?:[ T]+(\\d{1,2}):(\\d{2}))?/);\n  if (!m) return null;\n  const p = n => String(n).padStart(2, \"0\");\n  return { d: `${m[1]}-${p(m[2])}-${p(m[3])}`, t: m[4] ? `${p(m[4])}:${m[5]}` : \"\" };\n}\nconst money = s => { const v = parseFloat(String(s || \"\").replace(/[¥￥,\\s元]/g, \"\")); return isNaN(v) ? NaN : v; };\n// 把表格变成一笔一笔：自动找表头，认支付宝 / 微信 / 通用格式\nfunction billRows(table) {\n  let hi = -1, H = [];\n  for (let i = 0; i < Math.min(table.length, 60); i++) {\n    const r = table[i].map(x => String(x || \"\").replace(/\\s/g, \"\"));\n    if (r.some(x => /时间|日期/.test(x)) && r.some(x => /金额/.test(x))) { hi = i; H = r; break; }\n  }\n  if (hi < 0) return { rows: [], refund: 0 };\n  const col = (...res) => { for (const re of res) { const i = H.findIndex(h => re.test(h)); if (i >= 0) return i; } return -1; };\n  const C = {\n    time: col(/^交易时间$/, /交易创建时间/, /付款时间/, /^时间$/, /日期/, /时间/),\n    tm2: H.findIndex(h => /^时间$/.test(h)),\n    amt: col(/^金额/, /金额/),\n    io: col(/^收\\/支$/, /收支/, /^类型$/),\n    name: col(/交易对方/, /商户|商家/, /^名称$/, /对方/, /摘要/),\n    memo: col(/商品说明/, /商品名称/, /^商品$/, /备注/, /说明/),\n    cat: col(/交易分类/, /^分类$/, /类别/, /分类/),\n    ty: col(/交易类型/),\n    st: col(/交易状态/, /当前状态/, /状态/),\n  };\n  const isWx = H.includes(\"交易类型\") && H.some(h => /当前状态/.test(h));\n  const isAli = H.includes(\"交易分类\") && H.includes(\"交易对方\");\n  const ownCat = !isWx && !isAli && C.cat >= 0;   // 记账软件（鲨鱼记账等）自己的分类：原样用，没有的新建\n  const rows = [], refunds = [];\n  for (const r of table.slice(hi + 1)) {\n    const g = i => (i >= 0 ? String(r[i] ?? \"\").trim() : \"\");\n    const tt = parseTime(g(C.time));\n    if (!tt) continue;\n    if (!tt.t && C.tm2 >= 0 && C.tm2 !== C.time) tt.t = (g(C.tm2).match(/\\d{1,2}:\\d{2}/) || [\"\"])[0].padStart(5, \"0\");\n    let a = money(g(C.amt)), io = g(C.io), st = g(C.st), ty = g(C.ty), memo = g(C.memo), name = g(C.name);\n    if (isNaN(a) || a === 0) continue;\n    let k = /收入/.test(io) ? \"in\" : /支出/.test(io) ? \"out\" : a < 0 ? \"out\" : \"\";\n    a = Math.abs(a);\n    const cat0 = g(C.cat);\n    // 没有「商家/对方」这一列（鲨鱼记账等）：名字用备注，备注也没有就用它原来的类别\n    const row = { d: tt.d, t: tt.t || \"12:00\", nt: tt.t ? 0 : 1, a, k: k || \"out\", n: name && name !== \"/\" ? name : memo && memo !== \"/\" ? memo : cat0 || \"未命名\", m: memo && memo !== \"/\" && memo !== name && (name && name !== \"/\") ? memo : \"\", ty };\n    if (C.cat >= 0) { row.c = g(C.cat); row.ac = g(C.cat); if (ownCat) row.nc = 1; }\n    if (/关闭|失败|撤销/.test(st)) { row.bad = 1; rows.push({ ...row, a: NaN }); continue; }\n    // 退款：先收着，等会儿从原来那笔里扣\n    // 鲨鱼记账等记账软件导出的表：每一笔都原样导入，备注里写了「退款」的收入也照样记成收入\n    if (!ownCat && /退款/.test(st + ty + (k === \"in\" ? memo : \"\")) && (k === \"in\" || /^(不计收支|\\/)?$/.test(io)) && !/已全额退款|已退款/.test(st)) { refunds.push(row); continue; }\n    if (isWx && /已全额退款/.test(st)) { refunds.push({ ...row, full: 1 }); continue; }\n    if (!k) { row.skip = 1; rows.push(row); continue; }   // 不计收支、「/」：转给自己、提现、理财\n    if (isWx) { const pm = st.match(/已退款[（(]?[¥￥]?([\\d.]+)/); if (pm) { row.a = Math.max(0, a - parseFloat(pm[1])); if (!row.a) { refunds.push({ ...row, full: 1 }); continue; } } }\n    rows.push(row);\n  }\n  // 支付宝的退款是单独一行：找同一个商家、金额够的那笔支出扣掉\n  let refund = 0;\n  for (const f of refunds) {\n    refund++;\n    if (f.full) continue;\n    const o = rows.filter(x => x.k === \"out\" && !x.skip && x.a >= f.a && x.n === f.n && x.d <= f.d).sort((x, y) => (y.d + y.t).localeCompare(x.d + x.t))[0];\n    if (o) o.a = Math.round((o.a - f.a) * 100) / 100;\n  }\n  return { rows: rows.filter(x => !(x.a === 0 && !x.skip)).map(x => isNaN(x.a) ? { ...x, a: 0 } : x).slice(0, 5000), refund };\n}\n\n/* ---------- 快捷指令 ---------- */\nasync function renderShort() {\n  if (!V.key) {\n    app.innerHTML = `<button class=\"back\" id=\"bk\">‹ 返回</button><div class=\"boot\">加载中…</div>`;\n    $(\"#bk\").onclick = () => go(\"set\");\n    try { V.key = (await api(UB + \"/shortcut\", { reset: false })).key; } catch (e) { return fail(e); }\n    if (VIEW !== \"short\") return;\n  }\n  const url = location.origin + \"/api/s/\" + CODE, back = `webapp://${location.host}/u/${CODE}#refresh`;   // webapp:// 后面直接接域名，不能再带 https://，不然 iPhone 认不出是哪个网页\n  app.innerHTML = `\n    <div class=\"hdr\"><button class=\"back\" id=\"bk\">‹ 返回</button><h1>快捷指令</h1><span style=\"width:48px\"></span></div>\n    <div class=\"help\" style=\"margin-bottom:10px\">在 iPhone「快捷指令」App 里建好，就能对 Siri 说「<b>记一笔</b>」直接记账，轻点手机背面两下截图记账，问 Siri「这个月花了多少」。</div>\n    <div class=\"lbl\">地址</div><div class=\"code\"><code>${esc(url)}</code><button id=\"cu\">复制</button></div>\n    <div class=\"lbl\">密钥（相当于密码，别发给别人）</div><div class=\"code\"><code>${esc(V.key)}</code><button id=\"ck\">复制</button></div>\n    <div class=\"lbl\">打开链接（记完跳回记账本并刷新）</div><div class=\"code\"><code>${esc(back)}</code><button id=\"cb\">复制</button></div>\n    <div class=\"note\">先在 Safari 里把记账本「添加到主屏幕」，打开链接才会跳到桌面上的记账本。<br>自己手打的话注意：<b>webapp://</b> 后面直接接域名，<b>不要再写 https://</b>，不然会打开别的主屏幕网页。</div>\n    <h2>① 记一笔（Siri 说一句）</h2>\n    <ol class=\"steps\">\n      <li>「快捷指令」App → 右上角 <b>＋</b> → 名字改成「<b>记一笔</b>」</li>\n      <li>添加操作「<b>听写文本</b>」，语言选 中文（中国大陆）</li>\n      <li>添加「<b>获取 URL 内容</b>」：URL 粘贴上面的<b>地址</b>；展开后方法选 <b>POST</b>，请求体选 <b>JSON</b>；加「文本」字段 键 <b>key</b> 值粘贴<b>密钥</b>；再加「文本」字段 键 <b>say</b>，值选「听写的文本」</li>\n      <li>添加「<b>显示通知</b>」，内容选「URL 的内容」（想听 Siri 念就换「朗读文本」）</li>\n      <li>添加「<b>打开 URL</b>」，粘贴上面的<b>打开链接</b>（带 #refresh 的那个）</li>\n    </ol>\n    <div class=\"help\">说完就记上，然后自动打开记账本，新记的那笔会马上出现并闪一下。不想跳过去就不加最后这步。</div>\n    <h2>② 截图记账（轻点背面）</h2>\n    <ol class=\"steps\">\n      <li>新建快捷指令「<b>截图记账</b>」，添加「<b>截屏</b>」</li>\n      <li>添加「<b>从图像中提取文本</b>」，图像选「截屏」（手机自己认字，一眨眼就好）</li>\n      <li>添加「<b>调整图像大小</b>」，图像选「截屏」，宽度填 <b>720</b></li>\n      <li>添加「<b>获取 URL 内容</b>」：URL 同上，方法 <b>POST</b>，请求体选 <b>表单</b>；加「文本」字段 <b>key</b> = 密钥；加「文本」字段 <b>ocr</b>，值选「从图像中提取的文本」；加「<b>文件</b>」字段 键 <b>image</b>，值选「调整大小后的图像」</li>\n      <li>添加「<b>显示通知</b>」，内容选「URL 的内容」</li>\n      <li>添加「<b>打开 URL</b>」，粘贴上面的<b>打开链接</b>（不想跳过去就不加）</li>\n      <li>到 iPhone <b>设置 → 辅助功能 → 触控 → 轻点背面 → 轻点两下</b>，选「截图记账」</li>\n    </ol>\n    <div class=\"help\">付完钱停在「支付成功」页面，轻点手机背面两下，就记好了。同一张图发两次不会重复记。<br>有 <b>ocr</b> 时先用文字拆，几秒就好；文字里认不出才用 image 看图（慢一些）。只想最快可以不加 image，旧的只发 image 的也照样能用。<br>想从相册里选截图或小票：在这个快捷指令的设置里打开「<b>在共享表单中显示</b>」，把第一步「截屏」换成「快捷指令输入」，以后在相册里点分享 → 截图记账。</div>\n    <h2>③ 问花了多少</h2>\n    <ol class=\"steps\"><li>新建「<b>花了多少</b>」，和 ① 一样，但不要「听写文本」，say 直接填「<b>这个月花了多少</b>」</li><li>想问某一类：填「这个月餐饮花了多少」</li></ol>\n    <div class=\"help\">问花了多少只要听答案，最后用「朗读文本」或「显示结果」，不用打开记账本。</div>\n    <h2>④ 每周自动备份到手机</h2>\n    <ol class=\"steps\">\n      <li>「快捷指令」App 底部 <b>自动化</b> → 右上角 <b>＋</b> → <b>特定时间</b>，比如每周日 22:00，选「<b>立即运行</b>」</li>\n      <li>添加「<b>获取 URL 内容</b>」：URL 同上，方法 <b>POST</b>，请求体选 <b>表单</b>；加「文本」字段 <b>key</b> = 密钥；再加「文本」字段 <b>backup</b>，值填 <b>1</b></li>\n      <li>添加「<b>存储文件</b>」，文件选「URL 的内容」；关掉「询问存储位置」，位置选 <b>iCloud 云盘</b>，子路径填 <b>记账本备份/</b> 再插入变量「<b>当前日期</b>」，后面写 <b>.csv</b></li>\n    </ol>\n    <div class=\"help\">到点手机自己把整本账存一份到「文件」App 的 iCloud 云盘 → 记账本备份，一周一个文件。这个表格 Excel、Numbers 能打开，也能在「导入账单 → 其它」里导回来（导回来会自动跳过已有的）。</div>\n    <button class=\"btn out\" id=\"rs\">换一个新密钥（旧的快捷指令会失效）</button>`;\n  $(\"#bk\").onclick = () => go(\"set\");\n  $(\"#cu\").onclick = () => copy(url, \"地址\");\n  $(\"#ck\").onclick = () => copy(V.key, \"密钥\");\n  $(\"#cb\").onclick = () => copy(back, \"链接\");\n  $(\"#rs\").onclick = async () => {\n    if (!confirm(\"换了以后，之前建的快捷指令要把密钥改成新的才能用。确定？\")) return;\n    try { V.key = (await api(UB + \"/shortcut\", { reset: true })).key; toast(\"已换新密钥\"); renderShort(); } catch (e) { fail(e); }\n  };\n}\n\n/* ---------- 刷新：回到页面、快捷指令 #refresh、页面开着时每 15 秒、下拉 ---------- */\nlet LASTLOAD = Date.now();\nfunction backRefresh() {\n  if (document.hidden || MODE !== \"user\" || !S || Date.now() - LASTLOAD < 2000) return;\n  LASTLOAD = Date.now();\n  pollOnce();\n}\ndocument.addEventListener(\"visibilitychange\", backRefresh);\naddEventListener(\"focus\", backRefresh);\naddEventListener(\"pageshow\", e => { if (e.persisted) backRefresh(); });\nasync function pollOnce() {\n  if (MODE !== \"user\" || document.hidden || !S || busy()) return;\n  let j;\n  try { j = await api(UB + \"?poll=1\"); } catch { return; }\n  if (j.v && window.APPV && j.v !== window.APPV && freshReload()) return;\n  const said = showLast(j);\n  // 快捷指令截图记的账：服务器标了「刚识别」，就算这个月的账没变（记到了别的月份）也要重画，排到最上面加红框\n  const frAt = x => x && x.fresh && x.fresh.at || 0;\n  if (busy() || (JSON.stringify(j.list) === JSON.stringify(S.list) && frAt(j) === frAt(S))) return;\n  const old = new Set(S.list.map(e => e.id)), added = j.list.filter(e => !old.has(e.id));\n  if (JSON.stringify(j.months || {}) !== JSON.stringify(S.months || {}) || added.length || frAt(j) !== frAt(S)) dropCache();\n  S = j;\n  pinSync();\n  if (VIEW === \"home\") { window.__hl = added.map(e => e.id); render(); }\n  else if (VIEW === \"month\" && V.data && V.data.ym === j.ym) { V.data = null; render(); }\n  if (added.length && !said) toast(`✓ 新记了 ${added.length === 1 ? `${added[0].n} ¥${yuan(added[0].a)}` : added.length + \" 笔\"}`);\n}\nsetInterval(pollOnce, 15000);\nlet BURST = [];\nfunction burst() { BURST.forEach(clearTimeout); BURST = [2000, 5000, 9000, 14000, 22000, 35000, 50000, 70000].map(t => setTimeout(pollOnce, t)); }\naddEventListener(\"blur\", burst);\naddEventListener(\"focus\", burst);\ndocument.addEventListener(\"visibilitychange\", () => { if (!document.hidden) burst(); });\nfunction hashRefresh() {\n  if (!/^#refresh/i.test(location.hash)) return;\n  history.replaceState(null, \"\", location.pathname + location.search);\n  if (MODE === \"user\" && S) {\n    LASTLOAD = Date.now();\n    document.querySelectorAll(\".mask\").forEach(m => m.remove());\n    if (VIEW !== \"home\") { VIEW = \"home\"; V = {}; scrollTo(0, 0); render(); }\n    pollOnce(); burst();\n  }\n}\naddEventListener(\"hashchange\", hashRefresh);\n(function pullToRefresh() {\n  let y0 = null, dy = 0, el = null;\n  const ok = e => !(REC || document.querySelector(\".mask\")) && (document.scrollingElement || document.documentElement).scrollTop <= 0 && !e.target.closest(\"textarea,input,select,.dock\");\n  addEventListener(\"touchstart\", e => { if (e.touches.length === 1 && ok(e)) { y0 = e.touches[0].clientY; dy = 0; } else y0 = null; }, { passive: true });\n  addEventListener(\"touchmove\", e => {\n    if (y0 == null) return;\n    dy = e.touches[0].clientY - y0;\n    if (dy <= 0) { if (el) el.style.opacity = 0; return; }\n    if (!el) { el = document.createElement(\"div\"); el.id = \"ptr\"; document.body.appendChild(el); }\n    const d = Math.min(dy * 0.5, 90);\n    el.style.opacity = Math.min(1, d / 40);\n    el.style.transform = `translateX(-50%) translateY(${d}px)`;\n    el.textContent = d >= 60 ? \"↻ 松手刷新\" : \"↓ 下拉刷新\";\n  }, { passive: true });\n  addEventListener(\"touchend\", () => {\n    if (y0 == null) return;\n    const goR = Math.min(dy * 0.5, 90) >= 60;\n    y0 = null;\n    if (!el) return;\n    if (goR) { el.textContent = \"刷新中…\"; setTimeout(() => location.reload(), 150); }\n    else { el.style.opacity = 0; el.style.transform = \"translateX(-50%) translateY(0)\"; }\n  });\n})();\n\n/* ======================= 管理页：只管人、推送、AI，看不到任何人的账 ======================= */\nlet A = null;\nasync function adminLoad() {\n  try { A = await api(\"/api/admin/state\"); renderAdmin(); } catch (e) { fail(e); }\n}\nfunction adminLogin() {\n  app.innerHTML = `<div class=\"login\"><img class=\"ic\" src=\"/icon180.png\" alt=\"\"><h1>记账本 · 管理</h1><div class=\"s13\">输入管理密码</div>\n    <input class=\"field\" id=\"pw\" type=\"password\" placeholder=\"管理密码\" autocomplete=\"current-password\"><button class=\"btn pri\" id=\"go\">登录</button></div>`;\n  const goL = async () => { try { await api(\"/api/admin/login\", { pass: $(\"#pw\").value }); adminLoad(); } catch (e) { toast(e.message, true); } };\n  $(\"#go\").onclick = goL;\n  $(\"#pw\").onkeydown = e => { if (e.key === \"Enter\") goL(); };\n}\nasync function act(path, data, okMsg, close) {\n  try { const j = await api(\"/api/admin/\" + path, data); okMsg && toast(okMsg); close && close(); await adminLoad(); return j; } catch (e) { fail(e); }\n}\nconst linkOf = u => `${location.origin}/u/${u.code}`;\nconst pushName = p => !p ? \"没设\" : p.type === \"wxapp\" ? `企业微信 · ${(A.apps.find(x => x.id === p.app) || {}).name || \"应用已删\"}${p.user && p.user !== \"@all\" ? \" · \" + p.user : \"\"}` : p.type === \"wxbot\" ? `群机器人 · ${(A.bots.find(x => x.id === p.bot) || {}).name || \"已删\"}` : p.type === \"bark\" ? \"Bark\" : \"PushPlus\";\nfunction useHtml(U) {\n  const rows = [[\"quick\", \"程序直接认（不花钱）\"], [\"deepseek\", \"DeepSeek\"], [\"zhipu\", \"智谱 文字\"], [\"vision\", \"智谱 看图\"], [\"cf\", \"Cloudflare AI\"], [\"asr_zhipu\", \"智谱 听写\"], [\"asr_cf\", \"Cloudflare 听写\"], [\"import\", \"导入笔数\"]];\n  const cell = e => !e ? \"—\" : `${e.n}${e.tok ? `<br><span>${e.tok > 9999 ? Math.round(e.tok / 1000) + \"k\" : e.tok} tok</span>` : \"\"}${e.sec ? `<br><span>${Math.round(e.sec / 6) / 10} 分钟</span>` : \"\"}`;\n  const any = rows.filter(([k]) => U.d30[k]);\n  if (!any.length) return '<div class=\"s13\">还没用过</div>';\n  return `<table class=\"usetb\"><tr><th></th><td><b>今天</b></td><td><b>7 天</b></td><td><b>30 天</b></td></tr>${any.map(([k, n]) => `<tr><th>${n}</th><td>${cell(U.today[k])}</td><td>${cell(U.d7[k])}</td><td>${cell(U.d30[k])}</td></tr>`).join(\"\")}</table>\n    ${U.last ? `<div class=\"s12\" style=\"margin-top:6px\">最近一次用：${esc(U.last.model)}${U.last.ms ? ` · ${(U.last.ms / 1000).toFixed(1)} 秒` : \"\"}</div>` : \"\"}`;\n}\nfunction renderAdmin() {\n  const a = A, ai = a.ai;\n  const order = [[\"deepseek\", \"DeepSeek\", ai.hasDs], [\"zhipu\", \"智谱\", ai.hasZhipu], [\"cf\", \"Cloudflare\", ai.bound]];\n  app.innerHTML = `\n    <div class=\"top\"><div class=\"kicker\">记账本 ${esc(a.version)} · 管理</div><button class=\"link\" id=\"lo\">退出</button></div>\n    <h1>管理</h1>\n    <div class=\"note ok-note\">🔒 每个人的账只有他自己（用他的密码）能看，这里只显示记了多少笔。</div>\n    <h2>用的人<small>${a.users.length} 人</small></h2>\n    <div class=\"card\" style=\"padding:4px 18px\">${a.users.map(u => `<div class=\"uitem\" data-id=\"${u.id}\">\n      <div class=\"row\"><b>${esc(u.name)}</b><span class=\"s13\">记了 ${u.count} 笔</span></div>\n      <div class=\"s12\">月报推送：${esc(pushName(u.push))}${u.push && !u.report ? \"（已关）\" : \"\"}</div>\n      ${accRow(u.last)}\n      ${u.lock ? `<div class=\"lockrow\"><span>🔒 密码输错太多次，锁着（还剩 ${u.lock.min} 分钟）</span><button class=\"link\" data-a=\"unlock\">解锁</button></div>` : \"\"}\n      <div class=\"acts\"><button data-a=\"link\">复制链接</button><button data-a=\"push\">月报推送</button><button data-a=\"pass\">改密码</button><button data-a=\"more\">更多</button></div>\n    </div>`).join(\"\") || '<div class=\"empty\">还没有人，点下面加一个</div>'}</div>\n    <button class=\"btn acc\" id=\"addu\">＋ 加一个人</button>\n    <h2>登录提醒</h2>\n    <div class=\"card\"><div class=\"help\" style=\"margin-top:0\">有人在<b>陌生设备</b>上打开账本、或 1 小时内输错 3 次密码，就推送给你。设成可信的设备不推。</div>\n      <div class=\"row\" style=\"margin-top:10px\"><span>推送到</span><span class=\"s13\">${esc(pushName(a.alert))}</span></div>\n      <div class=\"row2\"><button class=\"btn out\" id=\"alset\">${a.alert ? \"改推送方式\" : \"设置推送\"}</button>${a.alert ? '<button class=\"btn out\" id=\"altest\">发条测试</button>' : \"\"}</div></div>\n    <h2>AI</h2>\n    <div class=\"card\">\n      <div class=\"kv\">\n        ${order.map(([k, n, on]) => `<div class=\"row\"><span>${n}${ai.first === k ? \" <span class='qtag' style='background:var(--acc2);color:var(--acc)'>先用</span>\" : \"\"}</span><span class=\"s13\">${on ? \"✓ 已开\" : \"没开\"}</span></div>`).join(\"\")}\n      </div>\n      <div class=\"s12\" style=\"margin-top:8px\">「午饭 25」这种程序自己认，不花钱；一句话几笔、导入分类、月报小结才用 AI。截图识别要智谱。</div>\n      <button class=\"btn out\" id=\"aiset\">设置 AI</button>\n      <div class=\"row2\"><button class=\"btn out\" id=\"aitest\">试一句</button>${ai.hasDs ? '<button class=\"btn out\" id=\"bal\">DeepSeek 余额</button>' : \"\"}</div>\n    </div>\n    <h2>用量</h2><div class=\"card\">${useHtml(a.usage)}</div>\n<h2>设置搬家</h2>\n    <div class=\"card\"><div class=\"help\" style=\"margin-top:0\">企业微信应用、群机器人和 AI Key（DeepSeek、智谱）在「定时提醒」和「记账本」之间一键搬过去，不用再填一遍。</div>\n      <div class=\"row2\"><button class=\"btn out\" id=\"mvx\">导出设置</button><button class=\"btn pri\" id=\"mvm\">导入设置</button></div></div>\n    <h2>企业微信应用<small>用来推月报</small></h2>\n    <div class=\"card\" style=\"padding:4px 18px\">${a.apps.map(x => `<div class=\"uitem\"><div class=\"row\"><b>${esc(x.name)}</b><button class=\"link\" data-app=\"${x.id}\">改</button></div><div class=\"s12\">${esc(x.corpid)} · ${esc(x.agentid)}</div></div>`).join(\"\") || '<div class=\"s13\" style=\"padding:12px 0\">还没有。也可以用 Bark 或 PushPlus 推</div>'}</div>\n    <button class=\"btn out\" id=\"adda\">＋ 加企业微信应用</button>\n    <h2>企业微信群机器人<small>月报也能发到群里</small></h2>\n    <div class=\"card\" style=\"padding:4px 18px\">${a.bots.map(x => `<div class=\"uitem\"><div class=\"row\"><b>${esc(x.name)}</b><button class=\"link\" data-bot=\"${x.id}\">改</button></div><div class=\"s12\">key ${esc(x.key)}${x.used.length ? ` · ${esc(x.used.join(\"、\"))} 在用` : \"\"}</div></div>`).join(\"\") || '<div class=\"s13\" style=\"padding:12px 0\">还没有</div>'}</div>\n    <button class=\"btn out\" id=\"addb\">＋ 加群机器人</button>\n    <h2>月报</h2>\n    <div class=\"card\"><div class=\"help\">每月 1 号早上 9 点给设了推送的人发上个月账单小结；1 月 1 号再加上去年的年度小结。（要在 Worker 里加 Cron 触发器 <b>0 1 * * *</b>）</div>\n      ${a.lastReport ? `<div class=\"s12\" style=\"margin-top:8px\">上次发送：${new Date(a.lastReport.at).toLocaleString(\"zh-CN\")}（${esc(a.lastReport.ym)}）<br>${a.lastReport.log.map(l => `${esc(l.u)} ${l.ok ? \"✓\" : \"✗ \" + esc(l.err)}`).join(\"<br>\") || \"没人设推送\"}</div>` : \"\"}</div>`;\n  $(\"#lo\").onclick = async () => { await api(\"/api/logout\", {}).catch(() => {}); location.reload(); };\n  $(\"#addu\").onclick = () => sheet(\"加一个人\", `<div class=\"lbl\">名字</div><input class=\"field\" id=\"un\" placeholder=\"比如：老婆\"><div class=\"lbl\">密码（他打开账本要输，至少 4 位）</div><input class=\"field\" id=\"up\" type=\"text\" autocomplete=\"off\"><div class=\"help\" style=\"margin-top:6px\">账本是私人的，所以一定要设密码。建好后把链接和密码发给他，他自己可以改密码。</div><button class=\"btn pri\" id=\"ok\">建好</button>`, (m, close) => {\n    m.querySelector(\"#ok\").onclick = () => act(\"user\", { name: m.querySelector(\"#un\").value, pass: m.querySelector(\"#up\").value }, \"建好了，点「复制链接」发给他\", close);\n  });\n  app.querySelectorAll(\".uitem[data-id]\").forEach(el => {\n    const u = a.users.find(x => x.id === el.dataset.id);\n    el.querySelectorAll(\"[data-a]\").forEach(b => b.onclick = () => ({ link: () => copy(linkOf(u), \"链接\"), push: () => pushSheet(u), pass: () => passSheet(u), more: () => moreSheet(u), acc: () => accSheet(u), unlock: () => act(\"unlock\", { id: u.id }, `已解锁，${u.name} 现在可以重新输密码了`) })[b.dataset.a]());\n  });\n  $(\"#alset\").onclick = alertSheet;\n  const alt = $(\"#altest\"); if (alt) alt.onclick = () => act(\"alerttest\", {}, \"发出去了，看看收到没有\");\n  $(\"#aiset\").onclick = aiSheet;\n  $(\"#aitest\").onclick = () => sheet(\"试一句\", `<input class=\"field\" id=\"ts\" value=\"早上包子八块，打车二十三，晚上吃火锅两百一\"><button class=\"btn pri\" id=\"ok\">试</button><div id=\"tr\" class=\"help\" style=\"margin-top:10px\"></div>`, m => {\n    m.querySelector(\"#ok\").onclick = async ev => {\n      ev.target.disabled = true; m.querySelector(\"#tr\").textContent = \"⏳ …\";\n      try { const j = await api(\"/api/admin/aitest\", { say: m.querySelector(\"#ts\").value }); m.querySelector(\"#tr\").innerHTML = `用的：${esc(j.model)} · ${(j.ms / 1000).toFixed(1)} 秒<br>` + j.items.map(e => `${esc(e.c)} · ${esc(e.n)} ¥${yuan(e.a)}${e.t ? \" \" + e.t : \"\"}`).join(\"<br>\"); }\n      catch (e) { m.querySelector(\"#tr\").textContent = \"✗ \" + e.message; }\n      ev.target.disabled = false;\n    };\n  });\n  const bal = $(\"#bal\"); if (bal) bal.onclick = async () => { try { const j = await api(\"/api/admin/dsbal\", {}); toast(`DeepSeek 余额 ¥${j.bal.total}${+j.bal.granted ? `（赠送 ¥${j.bal.granted}）` : \"\"}${j.bal.ok ? \"\" : \"\\n余额不足，用不了\"}`, !j.bal.ok); } catch (e) { fail(e); } };\n  $(\"#adda\").onclick = () => appSheet({});\n  $(\"#addb\").onclick = () => botSheet(null);\n  app.querySelectorAll(\"[data-bot]\").forEach(b => b.onclick = () => botSheet(a.bots.find(x => x.id === b.dataset.bot)));\n  $(\"#mvx\").onclick = moveExport;\n  $(\"#mvm\").onclick = moveImport;\n  app.querySelectorAll(\"[data-app]\").forEach(b => b.onclick = () => appSheet(a.apps.find(x => x.id === b.dataset.app)));\n}\nfunction passSheet(u) {\n  sheet(`${esc(u.name)} 的密码`, `<input class=\"field\" id=\"np\" type=\"text\" placeholder=\"新密码，至少 4 位\" autocomplete=\"off\"><div class=\"help\" style=\"margin-top:6px\">他忘了密码时用。改了以后他所有手机都要用新密码重新登录；输错被锁着的也会一起解锁。</div><button class=\"btn pri\" id=\"ok\">保存</button>`, (m, close) => {\n    m.querySelector(\"#ok\").onclick = () => act(\"pass\", { id: u.id, pass: m.querySelector(\"#np\").value }, \"密码已改，告诉他新密码\", close);\n  });\n}\nfunction moreSheet(u) {\n  sheet(esc(u.name), `<div class=\"lbl\">名字</div><input class=\"field\" id=\"nm\" value=\"${esc(u.name)}\"><button class=\"btn pri\" id=\"rn\">改名</button>\n    <button class=\"btn out\" id=\"rl\">换一个新链接（旧链接和他的快捷指令失效）</button>\n    <button class=\"btn del\" id=\"dl\">删除这个人和他的全部账</button>`, (m, close) => {\n    m.querySelector(\"#rn\").onclick = () => act(\"user\", { id: u.id, name: m.querySelector(\"#nm\").value }, \"已改名\", close);\n    m.querySelector(\"#rl\").onclick = () => confirm(\"换新链接后，旧链接打不开了，要把新链接发给他。确定？\") && act(\"relink\", { id: u.id }, \"已换，记得把新链接发给他\", close);\n    m.querySelector(\"#dl\").onclick = () => confirm(`删除「${u.name}」和他记的 ${u.count} 笔账？删了找不回来。`) && confirm(\"真的删？\") && act(\"deluser\", { id: u.id }, \"已删除\", close);\n  });\n}\n// 选推送方式（月报和登录提醒共用）\nfunction pushBody(t, p, extra) {\n  return `\n    <div class=\"chips\" id=\"pt\">${[[\"\", \"不推\"], [\"wxapp\", \"企业微信\"], [\"wxbot\", \"群机器人\"], [\"bark\", \"Bark\"], [\"pushplus\", \"PushPlus\"]].map(([k, n]) => `<button data-t=\"${k}\" class=\"${t === k ? \"on\" : \"\"}\">${n}</button>`).join(\"\")}</div>\n    ${t === \"wxapp\" ? (A.apps.length ? `<div class=\"lbl\">企业微信应用</div><select class=\"field\" id=\"pa\">${A.apps.map(x => `<option value=\"${x.id}\"${p.app === x.id ? \" selected\" : \"\"}>${esc(x.name)}</option>`).join(\"\")}</select><div class=\"help\" style=\"margin-top:8px\">会发给这个应用「可见范围」里的人，不用填成员账号。</div><details style=\"margin-top:8px\"${p.user && p.user !== \"@all\" ? \" open\" : \"\"}><summary class=\"s13\" style=\"cursor:pointer\">只发给某几个人（一般不用）</summary><input class=\"field\" id=\"pu\" style=\"margin-top:8px\" placeholder=\"成员账号，多个用 | 隔开；不填就是所有人\" value=\"${esc(p.user && p.user !== \"@all\" ? p.user : \"\")}\"></details>` : '<div class=\"note\">先在管理页下面加一个企业微信应用</div>') : \"\"}\n    ${t === \"wxbot\" ? (A.bots.length ? `<div class=\"lbl\">发到哪个群</div><select class=\"field\" id=\"pbt\">${A.bots.map(x => `<option value=\"${x.id}\"${p.bot === x.id ? \" selected\" : \"\"}>${esc(x.name)}</option>`).join(\"\")}</select><div class=\"note\">群里的人都能看到</div>` : '<div class=\"note\">先在管理页下面加一个群机器人</div>') : \"\"}\n    ${t === \"bark\" ? `<div class=\"lbl\">Bark 地址（App 里复制，形如 https://api.day.app/xxxx）</div><input class=\"field\" id=\"pb\" value=\"\" placeholder=\"${p.type === \"bark\" ? \"已填写，不改就空着\" : \"\"}\">` : \"\"}\n    ${t === \"pushplus\" ? `<div class=\"lbl\">PushPlus token</div><input class=\"field\" id=\"pp\" value=\"\" placeholder=\"${p.type === \"pushplus\" ? \"已填写，不改就空着\" : \"\"}\">` : \"\"}\n    ${extra || \"\"}`;\n}\nfunction pushData(m, t) {\n  const q = s => m.querySelector(s)?.value || \"\";\n  return { type: t, bot: q(\"#pbt\"), app: q(\"#pa\"), user: q(\"#pu\"), url: q(\"#pb\"), token: q(\"#pp\") };\n}\nfunction pushSheet(u) {\n  const p = u.push || { type: \"\" };\n  const body = t => pushBody(t, p, `\n    ${t ? `<label class=\"row\" style=\"margin-top:12px;justify-content:flex-start;gap:8px\"><input type=\"checkbox\" id=\"rp\"${u.report !== false ? \" checked\" : \"\"}> 每月 1 号推月报</label>` : \"\"}\n    <button class=\"btn pri\" id=\"ok\">保存</button>\n    ${u.push ? '<div class=\"row2\"><button class=\"btn out\" id=\"ts\">发条测试</button><button class=\"btn out\" id=\"rn\">现在发上个月月报</button></div>' : \"\"}`);\n  sheet(`${esc(u.name)} 的月报推送`, `<div id=\"pb0\"></div>`, (m, close) => {\n    let t = p.type || \"\";\n    const draw = () => {\n      m.querySelector(\"#pb0\").innerHTML = body(t);\n      m.querySelectorAll(\"[data-t]\").forEach(b => b.onclick = () => { t = b.dataset.t; draw(); });\n      m.querySelector(\"#ok\").onclick = () => act(\"push\", { id: u.id, ...pushData(m, t), report: m.querySelector(\"#rp\") ? m.querySelector(\"#rp\").checked : true }, \"已保存\", close);\n      const ts = m.querySelector(\"#ts\"); if (ts) ts.onclick = () => act(\"pushtest\", { id: u.id }, \"发出去了，看看收到没有\");\n      const rn = m.querySelector(\"#rn\"); if (rn) rn.onclick = () => act(\"reportnow\", { id: u.id }, \"月报发出去了\");\n    };\n    draw();\n  });\n}\nfunction alertSheet() {\n  const p = A.alert || { type: \"\" };\n  sheet(\"登录提醒推送到哪\", `<div class=\"help\" style=\"margin:-4px 0 10px\">有人在陌生设备上打开账本、或连续输错密码时推送给你。一般选你自己收月报的那个。</div><div id=\"pb0\"></div>`, (m, close) => {\n    let t = p.type || \"\";\n    const draw = () => {\n      m.querySelector(\"#pb0\").innerHTML = pushBody(t, p, `<button class=\"btn pri\" id=\"ok\">保存</button>`);\n      m.querySelectorAll(\"[data-t]\").forEach(b => b.onclick = () => { t = b.dataset.t; draw(); });\n      m.querySelector(\"#ok\").onclick = () => act(\"alert\", pushData(m, t), t ? \"已保存，可以点「发条测试」试试\" : \"已关闭登录提醒\", close);\n    };\n    draw();\n  });\n}\n// 名字下面那一栏：最近一次用什么设备打开\nfunction agoText(t) {\n  const m = Math.floor((Date.now() - t) / 60000);\n  if (m < 1) return \"刚刚\";\n  if (m < 60) return m + \" 分钟前\";\n  if (m < 1440) return Math.floor(m / 60) + \" 小时前\";\n  const q = localParts(t);\n  return m < 7 * 1440 ? Math.floor(m / 1440) + \" 天前\" : `${q.m}月${q.d}日`;\n}\nfunction accRow(l) {\n  const txt = !l || !l.t ? \"还没有打开记录\" : `最近打开：${esc(l.os.split(\" · \")[0])} · ${esc(l.br)} · ${esc(l.where)} · ${agoText(l.t)}`;\n  const warn = l && l.bad ? `<span class=\"accbad\">⚠️ ${l.bad} 次陌生设备</span>` : \"\";\n  return `<button class=\"accrow\" data-a=\"acc\"><span class=\"acctx\">📱 ${txt}${warn}</span><span>›</span></button>`;\n}\nasync function accSheet(u) {\n  let j;\n  try { j = await api(\"/api/admin/access\", { id: u.id }); } catch (e) { return fail(e); }\n  const K = { open: \"打开\", login: \"登录\", fail: \"❌ 密码错\" };\n  const when = t => { const q = localParts(t); return `${q.m}月${q.d}日 ${q.hm}`; };\n  const rows = j.list.map((x, i) => `<div class=\"acci ${x.kind === \"fail\" ? \"bad\" : \"\"}\">\n      <div class=\"acct\">${when(x.t)} · ${K[x.kind] || x.kind}${x.ok ? \"\" : ' <span class=\"acctag\">陌生设备</span>'}</div>\n      <div class=\"accd\">${esc(x.os)} · ${esc(x.br)}${x.scr ? \" · 屏幕 \" + esc(x.scr) : \"\"}</div>\n      <div class=\"accw\">${esc(x.where)}${x.net ? \" · \" + esc(x.net) : \"\"} · ${esc(x.ip)}</div>\n      ${x.ok || j.list.findIndex(y => y.dk === x.dk) !== i ? \"\" : `<button class=\"link\" data-tr=\"${i}\">是他的，设为可信设备</button>`}</div>`).join(\"\");\n  const trs = j.trust.map((x, i) => `<div class=\"acci\"><div class=\"row\"><div><div class=\"accd\">${esc(x.os)}</div><div class=\"accw\">屏幕 ${esc(x.dk.split(\"|\")[1] || \"不知道\")}${x.last ? \" · 最近 \" + agoText(x.last) : \"\"}${x.auto ? \" · 自动加的（他最常用的）\" : \"\"}</div></div><button class=\"link\" data-un=\"${i}\">移除</button></div></div>`).join(\"\");\n  sheet(`${esc(u.name)} 的登录设备`, `\n    ${A.alert ? \"\" : '<div class=\"note\">还没设「登录提醒」的推送，陌生设备只记下来、不会推给你。在管理页「登录提醒」里设一下。</div>'}\n    <div class=\"lbl\" style=\"margin-top:0\">可信设备（${j.trust.length}）</div>\n    <div class=\"help\" style=\"margin-bottom:4px\">按「哪种设备 + 屏幕大小」认：系统升级、换浏览器、换网络都还算同一台；同型号的两台手机分不出来。</div>\n    ${trs || '<div class=\"s13\" style=\"padding:8px 0\">还没有。他下次打开时，那台会自动当成可信设备。</div>'}\n    <div class=\"lbl\">最近打开</div>\n    <div class=\"help\" style=\"margin-bottom:4px\">同一台设备、同一个网络 6 小时内只记一次。快捷指令记账不算打开。</div>\n    ${rows || '<div class=\"s13\" style=\"padding:8px 0\">还没有记录。新版本部署之后，他再打开时才会开始记。</div>'}\n    ${j.list.length ? `<button class=\"btn out\" id=\"accc\">清空打开记录（可信设备留着）</button>` : \"\"}`, (m, close) => {\n    const again = () => { close(); accSheet(u); };\n    m.querySelectorAll(\"[data-tr]\").forEach(b => b.onclick = async () => { const x = j.list[+b.dataset.tr]; if (await act(\"trust\", { id: u.id, dk: x.dk, on: true }, \"已设为可信，这台以后不推了\")) again(); });\n    m.querySelectorAll(\"[data-un]\").forEach(b => b.onclick = async () => { const x = j.trust[+b.dataset.un]; if (!confirm(`把「${x.os}」从可信设备里移除？以后它再打开会推送给你。`)) return; if (await act(\"trust\", { id: u.id, dk: x.dk, on: false }, \"已移除\")) again(); });\n    const c = m.querySelector(\"#accc\");\n    if (c) c.onclick = () => confirm(\"清空打开记录？可信设备不会删。\") && act(\"accclear\", { id: u.id }, \"已清空\", close);\n  });\n}\nfunction botSheet(x) {\n  sheet(x ? \"改群机器人\" : \"加企业微信群机器人\", `\n    <div class=\"lbl\">名字（自己看的）</div><input class=\"field\" id=\"bn\" value=\"${esc(x?.name || \"\")}\" placeholder=\"比如：家里人的群\">\n    <div class=\"lbl\">Webhook 地址</div><input class=\"field\" id=\"bu\" autocomplete=\"off\" placeholder=\"${x ? `已填写（key ${esc(x.key)}），不改就空着` : \"https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=…\"}\">\n    <div class=\"help\" style=\"margin-top:6px\">企业微信群 → 右上角 ··· → 消息推送（或「群机器人」）→ 添加 → 复制 Webhook 地址。注意：月报发到群里，群里的人都能看到账。</div>\n    ${x ? '<button class=\"btn out\" id=\"tst\">往群里发条测试</button>' : \"\"}\n    <button class=\"btn pri\" id=\"ok\">保存</button>${x ? '<button class=\"btn del\" id=\"dl\">删除</button>' : \"\"}`, (m, close) => {\n    const q = s => m.querySelector(s).value;\n    m.querySelector(\"#ok\").onclick = () => act(\"bot\", { id: x?.id, name: q(\"#bn\"), url: q(\"#bu\") }, \"已保存\", close);\n    if (x) {\n      m.querySelector(\"#tst\").onclick = () => act(\"bottest\", { id: x.id }, \"发出去了，看看群里收到没有\");\n      m.querySelector(\"#dl\").onclick = () => confirm(`删除「${x.name}」？`) && act(\"delbot\", { id: x.id }, \"已删除\", close);\n    }\n  });\n}\nfunction appSheet(x) {\n  sheet(x.id ? \"改企业微信应用\" : \"加企业微信应用\", `\n    <div class=\"lbl\">名字（自己看的）</div><input class=\"field\" id=\"an\" value=\"${esc(x.name || \"记账本\")}\">\n    <div class=\"lbl\">企业ID（我的企业 → 企业信息，最下面）</div><input class=\"field\" id=\"ac\" value=\"${esc(x.corpid || \"\")}\">\n    <div class=\"lbl\">AgentId（应用管理 → 点进应用）</div><input class=\"field\" id=\"ag\" value=\"${esc(x.agentid || \"\")}\" inputmode=\"numeric\">\n    <div class=\"lbl\">Secret</div><input class=\"field\" id=\"as\" value=\"${esc(x.secret || \"\")}\" autocomplete=\"off\">\n    <div class=\"help\" style=\"margin-top:6px\">可以和「定时提醒」用同一个应用。Secret 存在服务器上，网页里不会再显示出来。</div>\n    <button class=\"btn pri\" id=\"ok\">保存</button>${x.id ? '<button class=\"btn del\" id=\"dl\">删除</button>' : \"\"}`, (m, close) => {\n    const q = s => m.querySelector(s).value;\n    m.querySelector(\"#ok\").onclick = () => act(\"app\", { app: { id: x.id, name: q(\"#an\"), corpid: q(\"#ac\"), agentid: q(\"#ag\"), secret: q(\"#as\") } }, \"已保存\", close);\n    const dl = m.querySelector(\"#dl\"); if (dl) dl.onclick = () => confirm(`删除「${x.name}」？`) && act(\"delapp\", { id: x.id }, \"已删除\", close);\n  });\n}\nfunction aiSheet() {\n  const ai = A.ai;\n  sheet(\"设置 AI\", `\n    <div class=\"lbl\">先用哪个</div>\n    <select class=\"field\" id=\"fi\"><option value=\"\">自动（DeepSeek → 智谱 → Cloudflare）</option><option value=\"deepseek\"${ai.first === \"deepseek\" ? \" selected\" : \"\"}>DeepSeek</option><option value=\"zhipu\"${ai.first === \"zhipu\" ? \" selected\" : \"\"}>智谱</option><option value=\"cf\"${ai.first === \"cf\" ? \" selected\" : \"\"}>Cloudflare</option></select>\n    <div class=\"lbl\">DeepSeek API Key ${ai.hasDs ? \"（已填，不改就空着）\" : \"\"}</div><input class=\"field\" id=\"dk\" autocomplete=\"off\" placeholder=\"${ai.hasDs ? \"已填写\" : \"sk-…\"}\">\n    ${ai.hasDs ? '<label class=\"row\" style=\"justify-content:flex-start;gap:8px;margin-top:6px\"><input type=\"checkbox\" id=\"dc\"> 删掉 DeepSeek Key</label>' : \"\"}\n    <div class=\"lbl\">DeepSeek 模型</div><input class=\"field\" id=\"dm\" value=\"${esc(ai.dsModel)}\" placeholder=\"空着就用 deepseek-flash\">\n    <div class=\"lbl\">智谱 API Key ${ai.hasZhipu ? \"（已填，不改就空着）\" : \"（语音听写、截图识别要用）\"}</div><input class=\"field\" id=\"zk\" autocomplete=\"off\" placeholder=\"${ai.hasZhipu ? \"已填写\" : \"可以和定时提醒用同一个\"}\">\n    ${ai.hasZhipu ? '<label class=\"row\" style=\"justify-content:flex-start;gap:8px;margin-top:6px\"><input type=\"checkbox\" id=\"zc\"> 删掉智谱 Key</label>' : \"\"}\n    <div class=\"row2\"><div><div class=\"lbl\">智谱文字模型</div><input class=\"field\" id=\"zm\" value=\"${esc(ai.zhipuModel)}\" placeholder=\"glm-4-flash\"></div><div><div class=\"lbl\">智谱看图模型</div><input class=\"field\" id=\"vm\" value=\"${esc(ai.visionModel)}\" placeholder=\"glm-4.6v-flash\"></div></div>\n    <div class=\"help\" style=\"margin-top:6px\">Cloudflare AI 不用填，在 Worker 绑定 Workers AI（变量名 AI）就有。${ai.bound ? \"现在已经绑了。\" : \"现在还没绑。\"}</div>\n    <button class=\"btn pri\" id=\"ok\">保存</button>`, (m, close) => {\n    const q = s => m.querySelector(s)?.value || \"\";\n    m.querySelector(\"#ok\").onclick = () => act(\"ai\", { first: q(\"#fi\"), dsKey: q(\"#dk\"), dsModel: q(\"#dm\"), zhipuKey: q(\"#zk\"), zhipuModel: q(\"#zm\"), visionModel: q(\"#vm\"), clearDs: !!m.querySelector(\"#dc\")?.checked, clearZhipu: !!m.querySelector(\"#zc\")?.checked }, \"已保存\", close);\n  });\n}\n\n/* ---------- 启动 ---------- */\nif (MODE !== \"admin\") applyTheme(store(\"jz_theme\") || \"a\");\nif (MODE === \"admin\") adminLoad();\nelse { if (location.hash) history.replaceState(null, \"\", location.pathname); userLoad(); }\n/* ---------- 设置搬家：和另一个工具（定时提醒 / 记账本）互相导入导出 ---------- */\nfunction moveExport() {\n  api(\"/api/admin/export\", {}).then(j => {\n    sheet(\"导出设置\", `<div class=\"help\" style=\"margin:-4px 0 10px\">里面有 ${j.apps} 个企业微信应用、${j.bots} 个群机器人${j.ai.length ? \"，\" + j.ai.join(\"、\") + \" 的 Key\" : \"\"}。到另一个工具的管理页点「导入设置」粘贴进去就行。</div>\n      <textarea class=\"field\" id=\"mvc\" rows=\"5\" readonly style=\"font-size:12px;word-break:break-all\">${esc(j.code)}</textarea>\n      <div class=\"note\" style=\"background:#FFF3E0;color:#8A4B00;border-radius:12px;padding:10px 12px;font-size:13px;margin-top:10px\">⚠️ 这串字里有 Secret、Key 和机器人地址，相当于密码。只粘到你自己的管理页，别发到群里、别发给别人。</div>\n      <button class=\"btn pri\" id=\"mvcp\">复制</button>`, m => {\n      m.querySelector(\"#mvcp\").onclick = () => copy(j.code, \"设置码\");\n    });\n  }).catch(fail);\n}\nfunction moveImport() {\n  sheet(\"导入设置\", `<div class=\"help\" style=\"margin:-4px 0 10px\">在另一个工具（定时提醒 / 记账本）的管理页点「导出设置」→「复制」，再回来粘贴到下面。已经有的不会重复加。</div>\n    <textarea class=\"field\" id=\"mvi\" rows=\"5\" placeholder=\"ABOSET1:…\" style=\"font-size:12px;word-break:break-all\"></textarea>\n    <div class=\"row2\"><button class=\"btn out\" id=\"mvp\">从剪贴板粘贴</button><button class=\"btn pri\" id=\"mvok\">导入</button></div>`, (m, close) => {\n    m.querySelector(\"#mvp\").onclick = async () => {\n      try { m.querySelector(\"#mvi\").value = await navigator.clipboard.readText(); } catch { toast(\"读不了剪贴板，长按框里手动粘贴\", true); }\n    };\n    m.querySelector(\"#mvok\").onclick = async e => {\n      e.target.disabled = true;\n      try { const j = await api(\"/api/admin/import\", { code: m.querySelector(\"#mvi\").value }); close(); alert(\"✅ 导入好了\\n\\n\" + j.done.join(\"\\n\")); await adminLoad(); }\n      catch (err) { fail(err); e.target.disabled = false; }\n    };\n  });\n}\n";
const ICON180 = "iVBORw0KGgoAAAANSUhEUgAAALQAAAC0CAIAAACyr5FlAAANGElEQVR4Xu2dX2wU1R7Hz5mZ/dPdbksL/Ydw0WAwRROICeKL9z7AlUggwQckBDUEiUqiJhpNND75ig+aaKgkGOtfAiRqQoJCVKI+CHLvg4ZIrBSsQFu6XOp2/83szjnn5sxvu63d3ZkObd3Zmd8n+0JLd9uZ73zP7/c75/wO3bXrF4Ig1VDwsiC1QHEgKA7EPegcCDoH4h50DgSdA3EPOgeCzoG4B50DQedA3IPOgaBzIO5B50DQORD3oHMg6ByIe9A5EHQOxD3oHAg6B+IedA4EnQNxDzoHgs6BuAedA0HnQNyDzoGgcyDuQedA0DkQ96BzIDXRPHhtKPXgLzWfCDGf77ZweE4cQhDO7S5eo1zZWlBKVJUqCuVcePxv8ZY4hCChEA2FlOpXjRIiiKIQ2sjewrlIpVixyEIhGo2q9k9CffGQOBSFZrPsn/9q+/eDi7JZpigzRxdKiMnF4rbwolZNiEYdfTgnV68aly7lv/02dfFiLhZTKfWoHXpIHISUnCMeV4V0iApxUGIykUio8bha30dqjvT2xnp7Y5s2tZ86Nf7RR6Pgl5zP8V3nH2+JA/TBmGCsynhMqfyWacpvNa5zwN8ohNA0unlz+513Rvfvv5LNMk2jXgtBvJjKUurzl6LImJQQYppi1arY888vY2z+n/u540VxBAdNo6Yp7r47vn17RzrNQDHeAcVRZ1RVjiYPPdTe3R0uFLin8jAUR52hVCa3zc3qvfcmdJ1XhuF1BMXhFe64I+qVX2USFEf9gZresmVhK2HxUGkdxeEVvKSKEigOpCYoDgTFgbgHnQNB50Dcg86BoHMg7kHnQNA5EPcEyzk4X8BCJCxB8hMBEgfnwlqcvCC3D1amwRTrgnxAPQiEOOCBVhQ6OJjPZNi8P+KgjOFhY2ysaO058ImF+F8cjAl4oD/99MZLL1365JMx65/z9iTCglBd52+8cfXllwd/+GEC/GkeP6Je+F8cqkpHRwuvvTb0/vujzc3KF1/878cf06oqRTMvF51z6UlHjiQHBvKFgti//4+DB4fzea40/qX13OrzeUQIYhj89Ok/jx4dS6fZokWaEKKpSTl4cPj22+/o6Ahb93VOH8i5UFV67lz6+PEbra1yR0UioX355c1ff80/+mjn2rXNVDKnj6gjc7s2HgbijEKBHzuWzGRYc7PKmOBc7hAZHy++++4obBGYC1aoQVMp89ChEU2TEoC9nG1t2sBA7sSJm3P/iPriW3HANrKWFu3FF5cRMjWIMCYf7rNnJz7//MYcBxfO5af09Q0nk8VIpLQrSVFILseXL48899xtitLAtiFD+Ppqc0FRFHn/Vq+Ob9u2JJOZWvgPC3qPHUsODuZV9Ra3mjFGVJWcPHnz7NmJREKZvvHENMWePT0tLRqop3HxszgIKWUNO3d2rl4dz2aZam2jtPZaEtPkb711zTBk3uJ2fOFcKmNoSO/vH43H1XJiomk0lWJbty5Zty7B2FwDmrrjf3FAhePpp5fG46pplh5lzklTkzo0pH/wwXUwmNljKUnmrn19w4zJwtpkHYXkcqy3N7ZjRwcU3Bqdxv8LnFAUOQQsXx557LGuTIaV7xmz9mSfOOE6sy3nrhcuyD3yICwobKgq3bdvaTSqyC808oAC+F8chMghgDGxcWPbhg1tExNTwYcQBDLbsbECVDYdsXJXUs5dTbOU8CgKyWbZ7t3dK1ZEfTCgBEgcMLIIQXbv7urqChtGqUIFvQ9mn9lW5q6AqpJ0mq9f37JpUzsEqv4gEM4Btg+Z7TPP3AZNHABXmW2t3NUwREdHaN++pRDq+gYf/SlOQPBxzz3xhx+uktkePZocGtJtMluwhK++Gj9zpkruundvT6vsNyTncXxDgMRhDS7y6a+V2fb1Des6l4ltReUUctcrV4wPP7xum7v6SBoBCUjLwGNdNbONx9ULF3JHjiQrI1PQCufinXeGrRY8U7lrNuur3HUGwXIOMI9yZmu1pStdENMUra3q8eM3zp2Tc7bT1+zA/Nzhw2O//JKNx1UohkLuqmmKn3LXoItjMrMlGze23X9/SzrNpycXmkYPHRpJpUxKSx26YEA5fz772Wc3YPaulOYpNJNhjzzSYeWufih5VRI455i8tXJo2LdvaUdHyDBKt5ZzEonQZLLY1zcMxgDpycSE+fbb1zRtqq5l5a7m+vUt27YtsQJVX4UaZQIqDiuzFa2t2t69PeVC1mRmq5w9O3Hy5E0onVFK+vuvX79eiESUcjG0WBRtbaEnnuiG8cWvBFQcEJYyRtatS2zduiSVkp0e4R5zLoPT/v7RS5f0UIieOnXz66/HW1qmBhRKST7Pn3pqaWdn2B9zKLUIrjgmM1uxY0dHb28slysFp1DIKhbFe++NnD+fPXx4LB4veYYVr9B0mm3evPi+++S8q18HlNLg61dLnA3WiECjUZlxQPkLxghrzlYZHMy//voVw+DQ8A/ElM+zFSuijz/eNfclht4n0OIoZ7YrVkR37+6entkKIV3BNOUSUVBGOXd99tnbIhF53XwcbaBzlLACT7JpU/v69X/JbGF8KVdLIXfdvr1j5comv+auMwi6c9hkttNXiAUkd0VxVKFWZgtQWspd9+zxee4aaHHARsiqL0plhGFltoutBUFTF4pSouv8ySd7urpk7gqz/7VefiJYw4r9eQxQ6ti5s3PlyiZdL02+W0cE8Q0bZEQCqaz9m/gJP+94m4EQsnhl0yLYOs9FSmTJktDvv+uRiMxT4JCX7u5wNssYk8lL1dsPdqKqMjH2jT4CIQ64x/k8e/XVy+m0w7E3QshBpKmpVPhiTMTjcrb25Em5g61W+kqp3Mu0dm3zCy8s800JJBDiAIQg6TSbmDAdz0SasVMNAlLDMG0swVpgzHM5Tx6qc6sESByEyCEDXva7mCq/S2kpIqmFosj/4LNqerDEMT3FcIujnua9J0zdCZY4KJWP+PS6Z1UqN7BAhmI/rCxcT6l6ESxx6DrP5Xgo5DCshELK9B0GEHPYN3uBzfWFwtyaOniMQIgDHvpoVHnllX+Ypt3uAUg0Pv54bGAgH41KDcFRyA8+2P7AAy32aQjnJJGQtTPfTMgFQhyAqtK77orN5uFMJDSrElqqc5im6OkJr14dn83PojgaFSuYEEQefF4z2rCWp/9ldIBhhXP5ddt8ROrJN7Yhk7tGvc+3hBVJOKz5rBpXQiTrtNvRb6tJ/VPrReYdFAdSk2ANK451qlotOqw2gaVtLDY4lkMai2CJw/HmQXljRhsFaONhVc/8FlXYEwhxwKysrvMDB4ZzOdnZx74WPjRUmq+H/dOxmHL69Pj581mrw0J1fVgL0/mqVbFduzrh43xAIMQBmKb46adMKuU8KxuJUOgEBHO5mkZHRgp//GHY3G+YlYX/gOJoPCglsZhimmq5h0ItZoQmMKyEw3ZuAEmyn1b6BK7OYQWVgnOHYaUSx0gWBiC3/Uw9ToCGFaigw8v+LlbeZqsI5uAcqioHI4/fb1cESBxCkFTKTKVMx1nZpiZl+oIgSuXpC/YzropCMhmezeJKsEYDcodIRNm5s9PqM1nTOSCW/P771MiIARpSFKrrfM2aRG9vzCZbgfmXnp4wTrw1JKEQ3bJl8Wx+9d9+yw8N6eFwaVbWMPiaNc1btrTP5mdRHI2K4+lMsGJjxpoPGFYYk+t97FeJOoYmjUWAYg4ISO1vD8y+VpawKC39rOM7+AmceENqguJAUByIe9A5EHQOxD3oHAg6B+KeYNU5ZgnUssqrwhr9eNhbBsVRBV2HKTTZokNV5Y63YtFX+xxnCYrjL0BtdNUquTEO+rfAyX4+m1GbJSiOKuLYtauz6uXz2XINR1AcVahc9+W4bN2XoDiqEEwpVIJ1DqQmKA4ExYG4B50DQedA3IPOgaBzIO5B50DQORD3oHMg6Byex4M79NE5vEL5SGzvgOKoP9DWI5ksMlazrVRdQHF4hcuX9Vq9DOsFiqP+wMGUP/+cCYcVzj20HhHFUWfgcOszZyYuXsw3NbnuR7WgoDjqCWNyAXMyWezvHy0fOegdUBx1APohW90+5OrlN9+8+uefzg0w/348t0zQ/hg2+C7nDdzrs3xmMSF0YCB34MDw1atGPK46Npb5+/GcODSNRiK0WKzSmU92UGHywKUZ7acbjlyOXbtW+Oab8e++SxWL3JvK8FYfUiFEJEL/+5/075fzjFU/F0UIEg5RTWvg0ZBzce2aMT5uGoaURTSqeNAzAA85BzSSTiaLoyMFm3NtZtMv1stQKlvXWS2R5WFhXqttTMdD4oCu4Y6NpH3AZFzloZJGVbwlDtCH5y9aUGjgwRtZaFAcSE1QHAiKA3EPOgeCzoG4B50DQedA3IPOgaBzIO5B50DQORD3oHMg6ByIe9A5EHQOxD3oHAg6B+IedA4EnQNxDzoHgs6BuAedA0HnQNyDzoGgcyDuQedA0DkQ96BzIOgciHvQORB0DsQ9/wcA5/HlfJFRzwAAAABJRU5ErkJggg==";
const ICON512 = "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";
