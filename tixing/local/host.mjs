// 定时提醒 · 路由器版的外壳：把 Cloudflare Worker 原样跑在路由器的 node 上
//   KV  → /root/tixing/kv/ 下一个键一个文件（带过期时间）
//   Cron → 每分钟整点调一次 scheduled()
//   网页 → 内网 http://路由器:8095/admin 、/u/<链接码>
// 设置在 config.json（路由管家安装时写好）：port、adminPassword、trust、rkToken、rkPort、pub
// 由路由管家自动安装，不要手改；改了下次更新会被覆盖。
import http from "node:http";
import net from "node:net";
import tls from "node:tls";
import fs from "node:fs";
import path from "node:path";
import { Duplex } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CFG_FILE = process.env.TIXING_CONFIG || path.join(HERE, "config.json");
const readCfg = () => { try { return JSON.parse(fs.readFileSync(CFG_FILE, "utf8")); } catch { return {}; } };
const C = readCfg();
const PORT = Number(C.port) || 8095;
const KV_DIR = C.kvDir || path.join(HERE, "kv");
fs.mkdirSync(KV_DIR, { recursive: true });
const log = (...a) => console.log(new Date().toISOString().slice(0, 19).replace("T", " "), ...a);

/* ---------- KV ---------- */
const mem = new Map();          // 键 → {v, e}
const fileOf = k => path.join(KV_DIR, encodeURIComponent(k).replace(/\./g, "%2E") + ".json");
function load(k) {
  if (mem.has(k)) return mem.get(k);
  let rec = null;
  try { rec = JSON.parse(fs.readFileSync(fileOf(k), "utf8")); } catch {}
  mem.set(k, rec);
  return rec;
}
function alive(rec) { return rec && !(rec.e && rec.e <= Date.now()); }
const DB = {
  async get(k, type) {
    const rec = load(String(k));
    if (!alive(rec)) return null;
    if (type === "json") { try { return JSON.parse(rec.v); } catch { return null; } }
    if (type === "arrayBuffer") return new TextEncoder().encode(rec.v).buffer;
    return rec.v;
  },
  async put(k, v, opt = {}) {
    k = String(k);
    if (typeof v !== "string") v = v instanceof ArrayBuffer || ArrayBuffer.isView(v) ? new TextDecoder().decode(v) : String(v);
    let e = 0;
    if (opt.expirationTtl) e = Date.now() + Number(opt.expirationTtl) * 1000;
    else if (opt.expiration) e = Number(opt.expiration) * 1000;
    const rec = { v, e };
    mem.set(k, rec);
    const f = fileOf(k), tmp = f + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(rec));
    fs.renameSync(tmp, f);
  },
  async delete(k) {
    k = String(k);
    mem.set(k, null);
    try { fs.unlinkSync(fileOf(k)); } catch {}
  },
  async list(opt = {}) {
    const pre = String(opt.prefix || "");
    const keys = [];
    for (const f of fs.readdirSync(KV_DIR)) {
      if (!f.endsWith(".json")) continue;
      const k = decodeURIComponent(f.slice(0, -5));
      if (k.startsWith(pre) && alive(load(k))) keys.push({ name: k });
    }
    return { keys, list_complete: true };
  },
};
// 过期的键每小时清一次文件
setInterval(() => {
  try {
    for (const f of fs.readdirSync(KV_DIR)) {
      if (!f.endsWith(".json")) continue;
      const k = decodeURIComponent(f.slice(0, -5));
      mem.delete(k);
      const rec = load(k);
      if (rec && !alive(rec)) DB.delete(k);
    }
    mem.clear();
  } catch (e) { log("清理", e.message); }
}, 3600e3).unref();

/* ---------- MQTT 直连（给「家里空气」以外的连接设置用） ---------- */
globalThis.__sockets = {
  connect({ hostname, port }, opt = {}) {
    const raw = opt.secureTransport === "off" ? net.connect({ host: hostname, port }) : tls.connect({ host: hostname, port, servername: hostname });
    const { readable, writable } = Duplex.toWeb(raw);
    return { readable, writable, close() { raw.destroy(); } };
  },
};
// 家里空气：直接问本机的路由管家（内网通道），不走外网
globalThis.__rkLocal = async (action, data) => {
  const c = readCfg();
  const r = await fetch(`http://127.0.0.1:${c.rkPort || 8089}/`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: "tixing", token: c.rkToken || "", action, data: data || {} }),
    signal: AbortSignal.timeout(8000),
  });
  const j = await r.json();
  if (!j.ok) throw new Error("路由器说：" + (j.msg || "出错了"));
  return j.data || {};
};

