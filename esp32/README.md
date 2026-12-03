# ESP32「阿波在家」

- `abo_presence/`：固件源码（Arduino）。开发板 ESP32S3 Dev Module（arduino-esp32 3.3.x），Flash 16MB，PSRAM OPI，分区 16M Flash (3MB APP/9.9MB FATFS)，USB CDC On Boot 关。库：HomeSpan 2.1.8、NimBLE-Arduino 2.6.0、ArduinoJson 7、PubSubClient 2.8。
- `tr3000/`：路由器端（mosquitto + 桥接服务：Wi-Fi 辅助检测、小爱播报总开关同步），`sh install.sh` 安装。
- 编译出来的 `abo_presence.ino.bin` 放到仓库根目录 `firmware/abo-presence.bin`，版本号写进 `firmware/abo-presence.version`，App 打包时会带上，在「在家 → 进阶 → 固件升级」里一键升级。
