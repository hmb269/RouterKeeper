// 蓝牙：持续被动扫描 + IRK 解析私有地址 + 录入（模拟心率带让手表/手机配对交出 IRK）
#include "app.h"
#include <NimBLEDevice.h>
#include "mbedtls/aes.h"
#ifdef USING_NIMBLE_ARDUINO_HEADERS
#include "nimble/nimble/host/include/host/ble_store.h"
#include "nimble/nimble/host/include/host/ble_gap.h"
#else
#include "host/ble_store.h"
#include "host/ble_gap.h"
#endif

#define BLE_NAME "阿波在家"
#define ENROLL_MS 120000UL

struct IrkEntry {
  uint8_t devId;
  bool    tryRev;
  bool    hasId;
  uint8_t idAddr[6];
  mbedtls_aes_context fwd;
  mbedtls_aes_context rev;
};

struct CacheEnt {
  uint8_t  a[6];
  int16_t  dev;      // -1 = 不是已知设备
  uint32_t ts;
  bool     used;
};

static std::vector<IrkEntry*> irks;
static SemaphoreHandle_t mtx = nullptr;
static CacheEnt cache[96];
static uint8_t  cacheNext = 0;
static volatile uint32_t advCount = 0;
static volatile uint32_t rpaCount = 0;    // 收到的私有地址广播（苹果设备都用这种）
static volatile uint32_t hitCount = 0;    // 认出是已录入设备的次数
static volatile int16_t  fixOrderDev = -1;   // 手动 IRK 反序匹配成功
static volatile int16_t  confirmDev  = -1;   // 手动 IRK 正序匹配成功

static NimBLEScan*           scan     = nullptr;
static NimBLEServer*         server   = nullptr;
static NimBLECharacteristic* hrChar   = nullptr;
static bool     scanPaused  = false;
static uint32_t lastScanTry = 0;

static bool     enrolling    = false;
static uint32_t enrollEnd    = 0;
static uint8_t  enrollPerson = 0;
static uint8_t  enrollTypeV  = 0;
static String   enrollName;
static String   enrollResult;
static uint32_t lastNotify   = 0;
static bool     bondDelPending = false;
static ble_addr_t bondDelAddr;
static uint32_t bondDelAt    = 0;

uint32_t bleAdvCount() { return advCount; }
uint32_t bleRpaCount() { return rpaCount; }
uint32_t bleHitCount() { return hitCount; }
bool     bleEnrolling() { return enrolling; }
uint32_t bleEnrollRemainSec() {
  if (!enrolling) return 0;
  int32_t left = (int32_t)(enrollEnd - millis());
  return left > 0 ? (uint32_t)left / 1000 : 0;
}
String   bleEnrollResult() { return enrollResult; }
uint8_t  bleEnrollPerson() { return enrollPerson; }
uint8_t  bleEnrollType() { return enrollTypeV; }

// ---------- RPA 解析（蓝牙规范 ah 函数） ----------
static bool resolveRpa(mbedtls_aes_context* ctx, const uint8_t* a) {
  // a 为小端地址：a[0..2] = hash，a[3..5] = prand
  uint8_t plain[16] = {0}, cipher[16];
  plain[13] = a[5]; plain[14] = a[4]; plain[15] = a[3];
  if (mbedtls_aes_crypt_ecb(ctx, MBEDTLS_AES_ENCRYPT, plain, cipher) != 0) return false;
  return cipher[15] == a[0] && cipher[14] == a[1] && cipher[13] == a[2];
}

void bleRebuildIrks() {
  if (!mtx) return;
  xSemaphoreTake(mtx, portMAX_DELAY);
  for (auto* e : irks) { mbedtls_aes_free(&e->fwd); mbedtls_aes_free(&e->rev); delete e; }
  irks.clear();
  for (auto& d : cfg.devices) {
    auto* e = new IrkEntry();
    e->devId  = d.id;
    e->tryRev = !d.orderKnown;
    e->hasId  = d.hasId;
    if (d.hasId) memcpy(e->idAddr, d.idAddr, 6);
    mbedtls_aes_init(&e->fwd);
    mbedtls_aes_init(&e->rev);
    mbedtls_aes_setkey_enc(&e->fwd, d.irk, 128);
    if (e->tryRev) {
      uint8_t r[16];
      for (int i = 0; i < 16; i++) r[i] = d.irk[15 - i];
      mbedtls_aes_setkey_enc(&e->rev, r, 128);
    }
    irks.push_back(e);
  }
  memset(cache, 0, sizeof(cache));
  xSemaphoreGive(mtx);
}

