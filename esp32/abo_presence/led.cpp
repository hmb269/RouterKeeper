// 板载 RGB 灯（WS2812，默认 GPIO48）
//   紫色慢闪：等待配网（连热点 ABO-Setup）    黄色闪：正在连 Wi-Fi
//   青色慢闪：还没加入「家庭」App               蓝色快闪：录入中
//   绿色常亮：有人在家（亮度可调，0 = 不亮）     红色短闪：MQTT 连不上
//   按住 BOOT 进入设置模式时：白=退出 黄=重启 紫=开热点 红=解除配对 橙=清除 Wi-Fi
#include "app.h"
#include "HomeSpan.h"
#include <WiFi.h>

static Pixel* px = nullptr;
static uint32_t lastTick = 0;
static uint32_t lastColor = 0xFFFFFFFF;

static void show(uint8_t r, uint8_t g, uint8_t b) {
  uint32_t c = ((uint32_t)r << 16) | ((uint32_t)g << 8) | b;
  if (c == lastColor || !px) return;
  lastColor = c;
  px->set(Pixel::RGB(r, g, b));
}

void ledInit() {
  px = new Pixel(cfg.s.ledPin);
  show(0, 0, 0);
}

static uint8_t scale(uint8_t v, uint8_t pct) { return (uint16_t)v * pct / 100; }

// HomeSpan 的设置模式 / 配网热点是阻塞运行的，loop 不跑，所以在状态回调里直接设颜色
void ledOnStatus(int st) {
  const uint8_t B = 30;
  switch (st) {
    case HS_AP_STARTED: case HS_AP_CONNECTED: show(B, 0, B); break;
    case HS_CONFIG_MODE_EXIT:       show(B, B, B); break;
    case HS_CONFIG_MODE_REBOOT:     show(B, B, 0); break;
    case HS_CONFIG_MODE_LAUNCH_AP:  show(B, 0, B); break;
    case HS_CONFIG_MODE_UNPAIR:     show(B, 0, 0); break;
    case HS_CONFIG_MODE_ERASE_WIFI: show(B, B / 3, 0); break;
    case HS_ENTERING_CONFIG_MODE: case HS_CONFIG_MODE_EXIT_SELECTED: case HS_CONFIG_MODE_REBOOT_SELECTED:
    case HS_CONFIG_MODE_LAUNCH_AP_SELECTED: case HS_CONFIG_MODE_UNPAIR_SELECTED: case HS_CONFIG_MODE_ERASE_WIFI_SELECTED:
    case HS_REBOOTING: case HS_FACTORY_RESET: show(0, 0, B); break;
    default: break;
  }
}

void ledLoop() {
  uint32_t now = millis();
  if (now - lastTick < 40) return;
  lastTick = now;

  const uint8_t B = 30;                       // 提示类颜色固定较暗
  bool slow = (now / 600) % 2;
  bool fast = (now / 150) % 2;

  switch (hsStatus) {
    case HS_WIFI_NEEDED: case HS_AP_STARTED: case HS_AP_CONNECTED:
      slow ? show(B, 0, B) : show(0, 0, 0); return;
    case HS_WIFI_CONNECTING: case HS_WIFI_SCANNING:
      fast ? show(B, B, 0) : show(0, 0, 0); return;
    case HS_CONFIG_MODE_EXIT:       show(B, B, B); return;
    case HS_CONFIG_MODE_REBOOT:     show(B, B, 0); return;
    case HS_CONFIG_MODE_LAUNCH_AP:  show(B, 0, B); return;
    case HS_CONFIG_MODE_UNPAIR:     show(B, 0, 0); return;
    case HS_CONFIG_MODE_ERASE_WIFI: show(B, B / 3, 0); return;
    case HS_ENTERING_CONFIG_MODE: case HS_CONFIG_MODE_EXIT_SELECTED: case HS_CONFIG_MODE_REBOOT_SELECTED:
    case HS_CONFIG_MODE_LAUNCH_AP_SELECTED: case HS_CONFIG_MODE_UNPAIR_SELECTED: case HS_CONFIG_MODE_ERASE_WIFI_SELECTED:
    case HS_REBOOTING: case HS_FACTORY_RESET:
      fast ? show(B, B, B) : show(0, 0, 0); return;
    case HS_OTA_STARTED:
      fast ? show(0, B, B) : show(0, 0, 0); return;
    default: break;
  }

  if (bleEnrolling()) { fast ? show(0, 0, 60) : show(0, 0, 0); return; }
  if (hsStatus == HS_PAIRING_NEEDED) { slow ? show(0, B, B) : show(0, 0, 0); return; }

  bool mqttBad = cfg.s.mqttHost.length() && WiFi.status() == WL_CONNECTED && !mqttConnected() && now > 30000;
  if (mqttBad && (now % 5000) < 150) { show(B, 0, 0); return; }

  if (hkAnyone && cfg.s.ledBright > 0) show(0, scale(255, cfg.s.ledBright), 0);
  else show(0, 0, 0);
}
