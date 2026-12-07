// 虚拟设备：状态、自动关、重启后保持
#include "app.h"
#include <Preferences.h>

bool vState[256];
uint32_t lastDoorMs = 0;
static uint32_t offAt[256];
static int8_t   pending[256];
static bool     dirty = false;
static uint32_t dirtyAt = 0;

const char* vTypeName(uint8_t t) {
  switch (t) {
    case V_OUTLET: return "outlet"; case V_LIGHT: return "light"; case V_OCC: return "occupancy";
    case V_CONTACT: return "contact"; case V_MOTION: return "motion"; case V_BUTTON: return "button";
    default: return "switch";
  }
}
uint8_t vTypeFromName(const String& s) {
  if (s == "outlet") return V_OUTLET;
  if (s == "light") return V_LIGHT;
  if (s == "occupancy") return V_OCC;
  if (s == "contact") return V_CONTACT;
  if (s == "motion") return V_MOTION;
  if (s == "button") return V_BUTTON;
  return V_SWITCH;
}

void virtInit() {
  for (int i = 0; i < 256; i++) pending[i] = -1;
  Preferences pr;
  pr.begin("abo", true);
  String s = pr.getString("vs", "");
  pr.end();
  int start = 0;
  while (start < (int)s.length()) {
    int c = s.indexOf(',', start);
    if (c < 0) c = s.length();
    int id = s.substring(start, c).toInt();
    VDev* v = (id > 0 && id < 256) ? findVirtual(id) : nullptr;
    if (v && v->persist && v->type != V_BUTTON) vState[id] = true;
    start = c + 1;
  }
}

void virtSet(uint8_t id, bool on, const char* src) {
  VDev* v = findVirtual(id);
  if (!v || v->type == V_BUTTON) return;
  if (on && id == cfg.s.doorVid) {
    // 门磁：每次被打开都记一次开门时间；没设自动关的话 3 秒后自己关上，下次开门才能再触发
    lastDoorMs = millis() | 1;
    Serial.printf("[在家] 开门了（%s）\n", src);
    if (!v->autoOff) { offAt[id] = (millis() + 3000UL) | 1; }
  }
  if (on && v->autoOff) { offAt[id] = millis() + (uint32_t)v->autoOff * 1000UL; if (!offAt[id]) offAt[id] = 1; }
  else if (!on) offAt[id] = 0;
  if (vState[id] == on) return;
  vState[id] = on;
  Serial.printf("[虚拟] %s → %s（来自 %s）\n", v->name.c_str(), on ? "开" : "关", src);
  mqttPublishVirtual(id);
  dirty = true; dirtyAt = millis();
}

void virtPress(uint8_t id, uint8_t kind) {
  VDev* v = findVirtual(id);
  if (!v || v->type != V_BUTTON || kind > 2) return;
  pending[id] = kind;
  Serial.printf("[虚拟] 按钮 %s %s\n", v->name.c_str(), kind == 0 ? "单击" : kind == 1 ? "双击" : "长按");
  mqttPublishPress(id, kind);
}

int8_t virtTakePress(uint8_t id) {
  int8_t k = pending[id];
  pending[id] = -1;
  return k;
}

void virtLoop() {
  uint32_t now = millis();
  for (auto& v : cfg.vdevs) {
    if (offAt[v.id] && (int32_t)(now - offAt[v.id]) >= 0) {
      offAt[v.id] = 0;
      virtSet(v.id, false, "自动关");
    }
  }
  if (dirty && (int32_t)(now - dirtyAt) > 1500) {
    dirty = false;
    String s;
    for (auto& v : cfg.vdevs) if (v.persist && vState[v.id]) { if (s.length()) s += ","; s += String(v.id); }
    Preferences pr;
    pr.begin("abo", false);
    pr.putString("vs", s);
    pr.end();
  }
}
