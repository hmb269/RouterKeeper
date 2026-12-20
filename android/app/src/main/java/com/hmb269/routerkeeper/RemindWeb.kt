package com.hmb269.routerkeeper

import android.annotation.SuppressLint
import android.graphics.Bitmap
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.JsPromptResult
import android.webkit.JsResult
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.EditText
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.viewinterop.AndroidView
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import java.io.ByteArrayInputStream

// ================= 管理页（网页）：用户、推送对象、设置 =================
// 网页从路由器上的提醒程序拿，经路由管家转发（在外面也能用）；换成和 App 一样的深色风格。

private const val TX_HOST = "tixing.rk"
private const val TX_ORIGIN = "https://$TX_HOST"

private val skinCSS = """
html.rk{color-scheme:dark;--rkb:__RKB__;--bg:#1B1730;--card:rgba(255,255,255,.07);--ink:#F2F2F7;--sub:rgba(235,235,245,.62);--faint:rgba(235,235,245,.38);--line:rgba(255,255,255,.10);--acc:__ACC__;--acc2:color-mix(in srgb,__ACC__ 20%,transparent);--chip:rgba(255,255,255,.09);--ok:#4CD98A;--bad:#FF6B6B;--ai:__ACCINK__}
html.rk,html.rk body{background:transparent!important;color:var(--ink)}
html.rk body::before,html.rk body::after{display:none!important}
html.rk #app{padding-top:4px!important;padding-bottom:calc(var(--rkb) + 110px)!important}
html.rk.admin #app{padding-bottom:calc(var(--rkb) + 24px)!important}
html.rk.admin #app>h1{display:none}
html.rk.admin #app>.kicker{margin:2px 4px 12px}
html.rk .card,html.rk .stat,html.rk .rem,html.rk .adm,html.rk .ucard,html.rk .aircard,html.rk .nextcard,html.rk .aibox,html.rk .nextpill,html.rk .stat:nth-child(n){background:rgba(255,255,255,.07)!important;border:1px solid rgba(255,255,255,.10)!important;box-shadow:none!important}
html.rk .stat:nth-child(1) .v{color:#8FB0FF}html.rk .stat:nth-child(2) .v{color:#FFB07A}html.rk .stat .v.g{color:var(--ok)}
html.rk .uhd span{color:var(--sub)!important}
html.rk .lk,html.rk .ucard .lk{background:rgba(0,0,0,.22)!important}
html.rk .lk button,html.rk .ucard .lk button{background:rgba(255,255,255,.12)!important;color:var(--ink)}
html.rk .acts button,html.rk .ucard .acts button{background:rgba(255,255,255,.09)!important;border:1px solid rgba(255,255,255,.10)!important;color:var(--ink)}
html.rk .chl,html.rk .ucard .chl{border-top:1px solid var(--line)!important}
html.rk .field{background:rgba(255,255,255,.08)!important;border-color:rgba(255,255,255,.12)!important;color:var(--ink)}
html.rk .field:focus{border-color:var(--acc)!important}
html.rk .seg,html.rk .tabs{background:rgba(255,255,255,.07)!important;border-color:rgba(255,255,255,.10)!important}
html.rk .seg button.on,html.rk .tabs button.on{background:rgba(255,255,255,.16)!important;color:var(--ink)!important;box-shadow:none!important}
html.rk .chips button.on,html.rk .mdays button.on,html.rk .cal .d button.on,html.rk .pill,html.rk .hero,html.rk .ck.on{color:var(--ai)!important}
html.rk .cal .d button.on small{color:var(--ai)!important}
html.rk .fab,html.rk .btn.pri,html.rk .dock #aigo.plus{background:var(--acc)!important;color:var(--ai)!important;box-shadow:none!important}
html.rk .btn.out{background:transparent!important}
html.rk .fab,html.rk .selbar,html.rk .dock{bottom:calc(var(--rkb) + 10px)!important}
html.rk .dock{background:rgba(38,32,62,.82)!important;border:1px solid rgba(255,255,255,.12)!important;box-shadow:0 10px 28px rgba(0,0,0,.35)!important}
html.rk .dock textarea{color:var(--ink)}
html.rk .selbar button{background:rgba(60,52,90,.92);color:var(--ink)}
html.rk .mask{padding-bottom:calc(var(--rkb) - 6px);background:rgba(0,0,0,.5)!important}
html.rk .sheet{background:rgba(30,26,50,.97)!important;width:calc(100% - 16px)!important;border-radius:24px!important;border:1px solid rgba(255,255,255,.10);padding-bottom:18px!important;max-height:calc(100vh - var(--rkb) - 30px)!important}
html.rk .tip{background:rgba(255,196,60,.14)!important;color:#FFD27A!important}
html.rk .tip button{color:#FFD27A!important}
html.rk [style*="#FFF3E0"]{background:rgba(255,160,60,.14)!important;color:#FFC27A!important}
html.rk .prev,html.rk .simtog,html.rk .ckbox,html.rk .accrow,html.rk .scsteps,html.rk .pldays>div{background:rgba(255,255,255,.07)!important}
html.rk .ckbox.ok{background:rgba(76,217,138,.14)!important}html.rk .ckbox.bad{background:rgba(255,107,107,.14)!important}
html.rk .prev .v.pl,html.rk .syrow,html.rk .acci,html.rk .usetb tr+tr{border-color:var(--line)!important}
html.rk .pldays>div span,html.rk .usetb td span,html.rk .ckl.ckg,html.rk .accw,html.rk .plrow .pln{color:var(--sub)!important}
html.rk .accd{color:var(--ink)}
html.rk .ck{border-color:rgba(255,255,255,.3)}
html.rk .rem.nx{box-shadow:0 0 0 2px var(--acc)!important}
html.rk .plrow .x{background:rgba(255,255,255,.1);color:var(--ink)}
html.rk #toast{background:rgba(44,38,70,.96)!important;color:#fff!important}
html.rk #toast.bad{background:#D9443C!important}
html.rk #ptr{background:rgba(44,38,70,.92);color:var(--ink)}
html.rk .sytag{color:var(--acc);background:var(--acc2)}
html.rk .admlink{display:none!important}
html.rk .acclink,html.rk .note,html.rk .link,html.rk a{color:var(--acc)}

""".replace("__ACC__", "#B79BFF").replace("__ACCINK__", "#141222").replace("__RKB__", "0px")

