// HomeKit：每个成员一个「在家」显示开关 + 一个占用传感器；「有人在家」同样一对；「小爱播报」总开关；
// 每台设备再单独一个传感器（例：「阿波的手表」「阿波的手机」）
#include "app.h"
#include "HomeSpan.h"
#include <Preferences.h>

// 只用来显示状态的开关：在控制中心点它会自动弹回真实状态
struct ShowSwitch : Service::Switch {
  SpanCharacteristic* on;
  bool* src;
  uint32_t revertAt = 0;
  ShowSwitch(bool* s, const char* name) : Service::Switch(), src(s) {
    new Characteristic::Name(name);
    on = new Characteristic::On(*s);
  }
  boolean update() override {
    revertAt = millis() + 800;
    if (revertAt == 0) revertAt = 1;
    return true;
  }
  void loop() override {
    bool want = *src;
    if ((bool)on->getVal() != want) {
      if (revertAt == 0 || (int32_t)(millis() - revertAt) >= 0) {
        on->setVal(want);
        revertAt = 0;
      }
    } else {
      revertAt = 0;
    }
  }
};

struct OccSensor : Service::OccupancySensor {
  SpanCharacteristic* occ;
  bool* src;
  OccSensor(bool* s, const char* name) : Service::OccupancySensor(), src(s) {
    new Characteristic::Name(name);
    occ = new Characteristic::OccupancyDetected(*s ? 1 : 0);
  }
  void loop() override {
    int want = *src ? 1 : 0;
    if (occ->getVal() != want) occ->setVal(want);
  }
};

// 「触发一下」型自定义传感器：家庭 App 里是运动传感器，触发时「检测到运动」几秒
struct PulseMotion : Service::MotionSensor {
  SpanCharacteristic* m;
  bool* src;
  PulseMotion(bool* s, const char* name) : Service::MotionSensor(), src(s) {
    new Characteristic::Name(name);
    m = new Characteristic::MotionDetected(*s);
  }
  void loop() override { if ((bool)m->getVal() != *src) m->setVal(*src); }
};

struct XiaoaiSwitch : Service::Switch {
  SpanCharacteristic* on;
  XiaoaiSwitch() : Service::Switch() {
    new Characteristic::Name("小爱播报");
    on = new Characteristic::On(cfg.s.xiaoai);
  }
  boolean update() override {
    setXiaoai(on->getNewVal(), "HomeKit");
    return true;
  }
  void loop() override {
    if ((bool)on->getVal() != cfg.s.xiaoai) on->setVal(cfg.s.xiaoai);
  }
};

static void accessory(uint32_t aid, const char* name) {
  new SpanAccessory(aid);
  new Service::AccessoryInformation();
  new Characteristic::Identify();
  new Characteristic::Name(name);
  new Characteristic::Manufacturer("ABO");
  new Characteristic::Model("ESP32-S3 Presence");
  new Characteristic::SerialNumber(nodeId.c_str());
  new Characteristic::FirmwareRevision(FW_VERSION);
}

// 名字要长期有效，HomeSpan 只保存指针
static std::vector<char*> names;
static const char* keep(const String& s) {
  char* p = strdup(s.c_str());
  names.push_back(p);
  return p;
}

bool hkDevHere[256];

static uint32_t devAid(uint8_t id) { return 1000 + id; }

static void buildDevice(const Device& d) {
  Person* p = findPerson(d.person);
  const char* n = keep((p ? p->name : String("")) + "的" + d.name);
  accessory(devAid(d.id), n);
  new OccSensor(&hkDevHere[d.id], n);
}

void hkAddDevice(uint8_t id) {
  Device* d = findDevice(id);
  if (!d) return;
  homeSpan.deleteAccessory(devAid(id));
  buildDevice(*d);
  homeSpan.updateDatabase();
}

void hkRemoveDevice(uint8_t id) {
  if (homeSpan.deleteAccessory(devAid(id))) homeSpan.updateDatabase();
}

// ---------- 虚拟设备 ----------
#define VONOFF(NAME, BASE, EXTRA)                                              \
  struct NAME : BASE {                                                         \
    SpanCharacteristic* on;                                                    \
    uint8_t id;                                                                \
    NAME(uint8_t i, const char* n) : BASE(), id(i) {                           \
      new Characteristic::Name(n);                                             \
      on = new Characteristic::On(vState[i]);                                  \
      EXTRA                                                                    \
    }                                                                          \
    boolean update() override { virtSet(id, on->getNewVal(), "HomeKit"); return true; } \
    void loop() override { if ((bool)on->getVal() != vState[id]) on->setVal(vState[id]); } \
  };

VONOFF(VSwitch, Service::Switch, )
VONOFF(VOutlet, Service::Outlet, new Characteristic::OutletInUse(1);)
VONOFF(VLight, Service::LightBulb, )

struct VContact : Service::ContactSensor {
  SpanCharacteristic* st;
  uint8_t id;
  VContact(uint8_t i, const char* n) : Service::ContactSensor(), id(i) {
    new Characteristic::Name(n);
    st = new Characteristic::ContactSensorState(vState[i] ? 1 : 0);    // 1 = 打开（没接触）
  }
  void loop() override { int want = vState[id] ? 1 : 0; if (st->getVal() != want) st->setVal(want); }
};

