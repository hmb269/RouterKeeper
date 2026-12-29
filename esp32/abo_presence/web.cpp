// 管理网页 + JSON 接口 + 网页升级固件
#include "app.h"
#include "HomeSpan.h"
#include "webui.h"
#include <WiFi.h>
#include <WebServer.h>
#include <Update.h>
#include <ArduinoJson.h>
#include <Preferences.h>

static WebServer server(80);
static bool started = false;
static bool otaAuthOk = false;
static char pendingCmd = 0;          // 'U' 解除配对 / 'X' 清 Wi-Fi，在回复发出后执行
static uint32_t pendingAt = 0;

static bool auth() {
  if (cfg.s.webPass.length() == 0) return true;
  if (server.authenticate("admin", cfg.s.webPass.c_str())) return true;
  server.requestAuthentication(BASIC_AUTH, "abo-presence");
  return false;
}

static void reply(bool ok, const String& msg = "", bool reboot = false) {
  JsonDocument d;
  d["ok"] = ok;
  if (msg.length()) d["msg"] = msg;
  if (reboot) d["reboot"] = true;
  String s; serializeJson(d, s);
  server.send(ok ? 200 : 400, "application/json", s);
}

static bool body(JsonDocument& d) {
  if (deserializeJson(d, server.arg("plain"))) { reply(false, "请求格式不对"); return false; }
  return true;
}

static void fmtCode(char* out) {
  const char* c = HK_PAIR_CODE;
  sprintf(out, "%.3s-%.2s-%.3s", c, c + 3, c + 5);
}

