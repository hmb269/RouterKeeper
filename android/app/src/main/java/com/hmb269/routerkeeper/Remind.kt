package com.hmb269.routerkeeper

import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.speech.RecognizerIntent
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Home
import androidx.compose.material.icons.filled.Mic
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.Notifications
import androidx.compose.material.icons.filled.NotificationsActive
import androidx.compose.material.icons.filled.NotificationsOff
import androidx.compose.material.icons.filled.RadioButtonUnchecked
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.SwapVert
import androidx.compose.material.icons.filled.SystemUpdate
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInParent
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.util.zip.Inflater

// ================= 「提醒」页：路由器上跑的定时提醒（和苹果版一样） =================
// 自己的提醒用 App 原生界面；管理页（用户、推送对象、设置）还是网页，右上角 ⚙ 打开。
// 请求都经路由管家转给路由器上的提醒程序（tixing.http），在外面也能用。

fun ja(l: Collection<Any?>): JSONArray = JSONArray().also { a -> l.forEach { a.put(it) } }

/** 和路由器上的提醒程序说话 */
object TxNet {
    /** 原样转发一个请求，回 (状态码, content-type, 内容) */
    suspend fun raw(method: String, path: String, headers: JSONObject, body: String?): Triple<Int, String, ByteArray> {
        val d = jsonOf("method" to method, "path" to path, "headers" to headers, "host" to Router.settings.value.lanHost.trim())
        if (body != null) d.put("body", body)
        val o = Router.get("tixing.http", d, timeoutMs = 60_000)
        val b64 = o.strOrNull("d") ?: throw ApiException("路由器回的内容看不懂")
        val z = android.util.Base64.decode(b64, android.util.Base64.DEFAULT)
        return Triple(o.int("s", 200), o.str("ct"), inflate(z))
    }

    private fun inflate(z: ByteArray): ByteArray {
        if (z.isEmpty()) return z
        val inf = Inflater(true)
        inf.setInput(z)
        val out = java.io.ByteArrayOutputStream()
        val buf = ByteArray(16 * 1024)
        while (!inf.finished()) {
            val n = inf.inflate(buf)
            if (n == 0 && (inf.needsInput() || inf.needsDictionary())) break
            out.write(buf, 0, n)
        }
        inf.end()
        return out.toByteArray()
    }

    suspend fun call(path: String, body: JSONObject? = JSONObject()): JSONObject {
        val (s, _, data) = raw(if (body == null) "GET" else "POST", path, jsonOf("content-type" to "application/json"), body?.toString())
        val j = runCatching { JSONObject(String(data, Charsets.UTF_8)) }.getOrDefault(JSONObject())
        val e = j.str("error")
        if (e.isNotEmpty()) throw ApiException(e)
        if (s != 200) throw ApiException("路由器上的提醒程序出错了（$s）")
        return j
    }
}

/** App 里带的路由器版提醒程序（编译时从仓库 tixing/local/ 复制进来） */
object BundledTixing {
    private fun text(name: String): String? =
        runCatching { Router.app.assets.open("tixing/$name").bufferedReader(Charsets.UTF_8).use { it.readText() } }.getOrNull()

    val host: String? by lazy { text("host.mjs") }
    val app: String? by lazy { text("tixing.mjs") }
    val version: String? by lazy {
        app?.take(400)?.let { Regex("从线上 worker\\.js ([\\d.]+) 生成").find(it)?.groupValues?.get(1) }
    }
}

data class TxItem(
    val id: String, val bday: Boolean, val off: Boolean, val past: Boolean, val emoji: String, val color: String,
    val title: String, val whenText: String, val big: String, val small: String, val soon: Boolean, val order: Double,
    val by: String = "",   // 这条是谁认的：ai / quick（程序）/ hand（手填）/ 空（老提醒没记录）
) {
    val tint: Color get() = TxLook.color(color)

    companion object {
        fun from(d: JSONObject) = TxItem(
            d.str("id"), d.bool("bday"), d.bool("off"), d.bool("past"), d.str("emoji", "🔔"), d.str("color", "blue"),
            d.str("title"), d.str("when"), d.str("big"), d.str("small"), d.bool("soon"), d.dbl("order") ?: 9e15,
            d.str("by"),
        )
    }
}

data class TxChannel(val id: String, val name: String, val hint: String = "")

object TxLook {
    fun color(k: String): Color = when (k) {
        "blue" -> Color(0xFF739EFF)
        "orange" -> Color(0xFFFF9E59)
        "yellow" -> Color(0xFFFFD159)
        "pink" -> Color(0xFFFF80B8)
        "green" -> Color(0xFF59D98C)
        "purple" -> Color(0xFFB38FFF)
        else -> RK.accent
    }

    val lunarMonths = listOf("正", "二", "三", "四", "五", "六", "七", "八", "九", "十", "冬", "腊")
    val lunarDays = listOf(
        "初一", "初二", "初三", "初四", "初五", "初六", "初七", "初八", "初九", "初十",
        "十一", "十二", "十三", "十四", "十五", "十六", "十七", "十八", "十九", "二十",
        "廿一", "廿二", "廿三", "廿四", "廿五", "廿六", "廿七", "廿八", "廿九", "三十",
    )
}