private val bridgeJS = """
(function () {
  const de = document.documentElement;
  de.classList.add("rk");
  const st = document.createElement("style");
  st.id = "rk-skin";
  st.textContent = window.__rkCSS || "";
  de.appendChild(st);
  document.addEventListener("DOMContentLoaded", () => { (document.head || de).appendChild(st); });

  const cbs = {}; let n = 0;
  window.__rkRes = (id, r) => { const f = cbs[id]; delete cbs[id]; if (f) f(r); };
  const ask = m => new Promise(res => { const id = ++n; cbs[id] = res; RKB.post(id, JSON.stringify(m)); });
  const raw = window.fetch;
  window.fetch = async function (input, opt) {
    opt = opt || {};
    const u = new URL(typeof input === "string" ? input : input.url, location.href);
    if (u.host !== "tixing.rk") return raw.apply(this, arguments);
    const headers = {};
    new Headers(opt.headers || (typeof input === "string" ? {} : input.headers)).forEach((v, k) => headers[k] = v);
    let body = opt.body;
    if (body != null && typeof body !== "string") body = await new Response(body).text();
    const r = await ask({ t: "fetch", method: opt.method || "GET", path: u.pathname + u.search, headers, body: body == null ? null : body });
    return new Response(r.body, { status: r.status, headers: { "content-type": r.ct || "application/json;charset=utf-8" } });
  };
  const cb = { writeText: s => ask({ t: "copy", text: String(s) }).then(() => {}), readText: () => ask({ t: "paste" }) };
  try { Object.defineProperty(navigator, "clipboard", { value: cb, configurable: true }); } catch (e) {}
})();
"""

