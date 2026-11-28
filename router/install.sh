#!/bin/sh
# 路由管家 —— 路由器端安装 / 更新
#
# 用法(在路由器上):
#   1. 用 WinSCP 把 app_api.py 和 install.sh 传到 /root/routerkeeper/
#   2. sh /root/routerkeeper/install.sh
#
# 它会:
#   - 备份 /root/task_trigger.py(第一次安装时)
#   - 在 task_trigger.py 的 main() 里加几行,加载 app_api.py
#   - 检查语法,没问题才重启 task-trigger 服务
# 以后更新只需要覆盖 app_api.py 再运行一次本脚本(不会重复添加)。

DIR=/root/routerkeeper
TT=/root/task_trigger.py

[ -f "$DIR/app_api.py" ] || { echo "❌ 找不到 $DIR/app_api.py,先把它传上来"; exit 1; }
[ -f "$TT" ] || { echo "❌ 找不到 $TT"; exit 1; }

python3 -m py_compile "$DIR/app_api.py" || { echo "❌ app_api.py 语法有问题,没有改动任何东西"; exit 1; }

if grep -q "import app_api" "$TT"; then
    echo "✅ task_trigger.py 已经加载过路由管家,跳过修改"
else
    BAK="$TT.bak.$(date +%Y%m%d%H%M%S)"
    cp "$TT" "$BAK"
    echo "📦 已备份到 $BAK"
    python3 - "$TT" <<'EOF'
import sys
p = sys.argv[1]
s = open(p, encoding="utf-8").read()
anchor = "\n    load_speak()\n"
if s.count(anchor) != 1:
    print("❌ 在 task_trigger.py 里没找到 main() 里的 load_speak(),没有修改")
    sys.exit(1)
add = anchor + '''
    # 路由管家 App 接口(/root/routerkeeper/app_api.py)
    try:
        import sys
        sys.path.insert(0, "/root/routerkeeper")
        import app_api
        app_api.start(globals())
    except Exception as e:
        log(f"路由管家模块加载失败: {e}")
'''
open(p, "w", encoding="utf-8").write(s.replace(anchor, add, 1))
print("✅ 已在 task_trigger.py 里加上路由管家")
EOF
    [ $? -eq 0 ] || { cp "$BAK" "$TT"; exit 1; }
fi

if ! python3 -m py_compile "$TT"; then
    echo "❌ 修改后语法检查没通过,已恢复备份"
    [ -n "$BAK" ] && cp "$BAK" "$TT"
    exit 1
fi

/etc/init.d/task-trigger restart
echo "⏳ 等服务启动…"
sleep 8
echo "------ 最近的日志 ------"
head -n 30 /root/task_trigger.log | grep -E "路由管家|MQTT" | head -n 8
echo "------------------------"
echo "看到「已订阅 App 请求 topic」就说明装好了,可以打开 App 连接。"