/** 提醒数据（整个 App 共用一份，编辑页改完列表马上变） */
object Tx {
    var code by mutableStateOf<String?>(null)
    var noHome by mutableStateOf(false)
    var loaded by mutableStateOf(false)
    var loading by mutableStateOf(false)
    var error by mutableStateOf<String?>(null)
    var name by mutableStateOf("")
    var today by mutableStateOf("")
    var next by mutableStateOf("")
    var nextId by mutableStateOf("")
    var items by mutableStateOf<List<TxItem>>(emptyList())
    var rems by mutableStateOf<Map<String, JSONObject>>(emptyMap())
    var channels by mutableStateOf<List<TxChannel>>(emptyList())
    var air by mutableStateOf(false)
    var plan by mutableStateOf(false)
    var lastTo by mutableStateOf<List<String>>(emptyList())
    var airNow by mutableStateOf<JSONObject?>(null)
    var airErr by mutableStateOf<String?>(null)
    var airBusy by mutableStateOf(false)
    var airAt by mutableStateOf<Long?>(null)
    /** 刚加的那条：列表滚到它、框起来 */
    var highlight by mutableStateOf<String?>(null)
    /** 0 = 提醒，1 = 生日 */
    var tab by mutableStateOf(0)

    val base: String get() = "/api/u/" + (code ?: "")

    suspend fun findHome() {
        try {
            val o = TxNet.call("/api/admin/state")
            val me = o.objs("users").firstOrNull { it.bool("sync") && it.str("code").isNotEmpty() }
            if (me != null) { code = me.str("code"); noHome = false } else { code = null; noHome = true }
        } catch (e: Exception) {
            error = e.message
        }
    }

    suspend fun load() {
        loading = true
        try {
            if (code == null) findHome()
            if (code == null) { loaded = true; return }
            apply(TxNet.call("$base/view"))
            error = null
            loaded = true
        } catch (e: Exception) {
            error = e.message
        } finally {
            loading = false
        }
    }

    private fun apply(o: JSONObject) {
        name = o.str("name"); today = o.str("today"); next = o.str("next"); nextId = o.str("nextId")
        air = o.bool("air"); plan = o.bool("plan"); lastTo = o.strs("lastTo")
        channels = o.objs("channels").mapNotNull { c ->
            val id = c.strOrNull("id") ?: return@mapNotNull null
            TxChannel(id, c.str("name", id), c.str("hint"))
        }
        rems = o.objs("reminders").filter { it.str("id").isNotEmpty() }.associateBy { it.str("id") }
        items = o.objs("items").map { TxItem.from(it) }
    }

    suspend fun act(name: String, body: JSONObject) {
        TxNet.call("$base/$name", body)
        load()
    }

    suspend fun toggle(id: String, on: Boolean) {
        items = items.map { if (it.id == id) it.copy(off = !on) else it }
        act("toggle", jsonOf("id" to id, "on" to on))
    }

    suspend fun delete(id: String) {
        items = items.filter { it.id != id }
        act("del", jsonOf("id" to id))
    }

    suspend fun deleteMany(ids: List<String>) {
        items = items.filter { it.id !in ids }
        act("delmany", JSONObject().put("ids", ja(ids)))
    }

    /** 批量打开 / 关闭：只改状态不一样的；回改了几条 */
    suspend fun setMany(ids: List<String>, on: Boolean): Int {
        val todo = items.filter { it.id in ids && it.off == on }.map { it.id }
        if (todo.isEmpty()) return 0
        items = items.map { if (it.id in todo) it.copy(off = !on) else it }
        var fail: Exception? = null
        try {
            // 7.7 起一次改完；老版本没有这个接口就一条一条改
            TxNet.call("$base/onmany", JSONObject().put("ids", ja(todo)).put("on", on))
        } catch (e: Exception) {
            for (id in todo) {
                try { TxNet.call("$base/toggle", jsonOf("id" to id, "on" to on)) } catch (x: Exception) { fail = x; break }
            }
        }
        load()
        fail?.let { throw it }
        return todo.size
    }

    /** 保存一条（新加或修改），回新加那条的 id */
    suspend fun save(r: JSONObject): String? {
        val before = rems.keys
        TxNet.call("$base/save", JSONObject().put("r", r))
        r.optJSONArray("to")?.let { a -> lastTo = (0 until a.length()).map { a.optString(it) } }
        load()
        return rems.keys.firstOrNull { it !in before } ?: r.strOrNull("id")
    }

    fun defaultTo(): List<String> {
        val ok = lastTo.filter { id -> channels.any { it.id == id } }
        if (ok.isNotEmpty()) return ok
        return channels.firstOrNull()?.let { listOf(it.id) } ?: emptyList()
    }

    suspend fun loadAir(force: Boolean) {
        if (!air || airBusy) return
        airBusy = true
        try {
            val o = TxNet.call("$base/air", jsonOf("force" to force))
            airNow = o.obj("now"); airErr = null; airAt = System.currentTimeMillis()
        } catch (e: Exception) {
            airErr = e.message
        } finally {
            airBusy = false
        }
    }
}

fun copyText(ctx: Context, s: String) {
    (ctx.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager).setPrimaryClip(ClipData.newPlainText("提醒", s))
}

fun pasteText(ctx: Context): String =
    (ctx.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager).primaryClip?.takeIf { it.itemCount > 0 }
        ?.getItemAt(0)?.coerceToText(ctx)?.toString() ?: ""