/* ---------- 载入提醒程序 ---------- */
const mod = (await import(pathToFileURL(path.join(HERE, "tixing.mjs")).href)).default;
const env = () => {
  const c = readCfg();
  return { DB, LOCAL: true, ADMIN_PASSWORD: c.adminPassword || "", TRUST: c.trust || "" };
};
const ctxOf = () => ({ waitUntil(p) { Promise.resolve(p).catch(e => log("后台", e?.message || e)); }, passThroughOnException() {} });

// 路由器上第一次跑：「家里空气」默认连本机路由管家
{
  const cfg = await DB.get("cfg", "json") || {};
  if (!cfg.rk || !cfg.rk.host) {
    cfg.rk = { host: "本机路由管家", port: 0, username: "", password: "", token: "", local: true };
    await DB.put("cfg", JSON.stringify(cfg));
  }
}

/* ---------- 网页 ---------- */
const isLan = ip => /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|::1$|f[cd]|fe80)/i.test(ip);
const server = http.createServer(async (req, res) => {
  try {
    const chunks = [];
    let n = 0;
    for await (const c of req) { n += c.length; if (n > 12 * 1024 * 1024) { res.writeHead(413).end("太大了"); return; } chunks.push(c); }
    const ip = String(req.socket.remoteAddress || "").replace(/^::ffff:/, "");
    const h = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (/^x-rk-/.test(k) && !/^(127\.0\.0\.1|::1)$/.test(ip)) continue;   // 只认本机路由管家转来的
      h.set(k, Array.isArray(v) ? v.join(", ") : String(v));
    }
    const viaApp = h.has("x-rk-admin");
    const realIp = viaApp ? String(h.get("x-rk-ip") || "rk-app") : ip;
    h.set("CF-Connecting-IP", realIp);
    const host = String(h.get("x-rk-host") || req.headers.host || `127.0.0.1:${PORT}`);
    const request = new Request(`http://${host}${req.url}`, {
      method: req.method, headers: h,
      body: ["GET", "HEAD"].includes(req.method) ? undefined : Buffer.concat(chunks),
    });
    // 登录设备里的「在哪」：家里的网就写家里
    Object.defineProperty(request, "cf", {
      value: viaApp ? { region: "路由管家 App" } : isLan(ip) ? { region: "家里网络" } : {},
    });
    const r = await mod.fetch(request, env(), ctxOf());
    const out = {};
    r.headers.forEach((v, k) => { if (k !== "set-cookie") out[k] = v; });
    const cookies = r.headers.getSetCookie ? r.headers.getSetCookie() : [];
    if (cookies.length) out["set-cookie"] = cookies.map(c => c.replace(/;\s*Secure/i, ""));
    let body = Buffer.from(await r.arrayBuffer());
    if (/text\/html/.test(out["content-type"] || "")) {
      const pub = String(readCfg().pub || `http://${h.get("x-rk-pub") || host}`).replace(/\/+$/, "");
      const inject = `<script>window.PUB_ORIGIN=${JSON.stringify(pub)};window.PUB_HOST=${JSON.stringify(pub.replace(/^https?:\/\//, ""))};window.RK_LOCAL=true<\/script>`;
      const t = body.toString("utf8"), i = t.search(/<script/i);
      body = Buffer.from(i >= 0 ? t.slice(0, i) + inject + t.slice(i) : inject + t);
      delete out["content-length"];
    }
    out["content-length"] = String(body.length);
    res.writeHead(r.status, out);
    res.end(req.method === "HEAD" ? undefined : body);
  } catch (e) {
    log("网页出错", e?.stack || e);
    if (!res.headersSent) res.writeHead(500, { "content-type": "text/plain;charset=utf-8" });
    res.end("出错了：" + (e?.message || e));
  }
});
server.listen(PORT, "0.0.0.0", () => log(`定时提醒（路由器版）在 ${PORT} 端口运行，管理页 /admin`));

/* ---------- 每分钟 ---------- */
let running = false;
async function tick() {
  const now = Date.now(), sched = now - (now % 60000);
  if (!running) {
    running = true;
    try {
      const waits = [];
      await mod.scheduled({ scheduledTime: sched, cron: "* * * * *" }, env(), { waitUntil(p) { waits.push(Promise.resolve(p)); } });
      await Promise.allSettled(waits);
    } catch (e) { log("定时", e?.message || e); }
    finally { running = false; }
  }
  setTimeout(tick, 60000 - (Date.now() % 60000) + 200);
}
setTimeout(tick, 60000 - (Date.now() % 60000) + 200);
// 状态文件：路由管家看「在不在跑」
setInterval(() => { try { fs.writeFileSync(path.join(HERE, "alive"), String(Date.now())); } catch {} }, 30000).unref();
try { fs.writeFileSync(path.join(HERE, "alive"), String(Date.now())); } catch {}
process.on("unhandledRejection", e => log("未处理", e?.message || e));