static void hState() {
  if (!auth()) return;
  uint32_t now = millis();
  JsonDocument d;
  d["v"]      = FW_VERSION;
  d["node"]   = nodeId;
  d["up"]     = now / 1000;
  d["heap"]   = ESP.getFreeHeap();
  d["psram"]  = ESP.getFreePsram();
  d["ip"]     = WiFi.localIP().toString();
  d["wrssi"]  = WiFi.RSSI();
  d["adv"]    = bleAdvCount();
  d["rpa"]    = bleRpaCount();
  d["hit"]    = bleHitCount();
  d["maxdev"] = MAX_DEVICES;
  d["rst"]    = resetReasonText();
  d["drops"]  = wifiDropCount;
  d["reason"] = wifiLastReason;
  d["kicks"]  = netKickCount;
  d["anyone"] = hkAnyone;
  d["xiaoai"] = cfg.s.xiaoai;
  {
    JsonObject sun = d["sun"].to<JsonObject>();
    sun["ok"] = sunReady(); sun["rise"] = sunRiseMin(); sun["set"] = sunSetMin(); sun["now"] = sunReady() ? nowMin() : -1;
    sun["lat"] = cfg.s.lat; sun["lon"] = cfg.s.lon;
  }
  {
    JsonObject a = d["air"].to<JsonObject>();
    a["on"] = airData.on; a["age"] = airData.ms ? (int32_t)((now - airData.ms) / 1000) : -1;
  }
  JsonObject m = d["mqtt"].to<JsonObject>();
  m["on"] = mqttConnected(); m["host"] = cfg.s.mqttHost;
  JsonObject hk = d["hk"].to<JsonObject>();
  char code[16]; fmtCode(code);
  hk["paired"] = hkPaired(); hk["code"] = code;
  JsonObject e = d["enroll"].to<JsonObject>();
  e["on"] = bleEnrolling(); e["left"] = bleEnrollRemainSec(); e["person"] = bleEnrollPerson();
  e["type"] = typeName(bleEnrollType()); e["result"] = bleEnrollResult();

  JsonArray pa = d["people"].to<JsonArray>();
  for (auto& p : cfg.people) {
    JsonObject o = pa.add<JsonObject>();
    o["id"] = p.id; o["name"] = p.name; o["rule"] = p.rule; o["main"] = p.main; o["home"] = perRt[p.id].home;
  }
  JsonArray da = d["devices"].to<JsonArray>();
  for (auto& x : cfg.devices) {
    JsonObject o = da.add<JsonObject>();
    uint32_t last = devRt[x.id].lastBleMs;
    o["id"] = x.id; o["person"] = x.person; o["name"] = x.name; o["type"] = typeName(x.type); o["ip"] = x.ip;
    o["age"]  = last ? ((int32_t)(now - last) > 0 ? (int32_t)(now - last) / 1000 : 0) : -1;
    o["rssi"] = devRt[x.id].rssi;
    if (devRt[x.id].wifiUpdMs && (int32_t)(now - devRt[x.id].wifiUpdMs) < (int32_t)WIFI_STALE_MS) o["wifi"] = devRt[x.id].wifiOnline;
    else o["wifi"] = nullptr;
    o["here"] = devicePresent(x, now);
    o["zone"] = devZone[x.id];
    {
      const DevRuntime& r = devRt[x.id];
      uint32_t g = r.gapCur > r.gapPrev ? r.gapCur : r.gapPrev;
      o["gap"]  = last ? (float)((g + 50) / 100) / 10.0f : -1;     // 最近 5~10 分钟最长多久没收到（秒）
      uint32_t span = r.gapStart ? (now - r.gapStart) : 0;
      float mins = (r.hitsPrev ? 5.0f : 0.0f) + span / 60000.0f;
      o["rate"] = mins > 0.2f ? (float)((int)((r.hitsPrev + r.hitsCur) / mins * 10)) / 10.0f : 0;   // 每分钟收到几次
    }
  }
  JsonArray za = d["zones"].to<JsonArray>();
  for (auto& z : cfg.zones) {
    JsonObject o = za.add<JsonObject>();
    o["id"] = z.id; o["name"] = z.name; o["hi"] = z.rmax; o["lo"] = z.rmin; o["occ"] = hkZoneOcc[z.id];
  }
  JsonArray sa = d["sensors"].to<JsonArray>();
  for (auto& v : cfg.sensors) {
    JsonObject o = sa.add<JsonObject>();
    o["id"] = v.id; o["name"] = v.name; o["mode"] = v.mode; o["on_delay"] = v.onDelay; o["off_delay"] = v.offDelay;
    o["trig"] = v.trig; o["pulse"] = v.pulse;
    o["state"] = hkSensor[v.id]; o["raw"] = sensorRaw(v);
    JsonArray ca = o["conds"].to<JsonArray>();
    for (auto& c : v.conds) {
      JsonObject co = ca.add<JsonObject>();
      co["kind"] = c.kind; co["target"] = c.target; co["zone"] = c.zone; co["neg"] = c.neg;
      if (c.kind == C_SUN) { co["a"] = c.a; co["b"] = c.b; }
    }
  }
  JsonArray va = d["virtual"].to<JsonArray>();
  for (auto& v : cfg.vdevs) {
    JsonObject o = va.add<JsonObject>();
    o["id"] = v.id; o["name"] = v.name; o["type"] = vTypeName(v.type); o["auto_off"] = v.autoOff;
    o["persist"] = v.persist; o["on"] = vState[v.id];
  }
  JsonArray ma = d["mi"].to<JsonArray>();
  for (auto& m : cfg.mis) {
    JsonObject o = ma.add<JsonObject>();
    o["id"] = m.id; o["name"] = m.name; o["mac"] = macToStr(m.mac); o["door"] = m.door;
    o["st"] = miState[m.id]; o["bat"] = miBat[m.id]; o["oid"] = miLastOid[m.id];
    o["seen"] = miLastMs[m.id] ? (int32_t)((millis() - miLastMs[m.id]) / 1000) : -1;
    o["chg"] = miChangeMs[m.id] ? (int32_t)((millis() - miChangeMs[m.id]) / 1000) : -1;
  }
  d["mife"] = miFe95; d["mitry"] = miTry;
  JsonArray msa = d["miseen"].to<JsonArray>();
  for (uint8_t k = 0; k < miSeenCnt; k++) {
    const MiSeen& x = miSeen[k];
    JsonObject o = msa.add<JsonObject>();
    char b[18];
    snprintf(b, sizeof(b), "%02X:%02X:%02X:%02X:%02X:%02X", x.addr[5], x.addr[4], x.addr[3], x.addr[2], x.addr[1], x.addr[0]);
    o["a"] = b; o["pid"] = x.pid; o["fc"] = (x.fcHi << 8) | x.fcLo; o["rssi"] = x.rssi;
    o["n"] = x.n; o["enc"] = x.enc; o["fail"] = x.fail;
    o["ago"] = (int32_t)((millis() - x.lastMs) / 1000);
  }
  JsonObject s = d["s"].to<JsonObject>();
  s["away"] = cfg.s.awaySec; s["hold"] = cfg.s.holdSec;
  s["door"] = cfg.s.doorVid; s["dw"] = cfg.s.doorWin; s["dm"] = cfg.s.doorMax;
  s["dago"] = lastDoorMs ? (int32_t)((millis() - lastDoorMs) / 1000) : -1;
  s["rssi"] = cfg.s.rssiMin; s["zh"] = cfg.s.zoneHold; s["zs"] = cfg.s.zoneStale; s["scan"] = cfg.s.scanMode; s["mh"] = cfg.s.mqttHost; s["mp"] = cfg.s.mqttPort;
  s["mu"] = cfg.s.mqttUser; s["mwset"] = cfg.s.mqttPass.length() > 0; s["pre"] = cfg.s.prefix;
  s["lp"] = cfg.s.ledPin; s["lb"] = cfg.s.ledBright; s["wpset"] = cfg.s.webPass.length() > 0;

  String out; serializeJson(d, out);
  server.send(200, "application/json", out);
}

// 删掉成员 / 设备后，把自定义传感器里引用它们的条件也去掉
static void pruneConds() {
  for (auto& v : cfg.sensors)
    for (size_t j = 0; j < v.conds.size();) {
      Cond& c = v.conds[j];
      bool bad = ((c.kind == C_DEV_HERE || c.kind == C_DEV_ZONE) && !findDevice(c.target)) ||
                 ((c.kind == C_PERSON_HOME || c.kind == C_PERSON_ZONE) && !findPerson(c.target)) ||
                 (c.kind == C_VIRTUAL && !findVirtual(c.target));
      if (bad) v.conds.erase(v.conds.begin() + j); else j++;
    }
}

static uint8_t allocPersonId() {
  for (int tries = 0; tries < 255; tries++) {
    uint8_t id = cfg.nextPid++;
    if (cfg.nextPid == 0 || cfg.nextPid >= 60) cfg.nextPid = 1;     // aid = 100 + id*2，控制在合理范围
    if (id != 0 && id < 60 && !findPerson(id)) return id;
  }
  return 0;
}

