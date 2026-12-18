// =====================================================================
//  阿波在家 · ESP32-S3-N16R8
//  蓝牙识别 Apple Watch / iPhone（IRK）→ 苹果「家庭」开关 + 传感器
//  + 小爱播报总开关（与 TR3000 双向同步）+ MQTT + 网页管理 + 网页升级
//
//  依赖：Arduino-ESP32 3.3.x、HomeSpan 2.1.x、NimBLE-Arduino 2.x、
//        ArduinoJson 7.x、PubSubClient 2.8
//  板子设置：ESP32S3 Dev Module, Flash 16MB, PSRAM OPI,
//            分区 16M Flash (3MB APP/9.9MB FATFS), USB CDC On Boot 关
// =====================================================================
#include "app.h"
#include "HomeSpan.h"
#include <WiFi.h>
#include "esp_mac.h"

String nodeId;
int    hsStatus = HS_INITIAL_SETUP;
uint32_t wifiDropCount  = 0;
int      wifiLastReason = 0;
uint32_t netKickCount   = 0;

const char* resetReasonText() {
  switch (esp_reset_reason()) {
    case ESP_RST_POWERON:  return "上电启动";
    case ESP_RST_SW:       return "软件重启";
    case ESP_RST_PANIC:    return "程序崩溃后重启";
    case ESP_RST_INT_WDT:
    case ESP_RST_TASK_WDT:
    case ESP_RST_WDT:      return "看门狗重启";
    case ESP_RST_BROWNOUT: return "供电不足重启";
    case ESP_RST_EXT:      return "按键重启";
    default:               return "其他";
  }
}

static void onWifiEvent(arduino_event_id_t ev, arduino_event_info_t info) {
  if (ev == ARDUINO_EVENT_WIFI_STA_DISCONNECTED) {
    wifiDropCount++;
    wifiLastReason = info.wifi_sta_disconnected.reason;
    Serial.printf("[Wi-Fi] 断开，原因 %d（第 %lu 次）\n", wifiLastReason, (unsigned long)wifiDropCount);
  } else if (ev == ARDUINO_EVENT_WIFI_STA_GOT_IP) {
    Serial.printf("[Wi-Fi] 拿到 IP %s\n", WiFi.localIP().toString().c_str());
  }
}

// 网络看门狗：只在“曾经连上过”之后才管。
// Wi-Fi 重连交给 HomeSpan 自己做（不在它底下乱动 WiFi），
// 只有“假连接”（Wi-Fi 显示连着但 MQTT 断）超过 3 分钟才踢一下 Wi-Fi，
// 网络整体异常超过 10 分钟才重启。
static bool netEverUp = false;
static void netWatch() {
  static uint32_t last = 0, badSince = 0;
  static bool badActive = false, kicked = false;
  uint32_t now = millis();
  if (now - last < 5000) return;
  last = now;
  if (hsStatus == HS_AP_STARTED || hsStatus == HS_AP_CONNECTED || hsStatus == HS_WIFI_NEEDED) { badActive = false; return; }

  bool wifiOk = WiFi.status() == WL_CONNECTED && WiFi.localIP() != IPAddress(0, 0, 0, 0);
  if (wifiOk) netEverUp = true;
  if (!netEverUp) return;                       // 开机还没连上过：不管，交给 HomeSpan

  bool mqttBad = cfg.s.mqttHost.length() && mqttEverConnected() && !mqttConnected();
  if (wifiOk && !mqttBad) { badActive = false; kicked = false; return; }
  if (!badActive) { badActive = true; badSince = now; }
  uint32_t bad = now - badSince;

  if (wifiOk && mqttBad && bad > 180000UL && !kicked) {   // 假连接
    kicked = true;
    netKickCount++;
    Serial.printf("[看门狗] Wi-Fi 假连接 %lu 秒，重连 Wi-Fi\n", (unsigned long)(bad / 1000));
    WiFi.reconnect();
  }
  if (bad > 600000UL) {
    Serial.printf("[看门狗] 网络 %lu 秒没恢复，重启\n", (unsigned long)(bad / 1000));
    delay(100);
    ESP.restart();
  }
}

static void onStatus(HS_STATUS s) {
  hsStatus = s;
  ledOnStatus(s);
  Serial.printf("[HomeSpan] 状态：%s\n", homeSpan.statusString(s));
}

static void onConnection(int count) {
  Serial.printf("[Wi-Fi] 已连接（第 %d 次），IP %s\n", count, WiFi.localIP().toString().c_str());
  webBegin();
  sunBegin();
}

void setup() {
  Serial.begin(115200);
  delay(200);
  uint8_t mac[6];
  esp_read_mac(mac, ESP_MAC_WIFI_STA);
  char buf[8];
  sprintf(buf, "%02x%02x%02x", mac[3], mac[4], mac[5]);
  nodeId = buf;

  Serial.printf("\n\n===== 阿波在家 v%s  节点 %s =====\n", FW_VERSION, nodeId.c_str());

  Serial.printf("启动原因：%s\n", resetReasonText());
  WiFi.onEvent(onWifiEvent);
  cfgLoad();
  presenceInit();
  virtInit();
  miInit();
  ledInit();

  homeSpan.setPortNum(1201)                    // 80 端口留给管理网页
          .setHostNameSuffix("")               // 主机名 abo-presence.local
          .setApSSID("ABO-Setup")
          .setApPassword("abosetup")
          .enableAutoStartAP()                 // 没有 Wi-Fi 时自动开热点配网
          .setControlPin(0)                    // 板上 BOOT 键：长按 3 秒进设置模式
          .setStatusCallback(onStatus)
          .setConnectionCallback(onConnection)
          .setSketchVersion(FW_VERSION)
          .setLogLevel(0);

  homeSpan.begin(Category::Bridges, "阿波在家", "abo-presence", "ABO-Presence");
  hkEnsurePairingCode();
  hkBuild();

  bleInit();
}

void loop() {
  homeSpan.poll();
  webLoop();
  mqttLoop();
  bleLoop();
  presenceLoop();
  virtLoop();
  miLoop();
  scaleLoop();
  ledLoop();
  netWatch();

  if (rebootAt && (int32_t)(millis() - rebootAt) >= 0) {
    Serial.println("重启…");
    delay(100);
    ESP.restart();
  }
}
