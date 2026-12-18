// 路由管家 · 云端兜底（Cloudflare Worker）
// ==========================================
//
// 路由器到点执行规则、推送成功后来这里「打卡」。
// 本 Worker 每分钟检查一次：哪条规则到了 时间 + 补发延迟 还没打卡，就自己把没发出去的渠道补发掉。
// 另外路由器定时报平安（新路由器一小时一次，老的 5 分钟一次），超时没报就发「路由器离线」告警，恢复后再发一条。
//
// 1.5 起尽量少写 KV（免费版每天只能写 1000 次）：
//   - 规则全部打过卡就只读不写，只有真的要补发才记一笔
//   - 心跳记录里带着路由器多久报一次，离线判定按这个放宽
//   - 云端备份整机、设置各只留最新 1 份
//
// 需要绑定：
//   KV 命名空间，变量名 RK
//   环境变量（加密）RK_KEY：跟 App「云端兜底」里填的密钥一样
//   定时触发：* * * * *（每分钟）
//
// 接口（都要带请求头 Authorization: Bearer <RK_KEY>）：
//   GET  /ping     连通测试
//   POST /sync     路由器同步规则和推送渠道
//   POST /ack      打卡 {date, rule, channels:[...]}
//   POST /beat     心跳
//   GET  /status   最近心跳和补发记录
//   备份（手机加密后上传，Worker 只存密文；整机备份 rk-*、设置备份 set-* 各留最新 1 份）：
//   PUT  /blob/<名字>/<序号>   上传一段（每段 ≤ 20MB）
//   POST /blob/<名字>/done     {parts, size, sha256, info}  上传完登记
//   GET  /blobs                列表
//   GET  /blob/<名字>/<序号>   下载一段

const VERSION = "1.5";
const BLOB_KEEP = { "rk": 1, "set": 1 };      // 整机备份、设置备份各留最新 1 份
const TZ_MS = 8 * 3600 * 1000;           // 北京时间 UTC+8（没有夏令时）
const WINDOW_MS = 60 * 60 * 1000;         // 到点后 1 小时内还没处理才补发，过了就不补了
const TTL = 3 * 24 * 3600;                // 打卡记录保留 3 天
const WEEKDAYS = ["星期一", "星期二", "星期三", "星期四", "星期五", "星期六", "星期日"];
const NOTE = "☁️ 路由器没有按时发出，由云端补发";

export default {
  async fetch(request, env, ctx) {
    try {
      return await handle(request, env, ctx);
    } catch (e) {
      return json({ ok: false, msg: String(e && e.message || e) }, 500);
    }
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(check(env, Date.now()));
  },
};

// ============================================================
// HTTP 接口
// ============================================================