static void hPerson() {
  if (!auth()) return;
  JsonDocument d; if (!body(d)) return;
  uint8_t id = d["id"] | 0;
  String name = d["name"] | "";
  name.trim();
  uint8_t rule = constrain((int)(d["rule"] | 0), 0, 2);
  uint8_t mainDev = d["main"] | 0;
  if (!name.length()) return reply(false, "名字不能为空");
  if (id) {
    Person* p = findPerson(id);
    if (!p) return reply(false, "成员不存在");
    if (rule == RULE_DEV) {
      Device* m = findDevice(mainDev);
      if (!m || m->person != id) return reply(false, "选的设备不是这个人的");
      p->main = mainDev;
    }
    p->name = name; p->rule = rule;
    cfgSave();
    mqttPublishPerson(*p);
    return reply(true, "已保存");
  }
  if (cfg.people.size() >= MAX_PEOPLE) return reply(false, "成员已满");
  Person p; p.id = allocPersonId(); p.name = name; p.rule = rule == RULE_ANY ? RULE_ANY : RULE_WATCH;
  if (!p.id) return reply(false, "成员编号用完了");
  cfg.people.push_back(p);
  cfgSave();
  scheduleReboot(1500);
  reply(true, "已添加，设备重启中…", true);
}

// 调整显示顺序：给出 id 列表，按这个顺序排，没列到的放后面
static void hOrder() {
  if (!auth()) return;
  JsonDocument d; if (!body(d)) return;
  if (d["people"].is<JsonArray>()) {
    std::vector<Person> out;
    for (JsonVariant v : d["people"].as<JsonArray>())
      for (auto& p : cfg.people) if (p.id == (uint8_t)(v | 0)) { out.push_back(p); break; }
    for (auto& p : cfg.people) {
      bool in = false; for (auto& q : out) if (q.id == p.id) in = true;
      if (!in) out.push_back(p);
    }
    cfg.people = out;
  }
  if (d["devices"].is<JsonArray>()) {
    std::vector<Device> out;
    for (JsonVariant v : d["devices"].as<JsonArray>())
      for (auto& x : cfg.devices) if (x.id == (uint8_t)(v | 0)) { out.push_back(x); break; }
    for (auto& x : cfg.devices) {
      bool in = false; for (auto& q : out) if (q.id == x.id) in = true;
      if (!in) out.push_back(x);
    }
    cfg.devices = out;
  }
  cfgSave();
  reply(true, "顺序已保存");
}

static void hPersonDel() {
  if (!auth()) return;
  JsonDocument d; if (!body(d)) return;
  uint8_t id = d["id"] | 0;
  if (!findPerson(id)) return reply(false, "成员不存在");
  for (size_t i = 0; i < cfg.devices.size();) {
    if (cfg.devices[i].person == id) cfg.devices.erase(cfg.devices.begin() + i); else i++;
  }
  for (size_t i = 0; i < cfg.people.size(); i++) if (cfg.people[i].id == id) { cfg.people.erase(cfg.people.begin() + i); break; }
  pruneConds();
  cfgSave();
  mqttClearPerson(id);
  mqttPublishDevices();
  scheduleReboot(1500);
  reply(true, "已删除，设备重启中…", true);
}

static void hDevice() {
  if (!auth()) return;
  JsonDocument d; if (!body(d)) return;
  uint8_t id = d["id"] | 0;
  uint8_t person = d["person"] | 0;
  if (!findPerson(person)) return reply(false, "成员不存在");
  String name = d["name"] | "";
  name.trim();
  String ip = d["ip"] | "";
  ip.trim();
  uint8_t type = typeFromName(d["type"] | "watch");

  if (id) {
    Device* x = findDevice(id);
    if (!x) return reply(false, "设备不存在");
    if (name.length()) x->name = name;
    x->person = person; x->type = type; x->ip = ip;
    cfgSave();
    mqttPublishDevices();
    hkAddDevice(id);
    return reply(true, "已保存");
  }
  if (cfg.devices.size() >= MAX_DEVICES) return reply(false, "设备已满");
  Device x;
  if (!parseIrk(d["irk"] | "", x.irk)) return reply(false, "IRK 格式不对：要 32 位十六进制或 base64");
  for (auto& o : cfg.devices) if (memcmp(o.irk, x.irk, 16) == 0) return reply(false, "这个 IRK 已经录过了");
  x.id = 0;
  for (int tries = 0; tries < 255 && !x.id; tries++) {
    uint8_t c = cfg.nextDid++;
    if (cfg.nextDid == 0 || cfg.nextDid == 255) cfg.nextDid = 1;
    if (c && c != 255 && !findDevice(c)) x.id = c;
  }
  if (!x.id) return reply(false, "设备编号用完了");
  x.person = person; x.type = type; x.ip = ip; x.orderKnown = false;
  x.name = name.length() ? name : String(type == DEV_WATCH ? "手表" : type == DEV_PHONE ? "手机" : "设备");
  cfg.devices.push_back(x);
  cfgSave();
  bleRebuildIrks();
  mqttPublishDevices();
  hkAddDevice(x.id);
  reply(true, "已添加");
}

