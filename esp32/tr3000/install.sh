#!/bin/sh
# 阿波在家 · TR3000 一键安装
# 用法：把整个 tr3000 文件夹传到路由器 /root/abo_presence_setup/，然后
#   sh /root/abo_presence_setup/install.sh
set -e
HERE="$(cd "$(dirname "$0")" && pwd)"
DEST=/root/abo_presence

echo "== 1/5 安装 mosquitto（本地 MQTT）=="
opkg update >/dev/null 2>&1 || true
if ! command -v mosquitto >/dev/null 2>&1 || ! command -v mosquitto_passwd >/dev/null 2>&1; then
  opkg install mosquitto-ssl mosquitto-client-ssl
fi
command -v arping >/dev/null 2>&1 || opkg install iputils-arping >/dev/null 2>&1 || echo "（没装上 arping，会自动改用 ping，不影响使用）"

echo "== 2/5 检查 Python 的 paho-mqtt =="
if ! python3 -c "import paho.mqtt.client" 2>/dev/null; then
  opkg install python3-paho-mqtt >/dev/null 2>&1 || pip3 install paho-mqtt || true
fi
python3 -c "import paho.mqtt.client" || { echo "!! 装不上 paho-mqtt，请手动：opkg install python3-pip && pip3 install paho-mqtt"; exit 1; }
echo "paho-mqtt OK"

echo "== 3/5 配置 mosquitto =="
mkdir -p "$DEST" /root/mosquitto
if [ -f "$DEST/config.json" ] && grep -q '"password"' "$DEST/config.json"; then
  PASS=$(python3 -c "import json;print(json.load(open('$DEST/config.json'))['password'])")
  echo "沿用已有密码"
else
  PASS=$(tr -dc 'A-Za-z0-9' </dev/urandom | head -c 16)
fi
[ -f /etc/mosquitto/mosquitto.conf ] && [ ! -f /etc/mosquitto/mosquitto.conf.bak ] && cp /etc/mosquitto/mosquitto.conf /etc/mosquitto/mosquitto.conf.bak
cat > /etc/mosquitto/mosquitto.conf <<EOF
# 阿波在家 · 本地 MQTT（只在家里局域网用）
listener 1883
allow_anonymous false
password_file /etc/mosquitto/passwd
persistence true
persistence_location /root/mosquitto/
log_dest syslog
EOF
mosquitto_passwd -c -b /etc/mosquitto/passwd abo "$PASS"
chown -R mosquitto:mosquitto /root/mosquitto 2>/dev/null || true
chmod 644 /etc/mosquitto/passwd
uci -q set mosquitto.owrt.use_uci='0' 2>/dev/null && uci -q commit mosquitto 2>/dev/null || true
/etc/init.d/mosquitto enable
/etc/init.d/mosquitto restart
sleep 2

echo "== 4/5 安装桥接服务 =="
cp "$HERE/abo_presence_bridge.py" "$HERE/abo_presence.py" "$DEST/"
if [ ! -f "$DEST/config.json" ]; then
  cat > "$DEST/config.json" <<EOF
{
  "host": "127.0.0.1",
  "port": 1883,
  "user": "abo",
  "password": "$PASS",
  "prefix": "abo",
  "iface": "br-lan",
  "interval": 20,
  "grace": 300,
  "notify_cmd": "",
  "master_file": "/root/routerkeeper/speaker_master.json"
}
EOF
fi
cp "$HERE/abo-presence.init" /etc/init.d/abo-presence
chmod +x /etc/init.d/abo-presence
/etc/init.d/abo-presence enable
/etc/init.d/abo-presence restart

echo "== 5/5 自检 =="
sleep 2
if mosquitto_pub -h 127.0.0.1 -u abo -P "$PASS" -t abo/test -m ok; then echo "MQTT 正常"; else echo "!! MQTT 连不上，检查 logread | grep mosquitto"; fi

LANIP=$(uci -q get network.lan.ipaddr | cut -d/ -f1)
echo
echo "=============================================="
echo " 装好了。在 ESP32 管理网页「设置」里填："
echo "   MQTT 地址：${LANIP:-192.168.31.2}"
echo "   端口：1883"
echo "   用户名：abo"
echo "   密码：$PASS"
echo "=============================================="
echo " 查看运行日志：logread -f | grep abo-presence"
echo " 查看当前状态：python3 $DEST/abo_presence.py"
