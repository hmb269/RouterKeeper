// 米家蓝牙门窗传感器（米家门窗传感器 2，MCCGQ02HL）：直接收它的蓝牙广播（MiBeacon v4/v5，AES-CCM 加密），
// 用小米云端给的 bindkey 解开，得到开 / 关门。家庭 App 里显示成一个门窗传感器；
// 勾了「当大门门磁用」的，开门、关门都算一次开门信号（门磁确认出门）。
#include "app.h"
#include "mbedtls/ccm.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"

int8_t   miState[256];      // -1 不知道，0 关着，1 开着
int8_t   miBat[256];        // 电量 %，-1 不知道
uint32_t miLastMs[256];     // 最后一次收到它的广播
uint32_t miChangeMs[256];   // 最后一次开 / 关的时间
bool     hkMiOpen[256];
uint16_t miLastOid[256];   // 最后一次解出来的对象编号（排查用）
volatile uint32_t miFe95 = 0, miTry = 0;
MiSeen miSeen[MI_SEEN_MAX];
volatile uint8_t miSeenCnt = 0;

// 记一下是谁发的小米广播（排查收不到 / 解不开用）
static MiSeen* seenRec(const uint8_t a[6], const uint8_t* d, int rssi) {
  MiSeen* s = nullptr;
  for (uint8_t k = 0; k < miSeenCnt; k++) if (memcmp(miSeen[k].addr, a, 6) == 0) { s = &miSeen[k]; break; }
  if (!s) {
    if (miSeenCnt < MI_SEEN_MAX) s = &miSeen[miSeenCnt++];
    else {                                   // 满了：顶掉最久没出现的
      s = &miSeen[0];
      for (uint8_t k = 1; k < MI_SEEN_MAX; k++) if (miSeen[k].lastMs < s->lastMs) s = &miSeen[k];
    }
    memset(s, 0, sizeof(MiSeen));
    memcpy(s->addr, a, 6);
  }
  s->pid = d[2] | (d[3] << 8);
  s->fcLo = d[0]; s->fcHi = d[1];
  s->rssi = (int8_t)rssi;
  s->n++;
  if (d[0] & 0x08) s->enc++;
  s->lastMs = millis() | 1;
  return s;
}

struct MiEnt {
  uint8_t id;
  uint8_t addr[6];          // 蓝牙地址，跟扫描回调里拿到的字节顺序一样（低位在前）
  uint8_t key[16];
  bool    door;
  int16_t lastCnt = -1;     // 上一条处理过的帧序号，重复广播不重复处理
  bool    learn = false;    // 小米云端没给蓝牙地址：等它发广播时，用 bindkey 能解开的那个就是它
};
static std::vector<MiEnt> ents;
static SemaphoreHandle_t miMtx = nullptr;

// 状态变化先放这里，主循环里再发 MQTT / 存盘（扫描回调在蓝牙任务里，不能做这些）
static volatile bool pendingPub[256];
static volatile bool pendingLearn[256];
static uint8_t learnedAddr[256][6];

static bool macZero(const uint8_t m[6]) { for (int i = 0; i < 6; i++) if (m[i]) return false; return true; }

bool parseMac(const String& in, uint8_t out[6]) {
  String s = in; s.replace(":", ""); s.replace("-", ""); s.trim();
  if (s.length() != 12) return false;
  for (int i = 0; i < 6; i++) {
    char h[3] = {s[i * 2], s[i * 2 + 1], 0};
    char* e; long v = strtol(h, &e, 16);
    if (*e) return false;
    out[i] = (uint8_t)v;
  }
  return true;
}

String macToStr(const uint8_t m[6]) {
  char b[18];
  snprintf(b, sizeof(b), "%02X:%02X:%02X:%02X:%02X:%02X", m[0], m[1], m[2], m[3], m[4], m[5]);
  return String(b);
}