static void hDeviceDel() {
  if (!auth()) return;
  JsonDocument d; if (!body(d)) return;
  uint8_t id = d["id"] | 0;
  for (size_t i = 0; i < cfg.devices.size(); i++) {
    if (cfg.devices[i].id == id) {
      cfg.devices.erase(cfg.devices.begin() + i);
      devRt[id] = DevRuntime();
      devZone[id] = 0;
      pruneConds();
      cfgSave();
      bleRebuildIrks();
      mqttPublishDevices();
      hkRemoveDevice(id);
      return reply(true, "已删除");
    }
  }
  reply(false, "设备不存在");
}

static void hEnroll() {
  if (!auth()) return;
  JsonDocument d; if (!body(d)) return;
  bool ok = bleStartEnroll(d["person"] | 0, typeFromName(d["type"] | "watch"), d["name"] | "");
  if (ok) reply(true); else reply(false, bleEnrollResult().length() ? bleEnrollResult() : String("现在不能录入"));
}

static void hEnrollCancel() { if (!auth()) return; bleCancelEnroll(); reply(true); }

static void hSettings() {
  if (!auth()) return;
  JsonDocument d; if (!body(d)) return;
  bool mqttChanged = false;
  if (d["away"].is<int>()) cfg.s.awaySec = constrain((int)d["away"], 0, 3600);
  if (d["hold"].is<int>()) cfg.s.holdSec = constrain((int)d["hold"], 0, 7200);
  if (d["door"].is<int>()) cfg.s.doorVid = constrain((int)d["door"], 0, 255);
  if (d["dw"].is<int>()) cfg.s.doorWin = constrain((int)d["dw"], 60, 3600);
  if (d["dm"].is<int>()) cfg.s.doorMax = constrain((int)d["dm"], 0, 43200);
  if (d["zh"].is<int>()) cfg.s.zoneHold = constrain((int)d["zh"], 0, 600);
  if (d["zs"].is<int>()) cfg.s.zoneStale = constrain((int)d["zs"], 5, 600);
  bool scanChanged = false;
  if (d["scan"].is<int>()) { uint8_t v = constrain((int)d["scan"], 0, 2); if (v != cfg.s.scanMode) { cfg.s.scanMode = v; scanChanged = true; } }
  if (d["rssi"].is<int>()) cfg.s.rssiMin = constrain((int)d["rssi"], -110, -30);
  if (d["mh"].is<const char*>()) { String v = d["mh"].as<String>(); v.trim(); if (v != cfg.s.mqttHost) { cfg.s.mqttHost = v; mqttChanged = true; } }
  if (d["mp"].is<int>()) { uint16_t v = constrain((int)d["mp"], 1, 65535); if (v != cfg.s.mqttPort) { cfg.s.mqttPort = v; mqttChanged = true; } }
  if (d["mu"].is<const char*>()) { String v = d["mu"].as<String>(); if (v != cfg.s.mqttUser) { cfg.s.mqttUser = v; mqttChanged = true; } }
  if (d["mw"].is<const char*>()) { cfg.s.mqttPass = d["mw"].as<String>(); mqttChanged = true; }
  if (d["pre"].is<const char*>()) { String v = d["pre"].as<String>(); v.trim(); while (v.endsWith("/")) v.remove(v.length() - 1); if (v.length() && v != cfg.s.prefix) { cfg.s.prefix = v; mqttChanged = true; } }
  bool ledPinChanged = false;
  if (d["lb"].is<int>()) cfg.s.ledBright = constrain((int)d["lb"], 0, 100);
  if (d["lp"].is<int>()) { uint8_t v = constrain((int)d["lp"], 0, 48); if (v != cfg.s.ledPin) { cfg.s.ledPin = v; ledPinChanged = true; } }
  if (d["wp"].is<const char*>()) cfg.s.webPass = d["wp"].as<String>();
  if (d["lat"].is<float>() || d["lat"].is<int>()) cfg.s.lat = constrain(d["lat"].as<float>(), -66.0f, 66.0f);
  if (d["lon"].is<float>() || d["lon"].is<int>()) cfg.s.lon = constrain(d["lon"].as<float>(), -180.0f, 180.0f);
  cfgSave();
  if (scanChanged) bleApplyScan();
  if (mqttChanged) mqttReconnectNow();
  if (ledPinChanged) { scheduleReboot(1500); return reply(true, "已保存，换了指示灯引脚，重启中…", true); }
  reply(true, "已保存");
}

static void hXiaoai() {
  if (!auth()) return;
  JsonDocument d; if (!body(d)) return;
  setXiaoai(d["on"] | true, "网页");
  reply(true);
}

