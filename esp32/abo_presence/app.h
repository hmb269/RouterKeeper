// 阿波在家 · ESP32-S3 蓝牙在家检测 + HomeKit
// 共享声明
#pragma once
#include <Arduino.h>
#include <vector>
#include <time.h>

#define FW_VERSION      "1.8.0"
#define MAX_PEOPLE      8
#define MAX_DEVICES     20
#define MAX_ZONES       8
#define MAX_SENSORS     16
#define MAX_CONDS       6
#define MAX_VIRTUAL     24
#define MAX_MI          8
#define HK_PAIR_CODE    "38291746"          // HomeKit 配对码 382-91-746
#define WIFI_STALE_MS   (15UL * 60UL * 1000UL) // TR3000 超过 15 分钟没更新 Wi-Fi 状态就视为离线

enum DevType : uint8_t { DEV_WATCH = 0, DEV_PHONE = 1, DEV_OTHER = 2 };
enum Rule    : uint8_t { RULE_WATCH = 0, RULE_ANY = 1, RULE_DEV = 2 };

struct Person {
  uint8_t id;
  String  name;
  uint8_t rule;          // RULE_WATCH：有手表时只看手表；RULE_ANY：任一设备；RULE_DEV：只看 main 这台
  uint8_t main = 0;      // RULE_DEV 时以哪台设备为准
};

struct Device {
  uint8_t id;
  uint8_t person;
  String  name;
  uint8_t type;          // DevType
  uint8_t irk[16];       // 高位在前（和 ESPresense 的 irk 十六进制一致）
  bool    orderKnown;    // 手动录入的 IRK 字节序不确定，第一次匹配成功后自动纠正
  String  ip;            // 可选：给 TR3000 做 Wi-Fi 在线检测
  bool    hasId = false; // 录入时记下的身份地址（蓝牙芯片自己解析了私有地址时，上报的就是它）
  uint8_t idAddr[6];
};

// 区域：按信号强弱划分（离板子越近信号越强），rssi 在 [rmin, rmax] 之间算在这个区域
struct Zone {
  uint8_t id;
  String  name;
  int8_t  rmax;          // 强的一端，例如 -40
  int8_t  rmin;          // 弱的一端，例如 -60
};

// 自定义传感器的条件
enum CondKind : uint8_t {
  C_DEV_HERE = 1,        // 设备 target 在家
  C_PERSON_HOME = 2,     // 成员 target 在家
  C_DEV_ZONE = 3,        // 设备 target 在区域 zone
  C_PERSON_ZONE = 4,     // 成员 target 的任一设备在区域 zone
  C_ANYONE = 5,          // 有人在家
  C_ZONE_OCC = 6,        // 区域 zone 里有人
  C_VIRTUAL = 7,         // 虚拟设备 target 开着
  // 8 = 自定义传感器，只在路由管家的规则里用
  C_SUN = 9,             // 天亮着：日出 + a 分钟 到 日落 + b 分钟（取反 = 天黑了）
};
struct Cond {
  uint8_t kind;
  uint8_t target;
  uint8_t zone;
  bool    neg;           // 取反：「不在家」「不在厨房」
  int16_t a = 0;         // C_SUN：日出提前 / 推后几分钟（负数 = 提前）
  int16_t b = 0;         // C_SUN：日落提前 / 推后几分钟
};
struct VSensor {
  uint8_t id;
  String  name;
  uint8_t mode;          // 0 = 全部满足，1 = 任一满足
  uint16_t onDelay;      // 条件成立持续多少秒才触发
  uint16_t offDelay;     // 条件不成立持续多少秒才恢复
  uint8_t trig = 0;      // 0 = 状态（成立期间一直触发），1 = 变成成立时触发一下，2 = 变成不成立时触发一下，3 = 两种变化都触发一下
  uint16_t pulse = 10;   // trig≠0 时，触发一下持续多少秒（家庭 App 里是「检测到运动」）
  std::vector<Cond> conds;
};

// 虚拟设备：只存在于家庭 App 里的开关 / 传感器，拿来做自动化、控制中心快捷开关
enum VType : uint8_t { V_SWITCH = 0, V_OUTLET = 1, V_LIGHT = 2, V_OCC = 3, V_CONTACT = 4, V_MOTION = 5, V_BUTTON = 6 };
struct VDev {
  uint8_t  id;
  String   name;
  uint8_t  type;
  uint16_t autoOff;      // 打开后多少秒自动关（0 = 不自动关）
  bool     persist;      // 重启后保持原来的状态
};

// 米家蓝牙门窗传感器（米家门窗传感器 2）：收它的加密广播，用 bindkey 解开
struct MiDev {
  uint8_t id;
  String  name;
  uint8_t mac[6] = {0};  // 显示顺序（AA:BB:CC:…）；全 0 = 还没认出来
  uint8_t key[16] = {0}; // bindkey
  bool    door = false;  // 当大门门磁用：开关都算一次开门信号
};

