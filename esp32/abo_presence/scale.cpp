// 体脂秤（香山 IF_B7，只广播不连接）：收广播里的体重，数字稳定 2 秒算称完一次，
// 记下当时谁在家，等手机上的「阿波」小组件来领（谁领走就写进谁的健康 App）。
// 厂商数据（含公司 ID 0x0100 的两字节 00 01）：02 03 11 | 秤 MAC ×6 | 02 | 体重高 体重低（÷100 = 公斤）| …
#include "app.h"
#include <ArduinoJson.h>
#include <time.h>

static volatile uint16_t lastRaw   = 0;
static volatile uint32_t lastPktMs = 0;
static volatile uint32_t pktCount  = 0;
// 排查用：最近收到的几种不同的广播包（十六进制）
static char     frames[6][48];
static uint8_t  frameNext = 0;
static volatile bool frameBusy = false;

static std::vector<ScaleRec> recs;
static uint32_t nextId      = 1;
static uint32_t seenPkt     = 0;      // 处理过的最后一包的时间
static bool     sawChange   = false;  // 开机时秤上可能还亮着上一次的读数：数字变过或者秤睡过一觉才开始算
static uint16_t stableRaw   = 0;
static uint32_t stableSince = 0;
static int32_t  lockedRaw   = -1;     // 刚记过的这次，数字没明显变就不重复记
static uint32_t sessionId   = 0;      // 这次称重记下的那条（秤上数字最后还会微调，比如 43.70 → 43.65）
static uint32_t adjSince    = 0;

#define STABLE_MS   2000UL
#define IDLE_MS     30000UL           // 秤这么久没广播就算睡了，下次亮屏是新的一次
#define KEEP_MS     (24UL * 3600UL * 1000UL)
#define MAX_RECS    30

// 在 NimBLE 任务里调用：只记下最新一包
void scaleOnAdv(const uint8_t* m, size_t n) {
  if (n < 14 || m[0] != 0x00 || m[1] != 0x01 || m[2] != 0x02 || m[3] != 0x03) return;
  // 记下不同的包（去掉最后两个滚动字节再比），排查秤会发几种包
  if (!frameBusy) {
    frameBusy = true;
    char hex[48]; size_t k = 0;
    for (size_t i = 0; i < n && i < 20 && k + 3 < sizeof(hex); i++) k += sprintf(hex + k, "%02X", m[i]);
    bool dup = false;
    for (auto& f : frames) if (strncmp(f, hex, 32) == 0) { dup = true; break; }
    if (!dup) { strncpy(frames[frameNext], hex, sizeof(frames[0]) - 1); frameNext = (frameNext + 1) % 6; }
    frameBusy = false;
  }
  uint16_t raw = (uint16_t)m[12] << 8 | m[13];
  if (raw > 25000) return;
  lastRaw = raw;
  lastPktMs = millis() | 1;
  pktCount = pktCount + 1;
}

uint32_t scalePktCount() { return pktCount; }

static void lockNow(uint16_t raw) {
  lockedRaw = raw;
  stableSince = 0;
  // 两分钟内同样的体重（差不到 0.3 公斤）只记一次：秤会反复发，中间偶尔夹一包别的
  if (!recs.empty()) {
    const ScaleRec& last = recs.back();
    if (millis() - last.ms < 120000UL && abs((int)last.raw - (int)raw) < 30) return;
  }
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
  sessionId = r.id;
  while (recs.size() > MAX_RECS) recs.erase(recs.begin());
  Person* o = findPerson(r.owner);
  Serial.printf("[体重] %.2f kg，%s\n", raw / 100.0, o ? ("只有" + o->name + "在家").c_str() : "等认领");
  mqttPublishScale(r);
}

void scaleLoop() {
  uint32_t now = millis();
  uint32_t pm = lastPktMs;
  // 丢掉一天前的
  while (!recs.empty() && now - recs.front().ms > KEEP_MS) recs.erase(recs.begin());
  if (!pm) return;
  uint32_t quiet = now - pm;
  if (quiet > IDLE_MS) {               // 秤睡了
    sawChange = true;
    lockedRaw = -1;
    stableSince = 0;
    return;
  }
  if (pm != seenPkt) {
    uint16_t w = lastRaw;
    if (seenPkt && pm - seenPkt > IDLE_MS) sawChange = true;
    if (seenPkt && abs((int)w - (int)stableRaw) >= 5) sawChange = true;
    seenPkt = pm;
    if (w < 500) {                     // 秤上没人（小于 5 公斤）
      sawChange = true; stableSince = 0; stableRaw = w;
      return;
    }
    if (lockedRaw >= 0) {
      if (abs((int)w - lockedRaw) < 50) {        // 还是这一次：数字在微调
        if (w != stableRaw) { stableRaw = w; adjSince = now | 1; }
        return;
      }
      lockedRaw = -1;
    }
    if (!stableSince || abs((int)w - (int)stableRaw) >= 5) { stableRaw = w; stableSince = now | 1; }
  }
  // 记下之后秤上的数又稳定到另一个值（秤自己最后锁定的数）：还没人领就改成这个
  if (lockedRaw >= 0) {
    if (adjSince && (int)stableRaw != lockedRaw && now - adjSince >= 1500 && quiet < 3000) {
      ScaleRec* r = scaleFind(sessionId);
      if (r && r->claimedBy.length() == 0) {
        Serial.printf("[体重] 改成最后锁定的 %.2f kg（原来 %.2f）\n", stableRaw / 100.0, r->raw / 100.0);
        r->raw = stableRaw;
      }
      lockedRaw = stableRaw;
      adjSince = 0;
    }
    return;
  }
  if (!sawChange || !stableSince) return;
  if (quiet < 3000 && now - stableSince >= STABLE_MS) lockNow(stableRaw);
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