// ---------- 区域 ----------
static void hZone() {
  if (!auth()) return;
  JsonDocument d; if (!body(d)) return;
  uint8_t id = d["id"] | 0;
  String name = d["name"] | ""; name.trim();
  if (!name.length()) return reply(false, "名字不能为空");
  int hi = d["hi"] | -40, lo = d["lo"] | -60;
  if (hi < lo) { int t = hi; hi = lo; lo = t; }
  hi = constrain(hi, -120, 0); lo = constrain(lo, -120, 0);
  Zone* z = id ? findZone(id) : nullptr;
  if (id && !z) return reply(false, "区域不存在");
  if (!z) {
    if (cfg.zones.size() >= MAX_ZONES) return reply(false, "区域最多 " + String(MAX_ZONES) + " 个");
    Zone nz; nz.id = 0;
    for (int tries = 0; tries < 255 && !nz.id; tries++) {
      uint8_t c = cfg.nextZid++;
      if (cfg.nextZid == 0 || cfg.nextZid > 200) cfg.nextZid = 1;
      if (c && c <= 200 && !findZone(c)) nz.id = c;
    }
    if (!nz.id) return reply(false, "区域编号用完了");
    cfg.zones.push_back(nz);
    z = &cfg.zones.back();
  }
  z->name = name; z->rmax = hi; z->rmin = lo;
  if (d["index"].is<int>()) {                  // 调整顺序：重叠时排前面的优先
    int to = constrain((int)d["index"], 0, (int)cfg.zones.size() - 1);
    Zone copy = *z;
    for (size_t i = 0; i < cfg.zones.size(); i++) if (cfg.zones[i].id == copy.id) { cfg.zones.erase(cfg.zones.begin() + i); break; }
    cfg.zones.insert(cfg.zones.begin() + to, copy);
    z = findZone(copy.id);
  }
  uint8_t zid = z->id;
  cfgSave();
  hkAddZone(zid);
  reply(true, "已保存");
}

static void hZoneDel() {
  if (!auth()) return;
  JsonDocument d; if (!body(d)) return;
  uint8_t id = d["id"] | 0;
  for (size_t i = 0; i < cfg.zones.size(); i++) {
    if (cfg.zones[i].id == id) {
      cfg.zones.erase(cfg.zones.begin() + i);
      for (auto& v : cfg.sensors)
        for (size_t j = 0; j < v.conds.size();) {
          Cond& c = v.conds[j];
          if ((c.kind == C_DEV_ZONE || c.kind == C_PERSON_ZONE || c.kind == C_ZONE_OCC) && c.zone == id) v.conds.erase(v.conds.begin() + j); else j++;
        }
      for (int k = 0; k < 256; k++) if (devZone[k] == id) devZone[k] = 0;
      hkZoneOcc[id] = false;
      cfgSave();
      hkRemoveZone(id);
      return reply(true, "已删除");
    }
  }
  reply(false, "区域不存在");
}

// ---------- 自定义传感器 ----------
static void hSensor() {
  if (!auth()) return;
  JsonDocument d; if (!body(d)) return;
  uint8_t id = d["id"] | 0;
  String name = d["name"] | ""; name.trim();
  if (!name.length()) return reply(false, "名字不能为空");
  std::vector<Cond> conds;
  for (JsonObject co : d["conds"].as<JsonArray>()) {
    Cond c;
    c.kind = co["kind"] | 0; c.target = co["target"] | 0; c.zone = co["zone"] | 0; c.neg = co["neg"] | false;
    c.a = constrain((int)(co["a"] | 0), -240, 240); c.b = constrain((int)(co["b"] | 0), -240, 240);
    if ((c.kind < C_DEV_HERE || c.kind > C_VIRTUAL) && c.kind != C_SUN) return reply(false, "条件类型不对");
    if (c.kind == C_VIRTUAL && !findVirtual(c.target)) return reply(false, "条件里的虚拟设备不存在");
    if ((c.kind == C_DEV_HERE || c.kind == C_DEV_ZONE) && !findDevice(c.target)) return reply(false, "条件里的设备不存在");
    if ((c.kind == C_PERSON_HOME || c.kind == C_PERSON_ZONE) && !findPerson(c.target)) return reply(false, "条件里的成员不存在");
    if ((c.kind == C_DEV_ZONE || c.kind == C_PERSON_ZONE || c.kind == C_ZONE_OCC) && !findZone(c.zone)) return reply(false, "条件里的区域不存在");
    conds.push_back(c);
  }
  if (conds.empty()) return reply(false, "至少要一个条件");
  if (conds.size() > MAX_CONDS) return reply(false, "条件最多 " + String(MAX_CONDS) + " 个");
  VSensor* v = id ? findSensor(id) : nullptr;
  if (id && !v) return reply(false, "传感器不存在");
  if (!v) {
    if (cfg.sensors.size() >= MAX_SENSORS) return reply(false, "自定义传感器最多 " + String(MAX_SENSORS) + " 个");
    VSensor nv; nv.id = 0;
    for (int tries = 0; tries < 255 && !nv.id; tries++) {
      uint8_t c = cfg.nextSid++;
      if (cfg.nextSid == 0 || cfg.nextSid > 200) cfg.nextSid = 1;
      if (c && c <= 200 && !findSensor(c)) nv.id = c;
    }
    if (!nv.id) return reply(false, "传感器编号用完了");
    cfg.sensors.push_back(nv);
    v = &cfg.sensors.back();
  }
  v->name = name;
  v->mode = (d["mode"] | 0) ? 1 : 0;
  v->onDelay = constrain((int)(d["on_delay"] | 0), 0, 3600);
  v->offDelay = constrain((int)(d["off_delay"] | 0), 0, 3600);
  if (!d["trig"].isNull())  v->trig  = constrain((int)(d["trig"] | 0), 0, 3);      // 网页版编辑不带这两项，保留原来的
  if (!d["pulse"].isNull()) v->pulse = constrain((int)(d["pulse"] | 10), 1, 600);
  v->conds = conds;
  uint8_t sid = v->id;
  sensorReset(sid);
  cfgSave();
  hkAddSensor(sid);
  reply(true, "已保存");
}