private fun errPage(msg: String): String {
    val m = msg.replace("<", "&lt;")
    return "<!doctype html><meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1'><body style='font-family:sans-serif;color:#ccd;padding:30px 20px;background:transparent'><h3>打不开提醒页面</h3><p>$m</p><p style='color:#889'>可以点右上角的刷新，或者回提醒页的菜单里「重启提醒程序」。</p></body>"
}

/** 往网页里塞风格和桥接脚本（放在 <head> 最前面，网页自己的脚本跑之前就生效） */
private fun inject(html: String): String {
    val tag = "<script>window.__rkCSS=" + JSONObject.quote(skinCSS) + ";" + bridgeJS + "</script>"
    val i = html.indexOf("<head", ignoreCase = true).let { if (it >= 0) html.indexOf('>', it) + 1 else 0 }
    return html.substring(0, i) + tag + html.substring(i)
}

private fun resp(status: Int, ct: String, data: ByteArray): WebResourceResponse {
    val parts = ct.ifEmpty { "text/html;charset=utf-8" }.split(";")
    val mime = parts[0].trim()
    val cs = parts.drop(1).map { it.trim() }.firstOrNull { it.startsWith("charset=", true) }?.substringAfter("=") ?: "utf-8"
    val s = if (status in 300..399 || status < 100) 200 else status
    return WebResourceResponse(mime, cs, s, if (s == 200) "OK" else "Error", mapOf("Cache-Control" to "no-store"), ByteArrayInputStream(data))
}