struct VMotion : Service::MotionSensor {
  SpanCharacteristic* m;
  uint8_t id;
  VMotion(uint8_t i, const char* n) : Service::MotionSensor(), id(i) {
    new Characteristic::Name(n);
    m = new Characteristic::MotionDetected(vState[i]);
  }
  void loop() override { if ((bool)m->getVal() != vState[id]) m->setVal(vState[id]); }
};

struct VButton : Service::StatelessProgrammableSwitch {
  SpanCharacteristic* ev;
  uint8_t id;
  VButton(uint8_t i, const char* n) : Service::StatelessProgrammableSwitch(), id(i) {
    new Characteristic::Name(n);
    ev = new Characteristic::ProgrammableSwitchEvent();
  }
  void loop() override { int8_t k = virtTakePress(id); if (k >= 0) ev->setVal(k); }
};

static uint32_t virtAid(uint8_t id) { return 5000 + id; }

static void buildVirtual(const VDev& v) {
  const char* n = keep(v.name);
  accessory(virtAid(v.id), n);
  switch (v.type) {
    case V_OUTLET:  new VOutlet(v.id, n); break;
    case V_LIGHT:   new VLight(v.id, n); break;
    case V_OCC:     new OccSensor(&vState[v.id], n); break;
    case V_CONTACT: new VContact(v.id, n); break;
    case V_MOTION:  new VMotion(v.id, n); break;
    case V_BUTTON:  new VButton(v.id, n); break;
    default:        new VSwitch(v.id, n); break;
  }
}

void hkAddVirtual(uint8_t id) {
  VDev* v = findVirtual(id);
  if (!v) return;
  homeSpan.deleteAccessory(virtAid(id));
  buildVirtual(*v);
  homeSpan.updateDatabase();
}
void hkRemoveVirtual(uint8_t id) {
  if (homeSpan.deleteAccessory(virtAid(id))) homeSpan.updateDatabase();
}

// 米家门窗：家庭 App 里是门窗传感器
struct MiContact : Service::ContactSensor {
  SpanCharacteristic* st;
  uint8_t id;
  MiContact(uint8_t i, const char* n) : Service::ContactSensor(), id(i) {
    new Characteristic::Name(n);
    st = new Characteristic::ContactSensorState(hkMiOpen[i] ? 1 : 0);   // 1 = 打开（没接触）
  }
  void loop() override { int want = hkMiOpen[id] ? 1 : 0; if (st->getVal() != want) st->setVal(want); }
};

static uint32_t miAid(uint8_t id) { return 6000 + id; }

static void buildMi(const MiDev& m) {
  const char* n = keep(m.name);
  accessory(miAid(m.id), n);
  new MiContact(m.id, n);
}

void hkAddMi(uint8_t id) {
  MiDev* m = findMi(id);
  if (!m) return;
  homeSpan.deleteAccessory(miAid(id));
  buildMi(*m);
  homeSpan.updateDatabase();
}
void hkRemoveMi(uint8_t id) {
  if (homeSpan.deleteAccessory(miAid(id))) homeSpan.updateDatabase();
}

// ---------- 大金空气 ----------
AirData airData;
static const uint32_t AIR_AID = 7;

bool airFresh() { return airData.ms && millis() - airData.ms < AIR_STALE_MS; }

// 变化够大才通知手机，免得一直推
static void airPut(SpanCharacteristic* c, float v, float lo, float hi, float step) {
  if (isnan(v)) return;
  v = constrain(v, lo, hi);
  if (fabsf(c->getVal<float>() - v) >= step) c->setVal(v);
}
static void airActive(SpanCharacteristic* c, float v) {
  bool want = airFresh() && !isnan(v);
  if ((bool)c->getVal() != want) c->setVal(want);
}
static float airInit(float v, float lo, float hi) { return isnan(v) ? lo : constrain(v, lo, hi); }

struct AirTemp : Service::TemperatureSensor {
  SpanCharacteristic *v, *act;
  AirTemp() : Service::TemperatureSensor() {
    new Characteristic::Name("大金温度");
    v = (new Characteristic::CurrentTemperature(airInit(airData.temp, 0, 60)))->setRange(-20, 60, 0.1);
    act = new Characteristic::StatusActive(airFresh());
  }
  void loop() override { airPut(v, airData.temp, -20, 60, 0.1f); airActive(act, airData.temp); }
};

struct AirHum : Service::HumiditySensor {
  SpanCharacteristic *v, *act;
  AirHum() : Service::HumiditySensor() {
    new Characteristic::Name("大金湿度");
    v = new Characteristic::CurrentRelativeHumidity(airInit(airData.hum, 0, 100));
    act = new Characteristic::StatusActive(airFresh());
  }
  void loop() override { airPut(v, airData.hum, 0, 100, 1); airActive(act, airData.hum); }
};