static void hSensorDel() {
  if (!auth()) return;
  JsonDocument d; if (!body(d)) return;
  uint8_t id = d["id"] | 0;
  for (size_t i = 0; i < cfg.sensors.size(); i++) {
    if (cfg.sensors[i].id == id) {
      cfg.sensors.erase(cfg.sensors.begin() + i);
      hkSensor[id] = false;
      sensorReset(id);
      cfgSave();
      hkRemoveSensor(id);
      return reply(true, "已删除");
    }
  }
  reply(false, "传感器不存在");
}

// ---------- 虚拟设备 ----------
static void hVirtual() {
  if (!auth()) return;
  JsonDocument d; if (!body(d)) return;
  uint8_t id = d["id"] | 0;
  String name = d["name"] | ""; name.trim();
  if (!name.length()) return reply(false, "名字不能为空");
  uint8_t type = vTypeFromName(d["type"] | "switch");
  VDev* v = id ? findVirtual(id) : nullptr;
  if (id && !v) return reply(false, "设备不存在");
  if (!v) {
    if (cfg.vdevs.size() >= MAX_VIRTUAL) return reply(false, "虚拟设备最多 " + String(MAX_VIRTUAL) + " 个");
    VDev nv; nv.id = 0;
    for (int tries = 0; tries < 255 && !nv.id; tries++) {
      uint8_t c = cfg.nextVid++;
      if (cfg.nextVid == 0 || cfg.nextVid > 200) cfg.nextVid = 1;
      if (c && c <= 200 && !findVirtual(c)) nv.id = c;
    }
    if (!nv.id) return reply(false, "编号用完了");
    cfg.vdevs.push_back(nv);
    v = &cfg.vdevs.back();
  }
  bool typeChanged = v->type != type;
  v->name = name;
  v->type = type;
  v->autoOff = constrain((int)(d["auto_off"] | 0), 0, 65535);
  v->persist = d["persist"] | true;
  uint8_t vid = v->id;
  if (typeChanged) vState[vid] = false;
  cfgSave();
  hkAddVirtual(vid);
  mqttPublishVirtual(vid);
  reply(true, "已保存");
}

// 米家门窗传感器：新增 / 修改（mac + bindkey + 名字 + 是否当大门门磁）
static void hMi() {
  if (!auth()) return;
  JsonDocument d; if (!body(d)) return;
  uint8_t id = d["id"] | 0;
  String name = d["name"] | ""; name.trim();
  if (!name.length()) name = "门窗传感器";
  MiDev* m = id ? findMi(id) : nullptr;
  if (id && !m) return reply(false, "设备不存在");
  uint8_t mac[6], key[16];
  bool hasMac = parseMac(d["mac"] | "", mac);
  bool hasKey = parseIrk(d["key"] | "", key);
  if (!m) {
    // 没有蓝牙地址也能加：先记 00:00:..，等它发广播时用 bindkey 认出来
    if (!hasMac) {
      String ms = d["mac"] | "";
      if (ms.length()) return reply(false, "蓝牙地址不对");
      memset(mac, 0, 6);
    }
    if (!hasKey) return reply(false, "bindkey 不对（要 32 位十六进制）");
    static const uint8_t z[6] = {0, 0, 0, 0, 0, 0};
    for (auto& x : cfg.mis) {
      if (memcmp(x.key, key, 16) == 0 || (memcmp(mac, z, 6) != 0 && memcmp(x.mac, mac, 6) == 0)) { m = &x; break; }
    }
  }
  if (!m) {
    if (cfg.mis.size() >= MAX_MI) return reply(false, "米家门窗传感器最多 " + String(MAX_MI) + " 个");
    MiDev nm; nm.id = 0;
    for (int tries = 0; tries < 255 && !nm.id; tries++) {
      uint8_t c = cfg.nextMid++;
      if (cfg.nextMid == 0 || cfg.nextMid > 200) cfg.nextMid = 1;
      if (c && c <= 200 && !findMi(c)) nm.id = c;
    }
    if (!nm.id) return reply(false, "编号用完了");
    cfg.mis.push_back(nm);
    m = &cfg.mis.back();
  }
  m->name = name;
  if (hasMac) memcpy(m->mac, mac, 6);   // 没给地址（等着认）的不动它，免得把认出来的地址清掉
  if (hasKey) memcpy(m->key, key, 16);
  if (d["door"].is<bool>()) m->door = d["door"];
  uint8_t mid = m->id;
  cfgSave();
  miRebuild();
  hkAddMi(mid);
  static const uint8_t z0[6] = {0, 0, 0, 0, 0, 0};
  reply(true, memcmp(m->mac, z0, 6) == 0 ? "已添加：开关一下门窗，ESP32 会自动认出它" : "已保存");
}

static void hMiDel() {
  if (!auth()) return;
  JsonDocument d; if (!body(d)) return;
  uint8_t id = d["id"] | 0;
  for (size_t i = 0; i < cfg.mis.size(); i++) {
    if (cfg.mis[i].id == id) {
      cfg.mis.erase(cfg.mis.begin() + i);
      miState[id] = -1; hkMiOpen[id] = false;
      cfgSave();
      miRebuild();
      hkRemoveMi(id);
      return reply(true, "已删除");
    }
  }
  reply(false, "设备不存在");
}