@SuppressLint("SetJavaScriptEnabled")
@Composable
fun RemindAdminScreen() {
    val scope = rememberCoroutineScope()
    var web by remember { mutableStateOf<WebView?>(null) }
    var loading by remember { mutableStateOf(true) }
    var canBack by remember { mutableStateOf(false) }

    BackHandler(enabled = canBack) { web?.goBack() }
    DisposableEffect(Unit) {
        onDispose {
            web?.destroy()
            // 在管理页里可能刚标了「这是我自己的页面」、加了推送对象：回来重新读
            CoroutineScope(Dispatchers.Main).launch { Tx.code = null; Tx.load() }
        }
    }

    Column(Modifier.fillMaxSize().imePadding()) {
        BackBar("提醒管理页") {
            IconButton(onClick = { web?.reload() }) { Icon(Icons.Default.Refresh, "刷新") }
        }
        if (loading) LinearProgressIndicator(Modifier.fillMaxWidth())
        Box(Modifier.fillMaxSize()) {
            AndroidView(
                modifier = Modifier.fillMaxSize(),
                factory = { ctx ->
                    WebView(ctx).apply {
                        layoutParams = ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
                        setBackgroundColor(android.graphics.Color.TRANSPARENT)
                        settings.javaScriptEnabled = true
                        settings.domStorageEnabled = true
                        settings.setSupportMultipleWindows(false)
                        val w = this
                        addJavascriptInterface(Bridge(w, scope), "RKB")
                        webViewClient = object : WebViewClient() {
                            override fun shouldInterceptRequest(view: WebView, req: WebResourceRequest): WebResourceResponse? {
                                val u = req.url
                                if (u.host != TX_HOST) return null
                                val path = (u.encodedPath ?: "/").ifEmpty { "/" } + (u.encodedQuery?.let { "?$it" } ?: "")
                                val h = JSONObject()
                                req.requestHeaders["User-Agent"]?.let { h.put("user-agent", it) }
                                return try {
                                    val (s, ct, data) = runBlocking { TxNet.raw("GET", path, h, null) }
                                    if (ct.startsWith("text/html")) resp(s, ct, inject(String(data, Charsets.UTF_8)).toByteArray())
                                    else resp(s, ct, data)
                                } catch (e: Exception) {
                                    if (path.startsWith("/api/")) resp(502, "application/json;charset=utf-8", JSONObject().put("error", e.message ?: "出错了").toString().toByteArray())
                                    else resp(200, "text/html;charset=utf-8", errPage(e.message ?: "").toByteArray())
                                }
                            }

                            override fun shouldOverrideUrlLoading(view: WebView, req: WebResourceRequest): Boolean {
                                val u = req.url
                                if (u.host == TX_HOST || u.scheme == "about" || u.scheme == "blob" || u.scheme == "data") return false
                                openUrl(ctx, u.toString())
                                return true
                            }

                            override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) { loading = true }
                            override fun onPageFinished(view: WebView, url: String?) { loading = false; canBack = view.canGoBack() }
                            override fun doUpdateVisitedHistory(view: WebView, url: String?, isReload: Boolean) { canBack = view.canGoBack() }
                        }
                        webChromeClient = object : WebChromeClient() {
                            private fun dlg() = android.app.AlertDialog.Builder(ctx, android.R.style.Theme_DeviceDefault_Dialog_Alert)
                            override fun onJsAlert(view: WebView, url: String?, message: String?, result: JsResult): Boolean {
                                dlg().setMessage(message).setPositiveButton("好") { _, _ -> result.confirm() }
                                    .setOnCancelListener { result.confirm() }.show()
                                return true
                            }
                            override fun onJsConfirm(view: WebView, url: String?, message: String?, result: JsResult): Boolean {
                                dlg().setMessage(message).setPositiveButton("好") { _, _ -> result.confirm() }
                                    .setNegativeButton("取消") { _, _ -> result.cancel() }
                                    .setOnCancelListener { result.cancel() }.show()
                                return true
                            }
                            override fun onJsPrompt(view: WebView, url: String?, message: String?, defaultValue: String?, result: JsPromptResult): Boolean {
                                val input = EditText(ctx).apply { setText(defaultValue ?: ""); setSelection(text.length) }
                                dlg().setMessage(message).setView(input)
                                    .setPositiveButton("好") { _, _ -> result.confirm(input.text.toString()) }
                                    .setNegativeButton("取消") { _, _ -> result.cancel() }
                                    .setOnCancelListener { result.cancel() }.show()
                                return true
                            }
                        }
                        loadUrl("$TX_ORIGIN/admin")
                        web = w
                    }
                },
            )
        }
    }
}

/** 网页里的 fetch / 复制 / 粘贴走 App */
private class Bridge(private val web: WebView, private val scope: CoroutineScope) {
    @JavascriptInterface
    fun post(id: Int, json: String) {
        scope.launch {
            val m = runCatching { JSONObject(json) }.getOrDefault(JSONObject())
            val ctx = web.context
            val r: Any = when (m.str("t")) {
                "copy" -> { copyText(ctx, m.str("text")); true }
                "paste" -> pasteText(ctx)
                "fetch" -> {
                    val body = m.strOrNull("body")
                    try {
                        val (s, ct, data) = TxNet.raw(m.str("method", "GET").uppercase(), m.str("path", "/"), m.obj("headers") ?: JSONObject(), body)
                        JSONObject().put("status", s).put("ct", ct).put("body", String(data, Charsets.UTF_8))
                    } catch (e: Exception) {
                        JSONObject().put("status", 502).put("ct", "application/json;charset=utf-8")
                            .put("body", JSONObject().put("error", e.message ?: "出错了").toString())
                    }
                }
                else -> JSONObject.NULL
            }
            val lit = when (r) {
                is String -> JSONObject.quote(r)
                is JSONObject -> r.toString()
                else -> r.toString()
            }
            web.evaluateJavascript("window.__rkRes && window.__rkRes($id, $lit)", null)
        }
    }
}
