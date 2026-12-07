// 在家判断：蓝牙 + Wi-Fi 合并
#include "app.h"
#include <Preferences.h>

DevRuntime    devRt[256];
PersonRuntime perRt[256];
bool          hkPersonHome[256];
bool          hkAnyone = false;
uint8_t       devZone[256];
bool          hkZoneOcc[256];
bool          hkSensor[256];

static uint8_t  zoneCand[256];        // 候选区域（还没待满 zoneHold 秒）
static uint32_t zoneCandMs[256];
static uint32_t sensPendMs[256];      // 自定义传感器：条件变化开始的时间，0 = 没在等
static bool     sensStable[256];      // 条件去抖后的状态
static bool     sensSeen[256];        // 已经取过一次初始状态
static uint32_t pulseEnd[256];        // 「触发一下」到什么时候结束，0 = 没在触发

void sensorReset(uint8_t id) { sensSeen[id] = false; sensPendMs[id] = 0; pulseEnd[id] = 0; }

static uint32_t bootMs   = 0;
static uint32_t lastEval = 0;

// 离家判定时间；设成 0 秒时按 1.5 秒算（蓝牙扫描本身有间隔，再短没有意义）
uint32_t awayMs() {
  return cfg.s.awaySec ? (uint32_t)cfg.s.awaySec * 1000UL : 1500UL;
}

bool devicePresent(const Device& d, uint32_t now) {
  const DevRuntime& r = devRt[d.id];
  uint32_t last = r.lastBleMs;
  // 用有符号差值：蓝牙任务可能在 now 取值之后才更新时间戳，差值为负也算“刚见过”
  bool ble  = last != 0 && (int32_t)(now - last) < (int32_t)awayMs();
  bool wifi = r.wifiOnline && r.wifiUpdMs != 0 && (int32_t)(now - r.wifiUpdMs) < (int32_t)WIFI_STALE_MS;
  return ble || wifi;
}

static bool computeHome(const Person& p, uint32_t now) {
  bool hasWatch = false, watchHere = false, anyHere = false;
  uint32_t watchLast = 0;                  // 这个人的手表最后一次收到蓝牙信号的时间
  if (p.rule == RULE_DEV) {
    Device* m = findDevice(p.main);
    if (m && m->person == p.id) return devicePresent(*m, now);    // 那台设备删了就退回「任一设备」
  }
  for (auto& d : cfg.devices) {
    if (d.person != p.id) continue;
    bool here = devicePresent(d, now);
    if (d.type == DEV_WATCH) {
      hasWatch = true;
      if (here) watchHere = true;
      uint32_t l = devRt[d.id].lastBleMs;
      if (l && (!watchLast || (int32_t)(l - watchLast) > 0)) watchLast = l;
    }
    if (here) anyHere = true;
  }
  if (p.rule == RULE_WATCH && hasWatch) {
    if (watchHere) return true;
    // 手表睡觉、充电、被身体挡住时蓝牙广播会断几十秒；这时同一个人的手机还在家（蓝牙或 Wi-Fi），
    // 就再多等 holdSec 秒，手表一直没回来才算出门。真出门时手机一般也跟着走了，照样按离家判定算。
    if (anyHere && perRt[p.id].home && cfg.s.holdSec && watchLast &&
        (int32_t)(now - watchLast) < (int32_t)(awayMs() + (uint32_t)cfg.s.holdSec * 1000UL)) return true;
    return false;
  }
  return anyHere;
}

// 门磁确认出门：设了门磁虚拟开关后，只有最近开过门才允许判成出门。
// 没开过门但这个人所有设备都没信号很久了（doorMax），也算出门，免得门磁漏报时一直卡在「在家」。
static bool doorAllowsLeave(const Person& p, uint32_t now) {
  if (!cfg.s.doorVid || !findVirtual(cfg.s.doorVid)) return true;
  if (lastDoorMs && (int32_t)(now - lastDoorMs) < (int32_t)((uint32_t)cfg.s.doorWin * 1000UL + awayMs())) return true;
  if (!cfg.s.doorMax) return false;
  uint32_t last = 0;
  for (auto& d : cfg.devices) {
    if (d.person != p.id) continue;
    if (devicePresent(d, now)) return false;                 // 还有设备在家：肯定不算
    uint32_t l = devRt[d.id].lastBleMs;
    if (l && (!last || (int32_t)(l - last) > 0)) last = l;
  }
  return !last || (int32_t)(now - last) >= (int32_t)((uint32_t)cfg.s.doorMax * 1000UL);
}