static void hVirtualDel() {
  if (!auth()) return;
  JsonDocument d; if (!body(d)) return;
  uint8_t id = d["id"] | 0;
  for (size_t i = 0; i < cfg.vdevs.size(); i++) {
    if (cfg.vdevs[i].id == id) {
      cfg.vdevs.erase(cfg.vdevs.begin() + i);
      vState[id] = false;
      pruneConds();
      cfgSave();
      hkRemoveVirtual(id);
      return reply(true, "已删除");
    }
  }
  reply(false, "设备不存在");
}

static void hVirtualSet() {
  if (!auth()) return;
  JsonDocument d; if (!body(d)) return;
  uint8_t id = d["id"] | 0;
  VDev* v = findVirtual(id);
  if (!v) return reply(false, "设备不存在");
  if (v->type == V_BUTTON) { virtPress(id, d["press"] | 0); return reply(true, "已按下"); }
  bool on = d["toggle"] | false ? !vState[id] : (bool)(d["on"] | false);
  virtSet(id, on, "路由管家");
  reply(true, on ? "已打开" : "已关闭");
}

// ---------- 大金空气：路由器定时发读数过来 ----------
static float airNum(JsonDocument& d, const char* k) { return d[k].is<float>() ? d[k].as<float>() : NAN; }

static void hAir() {
  if (!auth()) return;
  JsonDocument d; if (!body(d)) return;
  if (!(d["on"] | true)) { hkAirSet(false); return reply(true, "已从苹果家庭移除"); }
  airData.co2 = airNum(d, "co2"); airData.pm25 = airNum(d, "pm25");
  airData.temp = airNum(d, "temp"); airData.hum = airNum(d, "hum");
  airData.ms = millis() | 1;
  hkAirSet(true);
  reply(true);
}

// ---------- 备份 / 恢复（含 IRK，换板子时用） ----------
static void hBackup() {
  if (!auth()) return;
  server.send(200, "application/json", cfgToJson(true));
}

static void hRestore() {
  if (!auth()) return;
  JsonDocument d; if (!body(d)) return;
  String json;
  if (d["backup"].is<JsonObject>()) serializeJson(d["backup"], json);
  else if (d["backup"].is<const char*>()) json = d["backup"].as<String>();
  else return reply(false, "没有备份内容");
  Config c;
  if (!cfgFromJson(json, c)) return reply(false, "备份格式不对");
  bool keepNet = d["keep_net"] | true;           // 默认保留这块板子自己的 MQTT 设置
  if (keepNet) {
    c.s.mqttHost = cfg.s.mqttHost; c.s.mqttPort = cfg.s.mqttPort;
    c.s.mqttUser = cfg.s.mqttUser; c.s.mqttPass = cfg.s.mqttPass;
    c.s.ledPin = cfg.s.ledPin; c.s.webPass = cfg.s.webPass;
  }
  cfg = c;
  cfgSave();
  Preferences pr; pr.begin("abo", false); pr.remove("home"); pr.end();
  scheduleReboot(1500);
  reply(true, "已恢复 " + String(cfg.people.size()) + " 个成员、" + String(cfg.devices.size()) + " 台设备，重启中…", true);
}


// ---------- 体脂秤：手机来领体重 ----------
void scaleFrames(JsonArray a);
static String personName(uint8_t id) { Person* p = findPerson(id); return p ? p->name : String(""); }

static void hScale() {
  if (!auth()) return;
  uint32_t now = millis();
  JsonDocument d;
  d["now"] = sunReady() ? (long)time(nullptr) : 0;
  d["ip"] = WiFi.localIP().toString();
  uint32_t ago; float kg = scaleLiveKg(ago);
  d["pkts"] = scalePktCount();
  if (ago != 0xFFFFFFFF) { d["live"] = kg; d["liveAgo"] = ago / 1000; }
  JsonArray pa = d["people"].to<JsonArray>();
  for (auto& p : cfg.people) {
    JsonObject o = pa.add<JsonObject>();
    o["id"] = p.id; o["name"] = p.name; o["home"] = perRt[p.id].home;
  }
  scaleFrames(d["frames"].to<JsonArray>());
  JsonArray a = d["items"].to<JsonArray>();
  for (auto& r : scaleRecs()) {
    JsonObject o = a.add<JsonObject>();
    o["id"] = r.id;
    o["kg"] = r.raw / 100.0;
    o["ago"] = (now - r.ms) / 1000;
    o["t"] = (long)r.t;
    o["owner"] = personName(r.owner);
    JsonArray h = o["home"].to<JsonArray>();
    for (uint8_t id : r.home) h.add(personName(id));
    o["claimedBy"] = r.claimedBy;
  }
  String s; serializeJson(d, s);
  server.send(200, "application/json", s);
}

// {"id":3,"who":"阿波"}：只有一个人在家时只能他领；两个人都在家谁先领算谁的
static void hScaleClaim() {
  if (!auth()) return;
  JsonDocument d; if (!body(d)) return;
  ScaleRec* r = scaleFind(d["id"] | 0);
  String who = d["who"] | ""; who.trim();
  if (!r) { reply(false, "这次称重已经没有了"); return; }
  if (who.length() == 0) { reply(false, "没说是谁"); return; }
  if (r->claimedBy.length()) {
    if (r->claimedBy == who) reply(true, "已经是你的了");
    else reply(false, "已经被" + r->claimedBy + "领走了");
    return;
  }
  String owner = personName(r->owner);
  if (owner.length() && owner != who) { reply(false, "称的时候只有" + owner + "在家"); return; }
  r->claimedBy = who;
  Serial.printf("[体重] %.2f kg 归 %s\n", r->raw / 100.0, who.c_str());
  reply(true);
}