// ---------- 扫描回调（在 NimBLE 任务里运行） ----------
class ScanCB : public NimBLEScanCallbacks {
  void onResult(const NimBLEAdvertisedDevice* adv) override {
    advCount = advCount + 1;
    const NimBLEAddress& addr = adv->getAddress();
    uint8_t type = addr.getType();
    const uint8_t* a = addr.getVal();
    if (adv->haveManufacturerData()) {                         // 香山体脂秤的广播
      std::string md = adv->getManufacturerData();
      if (md.size() >= 14) scaleOnAdv((const uint8_t*)md.data(), md.size());
    }
    if (!cfg.mis.empty() && adv->haveServiceData()) {          // 米家门窗传感器的广播
      std::string sd = adv->getServiceData(NimBLEUUID((uint16_t)0xFE95));
      if (sd.size() >= 5) miOnAdv(a, (const uint8_t*)sd.data(), sd.size(), adv->getRSSI());
    }
    // 普通情况：可解析私有地址（RPA），用 IRK 算
    // 特殊情况：蓝牙芯片已经替我们解析过（配对后会这样），上报的是身份地址（类型 2/3 或公有地址）
    bool isRpa = (type == BLE_ADDR_RANDOM) && ((a[5] & 0xC0) == 0x40);
    bool isId  = (type == BLE_ADDR_PUBLIC_ID) || (type == BLE_ADDR_RANDOM_ID) || (type == BLE_ADDR_PUBLIC);
    if (!isRpa && !isId) return;
    if (isRpa) rpaCount = rpaCount + 1;
    int rssi = adv->getRSSI();
    if (rssi < cfg.s.rssiMin) return;
    if (xSemaphoreTake(mtx, pdMS_TO_TICKS(5)) != pdTRUE) return;

    uint32_t now = millis();
    int dev = -2;
    for (auto& c : cache) {
      if (c.used && memcmp(c.a, a, 6) == 0) { dev = c.dev; c.ts = now; break; }
    }
    if (dev == -2) {
      dev = -1;
      for (auto* e : irks) {
        if (e->hasId && memcmp(e->idAddr, a, 6) == 0) { dev = e->devId; break; }
        if (!isRpa) continue;
        if (resolveRpa(&e->fwd, a)) { dev = e->devId; if (e->tryRev) confirmDev = e->devId; break; }
        if (e->tryRev && resolveRpa(&e->rev, a)) { dev = e->devId; fixOrderDev = e->devId; break; }
      }
      CacheEnt& c = cache[cacheNext];
      cacheNext = (cacheNext + 1) % (sizeof(cache) / sizeof(cache[0]));
      memcpy(c.a, a, 6); c.dev = dev; c.ts = now; c.used = true;
    }
    xSemaphoreGive(mtx);

    if (dev >= 0) {
      hitCount = hitCount + 1;
      DevRuntime& r = devRt[dev];
      uint32_t prev = r.lastBleMs;
      if (prev) {
        int32_t gap = (int32_t)(now - prev);
        if (gap > 0 && gap < 600000 && (uint32_t)gap > r.gapCur) r.gapCur = gap;
      }
      if (!r.gapStart || (int32_t)(now - r.gapStart) > 300000) {
        r.gapPrev = r.gapCur; r.gapCur = 0; r.gapStart = now | 1;
        r.hitsPrev = r.hitsCur; r.hitsCur = 0;
      }
      if (r.hitsCur < 65000) r.hitsCur++;
      if (r.lastBleMs == 0) Serial.printf("[蓝牙] 第一次认出设备 %d，地址类型 %d，信号 %d\n", dev, type, rssi);
      int16_t old = r.rssi;
      r.rssi = (old <= -127) ? rssi : (int16_t)((old * 3 + rssi) / 4);
      r.lastBleMs = now | 1;
    }
  }
  void onScanEnd(const NimBLEScanResults&, int reason) override {
    Serial.printf("[蓝牙] 扫描结束 reason=%d\n", reason);
  }
};

// ---------- 录入用的 GATT 服务 ----------
class SrvCB : public NimBLEServerCallbacks {
  void onConnect(NimBLEServer*, NimBLEConnInfo& ci) override {
    Serial.printf("[录入] 有设备连上：%s\n", ci.getAddress().toString().c_str());
    NimBLEDevice::startSecurity(ci.getConnHandle());
  }
  void onDisconnect(NimBLEServer*, NimBLEConnInfo& ci, int reason) override {
    Serial.printf("[录入] 断开 reason=%d\n", reason);
    if (enrolling) NimBLEDevice::getAdvertising()->start();
  }
  void onAuthenticationComplete(NimBLEConnInfo& ci) override {
    Serial.printf("[录入] 配对完成 已绑定=%d 已加密=%d\n", ci.isBonded(), ci.isEncrypted());
  }
};

static void setScanParams();
static void startScan() {
  if (!scan || scanPaused || enrolling) return;
  if (!scan->isScanning()) scan->start(0, false, true);
}