static void saveHomeSet() {
  String s;
  for (auto& p : cfg.people) if (perRt[p.id].home) { if (s.length()) s += ","; s += String(p.id); }
  Preferences pr;
  pr.begin("abo", false);
  pr.putString("home", s);
  pr.end();
}

static bool restored = false;

void presenceInit() {
  bootMs = millis();
  // 恢复上次的在家状态，避免重启后误报「离家」。
  // 但如果是崩溃 / 看门狗 / 供电不足重启，说明板子可能在反复重启，就不恢复，免得一直卡在「在家」
  esp_reset_reason_t rr = esp_reset_reason();
  if (rr == ESP_RST_PANIC || rr == ESP_RST_INT_WDT || rr == ESP_RST_TASK_WDT || rr == ESP_RST_WDT || rr == ESP_RST_BROWNOUT) {
    Serial.println("[在家] 异常重启，不恢复上次的在家状态");
    return;
  }
  restored = true;
  Preferences pr;
  pr.begin("abo", true);
  String s = pr.getString("home", "");
  pr.end();
  int start = 0;
  while (start < (int)s.length()) {
    int c = s.indexOf(',', start);
    if (c < 0) c = s.length();
    int id = s.substring(start, c).toInt();
    if (id > 0 && id < 256 && findPerson(id)) { perRt[id].home = true; hkPersonHome[id] = true; }
    start = c + 1;
  }
  hkAnyone = false;
  for (auto& p : cfg.people) if (perRt[p.id].home) hkAnyone = true;
}

void presenceFreeze() {
  // 录入期间扫描暂停：给当时判定在家的人的设备续期，避免误报离家
  uint32_t now = millis() | 1;
  for (auto& d : cfg.devices) {
    if (perRt[d.person].home && devRt[d.id].lastBleMs != 0) devRt[d.id].lastBleMs = now;
  }
}

// ---------- 区域：按信号强弱判断设备在哪个区域 ----------
static uint8_t zoneOf(const Device& d, uint32_t now) {
  const DevRuntime& r = devRt[d.id];
  if (!r.lastBleMs || (int32_t)(now - r.lastBleMs) >= (int32_t)((uint32_t)cfg.s.zoneStale * 1000UL)) return 0;
  int rssi = r.rssi;
  for (auto& z : cfg.zones) if (rssi <= z.rmax && rssi >= z.rmin) return z.id;
  return 0;
}

static void zonesLoop(uint32_t now) {
  for (auto& d : cfg.devices) {
    uint8_t want = zoneOf(d, now);
    if (want == devZone[d.id]) { zoneCand[d.id] = want; continue; }
    if (want != zoneCand[d.id]) { zoneCand[d.id] = want; zoneCandMs[d.id] = now; }
    if ((int32_t)(now - zoneCandMs[d.id]) >= (int32_t)((uint32_t)cfg.s.zoneHold * 1000UL)) {
      devZone[d.id] = want;
      Zone* z = findZone(want);
      Serial.printf("[区域] 设备 %d → %s\n", d.id, z ? z->name.c_str() : "不在任何区域");
      mqttPublishZone(d.id);
    }
  }
  for (auto& z : cfg.zones) {
    bool occ = false;
    for (auto& d : cfg.devices) if (devZone[d.id] == z.id) { occ = true; break; }
    if (occ != hkZoneOcc[z.id]) { hkZoneOcc[z.id] = occ; mqttPublishZoneOcc(z.id); }
  }
}

// ---------- 自定义传感器 ----------
static bool condVal(const Cond& c) {
  bool v = false;
  switch (c.kind) {
    case C_DEV_HERE:    v = hkDevHere[c.target]; break;
    case C_PERSON_HOME: v = perRt[c.target].home; break;
    case C_DEV_ZONE:    v = devZone[c.target] == c.zone && c.zone != 0; break;
    case C_PERSON_ZONE:
      for (auto& d : cfg.devices) if (d.person == c.target && devZone[d.id] == c.zone && c.zone != 0) { v = true; break; }
      break;
    case C_ANYONE:      v = hkAnyone; break;
    case C_ZONE_OCC:    v = hkZoneOcc[c.zone]; break;
    case C_VIRTUAL:     v = vState[c.target]; break;
    case C_SUN:         v = sunDay(c.a, c.b); break;
  }
  return c.neg ? !v : v;
}

