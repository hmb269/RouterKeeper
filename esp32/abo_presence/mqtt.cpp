// MQTT：连 TR3000 上的本地 mosquitto
// 主题（前缀默认 abo）：
//   abo/presence/node/<节点>/status        online / offline（遗嘱，保留）
//   abo/presence/person/<id>              {"id":1,"name":"阿波","home":true}（保留）
//   abo/presence/person/<id>/home         1 / 0（保留，方便脚本）
//   abo/presence/anyone                   1 / 0（保留）
//   abo/presence/devices                  设备清单（不含 IRK，保留）→ TR3000 据此做 Wi-Fi 检测
//   abo/presence/wifi/<设备id>             1 / 0  ← TR3000 发来
//   abo/presence/cmd                      {"cmd":"enroll","person":1,"type":"watch","name":"手表"} 等 ← 以后路由管家用
//   abo/presence/device/<id>/zone         设备所在区域名字，空 = 不在任何区域（保留）
//   abo/presence/zone/<id>                区域有没有人 1 / 0（保留）
//   abo/presence/sensor/<id>              自定义传感器 1 / 0（保留）
//   abo/virtual/<id>                      虚拟设备状态 1 / 0（保留）
//   abo/virtual/<id>/set                  1 / 0 / on / off / toggle；按钮发 single / double / long  ← 外部控制
//   abo/virtual/<id>/press                按钮被按：single / double / long
//   abo/switch/xiaoai/state               ON / OFF（保留）
//   abo/switch/xiaoai/set                 ON / OFF  ← 外部控制
#include "app.h"
#include <WiFi.h>
#include <PubSubClient.h>
#include <ArduinoJson.h>

static WiFiClient   net;
static PubSubClient mq(net);
static uint32_t lastTry = 0, lastDebug = 0;
static bool wasConnected = false;
static uint8_t fails = 0;
static bool everConnected = false;
bool mqttEverConnected() { return everConnected; }

static String T(const char* sub) { return cfg.s.prefix + "/" + sub; }

bool mqttConnected() { return mq.connected(); }

static void pub(const String& topic, const String& payload, bool retain = true) {
  if (!mq.connected()) return;
  mq.publish(topic.c_str(), payload.c_str(), retain);
}

void mqttPublishPerson(const Person& p) {
  JsonDocument d;
  d["id"] = p.id; d["name"] = p.name; d["home"] = perRt[p.id].home;
  String s; serializeJson(d, s);
  pub(T("presence/person/") + p.id, s);
  pub(T("presence/person/") + p.id + "/home", perRt[p.id].home ? "1" : "0");
}

void mqttClearPerson(uint8_t id) {
  if (!mq.connected()) return;
  String t1 = T("presence/person/") + id, t2 = t1 + "/home";
  mq.publish(t1.c_str(), (const uint8_t*)"", 0, true);
  mq.publish(t2.c_str(), (const uint8_t*)"", 0, true);
}

void mqttPublishAnyone() { pub(T("presence/anyone"), hkAnyone ? "1" : "0"); }

void mqttPublishXiaoai() { pub(T("switch/xiaoai/state"), cfg.s.xiaoai ? "ON" : "OFF"); }

// 每称一次发一条（不保留），路由管家以后可以用
void mqttPublishScale(const ScaleRec& r) {
  JsonDocument d;
  d["id"] = r.id; d["kg"] = r.raw / 100.0; d["t"] = (long)r.t; d["owner"] = r.owner;
  Person* o = findPerson(r.owner);
  if (o) d["name"] = o->name;
  String s; serializeJson(d, s);
  pub(T("scale/weight"), s, false);
}

void mqttPublishDevices() {
  JsonDocument d;
  JsonArray a = d.to<JsonArray>();
  for (auto& x : cfg.devices) {
    JsonObject o = a.add<JsonObject>();
    o["id"] = x.id; o["person"] = x.person; o["name"] = x.name; o["type"] = typeName(x.type); o["ip"] = x.ip;
  }
  String s; serializeJson(d, s);
  pub(T("presence/devices"), s);
}

void mqttPublishZone(uint8_t devId) {
  Zone* z = findZone(devZone[devId]);
  pub(T("presence/device/") + devId + "/zone", z ? z->name : String(""));
}

void mqttPublishZoneOcc(uint8_t zoneId) {
  pub(T("presence/zone/") + zoneId, hkZoneOcc[zoneId] ? "1" : "0");
}

void mqttPublishSensor(uint8_t sid) {
  pub(T("presence/sensor/") + sid, hkSensor[sid] ? "1" : "0");
}

void mqttPublishVirtual(uint8_t id) {
  pub(T("virtual/") + id, vState[id] ? "1" : "0");
}

void mqttPublishMi(uint8_t id) {
  if (miState[id] < 0) return;
  pub(T("mi/") + id, miState[id] ? "open" : "closed");
}

void mqttPublishPress(uint8_t id, uint8_t kind) {
  static const char* names[] = {"single", "double", "long"};
  pub(T("virtual/") + id + "/press", names[kind > 2 ? 0 : kind], false);
}