fun openUrl(ctx: Context, url: String) {
    try { ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
    catch (e: Exception) { Toasts.show("打不开：$url") }
}

// ================= 底栏「提醒」页 =================

@Composable
fun RemindScreen() {
    val status by Router.status.collectAsState()
    val gen by Router.generation.collectAsState()
    val nav = LocalNav.current
    val scope = rememberCoroutineScope()
    val ctx = LocalContext.current
    var st by remember { mutableStateOf<JSONObject?>(null) }
    var err by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    var menu by remember { mutableStateOf(false) }
    var showPass by remember { mutableStateOf(false) }

    val installed = st?.bool("installed") == true
    val ready = installed && st?.bool("running") == true
    val bundledNewer = run {
        val b = BundledTixing.version
        val s = st
        b != null && s != null && installed && BundledRouter.newer(b, s.str("version"))
    }
    val job = st?.obj("job")
    val browserURL = run {
        val h = Router.settings.value.lanHost.trim()
        "http://${h.ifEmpty { "路由器地址" }}:${st?.int("port", 8095) ?: 8095}/admin"
    }

    suspend fun refresh() {
        try { st = Router.get("tixing.status", timeoutMs = 15_000); err = null } catch (e: Exception) { err = e.message }
    }

    fun install() {
        val h = BundledTixing.host
        val a = BundledTixing.app
        if (h == null || a == null) { Toasts.show("App 里没带提醒程序"); return }
        scope.launch {
            busy = true
            try {
                Router.lan("tixing.install", jsonOf("host" to h, "app" to a), timeoutMs = 30_000)
            } catch (e: Exception) {
                Toasts.show("安装要在家里 Wi-Fi 下：${e.message}")
                busy = false
                return@launch
            }
            // 装 node 可能要几分钟，盯着进度
            for (i in 0 until 300) {
                delay(2000)
                val s = runCatching { Router.get("tixing.status", timeoutMs = 10_000) }.getOrNull() ?: continue
                st = s
                if (s.obj("job")?.bool("running") != true) break
            }
            st?.let { s ->
                val e = s.obj("job")?.str("err") ?: ""
                Toasts.show(if (e.isEmpty()) "提醒程序已装好（${s.str("version")}）" else "没装好：$e")
            }
            Tx.code = null
            Tx.load()
            busy = false
        }
    }

    fun restart() {
        scope.launch {
            busy = true
            try {
                Router.get("tixing.restart", timeoutMs = 60_000)
                delay(2500)
                refresh()
                Toasts.show("已重启")
            } catch (e: Exception) { Toasts.show(e.message ?: "重启失败") }
            busy = false
        }
    }

    LaunchedEffect(gen, status) { if (status == ConnStatus.Connected) refresh() }

    val subtitle = when {
        status != ConnStatus.Connected -> "未连接"
        st == null -> if (err == null) "正在看路由器…" else "读不到路由器上的提醒"
        job?.bool("running") == true -> "正在安装 ${job?.int("pct") ?: 0}%"
        !installed -> "路由器上还没装"
        else -> if (st?.bool("running") == true) "路由器上运行中 · ${st?.str("version")}" else "路由器上没在运行"
    }

    Column(Modifier.fillMaxSize()) {
        PageHeader("提醒", subtitle) {
            if (ready) {
                if (Tx.code != null) IconButton(onClick = { nav.push(Page.RemindXfer) }) { Icon(Icons.Default.SwapVert, "导出导入") }
                IconButton(onClick = { nav.push(Page.RemindAdmin) }) { Icon(Icons.Default.Settings, "管理页") }
            }
            Box {
                IconButton(onClick = { menu = true }) { Icon(Icons.Default.MoreVert, "更多") }
                DropdownMenu(menu, { menu = false }) {
                    DropdownMenuItem(text = { Text("推送管理（开关 · 导入导出）") }, onClick = { menu = false; nav.push(Page.PushCenter) })
                    DropdownMenuItem(text = { Text("推送渠道（企业微信 / Webhook）") }, onClick = { menu = false; nav.push(Page.Channels) })
                    if (ready) {
                        DropdownMenuItem(text = { Text("刷新") }, onClick = { menu = false; scope.launch { Tx.load(); Tx.loadAir(true) } })
                        DropdownMenuItem(text = { Text("用浏览器打开的密码") }, onClick = { menu = false; showPass = true })
                        DropdownMenuItem(text = { Text("在浏览器里打开（家里 Wi-Fi）") }, onClick = { menu = false; openUrl(ctx, browserURL) })
                    }
                    if (installed) {
                        DropdownMenuItem(text = { Text("重新安装提醒程序") }, onClick = { menu = false; install() })
                        DropdownMenuItem(text = { Text("重启提醒程序") }, onClick = { menu = false; restart() })
                    }
                    DropdownMenuItem(text = { Text("重新读取状态") }, onClick = { menu = false; scope.launch { refresh() } })
                }
            }
        }
        if (status != ConnStatus.Connected) {
            GateCard()
        } else if (ready) {
            if (bundledNewer) {
                Row(
                    Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp).clip(RoundedCornerShape(18.dp))
                        .background(RK.card).padding(horizontal = 14.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(Icons.Default.SystemUpdate, null, tint = RK.accent, modifier = Modifier.size(20.dp))
                    Text("  App 里带了新版提醒程序 ${BundledTixing.version}（路由器上是 ${st?.str("version")}）", fontSize = 13.sp, modifier = Modifier.weight(1f))
                    TextButton(onClick = { install() }, enabled = !busy) { Text(if (busy) "更新中…" else "更新", fontWeight = FontWeight.SemiBold) }
                }
            }
            RemindList(openAdmin = { nav.push(Page.RemindAdmin) })
        } else {
            Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
                val s = st
                if (s == null && err != null) {
                    Section("读不到", footer = "路由器端要 12.9 以上才有提醒。在家里 Wi-Fi 下打开一次 App，路由器端会自动更新。") {
                        Text(err ?: "", fontSize = 13.sp, color = RK.dim, modifier = Modifier.padding(vertical = 10.dp))
                        TextButton(onClick = { scope.launch { refresh() } }) { Text("再试一次") }
                    }
                } else if (s != null) {
                    val j = s.obj("job")
                    Section(
                        if (installed) "提醒程序没在运行" else "把定时提醒装到路由器上",
                        footer = "和线上的定时提醒是同一套网页和功能：多个企业微信应用、生日、AI 一句话加提醒、AI 规律提醒、家里空气都在。数据存在路由器上，和线上那份分开。安装要在家里 Wi-Fi 下；路由器上没有 node 会自动装（要下载二三十兆）。",
                    ) {
                        Gap(6)
                        if (j != null && (j.bool("running") || j.strs("log").isNotEmpty())) {
                            if (j.bool("running")) LinearProgressIndicator(progress = { j.int("pct") / 100f }, modifier = Modifier.fillMaxWidth())
                            j.strs("log").takeLast(8).forEach { Text(it, fontSize = 11.sp, color = RK.dim, fontFamily = androidx.compose.ui.text.font.FontFamily.Monospace) }
                            if (j.str("err").isNotEmpty()) Text(j.str("err"), fontSize = 13.sp, color = RK.down)
                        }
                        val running = j?.bool("running") == true
                        BigButton(if (running) "正在安装…" else if (installed) "重新安装" else "安装到路由器", enabled = !busy && !running) { install() }
                        if (installed && !running) TextButton(onClick = { restart() }, enabled = !busy) { Text("重启提醒程序") }
                        Gap(4)
                    }
                } else {
                    Box(Modifier.fillMaxWidth().padding(top = 40.dp), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
                }
                Gap(30)
            }
        }
    }

    if (showPass) {
        val pw = st?.str("adminPassword") ?: ""
        AlertDialog(
            onDismissRequest = { showPass = false },
            title = { Text("浏览器管理密码") },
            text = { Text("在 App 里不用密码。用浏览器打开 $browserURL 时要输这个：$pw") },
            confirmButton = { TextButton(onClick = { copyText(ctx, pw); Toasts.show("已复制"); showPass = false }) { Text("复制") } },
            dismissButton = { TextButton(onClick = { showPass = false }) { Text("好") } },
        )
    }
}

// ================= 自己的提醒（原生列表） =================

@OptIn(ExperimentalMaterial3Api::class, ExperimentalFoundationApi::class)
@Composable
fun RemindList(openAdmin: () -> Unit) {
    val gen by Router.generation.collectAsState()
    val nav = LocalNav.current
    val scope = rememberCoroutineScope()
    val scroll = rememberScrollState()
    val rowY = remember { mutableStateMapOf<String, Int>() }
    var say by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var deleting by remember { mutableStateOf<TxItem?>(null) }
    var selecting by remember { mutableStateOf(false) }
    var picked by remember { mutableStateOf(setOf<String>()) }
    var askBatchDelete by remember { mutableStateOf(false) }
    var batchBusy by remember { mutableStateOf(false) }
    var refreshing by remember { mutableStateOf(false) }

    val tab = Tx.tab
    val shown = Tx.items.filter { it.bday == (tab == 1) }.sortedWith(compareBy<TxItem>({ it.off }, { it.order }))
    val nRem = Tx.items.count { !it.bday }
    val nBday = Tx.items.count { it.bday }
    val pickedShown = shown.map { it.id }.filter { it in picked }

    fun edit(raw: JSONObject?, bday: Boolean, draft: Boolean = false) = nav.push(Page.RemindEdit(raw, bday, draft))

    fun addBySay() {
        val v = say.trim()
        if (v.isEmpty() || busy) return
        scope.launch {
            busy = true
            var draft: JSONObject? = null
            try {
                val j = TxNet.call("${Tx.base}/ai", jsonOf("say" to v))
                val d = j.obj("draft") ?: throw ApiException("AI 没听懂，换个说法试试")
                if ((d.optJSONArray("to")?.length() ?: 0) == 0) d.put("to", ja(Tx.defaultTo()))
                if (d.str("kind") == "bday") {
                    d.put("mode", "yearly")
                    d.put("name", d.str("who") + "生日")
                    if (d.str("text").isEmpty()) d.put("text", "{倒数}是{谁}{几岁}生日啵 🎂")
                }
                draft = d
                if (d.str("mode") == "plan") {
                    say = ""
                    edit(d, false, true)
                    Toasts.show("✨ 规律写好了，看一下没问题就点保存")
                    return@launch
                }
                val id = Tx.save(d)
                say = ""
                Tx.tab = if (d.str("kind") == "bday") 1 else 0
                if (id != null) Tx.highlight = id
                val by = if (j.str("model").contains("快速")) "程序直接认的" else "AI 认的"
                val t = id?.let { i -> Tx.items.firstOrNull { it.id == i } }
                Toasts.show("✅ 加好了：${t?.title ?: ""}${t?.let { " · " + it.whenText } ?: ""}（$by，不对点它修改）")
            } catch (e: Exception) {
                val d = draft
                if (d != null) {
                    edit(d, d.str("kind") == "bday", true)
                    Toasts.show("AI 填的不完整：${e.message}，补一下再保存")
                } else Toasts.show(e.message ?: "没加上")
            } finally {
                busy = false
            }
        }
    }

    // 说一句：用手机自带的语音输入
    val voice = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { res ->
        val t = res.data?.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS)?.firstOrNull()?.trim()
        if (!t.isNullOrEmpty()) { say = t; addBySay() }
    }
    fun startVoice() {
        val it = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE, "zh-CN")
            .putExtra(RecognizerIntent.EXTRA_PROMPT, if (Tx.tab == 1) "说一句，加个生日" else "说一句，加个提醒")
        try { voice.launch(it) } catch (e: ActivityNotFoundException) {
            Toasts.show("这台手机没有语音识别，可以点输入框，用输入法上的话筒说")
        }
    }

    fun runSet(on: Boolean) {
        val ids = pickedShown
        scope.launch {
            batchBusy = true
            try {
                val n = Tx.setMany(ids, on)
                Toasts.show(if (n == 0) (if (on) "选中的本来就都开着" else "选中的本来就都关着") else (if (on) "已打开 $n 条" else "已关闭 $n 条"))
                picked = emptySet(); selecting = false
            } catch (e: Exception) { Toasts.show(e.message ?: "没改成") }
            batchBusy = false
        }
    }

    LaunchedEffect(gen) {
        if (!Tx.loaded) Tx.load()
        Tx.loadAir(false)
    }
    // 刚加的那条：滚过去、框 3.5 秒
    LaunchedEffect(Tx.highlight) {
        val id = Tx.highlight ?: return@LaunchedEffect
        delay(150)
        rowY[id]?.let { scroll.animateScrollTo(maxOf(0, it - 300)) }
        delay(3500)
        if (Tx.highlight == id) Tx.highlight = null
    }

    PullToRefreshBox(
        isRefreshing = refreshing,
        onRefresh = { scope.launch { refreshing = true; Tx.load(); Tx.loadAir(true); refreshing = false } },
        modifier = Modifier.fillMaxSize(),
    ) {
        Column(Modifier.fillMaxSize().verticalScroll(scroll)) {
            if (Tx.noHome) {
                Section(footer = "在管理页里，给你自己那位用户勾上「这是我自己的页面」，这里就会显示你的提醒。") {
                    Text("还没标记哪个是你自己的提醒", fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(top = 12.dp))
                    TextButton(onClick = openAdmin) { Text("打开管理页", fontWeight = FontWeight.SemiBold) }
                }
            } else if (!Tx.loaded) {
                val e = Tx.error
                if (e != null) {
                    Section("读不到提醒") {
                        Text(e, fontSize = 13.sp, color = RK.dim, modifier = Modifier.padding(vertical = 10.dp))
                        TextButton(onClick = { scope.launch { Tx.load() } }) { Text("再试一次") }
                    }
                } else {
                    Box(Modifier.fillMaxWidth().padding(top = 60.dp), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
                }
            } else {
                if (Tx.today.isNotEmpty()) Text(Tx.today, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = RK.dim, modifier = Modifier.padding(start = 22.dp, top = 2.dp))
                Tx.error?.let { Text(it, fontSize = 13.sp, color = RK.down, modifier = Modifier.padding(horizontal = 22.dp)) }
                if (Tx.air) AirCard { scope.launch { Tx.loadAir(true) } }

                // 说一句加提醒
                Card {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Box(
                            Modifier.size(44.dp).clip(CircleShape).background(Color.White.copy(alpha = 0.10f)).clickable { startVoice() },
                            contentAlignment = Alignment.Center,
                        ) { Icon(Icons.Default.Mic, "说话") }
                        OutlinedTextField(
                            say, { say = it },
                            placeholder = { Text(if (tab == 1) "说一句，加个生日" else "说一句，或打字加提醒") },
                            maxLines = 4,
                            modifier = Modifier.weight(1f).padding(start = 10.dp),
                        )
                    }
                    Gap(10)
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        val empty = say.isBlank()
                        Box(
                            Modifier.weight(1f).clip(RoundedCornerShape(14.dp)).background(if (busy) RK.accent.copy(alpha = 0.5f) else RK.accent)
                                .clickable(enabled = !busy) { if (empty) edit(null, tab == 1) else addBySay() }.padding(vertical = 12.dp),
                            contentAlignment = Alignment.Center,
                        ) {
                            Text(
                                if (busy) "理解中…" else if (empty) (if (tab == 1) "＋ 生日" else "＋ 提醒") else "✨ 加好",
                                color = Color(0xFF1B1430), fontWeight = FontWeight.Bold,
                            )
                        }
                        if (say.isNotEmpty() && !busy) TextButton(onClick = { say = "" }) { Text("清空") }
                    }
                }

                if (Tx.next.isNotEmpty()) {
                    Row(
                        Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp).clip(RoundedCornerShape(22.dp))
                            .background(RK.accent.copy(alpha = 0.16f))
                            .clickable {
                                if (Tx.nextId.isNotEmpty()) {
                                    Tx.tab = if (Tx.rems[Tx.nextId]?.str("kind") == "bday") 1 else 0
                                    Tx.highlight = Tx.nextId
                                }
                            }.padding(14.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Icon(Icons.Default.NotificationsActive, null, tint = RK.accent)
                        Column(Modifier.padding(start = 12.dp)) {
                            Text("下一条", fontSize = 12.sp, color = RK.dim, fontWeight = FontWeight.SemiBold)
                            Text(Tx.next, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, maxLines = 2)
                        }
                    }
                }

                Box(Modifier.padding(horizontal = 16.dp, vertical = 6.dp)) {
                    Segmented(listOf("0" to "⏰ 提醒 $nRem", "1" to "🎂 生日 $nBday"), tab.toString()) {
                        Tx.tab = it.toInt(); picked = emptySet()
                    }
                }

                if (shown.isEmpty()) {
                    Card {
                        Column(Modifier.fillMaxWidth().padding(vertical = 18.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                            Text(if (tab == 1) "🎂" else "🔔", fontSize = 40.sp)
                            Text(
                                if (tab == 1) "还没有生日。加上后，到日子前几天会每天提醒" else "还没有提醒。上面说一句或者点「＋」加一条",
                                fontSize = 14.sp, color = RK.dim, textAlign = TextAlign.Center,
                            )
                        }
                    }
                } else {
                    // 多选
                    Row(Modifier.fillMaxWidth().padding(horizontal = 22.dp, vertical = 2.dp), verticalAlignment = Alignment.CenterVertically) {
                        if (selecting) {
                            Text("已选 ${pickedShown.size} 条", fontWeight = FontWeight.SemiBold, fontSize = 14.sp, modifier = Modifier.weight(1f))
                            val all = pickedShown.size == shown.size
                            TextButton(onClick = { picked = if (all) picked - shown.map { it.id }.toSet() else picked + shown.map { it.id } }) { Text(if (all) "全不选" else "全选") }
                            TextButton(onClick = { selecting = false; picked = emptySet() }) { Text("完成", fontWeight = FontWeight.Bold) }
                        } else {
                            Box(Modifier.weight(1f))
                            TextButton(onClick = { selecting = true; picked = emptySet() }) {
                                Icon(Icons.Default.CheckCircle, null, modifier = Modifier.size(18.dp))
                                Text(" 多选")
                            }
                        }
                    }
                    if (selecting) {
                        val n = pickedShown.size
                        Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            BatchButton("打开", Icons.Default.Notifications, RK.up, n, batchBusy, Modifier.weight(1f)) { runSet(true) }
                            BatchButton("关闭", Icons.Default.NotificationsOff, RK.dim, n, batchBusy, Modifier.weight(1f)) { runSet(false) }
                            BatchButton("删除", Icons.Default.Delete, RK.down, n, batchBusy, Modifier.weight(1f)) { askBatchDelete = true }
                        }
                    }
                    shown.forEach { it ->
                        Box(Modifier.onGloballyPositioned { c -> rowY[it.id] = c.positionInParent().y.toInt() }) {
                            TxRow(
                                it, selecting = selecting, picked = it.id in picked, highlight = Tx.highlight == it.id,
                                onClick = {
                                    if (selecting) picked = if (it.id in picked) picked - it.id else picked + it.id
                                    else Tx.rems[it.id]?.let { raw -> edit(raw, it.bday) }
                                },
                                onToggle = { on ->
                                    scope.launch { try { Tx.toggle(it.id, on) } catch (e: Exception) { Toasts.show(e.message ?: "改不了"); Tx.load() } }
                                },
                                onEdit = { Tx.rems[it.id]?.let { raw -> edit(raw, it.bday) } },
                                onPick = { selecting = true; picked = setOf(it.id) },
                                onDelete = { deleting = it },
                            )
                        }
                    }
                    if (!selecting) {
                        Text("点开可以修改，长按可以多选或删除，下拉刷新", fontSize = 12.sp, color = RK.dim, modifier = Modifier.padding(horizontal = 22.dp, vertical = 8.dp))
                    }
                }
            }
            Gap(40)
        }
    }

    deleting?.let { d ->
        ConfirmDialog("删除「${d.title}」？", "删了找不回来", confirm = "删除", danger = true, onDismiss = { deleting = null }) {
            scope.launch { try { Tx.delete(d.id) } catch (e: Exception) { Toasts.show(e.message ?: "删不了"); Tx.load() } }
        }
    }
    if (askBatchDelete) {
        val ids = pickedShown
        ConfirmDialog("删除选中的 ${ids.size} 条？", "删了找不回来", confirm = "删除 ${ids.size} 条", danger = true, onDismiss = { askBatchDelete = false }) {
            scope.launch {
                batchBusy = true
                try { Tx.deleteMany(ids); Toasts.show("已删除 ${ids.size} 条"); picked = emptySet(); selecting = false }
                catch (e: Exception) { Toasts.show(e.message ?: "删不了"); Tx.load() }
                batchBusy = false
            }
        }
    }
}