MiDev* findMi(uint8_t id) {
  for (auto& m : cfg.mis) if (m.id == id) return &m;
  return nullptr;
}

void miInit() {
  if (!miMtx) miMtx = xSemaphoreCreateMutex();
  for (int i = 0; i < 256; i++) { miState[i] = -1; miBat[i] = -1; miLastMs[i] = 0; miChangeMs[i] = 0; hkMiOpen[i] = false; pendingPub[i] = false; pendingLearn[i] = false; }
  miRebuild();
}

// 配置改了之后重建查找表
void miRebuild() {
  if (!miMtx) return;
  xSemaphoreTake(miMtx, portMAX_DELAY);
  ents.clear();
  for (auto& m : cfg.mis) {
    MiEnt e;
    e.id = m.id;
    for (int i = 0; i < 6; i++) e.addr[i] = m.mac[5 - i];      // 显示顺序 AA:BB:.. → 广播里的低位在前
    memcpy(e.key, m.key, 16);
    e.door = m.door;
    e.learn = macZero(m.mac);
    ents.push_back(e);
  }
  xSemaphoreGive(miMtx);
}

static bool decrypt(const uint8_t key[16], const uint8_t nonce[12], const uint8_t* ct, size_t len,
                    const uint8_t tag[4], uint8_t* out) {
  mbedtls_ccm_context c;
  mbedtls_ccm_init(&c);
  bool ok = false;
  if (mbedtls_ccm_setkey(&c, MBEDTLS_CIPHER_ID_AES, key, 128) == 0) {
    const uint8_t aad = 0x11;
    ok = mbedtls_ccm_auth_decrypt(&c, len, nonce, 12, &aad, 1, ct, out, tag, 4) == 0;
  }
  mbedtls_ccm_free(&c);
  return ok;
}