static void stopEnroll() {
  enrolling = false;
  NimBLEDevice::getAdvertising()->stop();
  if (server) {
    for (uint16_t h : server->getPeerDevices()) server->disconnect(h);
  }
  presenceFreeze();
  lastScanTry = 0;
}

static uint8_t allocDeviceId() {
  for (int tries = 0; tries < 255; tries++) {
    uint8_t id = cfg.nextDid++;
    if (cfg.nextDid == 0 || cfg.nextDid == 255) cfg.nextDid = 1;
    if (id != 0 && id != 255 && !findDevice(id)) return id;
  }
  return 0;
}

static void finishEnroll(const uint8_t irk[16], const ble_addr_t& idAddr, uint16_t conn) {
  Device* exist = nullptr;
  for (auto& d : cfg.devices) if (memcmp(d.irk, irk, 16) == 0) exist = &d;
  Person* p = findPerson(enrollPerson);
  String who = p ? p->name : String("?");
  if (exist) {
    memcpy(exist->idAddr, idAddr.val, 6);
    exist->hasId = true;
    exist->person = enrollPerson;
    exist->type   = enrollTypeV;
    if (enrollName.length()) exist->name = enrollName;
    enrollResult = "这台设备之前录过，已更新为「" + who + "」的" + exist->name;
    hkAddDevice(exist->id);
  } else {
    Device d;
    d.id = allocDeviceId();
    d.person = enrollPerson;
    d.type = enrollTypeV;
    d.name = enrollName.length() ? enrollName : String(enrollTypeV == DEV_WATCH ? "手表" : enrollTypeV == DEV_PHONE ? "手机" : "设备");
    memcpy(d.irk, irk, 16);
    d.orderKnown = true;
    memcpy(d.idAddr, idAddr.val, 6);
    d.hasId = true;
    if (d.id == 0) { enrollResult = "设备太多，录入失败"; stopEnroll(); return; }
    cfg.devices.push_back(d);
    enrollResult = "录入成功：「" + who + "」的" + d.name + "，家庭 App 里会多出「" + who + "的" + d.name + "」传感器";
    hkAddDevice(d.id);
  }
  cfgSave();
  bleRebuildIrks();
  mqttPublishDevices();
  Serial.printf("[录入] %s  IRK=%s  身份地址=%s(类型%d)\n", enrollResult.c_str(), bytesToHex(irk, 16).c_str(),
                bytesToHex(idAddr.val, 6).c_str(), idAddr.type);
  server->disconnect(conn);
  bondDelAddr = idAddr;               // 断开后再删绑定，ESP 这边不留配对记录
  bondDelPending = true;
  bondDelAt = millis() + 3000;
  stopEnroll();
}

bool bleStartEnroll(uint8_t person, uint8_t type, const String& name) {
  if (enrolling || !server) return false;
  if (!findPerson(person)) { enrollResult = "成员不存在"; return false; }
  if (cfg.devices.size() >= MAX_DEVICES) { enrollResult = "设备已满（最多 " + String(MAX_DEVICES) + " 台）"; return false; }
  enrollPerson = person;
  enrollTypeV  = type;
  enrollName   = name;
  enrollResult = "";
  presenceFreeze();
  enrolling = true;
  enrollEnd = millis() + ENROLL_MS;
  if (scan) scan->stop();
  NimBLEDevice::getAdvertising()->start();
  Serial.println("[录入] 开始，等待配对（2 分钟）");
  return true;
}

void bleCancelEnroll() {
  if (!enrolling) return;
  enrollResult = "已取消";
  stopEnroll();
}

void bleStopAll() {
  scanPaused = true;
  if (enrolling) stopEnroll();
  if (scan) scan->stop();
}