async function handle(request, env, ctx) {
  if (!env.RK || !env.RK_KEY) {
    return json({ ok: false, msg: "Worker 还没绑定 KV（RK）或没设置 RK_KEY" }, 500);
  }
  const auth = request.headers.get("Authorization") || "";
  if (!safeEqual(auth, `Bearer ${env.RK_KEY}`)) {
    return json({ ok: false, msg: "密钥不对" }, 403);
  }
  const path = new URL(request.url).pathname.replace(/\/+$/, "") || "/";

  const bm = path.match(/^\/blob\/([A-Za-z0-9._-]{1,80})\/(\d{1,3}|done)$/);
  if (bm) {
    const [, name, part] = bm;
    if (part === "done" && request.method === "POST") {
      const b = await request.json();
      const kindOf = n => n.split("-")[0];
      const list = ((await env.RK.get("blobs", "json")) || []).filter(x => x.name !== name);
      list.unshift({ name, parts: Number(b.parts) || 1, size: Number(b.size) || 0, sha256: String(b.sha256 || ""),
                     info: b.info || {}, at: fmt(Date.now()).full });
      const keep = [], count = {};
      for (const x of list) {
        const k = kindOf(x.name);
        count[k] = (count[k] || 0) + 1;
        if (count[k] <= (BLOB_KEEP[k] || 1)) { keep.push(x); continue; }
        for (let i = 0; i < x.parts; i++) await env.RK.delete(`blob:${x.name}:${i}`);
      }
      await env.RK.put("blobs", JSON.stringify(keep));
      return json({ ok: true, kept: keep.length });
    }
    if (part !== "done" && request.method === "PUT") {
      const buf = await request.arrayBuffer();
      if (buf.byteLength > 24 * 1024 * 1024) return json({ ok: false, msg: "这一段太大" }, 413);
      await env.RK.put(`blob:${name}:${part}`, buf);
      return json({ ok: true, size: buf.byteLength });
    }
    if (part !== "done" && request.method === "GET") {
      const buf = await env.RK.get(`blob:${name}:${part}`, "arrayBuffer");
      if (!buf) return json({ ok: false, msg: "没有这一段" }, 404);
      return new Response(buf, { headers: { "Content-Type": "application/octet-stream" } });
    }
  }

  if (path === "/blobs") {
    return json({ ok: true, blobs: (await env.RK.get("blobs", "json")) || [] });
  }

  if (path === "/ping") {
    return json({ ok: true, version: VERSION, time: fmt(Date.now()).full });
  }

  if (path === "/status") {
    const beat = (await getBeat(env)).t;
    const log = (await env.RK.get("log", "json")) || [];
    const cfg = (await env.RK.get("config", "json")) || {};
    return json({
      ok: true,
      version: VERSION,
      beat: beat ? fmt(beat).full : null,
      synced_at: cfg.synced_at || null,
      rules: (cfg.rules || []).filter(r => r.cloud).length,
      log,
    });
  }

  if (request.method !== "POST") return json({ ok: false, msg: "要用 POST" }, 405);
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") return json({ ok: false, msg: "body 不是 JSON" }, 400);

  if (path === "/sync") {
    const cfg = {
      rules: Array.isArray(body.rules) ? body.rules : [],
      webhooks: body.webhooks && typeof body.webhooks === "object" ? body.webhooks : {},
      wecom: body.wecom && typeof body.wecom === "object" ? body.wecom : {},
      fallback: body.fallback || "",
      offline: body.offline || {},
      synced_at: fmt(Date.now()).full,
    };
    await env.RK.put("config", JSON.stringify(cfg));
    return json({ ok: true, rules: cfg.rules.filter(r => r.cloud).length, version: VERSION });
  }

  if (path === "/ack") {
    const date = String(body.date || "");
    const rule = String(body.rule || "");
    const channels = Array.isArray(body.channels) ? body.channels.map(String) : [];
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !rule) return json({ ok: false, msg: "date / rule 不对" }, 400);
    const key = `ack:${date}:${rule}`;
    const old = (await env.RK.get(key, "json")) || [];
    const merged = [...new Set([...old, ...channels])];
    await env.RK.put(key, JSON.stringify(merged), { expirationTtl: TTL });
    return json({ ok: true, acked: merged });
  }

  if (path === "/beat") {
    const now = Date.now();
    // 路由器告诉我们它多久报一次（老路由器不带，按 5 分钟算）
    const every = Math.min(Math.max(Number(body.every) || 300, 60), 6 * 3600);
    await env.RK.put("beat", JSON.stringify({ t: now, every }));
    const offline = await env.RK.get("offline", "json");
    if (offline) {
      // 之前发过离线告警，现在恢复了
      await env.RK.delete("offline");
      const cfg = (await env.RK.get("config", "json")) || {};
      const mins = Math.round((now - offline.last_beat) / 60000);
      ctx.waitUntil(sendMany(cfg, cfg.offline?.channels || [], "✅ 路由器恢复在线",
        `离线了大约 ${mins} 分钟`, "").then(res => addLog(env, "离线告警", "恢复在线", res)));
    }
    return json({ ok: true, version: VERSION });
  }

  return json({ ok: false, msg: "未知路径" }, 404);
}

// ============================================================
// 每分钟检查
// ============================================================

