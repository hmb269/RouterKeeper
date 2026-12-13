// 配置：存在 NVS 里的一份 JSON
#include "app.h"
#include <Preferences.h>
#include <ArduinoJson.h>
#include "mbedtls/base64.h"

Config   cfg;
uint32_t rebootAt = 0;

static Preferences prefs;

String bytesToHex(const uint8_t* b, int n) {
  static const char* h = "0123456789abcdef";
  String s;
  s.reserve(n * 2);
  for (int i = 0; i < n; i++) { s += h[b[i] >> 4]; s += h[b[i] & 15]; }
  return s;
}

static int hexVal(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  return -1;
}

// 支持：32 位十六进制（可带空格/冒号/0x 前缀），或 Mac 钥匙串里的 base64
bool parseIrk(const String& raw, uint8_t out[16]) {
  String in = raw;
  in.trim();
  if (in.startsWith("irk:")) in = in.substring(4);
  if (in.startsWith("0x") || in.startsWith("0X")) in = in.substring(2);

  String hex;
  bool allHex = true;
  for (size_t i = 0; i < in.length(); i++) {
    char c = in[i];
    if (c == ' ' || c == ':' || c == '-') continue;
    if (hexVal(c) < 0) { allHex = false; break; }
    hex += c;
  }
  if (allHex && hex.length() == 32) {
    for (int i = 0; i < 16; i++) out[i] = (hexVal(hex[i * 2]) << 4) | hexVal(hex[i * 2 + 1]);
    return true;
  }
  // base64
  uint8_t buf[48];
  size_t olen = 0;
  if (mbedtls_base64_decode(buf, sizeof(buf), &olen, (const uint8_t*)in.c_str(), in.length()) == 0 && olen == 16) {
    memcpy(out, buf, 16);
    return true;
  }
  return false;
}

const char* typeName(uint8_t t) {
  switch (t) { case DEV_WATCH: return "watch"; case DEV_PHONE: return "phone"; default: return "other"; }
}
uint8_t typeFromName(const String& s) {
  if (s == "watch") return DEV_WATCH;
  if (s == "phone") return DEV_PHONE;
  return DEV_OTHER;
}

Person* findPerson(uint8_t id) {
  for (auto& p : cfg.people) if (p.id == id) return &p;
  return nullptr;
}
Device* findDevice(uint8_t id) {
  for (auto& d : cfg.devices) if (d.id == id) return &d;
  return nullptr;
}

void scheduleReboot(uint32_t ms) { rebootAt = millis() + ms; if (rebootAt == 0) rebootAt = 1; }

Zone* findZone(uint8_t id) {
  for (auto& z : cfg.zones) if (z.id == id) return &z;
  return nullptr;
}
VDev* findVirtual(uint8_t id) {
  for (auto& v : cfg.vdevs) if (v.id == id) return &v;
  return nullptr;
}
VSensor* findSensor(uint8_t id) {
  for (auto& v : cfg.sensors) if (v.id == id) return &v;
  return nullptr;
}