void mqttPublishAll() {
  pub(T("presence/node/") + nodeId + "/status", "online");
  for (auto& p : cfg.people) mqttPublishPerson(p);
  mqttPublishAnyone();
  mqttPublishDevices();
  mqttPublishXiaoai();
  for (auto& d : cfg.devices) mqttPublishZone(d.id);
  for (auto& z : cfg.zones) mqttPublishZoneOcc(z.id);
  for (auto& v : cfg.sensors) mqttPublishSensor(v.id);
  for (auto& v : cfg.vdevs) if (v.type != V_BUTTON) mqttPublishVirtual(v.id);
}

static bool truthy(const String& v) {
  String s = v; s.trim(); s.toLowerCase();
  return s == "1" || s == "on" || s == "true" || s == "开";
}

static void onMsg(char* topic, byte* payload, unsigned int len) {
  String t(topic);
  String v; v.reserve(len);
  for (unsigned i = 0; i < len; i++) v += (char)payload[i];

  String wifiPre = T("presence/wifi/");
  if (t.startsWith(wifiPre)) {
    int id = t.substring(wifiPre.length()).toInt();
    if (id > 0 && id < 256) {
      devRt[id].wifiOnline = truthy(v);
      devRt[id].wifiUpdMs  = millis() | 1;
    }
    return;
  }
  if (t == T("switch/xiaoai/set")) { setXiaoai(truthy(v), "MQTT"); return; }
  String vPre = T("virtual/");
  if (t.startsWith(vPre) && t.endsWith("/set")) {
    int id = t.substring(vPre.length(), t.length() - 4).toInt();
    VDev* d = (id > 0 && id < 256) ? findVirtual(id) : nullptr;
    if (!d) return;
    String s = v; s.trim(); s.toLowerCase();
    if (d->type == V_BUTTON) {
      virtPress(id, s == "double" || s == "1" ? 1 : (s == "long" || s == "2" ? 2 : 0));
    } else if (s == "toggle") {
      virtSet(id, !vState[id], "MQTT");
    } else {
      virtSet(id, truthy(s), "MQTT");
    }
    return;
  }
  if (t == T("presence/cmd")) {
    JsonDocument d;
    if (deserializeJson(d, v)) return;
    String cmd = d["cmd"] | "";
    if (cmd == "enroll") bleStartEnroll(d["person"] | 0, typeFromName(d["type"] | "watch"), d["name"] | "");
    else if (cmd == "cancel") bleCancelEnroll();
    else if (cmd == "restart") scheduleReboot(500);
    else if (cmd == "publish") mqttPublishAll();
  }
}

void mqttLoop() {
  if (WiFi.status() != WL_CONNECTED || cfg.s.mqttHost.length() == 0) return;
  if (mq.connected()) {
    mq.loop();
    uint32_t now = millis();
    if (now - lastDebug > 30000) {
      lastDebug = now;
      JsonDocument d;
      JsonArray a = d.to<JsonArray>();
      for (auto& x : cfg.devices) {
        JsonObject o = a.add<JsonObject>();
        uint32_t last = devRt[x.id].lastBleMs;
        o["id"] = x.id; o["rssi"] = devRt[x.id].rssi;
        o["age"] = last ? (int32_t)((now - last) / 1000) : -1;
        o["wifi"] = devRt[x.id].wifiOnline;
        o["here"] = devicePresent(x, now);
      }
      String s; serializeJson(d, s);
      pub(T("presence/node/") + nodeId + "/devices", s, false);
    }
    return;
  }
  if (wasConnected) { wasConnected = false; Serial.println("[MQTT] 断开"); }
  uint32_t now = millis();
  uint32_t wait = 15000UL << (fails > 3 ? 3 : fails);   // 15s → 2min 退避，避免连不上时频繁卡住
  if (wait > 120000UL) wait = 120000UL;
  if (lastTry && (int32_t)(now - lastTry) < (int32_t)wait) return;
  lastTry = now | 1;

  mq.setServer(cfg.s.mqttHost.c_str(), cfg.s.mqttPort);
  mq.setCallback(onMsg);
  mq.setBufferSize(4096);
  mq.setSocketTimeout(3);
  net.setTimeout(3);
  String cid  = "abo-presence-" + nodeId;
  String will = T("presence/node/") + nodeId + "/status";
  bool ok;
  if (cfg.s.mqttUser.length())
    ok = mq.connect(cid.c_str(), cfg.s.mqttUser.c_str(), cfg.s.mqttPass.c_str(), will.c_str(), 0, true, "offline");
  else
    ok = mq.connect(cid.c_str(), nullptr, nullptr, will.c_str(), 0, true, "offline");
  if (!ok) { if (fails < 10) fails++; Serial.printf("[MQTT] 连接 %s:%u 失败 state=%d\n", cfg.s.mqttHost.c_str(), cfg.s.mqttPort, mq.state()); return; }

  wasConnected = true;
  everConnected = true;
  fails = 0;
  Serial.println("[MQTT] 已连接");
  mq.subscribe(T("presence/wifi/+").c_str());
  mq.subscribe(T("switch/xiaoai/set").c_str());
  mq.subscribe(T("presence/cmd").c_str());
  mq.subscribe(T("virtual/+/set").c_str());
  mqttPublishAll();
}

// 设置改了以后立即用新参数重连
void mqttReconnectNow() {
  if (mq.connected()) mq.disconnect();
  lastTry = 0;
  fails = 0;
}