void bleInit() {
  mtx = xSemaphoreCreateMutex();
  NimBLEDevice::init(BLE_NAME);
  NimBLEDevice::setSecurityAuth(true, true, true);
  NimBLEDevice::setSecurityIOCap(BLE_HS_IO_NO_INPUT_OUTPUT);
  NimBLEDevice::setSecurityInitKey(BLE_SM_PAIR_KEY_DIST_ENC | BLE_SM_PAIR_KEY_DIST_ID);
  NimBLEDevice::setSecurityRespKey(BLE_SM_PAIR_KEY_DIST_ENC | BLE_SM_PAIR_KEY_DIST_ID);
  NimBLEDevice::deleteAllBonds();

  server = NimBLEDevice::createServer();
  server->setCallbacks(new SrvCB());
  server->advertiseOnDisconnect(false);

  NimBLEService* hrs = server->createService("180D");
  hrChar = hrs->createCharacteristic("2A37", NIMBLE_PROPERTY::READ | NIMBLE_PROPERTY::NOTIFY | NIMBLE_PROPERTY::READ_ENC);
  uint8_t hr[2] = {0x06, 70};
  hrChar->setValue(hr, 2);
  NimBLECharacteristic* loc = hrs->createCharacteristic("2A38", NIMBLE_PROPERTY::READ | NIMBLE_PROPERTY::READ_ENC);
  uint8_t l = 1;
  loc->setValue(&l, 1);
  NimBLEService* dis = server->createService("180A");
  dis->createCharacteristic("2A29", NIMBLE_PROPERTY::READ | NIMBLE_PROPERTY::READ_ENC)->setValue("ABO");
  dis->createCharacteristic("2A24", NIMBLE_PROPERTY::READ | NIMBLE_PROPERTY::READ_ENC)->setValue("Presence");
  server->start();

  NimBLEAdvertising* adv = NimBLEDevice::getAdvertising();
  adv->setName(BLE_NAME);
  adv->addServiceUUID("180D");
  adv->setAppearance(0x0340);   // 心率传感器

  bleRebuildIrks();

  scan = NimBLEDevice::getScan();
  scan->setScanCallbacks(new ScanCB(), true);
  scan->setActiveScan(false);
  scan->setDuplicateFilter(0);  // 同一个设备的广播每条都要：米家门窗每次开关只发几条，被过滤掉就收不到
  setScanParams();
  scan->setMaxResults(0);       // 不缓存结果，只走回调
  startScan();
  Serial.println("[蓝牙] 扫描已启动");
}

// 扫描强度（单位 0.625ms）：省电 100ms 里听 25ms；均衡 100ms 里听 70ms；全力一直听
static void setScanParams() {
  switch (cfg.s.scanMode) {
    case 0:  scan->setInterval(160); scan->setWindow(40);  break;
    case 2:  scan->setInterval(160); scan->setWindow(160); break;
    default: scan->setInterval(160); scan->setWindow(112); break;
  }
}

void bleApplyScan() {
  if (!scan) return;
  bool was = scan->isScanning();
  if (was) scan->stop();
  setScanParams();
  Serial.printf("[蓝牙] 扫描强度 %d\n", cfg.s.scanMode);
  if (was && !scanPaused && !enrolling) startScan();
}

void bleLoop() {
  uint32_t now = millis();

  if (enrolling) {
    if (server->getConnectedCount() && now - lastNotify > 1000) {
      lastNotify = now;
      uint8_t hr[2] = {0x06, (uint8_t)(62 + (now / 1000) % 12)};
      hrChar->setValue(hr, 2);
      hrChar->notify();
    }
    for (uint16_t h : server->getPeerDevices()) {
      struct ble_gap_conn_desc desc;
      if (ble_gap_conn_find(h, &desc) != 0) continue;
      struct ble_store_key_sec key;
      memset(&key, 0, sizeof(key));
      key.peer_addr = desc.peer_id_addr;
      struct ble_store_value_sec val;
      if (ble_store_read_peer_sec(&key, &val) != 0 || !val.irk_present) continue;
      uint8_t irk[16];
      for (int i = 0; i < 16; i++) irk[i] = val.irk[15 - i];   // 转成高位在前
      finishEnroll(irk, desc.peer_id_addr, h);
      break;
    }
    if (enrolling && (int32_t)(now - enrollEnd) >= 0) {
      enrollResult = "超时：2 分钟内没有设备完成配对";
      stopEnroll();
    }
  } else if (!scanPaused && now - lastScanTry > 5000) {
    lastScanTry = now;
    startScan();
  }

  if (bondDelPending && (int32_t)(now - bondDelAt) >= 0) {
    bondDelPending = false;
    NimBLEDevice::deleteBond(NimBLEAddress(bondDelAddr));
  }

  // 手动录入的 IRK 第一次匹配成功：确认字节序并保存
  int16_t fix = fixOrderDev;
  if (fix >= 0) {
    fixOrderDev = -1;
    Device* d = findDevice(fix);
    if (d && !d->orderKnown) {
      uint8_t r[16];
      for (int i = 0; i < 16; i++) r[i] = d->irk[15 - i];
      memcpy(d->irk, r, 16);
      d->orderKnown = true;
      cfgSave();
      bleRebuildIrks();
      Serial.printf("[蓝牙] %s 的 IRK 字节序已自动纠正\n", d->name.c_str());
    }
  }
  int16_t ok = confirmDev;
  if (ok >= 0) {
    confirmDev = -1;
    Device* d = findDevice(ok);
    if (d && !d->orderKnown) {
      d->orderKnown = true;
      cfgSave();
      bleRebuildIrks();
      Serial.printf("[蓝牙] %s 的 IRK 已确认\n", d->name.c_str());
    }
  }
}
