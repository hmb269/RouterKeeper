// 体脂秤（香山 IF_B7，只广播不连接）：收广播里的体重，等秤自己锁定（屏幕上最后那个数）就记一次，
// 记下当时谁在家，等手机上的「阿波」小组件来领（谁领走就写进谁的健康 App）。
// 厂商数据（含公司 ID 0x0100 的两字节 00 01）：
//   02 03 11 | 秤 MAC ×6 | 02 | 体重高 体重低（÷100 = 公斤）| 阻抗 ×2 | 状态 | …
//   状态：01 = 还在称（数字在跳），A1 = 已锁定（屏幕上最后显示的数）
#include "app.h"
#include <ArduinoJson.h>
#include <time.h>

static volatile uint16_t lastRaw   = 0;
static volatile uint8_t  lastStat  = 0;
static volatile uint32_t lastPktMs = 0;
static volatile uint32_t pktCount  = 0;
// 排查用：最近收到的几种不同的广播包（十六进制）
static char     frames[6][56];
static uint8_t  frameNext = 0;
static volatile bool frameBusy = false;

static std::vector<ScaleRec> recs;
static uint32_t nextId      = 1;
static uint32_t seenPkt     = 0;      // 处理过的最后一包的时间
static bool     sawChange   = false;  // 开机时秤上可能还亮着上一次的读数：数字变过或者秤睡过一觉才开始算
static uint16_t prevRaw     = 0;
// 这一次称重（站上去到下来）
static uint32_t sessionId   = 0;      // 这次记下的那条，0 = 还没记
static bool     sessionLock = false;  // 这次已经收到过「已锁定」的包
static uint16_t candRaw     = 0;      // 没收到锁定包时的备选：稳定 2 秒的数
static uint32_t candSince   = 0;
static bool     candOk      = false;

#define STABLE_MS   2000UL
#define END_MS      5000UL            // 这么久没新包就算这次称完了
#define IDLE_MS     30000UL           // 秤这么久没广播就算睡了，下次亮屏是新的一次
#define KEEP_MS     (24UL * 3600UL * 1000UL)
#define MAX_RECS    30

static inline bool isLocked(uint8_t st) { return (st & 0xF0) == 0xA0; }

// 在 NimBLE 任务里调用：只记下最新一包
void scaleOnAdv(const uint8_t* m, size_t n) {
  if (n < 17 || m[0] != 0x00 || m[1] != 0x01 || m[2] != 0x02 || m[3] != 0x03) return;
  // 记下不同的包（比到状态字节为止），排查秤会发几种包
  if (!frameBusy) {
    frameBusy = true;
    char hex[56]; size_t k = 0;
    for (size_t i = 0; i < n && i < 24 && k + 3 < sizeof(hex); i++) k += sprintf(hex + k, "%02X", m[i]);
    bool dup = false;
    for (auto& f : frames) if (strncmp(f, hex, 34) == 0) { dup = true; break; }
    if (!dup) { strncpy(frames[frameNext], hex, sizeof(frames[0]) - 1); frameNext = (frameNext + 1) % 6; }
    frameBusy = false;
  }
  uint16_t raw = (uint16_t)m[12] << 8 | m[13];
  if (raw > 25000) return;
  lastRaw = raw;
  lastStat = m[16];
  lastPktMs = millis() | 1;
  pktCount = pktCount + 1;
}

uint32_t scalePktCount() { return pktCount; }

static void newRecord(uint16_t raw) {
  ScaleRec r;
  r.id = nextId++;
  r.ms = millis();
  r.t = sunReady() ? time(nullptr) : 0;
  r.raw = raw;
  uint8_t homeCnt = 0, only = 0;
  for (auto& p : cfg.people) {
    if (perRt[p.id].home) { r.home.push_back(p.id); homeCnt++; only = p.id; }
  }
  r.owner = homeCnt == 1 ? only : 0;
  recs.push_back(r);
  while (recs.size() > MAX_RECS) recs.erase(recs.begin());
  sessionId = r.id;
  Person* o = findPerson(r.owner);
  Serial.printf("[体重] %.2f kg，%s\n", raw / 100.0, o ? ("只有" + o->name + "在家").c_str() : "等认领");
  mqttPublishScale(r);
}

ScaleRec* scaleFind(uint32_t id);

// 记下或者改成这个数（同一次称重只留一条；已经被领走的不改）
static void settle(uint16_t raw) {
  if (sessionId) {
    ScaleRec* r = scaleFind(sessionId);
    if (r) {
      if (r->raw != raw && r->claimedBy.length() == 0) {
        Serial.printf("[体重] 改成 %.2f kg（原来 %.2f）\n", raw / 100.0, r->raw / 100.0);
        r->raw = raw;
      }
      return;
    }
  }
  newRecord(raw);
}

static void endSession() {
  // 一直没收到锁定包（比如秤这型号不发）：用稳定 2 秒的那个数
  if (!sessionLock && candOk && sawChange) settle(candRaw);
  sessionId = 0; sessionLock = false;
  candOk = false; candSince = 0; candRaw = 0;
}

void scaleLoop() {
  uint32_t now = millis();
  uint32_t pm = lastPktMs;
  while (!recs.empty() && now - recs.front().ms > KEEP_MS) recs.erase(recs.begin());
  if (!pm) return;
  uint32_t quiet = now - pm;

  if (pm == seenPkt) {
    // 没新包：称完了 / 秤睡了
    if (quiet > END_MS && (sessionId || candSince)) endSession();
    if (quiet > IDLE_MS) sawChange = true;
    // 备选值稳定够久
    if (candSince && !candOk && now - candSince >= STABLE_MS && quiet < 3000) candOk = true;
    return;
  }

  uint16_t w = lastRaw;
  uint8_t st = lastStat;
  if (seenPkt && pm - seenPkt > IDLE_MS) sawChange = true;
  if (seenPkt && abs((int)w - (int)prevRaw) >= 5) sawChange = true;
  seenPkt = pm;
  prevRaw = w;

  if (w < 500) {                       // 秤上没人（小于 5 公斤）：这次结束
    sawChange = true;
    if (sessionId || candSince) endSession();
    return;
  }
  if (!sawChange) return;              // 开机时秤上还亮着上一次的读数

  if (isLocked(st)) {                  // 秤锁定了：就是屏幕上最后的数
    sessionLock = true;
    settle(w);
    return;
  }
  // 还在称：记下稳定的数当备选
  if (!candSince || abs((int)w - (int)candRaw) >= 5) { candRaw = w; candSince = now | 1; candOk = false; }
  else if (now - candSince >= STABLE_MS) candOk = true;
}

const std::vector<ScaleRec>& scaleRecs() { return recs; }

bool scaleDelete(uint32_t id) {
  for (size_t i = 0; i < recs.size(); i++) if (recs[i].id == id) { recs.erase(recs.begin() + i); return true; }
  return false;
}
void scaleClear() { recs.clear(); }

void scaleFrames(JsonArray a) {
  for (int i = 0; i < 6; i++) {
    const char* f = frames[(frameNext + i) % 6];
    if (f[0]) a.add(f);
  }
}

ScaleRec* scaleFind(uint32_t id) {
  for (auto& r : recs) if (r.id == id) return &r;
  return nullptr;
}

float scaleLiveKg(uint32_t& agoMs) {
  uint32_t pm = lastPktMs;
  agoMs = pm ? millis() - pm : 0xFFFFFFFF;
  return lastRaw / 100.0f;
}