/** 一块卡片（和其他页一样的底色） */
@Composable
private fun Card(content: @Composable () -> Unit) {
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp).clip(RoundedCornerShape(22.dp)).background(RK.card).padding(14.dp)) {
        content()
    }
}

@Composable
private fun BatchButton(title: String, icon: androidx.compose.ui.graphics.vector.ImageVector, color: Color, n: Int, busy: Boolean, modifier: Modifier, onClick: () -> Unit) {
    val on = n > 0 && !busy
    Column(
        modifier.clip(RoundedCornerShape(18.dp)).background(RK.card).clickable(enabled = on, onClick = onClick).padding(vertical = 10.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        if (busy) CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp)
        else Icon(icon, null, tint = if (n == 0) RK.dim else color, modifier = Modifier.size(20.dp))
        Text(if (n > 0) "$title $n" else title, fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = if (n == 0) RK.dim else color)
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun TxRow(
    it: TxItem, selecting: Boolean, picked: Boolean, highlight: Boolean,
    onClick: () -> Unit, onToggle: (Boolean) -> Unit, onEdit: () -> Unit, onPick: () -> Unit, onDelete: () -> Unit,
) {
    var menu by remember { mutableStateOf(false) }
    val dim = it.off || it.past
    Box(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 5.dp)) {
        Row(
            Modifier.fillMaxWidth().clip(RoundedCornerShape(22.dp)).background(RK.card)
                .border(if (highlight || (selecting && picked)) 2.5.dp else 0.dp, if (highlight || picked) RK.accent else Color.Transparent, RoundedCornerShape(22.dp))
                .combinedClickable(onClick = onClick, onLongClick = { if (!selecting) menu = true })
                .padding(horizontal = 14.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Row(Modifier.weight(1f).alpha(if (dim) 0.55f else 1f), verticalAlignment = Alignment.CenterVertically) {
                Box(
                    Modifier.size(44.dp).clip(CircleShape)
                        .background(Brush.linearGradient(listOf(it.tint.copy(alpha = 0.55f), it.tint.copy(alpha = 0.22f)))),
                    contentAlignment = Alignment.Center,
                ) { Text(it.emoji, fontSize = 22.sp) }
                Column(Modifier.weight(1f).padding(horizontal = 12.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(it.title, fontWeight = FontWeight.SemiBold, fontSize = 16.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                        TxByBadge(it.by)
                    }
                    Text(it.whenText, fontSize = 12.sp, color = if (dim) RK.dim else it.tint, maxLines = 2, overflow = TextOverflow.Ellipsis)
                }
                Column(horizontalAlignment = Alignment.End) {
                    Text(
                        it.big, maxLines = 1,
                        fontSize = if (it.bday) 14.sp else 22.sp, fontWeight = FontWeight.Bold,
                        color = if (it.bday && it.soon) RK.accent else Color.Unspecified,
                    )
                    if (it.small.isNotEmpty()) Text(it.small, fontSize = 11.sp, color = RK.dim, maxLines = 1)
                }
            }
            Box(Modifier.padding(start = 8.dp)) {
                if (selecting) {
                    Icon(
                        if (picked) Icons.Default.CheckCircle else Icons.Default.RadioButtonUnchecked, null,
                        tint = if (picked) RK.accent else RK.dim, modifier = Modifier.size(28.dp),
                    )
                } else {
                    Switch(checked = !it.off, onCheckedChange = onToggle)
                }
            }
        }
        DropdownMenu(menu, { menu = false }) {
            DropdownMenuItem(text = { Text("修改") }, onClick = { menu = false; onEdit() })
            DropdownMenuItem(text = { Text("多选") }, onClick = { menu = false; onPick() })
            DropdownMenuItem(text = { Text("删除", color = RK.down) }, onClick = { menu = false; onDelete() })
        }
    }
}

// ---------- 家里空气 ----------

private val airKeys = listOf(Triple("co2", "CO₂", ""), Triple("pm25", "PM2.5", ""), Triple("temp", "温度", "°"), Triple("hum", "湿度", "%"), Triple("tvoc", "TVOC", ""))

private fun airLevel(k: String, v: Double?): Pair<String, Color> {
    if (v == null) return "--" to RK.dim
    val g = RK.up; val y = Color(0xFFFFCC4D); val o = Color(0xFFFF8C4D); val r = RK.down; val b = Color(0xFF73A6FF)
    return when (k) {
        "co2" -> if (v <= 800) "清新" to g else if (v <= 1000) "正常" to g else if (v <= 1500) "该通风了" to o else "很闷" to r
        "pm25" -> if (v <= 35) "优" to g else if (v <= 75) "良" to y else if (v <= 115) "轻度污染" to o else "污染" to r
        "tvoc" -> if (v <= 300) "优" to g else if (v <= 600) "良" to y else if (v <= 1000) "偏高" to o else "超标" to r
        "hum" -> if (v < 35) "偏干" to o else if (v <= 70) "舒适" to g else "潮湿" to b
        "temp" -> if (v < 16) "偏冷" to b else if (v <= 28) "舒适" to g else "偏热" to o
        else -> "" to RK.dim
    }
}

private fun airText(k: String, v: Double?, unit: String): String {
    if (v == null) return "--"
    val n = if (k == "temp" || k == "hum") {
        val x = Math.round(v * 10) / 10.0
        if (x == Math.floor(x)) x.toLong().toString() else x.toString()
    } else Math.round(v).toString()
    return n + unit
}

@Composable
private fun AirCard(onTap: () -> Unit) {
    val status = when {
        Tx.airBusy -> "正在取…"
        Tx.airErr != null -> "取不到 · 点一下重试"
        Tx.airAt == null -> "点一下取数据"
        else -> {
            val s = ((System.currentTimeMillis() - (Tx.airAt ?: 0L)) / 1000).toInt()
            (if (s < 60) "$s 秒前" else "${s / 60} 分钟前") + " · 点一下刷新"
        }
    }
    Column(
        Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp).clip(RoundedCornerShape(22.dp)).background(RK.card)
            .clickable(onClick = onTap).padding(14.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.Default.Home, null, modifier = Modifier.size(18.dp))
            Text(" 家里空气", fontWeight = FontWeight.SemiBold, fontSize = 14.sp, modifier = Modifier.weight(1f))
            Text(status, fontSize = 12.sp, color = RK.dim)
        }
        Gap(10)
        val n = Tx.airNow
        when {
            Tx.airErr != null && n == null -> Text(Tx.airErr ?: "", fontSize = 13.sp, color = RK.dim)
            n != null && n.has("online") && !n.bool("online") -> Text("传感器连不上，看看大金有没有通电", fontSize = 13.sp, color = RK.dim)
            else -> Row(Modifier.fillMaxWidth()) {
                airKeys.forEach { (k, label, unit) ->
                    val v = n?.dbl(k)
                    val lv = airLevel(k, v)
                    Column(Modifier.weight(1f), horizontalAlignment = Alignment.CenterHorizontally) {
                        Text(airText(k, v, unit), fontSize = 18.sp, fontWeight = FontWeight.Bold, color = lv.second, maxLines = 1)
                        Text(label, fontSize = 11.sp, color = RK.dim)
                        Text(lv.first, fontSize = 11.sp, fontWeight = FontWeight.SemiBold, color = lv.second, maxLines = 1)
                    }
                }
            }
        }
    }
}

// ================= 一键导出 / 导入 =================

@Composable
fun RemindXferScreen() {
    val scope = rememberCoroutineScope()
    val ctx = LocalContext.current
    var code by remember { mutableStateOf("") }
    var summary by remember { mutableStateOf("") }
    var exporting by remember { mutableStateOf(false) }
    var input by remember { mutableStateOf("") }
    var importing by remember { mutableStateOf(false) }
    var report by remember { mutableStateOf<String?>(null) }
    var error by remember { mutableStateOf<String?>(null) }

    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
        BackBar("导出导入")
        Section("导出这里的提醒和生日", footer = "复制后，到线上定时提醒网页（右上角「⇅ 导出导入」）里粘贴导入；反过来也一样。") {
            if (code.isEmpty()) {
                LabelRow("生成导出码", onClick = if (exporting) null else ({
                    scope.launch {
                        exporting = true; error = null
                        try {
                            val o = TxNet.call("${Tx.base}/export")
                            code = o.str("code")
                            summary = "${o.int("rem")} 条提醒、${o.int("bday")} 个生日"
                        } catch (e: Exception) { error = e.message }
                        exporting = false
                    }
                })) { if (exporting) CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp) }
            } else {
                if (summary.isNotEmpty()) Text(summary, fontSize = 14.sp, modifier = Modifier.padding(top = 10.dp))
                Text(code, fontSize = 11.sp, color = RK.dim, maxLines = 3, overflow = TextOverflow.Ellipsis,
                    fontFamily = androidx.compose.ui.text.font.FontFamily.Monospace, modifier = Modifier.padding(vertical = 6.dp))
                LabelRow("复制导出码", onClick = { copyText(ctx, code); Toasts.show("已复制") })
                RowDivider()
                LabelRow("发给别人 / 存起来", onClick = {
                    val i = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, code)
                    ctx.startActivity(Intent.createChooser(i, "发送导出码"))
                })
            }
        }
        Section("导入别处的提醒和生日", footer = "已经有的会跳过，不会重复；推给谁按名字对上，对不上就推给第一个。") {
            OutlinedTextField(input, { input = it }, placeholder = { Text("把 ABOTX1: 开头的导出码粘贴到这里") }, minLines = 3, maxLines = 6,
                modifier = Modifier.fillMaxWidth().padding(vertical = 6.dp))
            LabelRow("从剪贴板粘贴", onClick = { input = pasteText(ctx) })
            RowDivider()
            LabelRow("导入", onClick = if (importing || input.isBlank()) null else ({
                scope.launch {
                    importing = true; error = null; report = null
                    try {
                        val o = TxNet.call("${Tx.base}/import", jsonOf("code" to input))
                        val a = o.optJSONArray("report")
                        report = if (a != null) (0 until a.length()).joinToString("\n") { a.optString(it) } else o.str("report", "导入好了")
                        input = ""
                        Tx.load()
                    } catch (e: Exception) { error = e.message }
                    importing = false
                }
            })) { if (importing) CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp) }
            report?.let { Text(it, fontSize = 13.sp, color = RK.up, modifier = Modifier.padding(bottom = 8.dp)) }
        }
        error?.let { Section { Text(it, color = RK.down, modifier = Modifier.padding(vertical = 10.dp)) } }
        Gap(30)
    }
}



/** 提醒后面的小标志：AI 认的 / 程序认的 / 手动填的（方便排查） */
@Composable
fun TxByBadge(by: String) {
    val (label, fg, bg) = when (by) {
        "ai" -> Triple("AI", Color.White, Color(0xFF8B5CF6))
        "quick" -> Triple("程序", Color(0xFF4A5370), Color(0x33999999))
        "hand" -> Triple("手填", Color(0xFFB7791F), Color(0x2EFFA500))
        else -> return
    }
    Text(
        label, color = fg, fontSize = 10.sp, fontWeight = FontWeight.Bold, maxLines = 1,
        modifier = Modifier.padding(start = 6.dp).clip(RoundedCornerShape(5.dp)).background(bg).padding(horizontal = 5.dp, vertical = 1.dp),
    )
}