// 扫描回调里调用：a 是广播地址（低位在前），d 是 0xFE95 的服务数据
void miOnAdv(const uint8_t a[6], const uint8_t* d, size_t n, int rssi) {
  if (n < 5 || !miMtx || ents.empty()) return;
  miFe95 = miFe95 + 1;
  if (xSemaphoreTake(miMtx, pdMS_TO_TICKS(5)) != pdTRUE) return;
  MiSeen* sr = seenRec(a, d, rssi);
  uint16_t fc = d[0] | (d[1] << 8);
  uint8_t ver = (fc >> 12) & 0x0F;
  bool enc = fc & 0x0008, hasMac = fc & 0x0010, hasCap = fc & 0x0020, hasObj = fc & 0x0040;
  uint8_t cnt = d[4];
  uint32_t now = millis();
  size_t i = 5;
  if (hasMac) i += 6;
  if (hasCap) { if (i >= n) { xSemaphoreGive(miMtx); return; } uint8_t cap = d[i++]; if (cap & 0x20) i += 1; }

  MiEnt* e = nullptr;
  for (auto& x : ents) if (!x.learn && memcmp(x.addr, a, 6) == 0) { e = &x; break; }
  uint8_t plain[32];
  size_t plen = 0;
  bool done = false;              // 学地址时已经解开过了
  if (!e) {
    // 还不知道地址的传感器：拿它的 bindkey 试着解这条广播，解得开就是它，记下地址
    bool anyLearn = false;
    for (auto& x : ents) if (x.learn) { anyLearn = true; break; }
    if (!anyLearn || !enc || !hasObj || ver < 4 || i >= n || n < i + 3 + 4 + 3 || n - i - 7 > sizeof(plain)) {
      xSemaphoreGive(miMtx); return;
    }
    miTry = miTry + 1;
    uint8_t nonce[12];
    memcpy(nonce, a, 6); nonce[6] = d[2]; nonce[7] = d[3]; nonce[8] = cnt; memcpy(nonce + 9, d + n - 7, 3);
    for (auto& x : ents) {
      if (!x.learn) continue;
      if (decrypt(x.key, nonce, d + i, n - i - 7, d + n - 4, plain)) {
        e = &x;
        memcpy(x.addr, a, 6);
        x.learn = false;
        memcpy(learnedAddr[x.id], a, 6);
        pendingLearn[x.id] = true;
        plen = n - i - 7;
        done = true;
        Serial.printf("[米家门窗] %d 认出来了，地址 %02X:%02X:%02X:%02X:%02X:%02X\n", x.id, a[5], a[4], a[3], a[2], a[1], a[0]);
        break;
      }
    }
    if (!e) { sr->fail++; xSemaphoreGive(miMtx); return; }
  }
  miLastMs[e->id] = now | 1;
  if (!done && (!hasObj || ver < 4 || (e->lastCnt == cnt))) { xSemaphoreGive(miMtx); return; }
  if (i >= n) { xSemaphoreGive(miMtx); return; }

  if (done) {
    // 上面已经解开
  } else if (enc) {
    if (n < i + 3 + 4 + 3) { xSemaphoreGive(miMtx); return; }
    size_t clen = n - i - 7;
    if (clen > sizeof(plain)) { xSemaphoreGive(miMtx); return; }
    uint8_t nonce[12];
    memcpy(nonce, a, 6);                 // 地址（低位在前）
    nonce[6] = d[2]; nonce[7] = d[3];    // 产品 id
    nonce[8] = cnt;                      // 帧序号
    memcpy(nonce + 9, d + n - 7, 3);     // 扩展序号
    if (!decrypt(e->key, nonce, d + i, clen, d + n - 4, plain)) {
      static uint32_t warned = 0;
      if (!warned || now - warned > 600000) { Serial.println("[米家门窗] 解密失败：bindkey 不对？"); warned = now | 1; }
      xSemaphoreGive(miMtx);
      return;
    }
    plen = clen;
  } else {
    plen = min(n - i, sizeof(plain));
    memcpy(plain, d + i, plen);
  }
  e->lastCnt = cnt;
  uint8_t id = e->id;
  bool door = e->door;
  xSemaphoreGive(miMtx);

  // 解开后：对象 id（2 字节）+ 长度（1 字节）+ 内容，可能连着好几个
  size_t p = 0;
  while (p + 3 <= plen) {
    uint16_t oid = plain[p] | (plain[p + 1] << 8);
    uint8_t len = plain[p + 2];
    if (p + 3 + len > plen) break;
    const uint8_t* v = plain + p + 3;
    miLastOid[id] = oid;
    if ((oid == 0x1019 || oid == 0x0019) && len >= 1) {   // 门窗：0 开 1 关 2 超时没关 3 重置
      int8_t st = (v[0] == 1) ? 0 : (v[0] == 3 ? miState[id] : 1);
      if (st != miState[id]) {
        bool first = miState[id] < 0;
        miState[id] = st;
        hkMiOpen[id] = st == 1;
        miChangeMs[id] = now | 1;
        pendingPub[id] = true;
        if (door && !first) lastDoorMs = now | 1;
        Serial.printf("[米家门窗] %d %s\n", id, st ? "开了" : "关了");
      }
    } else if ((oid == 0x100A || oid == 0x000A || oid == 0x4803) && len >= 1) {     // 电量
      if (miBat[id] != (int8_t)v[0]) { miBat[id] = v[0]; pendingPub[id] = true; }
    }
    p += 3 + len;
  }
}

void miLoop() {
  bool save = false;
  for (auto& m : cfg.mis) {
    if (pendingLearn[m.id]) {
      pendingLearn[m.id] = false;
      if (macZero(m.mac)) { for (int k = 0; k < 6; k++) m.mac[k] = learnedAddr[m.id][5 - k]; save = true; }
    }
  }
  if (save) cfgSave();
  for (auto& m : cfg.mis) {
    if (pendingPub[m.id]) { pendingPub[m.id] = false; mqttPublishMi(m.id); }
  }
}
