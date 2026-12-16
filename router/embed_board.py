"""把 board.html、board_phone.html 和 board_part.py 塞进 app_api.py(App 只推送 app_api.py 一个文件)。
用法:python3 router/embed_board.py"""
import os, re
D = os.path.dirname(os.path.abspath(__file__))
api = open(os.path.join(D, "app_api.py"), encoding="utf-8").read()
part = open(os.path.join(D, "board_part.py"), encoding="utf-8").read()
html = open(os.path.join(D, "board.html"), encoding="utf-8").read()
phone = open(os.path.join(D, "board_phone.html"), encoding="utf-8").read()
assert "'''" not in html and "'''" not in phone
block = "# >>> BOARD(由 embed_board.py 生成,改 board_part.py / board.html / board_phone.html)\n" + part.rstrip() + \
        "\n\n\nBOARD_HTML = r'''" + html + "'''\n\n\nBOARD_PHONE_HTML = r'''" + phone + "'''\n# <<< BOARD\n"
if "# >>> BOARD" in api:
    api = re.sub(r"# >>> BOARD.*?# <<< BOARD\n", lambda m: block, api, flags=re.S)
else:
    anchor = "\n\n# ============================================================\n# 代理(路由器上已有的 mihomo"
    assert anchor in api
    api = api.replace(anchor, "\n\n" + block + anchor, 1)
open(os.path.join(D, "app_api.py"), "w", encoding="utf-8").write(api)
print("ok", len(api))