// 整份配置 → JSON。forBackup 时多带一个标记，方便恢复时认出来
String cfgToJson(bool forBackup) {
  JsonDocument doc;
  doc["v"]  = 2;
  if (forBackup) { doc["kind"] = "abo-presence-backup"; doc["fw"] = FW_VERSION; doc["node"] = nodeId; }
  doc["np"] = cfg.nextPid;
  doc["nd"] = cfg.nextDid;
  doc["nz"] = cfg.nextZid;
  doc["ns"] = cfg.nextSid;
  doc["nv"] = cfg.nextVid;
  doc["nm"] = cfg.nextMid;
  JsonObject s = doc["s"].to<JsonObject>();
  s["away"]  = cfg.s.awaySec;
  s["hold"]  = cfg.s.holdSec;
  s["door"]  = cfg.s.doorVid;
  s["dw"]    = cfg.s.doorWin;
  s["dm"]    = cfg.s.doorMax;
  s["zh"]    = cfg.s.zoneHold;
  s["zs"]    = cfg.s.zoneStale;
  s["sc"]    = cfg.s.scanMode;
  s["rssi"]  = cfg.s.rssiMin;
  s["mh"]    = cfg.s.mqttHost;
  s["mp"]    = cfg.s.mqttPort;
  s["mu"]    = cfg.s.mqttUser;
  s["mw"]    = cfg.s.mqttPass;
  s["pre"]   = cfg.s.prefix;
  s["lp"]    = cfg.s.ledPin;
  s["lb"]    = cfg.s.ledBright;
  s["wp"]    = cfg.s.webPass;
  s["xa"]    = cfg.s.xiaoai;
  s["la"]    = cfg.s.lat;
  s["lo"]    = cfg.s.lon;
  JsonArray pa = doc["p"].to<JsonArray>();
  for (auto& p : cfg.people) {
    JsonObject o = pa.add<JsonObject>();
    o["i"] = p.id; o["n"] = p.name; o["r"] = p.rule;
    if (p.main) o["m"] = p.main;
  }
  JsonArray da = doc["d"].to<JsonArray>();
  for (auto& d : cfg.devices) {
    JsonObject o = da.add<JsonObject>();
    o["i"] = d.id; o["p"] = d.person; o["n"] = d.name; o["t"] = d.type;
    o["k"] = bytesToHex(d.irk, 16); o["o"] = d.orderKnown; o["ip"] = d.ip;
    if (d.hasId) o["a"] = bytesToHex(d.idAddr, 6);
  }
  JsonArray za = doc["z"].to<JsonArray>();
  for (auto& z : cfg.zones) {
    JsonObject o = za.add<JsonObject>();
    o["i"] = z.id; o["n"] = z.name; o["hi"] = z.rmax; o["lo"] = z.rmin;
  }
  JsonArray sa = doc["vs"].to<JsonArray>();
  for (auto& v : cfg.sensors) {
    JsonObject o = sa.add<JsonObject>();
    o["i"] = v.id; o["n"] = v.name; o["m"] = v.mode; o["on"] = v.onDelay; o["off"] = v.offDelay;
    if (v.trig) { o["t"] = v.trig; o["p"] = v.pulse; }
    JsonArray ca = o["c"].to<JsonArray>();
    for (auto& c : v.conds) {
      JsonObject co = ca.add<JsonObject>();
      co["k"] = c.kind; co["t"] = c.target; co["z"] = c.zone; co["x"] = c.neg;
      if (c.a) co["a"] = c.a;
      if (c.b) co["b"] = c.b;
    }
  }
  JsonArray va = doc["vd"].to<JsonArray>();
  for (auto& v : cfg.vdevs) {
    JsonObject o = va.add<JsonObject>();
    o["i"] = v.id; o["n"] = v.name; o["t"] = v.type; o["ao"] = v.autoOff; o["ps"] = v.persist;
  }
  JsonArray ma = doc["mi"].to<JsonArray>();
  for (auto& m : cfg.mis) {
    JsonObject o = ma.add<JsonObject>();
    o["i"] = m.id; o["n"] = m.name; o["m"] = macToStr(m.mac); o["k"] = bytesToHex(m.key, 16); o["d"] = m.door;
  }
  String out;
  serializeJson(doc, out);
  return out;
}