bool sensorRaw(const VSensor& s) {
  if (s.conds.empty()) return false;
  if (s.mode == 1) { for (auto& c : s.conds) if (condVal(c)) return true; return false; }
  for (auto& c : s.conds) if (!condVal(c)) return false;
  return true;
}

static void sensorsLoop(uint32_t now) {
  // 刚开机时各种状态还在恢复（设备还没扫到、成员在家状态在恢复），这段时间的变化不算「触发一下」
  bool quiet = (now - bootMs) < (awayMs() + 15000UL);
  bool timeOk = sunReady();
  for (auto& s : cfg.sensors) {
    uint8_t id = s.id;
    bool usesSun = false;
    for (auto& c : s.conds) if (c.kind == C_SUN) usesSun = true;
    if (usesSun && !timeOk) continue;          // 还没对上时间：先不判断，免得一开机就当成「天黑了」
    bool raw = sensorRaw(s);
    bool edge = false;
    if (!sensSeen[id]) {
      sensSeen[id] = true;
      sensStable[id] = raw;
      sensPendMs[id] = 0;
    } else if (raw == sensStable[id]) {
      sensPendMs[id] = 0;
    } else {
      if (!sensPendMs[id]) sensPendMs[id] = now | 1;
      uint32_t wait = (uint32_t)(raw ? s.onDelay : s.offDelay) * 1000UL;
      if ((int32_t)(now - sensPendMs[id]) >= (int32_t)wait) {
        sensStable[id] = raw;
        sensPendMs[id] = 0;
        edge = true;
      }
    }
    bool out;
    if (s.trig == 0) {
      out = sensStable[id];
    } else {
      bool st = sensStable[id];
      if (edge && !quiet && (s.trig == 3 || (s.trig == 1 && st) || (s.trig == 2 && !st))) {
        pulseEnd[id] = (now + (uint32_t)s.pulse * 1000UL) | 1;
        if (hkSensor[id]) {                       // 上一下还没结束又来一下：先灭再亮，家庭 App 才认作新的一次
          hkSensor[id] = false;
          mqttPublishSensor(id);
          continue;
        }
      }
      if (pulseEnd[id] && (int32_t)(now - pulseEnd[id]) >= 0) pulseEnd[id] = 0;
      out = pulseEnd[id] != 0;
    }
    if (out != hkSensor[id]) {
      hkSensor[id] = out;
      Serial.printf("[传感器] %s → %s\n", s.name.c_str(), out ? "触发" : "恢复");
      mqttPublishSensor(id);
    }
  }
}

void presenceLoop() {
  uint32_t now = millis();
  if (now - lastEval < 1000) return;
  lastEval = now;
  if (bleEnrolling()) return;

  for (auto& d : cfg.devices) hkDevHere[d.id] = devicePresent(d, now);

  bool inGrace = restored && (now - bootMs) < (awayMs() + 15000UL);
  bool changed = false;
  for (auto& p : cfg.people) {
    bool home = computeHome(p, now);
    if (!home && perRt[p.id].home && inGrace) home = true;   // 刚开机：等满一个离家周期再判断
    if (!home && perRt[p.id].home && !doorAllowsLeave(p, now)) home = true;   // 没开过门：不算出门
    if (home != perRt[p.id].home) {
      perRt[p.id].home      = home;
      perRt[p.id].changedMs = now;
      hkPersonHome[p.id]    = home;
      changed = true;
      Serial.printf("[在家] %s → %s\n", p.name.c_str(), home ? "在家" : "离家");
      mqttPublishPerson(p);
    }
  }
  bool anyone = false;
  for (auto& p : cfg.people) if (perRt[p.id].home) anyone = true;
  if (anyone != hkAnyone) { hkAnyone = anyone; mqttPublishAnyone(); }
  if (changed) saveHomeSet();

  zonesLoop(now);
  sensorsLoop(now);
}

void setXiaoai(bool on, const char* src) {
  if (cfg.s.xiaoai == on) { mqttPublishXiaoai(); return; }
  cfg.s.xiaoai = on;
  cfgSave();
  Serial.printf("[小爱播报] %s（来自 %s）\n", on ? "开" : "关", src);
  mqttPublishXiaoai();
}