async function check(env, now) {
  if (!env.RK) return;
  const cfg = await env.RK.get("config", "json");
  if (!cfg) return;

  for (const r of cfg.rules || []) {
    if (!r.cloud || !r.enabled) continue;
    const times = Array.isArray(r.times) && r.times.length ? r.times : [r.time];
    for (const tm of times) {
    for (const back of [0, 1]) {                    // 今天和昨天（23:58 的规则可能到第二天才到检查时间）
      const day = local(now - back * 86400000);
      if (!(r.days || []).includes(day.weekday)) continue;
      if (Array.isArray(r.dates) && r.dates.length && !r.dates.includes(day.date)) continue;   // 指定日期的规则
      const [hh, mm] = String(tm || "").split(":").map(Number);
      if (Number.isNaN(hh) || Number.isNaN(mm)) continue;
      const delay = Math.min(Math.max(Number(r.cloud_delay) || 5, 2), 60);
      const scheduled = Date.UTC(day.y, day.m - 1, day.d, hh, mm) - TZ_MS;
      const due = scheduled + delay * 60000;
      if (now < due || now > due + WINDOW_MS) continue;

      const slot = `${r.id}@${tm}`;                 // 一条规则可以有好几个时间点，各打各的卡
      const doneKey = `fb:${day.date}:${slot}`;
      if (await env.RK.get(doneKey)) continue;      // 已经补发过

      // 新路由器打「id@时间」的卡；更老的路由器只打「id」，单个时间点的规则两种都认
      const acked = (await env.RK.get(`ack:${day.date}:${slot}`, "json")) || [];
      if (times.length === 1) {
        for (const c of (await env.RK.get(`ack:${day.date}:${r.id}`, "json")) || []) {
          if (!acked.includes(c)) acked.push(c);
        }
      }
      // 路由器都做了：什么也不写（只读不花写入次数），下一分钟再看一眼也一样
      let missing = [];
      if (r.action === "task") {
        if (acked.includes("__run__")) continue;
      } else {
        missing = (r.channels || []).filter(c => !acked.includes(c));
        if (!missing.length) continue;
      }

      // 要补发：先记一笔，防止下一分钟重复补发（这是唯一一次写）
      const summary = r.action === "task" ? "已发送未执行告警" : `补发 ${missing.length} 个渠道`;
      await env.RK.put(doneKey, JSON.stringify({ at: fmt(now).full, summary }), { expirationTtl: TTL });
      let results;
      if (r.action === "task") {
        const to = r.channels && r.channels.length ? r.channels : (cfg.offline?.channels || []);
        results = await sendMany(cfg, to, `⚠️ 路由器没有按时执行「${r.name}」`,
          `计划时间 ${tm}，可能断电或断网了`, "");
      } else {
        const t = new Date(scheduled + TZ_MS);
        const title = render(r.title || "", t);
        const content = render(r.content || "", t);
        results = await sendMany(cfg, missing, title, content, NOTE);
      }
      if (results.length) await addLog(env, `${r.name} ${tm}`, summary, results);
    }
    }
  }

  // 离线告警
  const off = cfg.offline || {};
  if (off.enabled && (off.channels || []).length) {
    const { t: beat, every } = await getBeat(env);
    // 至少要比路由器报平安的间隔多 10 分钟，不然一小时报一次的路由器会被当成离线
    const after = Math.min(Math.max(Number(off.after_min) || 15, 10, Math.ceil(every / 60) + 10), 360);
    if (beat && now - beat > after * 60000) {
      const already = await env.RK.get("offline", "json");
      if (!already) {
        await env.RK.put("offline", JSON.stringify({ last_beat: beat }));
        const res = await sendMany(cfg, off.channels, "⚠️ 路由器离线了",
          `已经 ${Math.round((now - beat) / 60000)} 分钟没有收到路由器的心跳\n最后一次：${fmt(beat).full}\n可能断电、断网或服务挂了`, "");
        await addLog(env, "离线告警", "路由器离线", res);
      }
    }
  }
}

// ============================================================
// 发送
// ============================================================

async function sendMany(cfg, ids, title, content, note) {
  const results = [];
  for (const id of ids) {
    results.push(await sendOne(cfg, id, title, content, note));
  }
  return results;
}