bool cfgFromJson(const String& json, Config& out) {
  JsonDocument doc;
  if (json.length() == 0 || deserializeJson(doc, json)) return false;
  if (!doc["p"].is<JsonArray>()) return false;
  out = Config();
  out.nextPid = doc["np"] | 1;
  out.nextDid = doc["nd"] | 1;
  out.nextZid = doc["nz"] | 1;
  out.nextSid = doc["ns"] | 1;
  out.nextVid = doc["nv"] | 1;
  out.nextMid = doc["nm"] | 1;
  JsonObject s = doc["s"];
  out.s.awaySec   = s["away"] | 180;
  out.s.holdSec   = s["hold"] | 600;
  out.s.doorVid   = s["door"] | 0;
  out.s.doorWin   = s["dw"]   | 600;
  out.s.doorMax   = s["dm"]   | 3600;
  out.s.zoneHold  = s["zh"]   | 10;
  out.s.zoneStale = s["zs"]   | 30;
  out.s.scanMode  = s["sc"]   | 1;
  out.s.rssiMin   = s["rssi"] | -100;
  out.s.mqttHost  = s["mh"]   | "192.168.31.2";
  out.s.mqttPort  = s["mp"]   | 1883;
  out.s.mqttUser  = s["mu"]   | "";
  out.s.mqttPass  = s["mw"]   | "";
  out.s.prefix    = s["pre"]  | "abo";
  out.s.ledPin    = s["lp"]   | 48;
  out.s.ledBright = s["lb"]   | 10;
  out.s.webPass   = s["wp"]   | "";
  out.s.xiaoai    = s["xa"]   | true;
  out.s.lat       = s["la"]   | 22.63f;
  out.s.lon       = s["lo"]   | 110.15f;

  for (JsonObject o : doc["p"].as<JsonArray>()) {
    Person p;
    p.id = o["i"]; p.name = o["n"] | "成员"; p.rule = o["r"] | 0; p.main = o["m"] | 0;
    if (p.rule > RULE_DEV) p.rule = RULE_WATCH;
    if (p.id) out.people.push_back(p);
  }
  for (JsonObject o : doc["d"].as<JsonArray>()) {
    Device d;
    d.id = o["i"]; d.person = o["p"]; d.name = o["n"] | "设备"; d.type = o["t"] | 0;
    d.orderKnown = o["o"] | true;
    d.ip = o["ip"] | "";
    if (!d.id || !parseIrk(o["k"] | "", d.irk)) continue;
    String a = o["a"] | "";
    d.hasId = false;
    if (a.length() == 12) {
      for (int i = 0; i < 6; i++) d.idAddr[i] = (hexVal(a[i * 2]) << 4) | hexVal(a[i * 2 + 1]);
      d.hasId = true;
    }
    out.devices.push_back(d);
  }
  for (JsonObject o : doc["z"].as<JsonArray>()) {
    Zone z;
    z.id = o["i"]; z.name = o["n"] | "区域"; z.rmax = o["hi"] | -40; z.rmin = o["lo"] | -60;
    if (z.id) out.zones.push_back(z);
  }
  for (JsonObject o : doc["vs"].as<JsonArray>()) {
    VSensor v;
    v.id = o["i"]; v.name = o["n"] | "传感器"; v.mode = o["m"] | 0;
    v.onDelay = o["on"] | 0; v.offDelay = o["off"] | 0;
    v.trig = constrain((int)(o["t"] | 0), 0, 3); v.pulse = constrain((int)(o["p"] | 10), 1, 600);
    for (JsonObject co : o["c"].as<JsonArray>()) {
      Cond c;
      c.kind = co["k"] | 0; c.target = co["t"] | 0; c.zone = co["z"] | 0; c.neg = co["x"] | false;
      c.a = co["a"] | 0; c.b = co["b"] | 0;
      if (c.kind && v.conds.size() < MAX_CONDS) v.conds.push_back(c);
    }
    if (v.id) out.sensors.push_back(v);
  }
  for (JsonObject o : doc["vd"].as<JsonArray>()) {
    VDev v;
    v.id = o["i"]; v.name = o["n"] | "虚拟开关"; v.type = o["t"] | 0; v.autoOff = o["ao"] | 0; v.persist = o["ps"] | true;
    if (v.id) out.vdevs.push_back(v);
  }
  for (JsonObject o : doc["mi"].as<JsonArray>()) {
    MiDev m;
    m.id = o["i"] | 0; m.name = o["n"] | "门窗传感器"; m.door = o["d"] | false;
    if (!m.id || !parseMac(o["m"] | "", m.mac) || !parseIrk(o["k"] | "", m.key)) continue;
    out.mis.push_back(m);
  }
  return true;
}

void cfgSave() {
  String out = cfgToJson(false);
  prefs.begin("abo", false);
  prefs.putBytes("cfg", out.c_str(), out.length());
  prefs.end();
}

void cfgLoad() {
  prefs.begin("abo", true);
  size_t len = prefs.getBytesLength("cfg");
  String json;
  if (len > 0) {
    char* buf = (char*)malloc(len + 1);
    if (buf) {
      prefs.getBytes("cfg", buf, len);
      buf[len] = 0;
      json = buf;
      free(buf);
    }
  }
  prefs.end();

  if (!cfgFromJson(json, cfg)) {
    // 第一次开机：默认一个成员「阿波」
    cfg = Config();
    cfg.people.push_back({1, "阿波", RULE_WATCH});
    cfg.nextPid = 2;
    cfgSave();
  }
}