struct Settings {
  uint16_t awaySec   = 180;              // 多久没检测到算离家（0 = 一扫不到就算）
  uint8_t  doorVid   = 0;                // 门磁确认出门：家庭 App 里开门时打开的那个虚拟开关 id（0 = 不用）
  uint16_t doorWin   = 600;              // 开门后多少秒内信号没了才算出门
  uint16_t doorMax   = 3600;             // 没检测到开门，但这个人所有设备都没信号这么久，也算出门（0 = 不算）
  uint16_t holdSec   = 600;              // 「以手表为准」时：手表没信号但同一人的手机还在，再多等多久才算出门（0 = 不多等）
  uint16_t zoneHold  = 10;               // 新区域要连续待满多少秒才切过去（防乱跳）
  uint16_t zoneStale = 30;               // 多少秒没收到信号就不算在任何区域
  uint8_t  scanMode  = 1;                // 蓝牙扫描强度：0 省电 25%，1 均衡 70%，2 全力 100%
  int8_t   rssiMin   = -100;             // 比这个弱的信号忽略
  String   mqttHost  = "192.168.31.2";
  uint16_t mqttPort  = 1883;
  String   mqttUser  = "";
  String   mqttPass  = "";
  String   prefix    = "abo";
  uint8_t  ledPin    = 48;
  uint8_t  ledBright = 10;               // 0~100，0 = 平时不亮
  String   webPass   = "";
  bool     xiaoai    = true;             // 小爱播报总开关
  float    lat       = 22.63f;           // 算日出日落用的位置（默认玉林）
  float    lon       = 110.15f;
};

struct Config {
  std::vector<Person> people;
  std::vector<Device> devices;
  std::vector<Zone>   zones;
  std::vector<VSensor> sensors;
  std::vector<VDev>   vdevs;
  std::vector<MiDev>  mis;
  Settings s;
  uint8_t nextPid = 1;
  uint8_t nextDid = 1;
  uint8_t nextZid = 1;
  uint8_t nextSid = 1;
  uint8_t nextVid = 1;
  uint8_t nextMid = 1;
};

struct DevRuntime {
  volatile uint32_t lastBleMs = 0;   // 0 = 从未检测到
  volatile int16_t  rssi      = -127;
  bool     wifiOnline = false;
  uint32_t wifiUpdMs  = 0;
  // 信号间隔统计：每 5 分钟一段，看「最长多久没收到」，帮你定离家秒数
  uint32_t gapCur = 0, gapPrev = 0, gapStart = 0;
  uint16_t hitsCur = 0, hitsPrev = 0;
};

struct PersonRuntime {
  bool     home      = false;
  uint32_t changedMs = 0;
};

extern Config        cfg;
extern DevRuntime    devRt[256];
extern PersonRuntime perRt[256];
extern bool          hkPersonHome[256];
extern bool          hkAnyone;
extern bool          hkDevHere[256];
extern uint8_t       devZone[256];     // 设备当前所在区域 id，0 = 不在任何区域
extern bool          hkZoneOcc[256];
extern bool          hkSensor[256];
extern bool          vState[256];      // 虚拟设备状态
extern uint32_t      lastDoorMs;
extern int8_t        miState[256];     // 米家门窗：-1 不知道，0 关，1 开
extern int8_t        miBat[256];
extern uint32_t      miLastMs[256];
extern uint16_t      miLastOid[256];
extern volatile uint32_t miFe95, miTry;   // 收到的小米广播条数、拿 bindkey 试着认地址的次数
extern uint32_t      miChangeMs[256];
extern bool          hkMiOpen[256];       // 最近一次开门（门磁虚拟开关被打开）的时间，0 = 开机后还没开过
extern String        nodeId;
extern uint32_t      rebootAt;
extern int           hsStatus;

// config.cpp
void    cfgLoad();
void    cfgSave();
Person* findPerson(uint8_t id);
Device* findDevice(uint8_t id);
Zone*   findZone(uint8_t id);
VSensor* findSensor(uint8_t id);
VDev*   findVirtual(uint8_t id);
String  cfgToJson(bool forBackup);
bool    cfgFromJson(const String& json, Config& out);
String  bytesToHex(const uint8_t* b, int n);
bool    parseIrk(const String& in, uint8_t out[16]);
const char* typeName(uint8_t t);
uint8_t typeFromName(const String& s);
void    scheduleReboot(uint32_t ms);
void    setXiaoai(bool on, const char* src);

// presence.cpp
void presenceInit();
void presenceLoop();
bool devicePresent(const Device& d, uint32_t now);
void presenceFreeze();       // 录入期间暂停扫描，结束时给在家的人续期
uint32_t awayMs();
bool sensorRaw(const VSensor& v);
void sensorReset(uint8_t id);

// sun.cpp
void sunBegin();
bool sunReady();
int  sunRiseMin();       // 当地时间离午夜多少分钟，没对时返回 -1
int  sunSetMin();
int  nowMin();
bool sunDay(int a, int b);      // 新建 / 改了条件：重新取当前状态，不算一次变化