async function sendOne(cfg, id, title, content, note) {
  const text = fullText(title, content, note);
  try {
    if (id.startsWith("wecom:")) {
      const name = id.slice(6);
      const app = (cfg.wecom || {})[name];
      if (!app) throw new Error("没有这个企业微信应用的配置");
      try {
        await sendWecomApp(app, text);
        return { id, name: `企业微信·${name}`, ok: true, msg: "" };
      } catch (e) {
        // 方案 2：企业微信应用先试，失败走替补 Webhook
        const fb = cfg.fallback && (cfg.webhooks || {})[cfg.fallback];
        if (!fb) throw e;
        await sendWebhook(fb, title, content, `${note ? note + "\n" : ""}（企业微信·${name} 发送失败：${errText(e)}，改发到这里）`);
        return { id, name: `企业微信·${name} → ${fb.name}`, ok: true, msg: `企业微信失败，已走替补：${errText(e)}` };
      }
    }
    const w = (cfg.webhooks || {})[id];
    if (!w) throw new Error("渠道不存在（可能已删除）");
    if (w.enabled === false) return { id, name: w.name, ok: true, msg: "已停用，跳过" };
    await sendWebhook(w, title, content, note);
    return { id, name: w.name, ok: true, msg: "" };
  } catch (e) {
    return { id, name: id, ok: false, msg: errText(e) };
  }
}

function fullText(title, content, note) {
  return [fmt(Date.now()).full, title, content, note].filter(Boolean).join("\n");
}

async function sendWecomApp(app, text) {
  const t = await (await fetch(`https://qyapi.weixin.qq.com/cgi-bin/gettoken?corpid=${encodeURIComponent(app.corpid)}&corpsecret=${encodeURIComponent(app.secret)}`)).json();
  if (!t.access_token) throw new Error(`获取 token 失败：${t.errmsg || JSON.stringify(t)}`);
  const r = await postJSON(`https://qyapi.weixin.qq.com/cgi-bin/message/send?access_token=${t.access_token}`, {
    touser: app.touser || "@all", msgtype: "text", agentid: app.agentid, text: { content: text },
  });
  if (r.errcode !== 0) throw new Error(`${r.errcode} ${r.errmsg || ""}`);
}

async function sendWebhook(w, title, content, note) {
  const text = fullText(title, content, note);
  let url = w.url;
  switch (w.kind) {
    case "wecom_bot": {
      const r = await postJSON(url, { msgtype: "text", text: { content: text } });
      if (r.errcode !== 0) throw new Error(r.errmsg || JSON.stringify(r));
      return;
    }
    case "dingtalk": {
      if (w.secret) {
        const ts = String(Date.now());
        const sign = await hmacB64(w.secret, `${ts}\n${w.secret}`);
        url += (url.includes("?") ? "&" : "?") + `timestamp=${ts}&sign=${encodeURIComponent(sign)}`;
      }
      const r = await postJSON(url, { msgtype: "text", text: { content: text } });
      if (r.errcode !== 0) throw new Error(r.errmsg || JSON.stringify(r));
      return;
    }
    case "feishu": {
      const body = { msg_type: "text", content: { text } };
      if (w.secret) {
        const ts = Math.floor(Date.now() / 1000);
        body.timestamp = String(ts);
        body.sign = await hmacB64(`${ts}\n${w.secret}`, "");
      }
      const r = await postJSON(url, body);
      const code = r.code ?? r.StatusCode ?? 0;
      if (code !== 0) throw new Error(r.msg || JSON.stringify(r));
      return;
    }
    case "bark": {
      const r = await postJSON(url.replace(/\/+$/, ""), {
        title: title || "路由管家",
        body: [fmt(Date.now()).full, content, note].filter(Boolean).join("\n"),
        group: "路由管家",
      });
      if (r.code !== 200) throw new Error(r.message || JSON.stringify(r));
      return;
    }
    case "serverchan": {
      const resp = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ title: (title || content || "路由管家").slice(0, 32), desp: text }),
      });
      const r = await resp.json().catch(() => ({}));
      if ((r.code ?? 0) !== 0 && (r.errno ?? 0) !== 0) throw new Error(r.message || r.errmsg || JSON.stringify(r));
      return;
    }
    default: {   // custom
      const values = { title: title || "", content: [content, note].filter(Boolean).join("\n"), text, time: fmt(Date.now()).full.slice(0, 19) };
      const headers = w.headers ? JSON.parse(w.headers) : {};
      const u = tpl(url, "url", values);
      let resp;
      if (w.method === "GET") {
        resp = await fetch(u, { headers });
      } else {
        const ctype = w.content_type || "json";
        const def = { json: '{"title":"{title}","content":"{text}"}', form: "title={title}&content={text}", text: "{text}" };
        const body = tpl(w.body || def[ctype], ctype, values);
        if (!Object.keys(headers).some(k => k.toLowerCase() === "content-type")) {
          headers["Content-Type"] = { json: "application/json; charset=utf-8", form: "application/x-www-form-urlencoded; charset=utf-8", text: "text/plain; charset=utf-8" }[ctype];
        }
        resp = await fetch(u, { method: "POST", headers, body });
      }
      if (resp.status < 200 || resp.status >= 300) {
        throw new Error(`HTTP ${resp.status}: ${(await resp.text()).slice(0, 120)}`);
      }
    }
  }
}