// 删一条 {"id":3}，或者全部 {"all":true}
static void hScaleDel() {
  if (!auth()) return;
  JsonDocument d; if (!body(d)) return;
  if (d["all"] | false) { scaleClear(); reply(true); return; }
  reply(scaleDelete(d["id"] | 0));
}

// 领错了还回去：{"id":3,"who":"阿波"}
static void hScaleRelease() {
  if (!auth()) return;
  JsonDocument d; if (!body(d)) return;
  ScaleRec* r = scaleFind(d["id"] | 0);
  String who = d["who"] | "";
  if (!r) { reply(false, "这次称重已经没有了"); return; }
  if (r->claimedBy == who) { r->claimedBy = ""; r->owner = 0; }
  reply(true);
}

static void hRestart()   { if (!auth()) return; reply(true, "重启中…"); scheduleReboot(800); }
static void hUnpair()    { if (!auth()) return; reply(true, "已解除，请在家庭 App 里重新添加"); pendingCmd = 'U'; pendingAt = millis() + 500; }
static void hWifiReset() { if (!auth()) return; reply(true, "已清除 Wi-Fi，请连热点 ABO-Setup 重新配网"); pendingCmd = 'X'; pendingAt = millis() + 800; }

static void hUpdateDone() {
  if (!otaAuthOk) { if (!auth()) return; }
  bool ok = !Update.hasError() && otaAuthOk;
  server.send(200, "application/json", ok ? "{\"ok\":true}" : "{\"ok\":false}");
  scheduleReboot(1000);
}

static void hUpdateUpload() {
  HTTPUpload& up = server.upload();
  if (up.status == UPLOAD_FILE_START) {
    otaAuthOk = cfg.s.webPass.length() == 0 || server.authenticate("admin", cfg.s.webPass.c_str());
    if (!otaAuthOk) return;
    Serial.printf("[升级] 开始：%s\n", up.filename.c_str());
    bleStopAll();
    if (!Update.begin(UPDATE_SIZE_UNKNOWN)) Update.printError(Serial);
  } else if (up.status == UPLOAD_FILE_WRITE) {
    if (otaAuthOk && Update.write(up.buf, up.currentSize) != up.currentSize) Update.printError(Serial);
  } else if (up.status == UPLOAD_FILE_END) {
    if (otaAuthOk) {
      if (Update.end(true)) Serial.printf("[升级] 完成 %u 字节\n", up.totalSize);
      else Update.printError(Serial);
    }
  }
}

void webBegin() {
  if (started) return;
  started = true;
  server.on("/", HTTP_GET, []() { if (!auth()) return; server.send_P(200, "text/html; charset=utf-8", INDEX_HTML); });
  server.on("/api/state", HTTP_GET, hState);
  server.on("/api/person", HTTP_POST, hPerson);
  server.on("/api/order", HTTP_POST, hOrder);
  server.on("/api/person/del", HTTP_POST, hPersonDel);
  server.on("/api/device", HTTP_POST, hDevice);
  server.on("/api/device/del", HTTP_POST, hDeviceDel);
  server.on("/api/enroll", HTTP_POST, hEnroll);
  server.on("/api/enroll/cancel", HTTP_POST, hEnrollCancel);
  server.on("/api/settings", HTTP_POST, hSettings);
  server.on("/api/xiaoai", HTTP_POST, hXiaoai);
  server.on("/api/restart", HTTP_POST, hRestart);
  server.on("/api/zone", HTTP_POST, hZone);
  server.on("/api/zone/del", HTTP_POST, hZoneDel);
  server.on("/api/sensor", HTTP_POST, hSensor);
  server.on("/api/sensor/del", HTTP_POST, hSensorDel);
  server.on("/api/backup", HTTP_GET, hBackup);
  server.on("/api/virtual", HTTP_POST, hVirtual);
  server.on("/api/mi", HTTP_POST, hMi);
  server.on("/api/mi/del", HTTP_POST, hMiDel);
  server.on("/api/virtual/del", HTTP_POST, hVirtualDel);
  server.on("/api/virtual/set", HTTP_POST, hVirtualSet);
  server.on("/api/air", HTTP_POST, hAir);
  server.on("/api/restore", HTTP_POST, hRestore);
  server.on("/api/unpair", HTTP_POST, hUnpair);
  server.on("/api/wifireset", HTTP_POST, hWifiReset);
  server.on("/api/update", HTTP_POST, hUpdateDone, hUpdateUpload);
  server.on("/api/scale", HTTP_GET, hScale);
  server.on("/api/scale/claim", HTTP_POST, hScaleClaim);
  server.on("/api/scale/release", HTTP_POST, hScaleRelease);
  server.on("/api/scale/del", HTTP_POST, hScaleDel);
  server.onNotFound([]() { server.send(404, "text/plain", "not found"); });
  server.begin();
  Serial.printf("[网页] http://%s/  或  http://abo-presence.local/\n", WiFi.localIP().toString().c_str());
}

void webLoop() {
  if (!started) return;
  server.handleClient();
  if (pendingCmd && (int32_t)(millis() - pendingAt) >= 0) {
    char c = pendingCmd;
    pendingCmd = 0;
    char cmd[2] = {c, 0};
    homeSpan.processSerialCommand(cmd);
  }
}