struct AirCO2 : Service::CarbonDioxideSensor {
  SpanCharacteristic *v, *det, *act;
  AirCO2() : Service::CarbonDioxideSensor() {
    new Characteristic::Name("大金二氧化碳");
    det = new Characteristic::CarbonDioxideDetected(0);
    v = new Characteristic::CarbonDioxideLevel(airInit(airData.co2, 0, 100000));
    act = new Characteristic::StatusActive(airFresh());
  }
  void loop() override {
    airPut(v, airData.co2, 0, 100000, 10);
    airActive(act, airData.co2);
    if (isnan(airData.co2)) return;
    // 2000 以上算「检测到二氧化碳」，降到 1800 以下才恢复
    int d = det->getVal(), want = airData.co2 >= 2000 ? 1 : (airData.co2 < 1800 ? 0 : d);
    if (d != want) det->setVal(want);
  }
};

struct AirPM : Service::AirQualitySensor {
  SpanCharacteristic *q, *v, *act;
  // 按国标 24 小时 PM2.5 分级：35 / 75 / 115 / 150
  static int level(float p) { return isnan(p) ? 0 : p <= 35 ? 1 : p <= 75 ? 2 : p <= 115 ? 3 : p <= 150 ? 4 : 5; }
  AirPM() : Service::AirQualitySensor() {
    new Characteristic::Name("大金空气质量");
    q = new Characteristic::AirQuality(level(airData.pm25));
    v = new Characteristic::PM25Density(airInit(airData.pm25, 0, 1000));
    act = new Characteristic::StatusActive(airFresh());
  }
  void loop() override {
    airPut(v, airData.pm25, 0, 1000, 1);
    airActive(act, airData.pm25);
    int want = level(airData.pm25);
    if (q->getVal() != want) q->setVal(want);
  }
};

static void buildAir() {
  accessory(AIR_AID, "大金空气");
  new AirTemp();
  new AirHum();
  new AirCO2();
  new AirPM();
}

void hkAirSet(bool on) {
  if (airData.on == on) return;
  airData.on = on;
  Preferences pr;
  pr.begin("abo", false);
  pr.putBool("air", on);
  pr.end();
  if (on) buildAir();
  else homeSpan.deleteAccessory(AIR_AID);
  homeSpan.updateDatabase();
}

static uint32_t zoneAid(uint8_t id)   { return 3000 + id; }
static uint32_t sensorAid(uint8_t id) { return 4000 + id; }

static void buildZone(const Zone& z) {
  const char* n = keep(z.name + "有人");
  accessory(zoneAid(z.id), n);
  new OccSensor(&hkZoneOcc[z.id], n);
}

static void buildSensor(const VSensor& v) {
  const char* n = keep(v.name);
  accessory(sensorAid(v.id), n);
  if (v.trig) new PulseMotion(&hkSensor[v.id], n);
  else        new OccSensor(&hkSensor[v.id], n);
}

void hkAddZone(uint8_t id) {
  Zone* z = findZone(id);
  if (!z) return;
  homeSpan.deleteAccessory(zoneAid(id));
  buildZone(*z);
  homeSpan.updateDatabase();
}
void hkRemoveZone(uint8_t id) {
  if (homeSpan.deleteAccessory(zoneAid(id))) homeSpan.updateDatabase();
}
void hkAddSensor(uint8_t id) {
  VSensor* v = findSensor(id);
  if (!v) return;
  homeSpan.deleteAccessory(sensorAid(id));
  buildSensor(*v);
  homeSpan.updateDatabase();
}
void hkRemoveSensor(uint8_t id) {
  if (homeSpan.deleteAccessory(sensorAid(id))) homeSpan.updateDatabase();
}

void hkBuild() {
  accessory(1, "阿波在家");                       // 桥接器本身

  accessory(2, "小爱播报");
  new XiaoaiSwitch();

  accessory(3, "有人在家");
  new ShowSwitch(&hkAnyone, "有人在家");

  accessory(4, "有人在家传感器");
  new OccSensor(&hkAnyone, "有人在家传感器");

  for (auto& p : cfg.people) {
    String sw = p.name + "在家";
    String ss = p.name + "在家传感器";
    const char* swn = keep(sw);
    const char* ssn = keep(ss);
    accessory(100 + p.id * 2, swn);
    new ShowSwitch(&hkPersonHome[p.id], swn);
    accessory(101 + p.id * 2, ssn);
    new OccSensor(&hkPersonHome[p.id], ssn);
  }

  for (auto& d : cfg.devices) buildDevice(d);
  for (auto& z : cfg.zones) buildZone(z);
  for (auto& v : cfg.sensors) buildSensor(v);
  for (auto& v : cfg.vdevs) buildVirtual(v);
  for (auto& m : cfg.mis) buildMi(m);

  Preferences pr;
  pr.begin("abo", false);
  airData.on = pr.getBool("air", false);
  pr.end();
  if (airData.on) buildAir();
}

void hkEnsurePairingCode() {
  Preferences pr;
  pr.begin("abo", false);
  if (!pr.getBool("pcset", false)) {
    homeSpan.setPairingCode(HK_PAIR_CODE);
    pr.putBool("pcset", true);
  }
  pr.end();
}

bool hkPaired() {
  return homeSpan.controllerListBegin() != homeSpan.controllerListEnd();
}