// ble.cpp
void bleInit();
void bleLoop();
void bleRebuildIrks();
bool bleStartEnroll(uint8_t person, uint8_t type, const String& name);
void bleCancelEnroll();
bool bleEnrolling();
uint32_t bleEnrollRemainSec();
String bleEnrollResult();
uint8_t bleEnrollPerson();
uint8_t bleEnrollType();
void bleStopAll();           // OTA 前停掉蓝牙
void bleApplyScan();         // 改了扫描强度后重新设置
uint32_t bleAdvCount();
uint32_t bleRpaCount();
uint32_t bleHitCount();

// homekit.cpp
void hkBuild();
void hkEnsurePairingCode();
bool hkPaired();
void hkAddDevice(uint8_t id);      // 新增 / 修改设备后刷新它在家庭 App 里的传感器
void hkRemoveDevice(uint8_t id);
void hkAddZone(uint8_t id);
void hkRemoveZone(uint8_t id);
void hkAddSensor(uint8_t id);
void hkRemoveSensor(uint8_t id);
void hkAddVirtual(uint8_t id);
void hkRemoveVirtual(uint8_t id);
void hkAddMi(uint8_t id);
void hkRemoveMi(uint8_t id);
// 大金空气：路由器把读数发过来，在家庭 App 里是温度 / 湿度 / 二氧化碳 / 空气质量四个传感器
#define AIR_STALE_MS    (10UL * 60UL * 1000UL)   // 超过 10 分钟没收到新读数，标成「不在工作」
struct AirData { bool on = false; float co2 = NAN, pm25 = NAN, temp = NAN, hum = NAN; uint32_t ms = 0; };
extern AirData airData;
bool airFresh();
void hkAirSet(bool on);            // 接入 / 退出苹果家庭（会记住，重启后还在）

// virtual.cpp
void virtInit();
void virtLoop();
void virtSet(uint8_t id, bool on, const char* src);
void virtPress(uint8_t id, uint8_t kind);     // 按钮：0 单击 1 双击 2 长按
int8_t virtTakePress(uint8_t id);             // HomeKit 取走待发的按键，没有返回 -1
const char* vTypeName(uint8_t t);
uint8_t vTypeFromName(const String& s);

// mibeacon.cpp
void   miInit();
void   miLoop();
void   miRebuild();
void   miOnAdv(const uint8_t a[6], const uint8_t* d, size_t n, int rssi);
// 排查用：附近发小米蓝牙广播（0xFE95）的设备
struct MiSeen { uint8_t addr[6]; uint16_t pid; uint8_t fcHi, fcLo; int8_t rssi; uint32_t n, enc, fail; uint32_t lastMs; };
#define MI_SEEN_MAX 16
extern MiSeen miSeen[MI_SEEN_MAX];
extern volatile uint8_t miSeenCnt;
MiDev* findMi(uint8_t id);
bool   parseMac(const String& in, uint8_t out[6]);
String macToStr(const uint8_t m[6]);

// mqtt.cpp
void mqttLoop();
bool mqttConnected();
void mqttPublishPerson(const Person& p);
void mqttPublishAnyone();
void mqttPublishDevices();
void mqttPublishXiaoai();
void mqttClearPerson(uint8_t id);
void mqttPublishAll();
void mqttReconnectNow();
bool mqttEverConnected();
void mqttPublishZone(uint8_t devId);
void mqttPublishZoneOcc(uint8_t zoneId);
void mqttPublishSensor(uint8_t sid);
void mqttPublishVirtual(uint8_t id);
void mqttPublishPress(uint8_t id, uint8_t kind);
void mqttPublishMi(uint8_t id);

// scale.cpp（香山体脂秤）
struct ScaleRec {
  uint32_t id;
  uint32_t ms;                 // 称的时候的 millis()
  time_t   t;                  // 称的时间（没对时为 0）
  uint16_t raw;                // 体重 ×100
  uint8_t  owner = 0;          // 只有一个人在家时就是他，否则 0 = 等认领
  std::vector<uint8_t> home;   // 称的时候在家的人
  String   claimedBy;          // 谁领走了（手机上「阿波」报的名字），空 = 还没人领
};
void scaleOnAdv(const uint8_t* m, size_t n);
void scaleLoop();
uint32_t scalePktCount();
const std::vector<ScaleRec>& scaleRecs();
ScaleRec* scaleFind(uint32_t id);
float scaleLiveKg(uint32_t& agoMs);
bool scaleDelete(uint32_t id);
void scaleClear();
void mqttPublishScale(const ScaleRec& r);

// web.cpp
void webBegin();
void webLoop();

// net（abo_presence.ino）
extern uint32_t wifiDropCount;
extern int      wifiLastReason;
extern uint32_t netKickCount;
const char* resetReasonText();

// led.cpp
void ledInit();
void ledLoop();
void ledOnStatus(int st);