// ============================================================
// 小工具
// ============================================================

function tpl(s, mode, values) {
  const esc = v => {
    v = String(v);
    if (mode === "json") return JSON.stringify(v).slice(1, -1);
    if (mode === "form") return encodeURIComponent(v).replace(/%20/g, "+");
    if (mode === "url") return encodeURIComponent(v);
    return v;
  };
  let out = s;
  for (const [k, v] of Object.entries(values)) out = out.split(`{${k}}`).join(esc(v));
  return out;
}

// {日期} {月日} {几号} {时间} {星期} 按计划执行时间替换（t 已经是北京时间的 Date，用 UTC 方法读）
function render(s, t) {
  const p = n => String(n).padStart(2, "0");
  const wd = WEEKDAYS[(t.getUTCDay() + 6) % 7];
  return s.split("{日期}").join(`${t.getUTCFullYear()}-${p(t.getUTCMonth() + 1)}-${p(t.getUTCDate())}`)
    .split("{月日}").join(`${t.getUTCMonth() + 1}月${t.getUTCDate()}日`)
    .split("{几号}").join(String(t.getUTCDate()))
    .split("{时间}").join(`${p(t.getUTCHours())}:${p(t.getUTCMinutes())}`)
    .split("{星期}").join(wd);
}

function local(ms) {
  const t = new Date(ms + TZ_MS);
  const y = t.getUTCFullYear(), m = t.getUTCMonth() + 1, d = t.getUTCDate();
  const p = n => String(n).padStart(2, "0");
  return { y, m, d, date: `${y}-${p(m)}-${p(d)}`, weekday: ((t.getUTCDay() + 6) % 7) + 1 };
}

function fmt(ms) {
  const t = new Date(ms + TZ_MS);
  const p = n => String(n).padStart(2, "0");
  const wd = WEEKDAYS[(t.getUTCDay() + 6) % 7];
  return {
    full: `${t.getUTCFullYear()}-${p(t.getUTCMonth() + 1)}-${p(t.getUTCDate())} ${p(t.getUTCHours())}:${p(t.getUTCMinutes())}:${p(t.getUTCSeconds())} ${wd}`,
  };
}

// 心跳记录：老版本存的是毫秒数字，1.5 起存 {t, every}
async function getBeat(env) {
  const raw = await env.RK.get("beat");
  if (!raw) return { t: 0, every: 300 };
  try {
    const j = JSON.parse(raw);
    if (typeof j === "number") return { t: j, every: 300 };
    return { t: Number(j.t) || 0, every: Number(j.every) || 300 };
  } catch { return { t: Number(raw) || 0, every: 300 }; }
}

async function addLog(env, rule, summary, results) {
  const log = (await env.RK.get("log", "json")) || [];
  log.unshift({ at: fmt(Date.now()).full, rule, summary, results: results.map(r => ({ name: r.name, ok: r.ok, msg: r.msg })) });
  await env.RK.put("log", JSON.stringify(log.slice(0, 30)));
}

async function postJSON(url, body) {
  const resp = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify(body),
  });
  return resp.json().catch(() => ({ errmsg: `HTTP ${resp.status}` }));
}

async function hmacB64(key, msg) {
  const enc = new TextEncoder();
  const k = await crypto.subtle.importKey("raw", enc.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", k, enc.encode(msg));
  return btoa(String.fromCharCode(...new Uint8Array(sig)));
}

function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

function errText(e) {
  return String(e && e.message || e).slice(0, 200);
}

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}
