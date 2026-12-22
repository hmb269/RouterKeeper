package com.hmb269.routerkeeper

import android.content.Intent
import android.graphics.BitmapFactory
import android.net.Uri
import android.util.Base64
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.RiceBowl
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

// ================= 电饭锅（只读） =================

@Composable
fun CookerCard() {
    val nav = LocalNav.current
    val scope = rememberCoroutineScope()
    val gen by Router.generation.collectAsState()
    var st by remember { mutableStateOf<JSONObject?>(null) }
    var err by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }

    suspend fun load(refresh: Boolean = false) {
        try { st = Router.get("cooker.status", jsonOf("refresh" to refresh), timeoutMs = 20_000); err = null } catch (e: Exception) { err = e.message }
    }
    LaunchedEffect(gen) {
        while (true) { load(); delay(60_000) }
    }

    val s = st
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp).clip(RoundedCornerShape(22.dp)).background(RK.card).padding(16.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(36.dp).clip(RoundedCornerShape(10.dp)).background(Color(0xFFFFB066)), contentAlignment = Alignment.Center) {
                Icon(Icons.Default.RiceBowl, null, tint = Color(0xFF3A2008))
            }
            Column(Modifier.weight(1f).padding(start = 12.dp)) {
                Text(s?.str("name", "电饭锅") ?: "电饭锅", fontSize = 13.sp, color = RK.dim)
                val since = s?.intOrNull("since_sec")?.let { " · ${it / 60} 分钟" } ?: ""
                Text(if (s == null) (err ?: "读取中…") else if (!s.bool("online")) "连不上（${s.str("error")}）" else s.str("state") + since,
                    fontSize = 17.sp, fontWeight = FontWeight.Bold, maxLines = 2, overflow = TextOverflow.Ellipsis)
                s?.str("precook")?.takeIf { it.isNotEmpty() }?.let { Text(it, fontSize = 12.sp, color = RK.accent) }
            }
            IconButton(onClick = { scope.launch { load(true) } }) { Icon(Icons.Default.Refresh, "刷新") }
        }
        val meals = s?.objs("meals") ?: emptyList()
        if (meals.isNotEmpty()) {
            Row(Modifier.padding(top = 10.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                meals.forEach { m ->
                    val cooked = m.bool("cooked")
                    val reserved = m.bool("reserved") && !cooked
                    val now = m.str("stage") == "now"
                    val txt = m.str("name") + " " + when {
                        cooked -> "✓ 煮过"
                        reserved -> "已预约"
                        now -> "该煮了"
                        m.str("stage") == "past" -> "没煮"
                        else -> "未到"
                    }
                    Text(txt, fontSize = 12.sp, color = if (cooked || reserved) Color(0xFF3A2008) else if (now) RK.orange else RK.dim,
                        modifier = Modifier.clip(RoundedCornerShape(50)).background(if (cooked || reserved) Color(0xFFFFB066) else Color.White.copy(alpha = 0.08f))
                            .padding(horizontal = 10.dp, vertical = 4.dp))
                }
            }
        }
        s?.strs("today")?.takeIf { it.isNotEmpty() }?.let { Text("今天煮过：" + it.joinToString("、"), fontSize = 11.sp, color = RK.dim, modifier = Modifier.padding(top = 6.dp)) }
        Row(Modifier.padding(top = 6.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            OutlinedButton(enabled = !busy, onClick = {
                busy = true
                scope.launch { try { Toasts.show(Router.get("cooker.check", timeoutMs = 25_000).str("msg")) } catch (e: Exception) { Toasts.show(e.message ?: "检查失败") } finally { busy = false } }
            }) { Text(if (busy) "检查中…" else "现在检查一次") }
            TextButton(onClick = { nav.push(Page.CookerSettings) }) { Text("设置") }
        }
    }
}

@Composable
fun CookerSettingsScreen() {
    val scope = rememberCoroutineScope()
    var cfg by remember { mutableStateOf<JSONObject?>(null) }
    var err by remember { mutableStateOf<String?>(null) }
    var periods by remember { mutableStateOf<List<Triple<String, String, String>>>(emptyList()) }
    var timeEdit by remember { mutableStateOf<Pair<Int, Boolean>?>(null) }
    var paramEdit by remember { mutableStateOf<JSONObject?>(null) }
    var ipEdit by remember { mutableStateOf(false) }

    fun apply(r: JSONObject) {
        cfg = r
        periods = r.objs("periods").map { Triple(it.str("name"), it.str("from"), it.str("to")) }
    }
    LaunchedEffect(Unit) { try { apply(Router.get("cooker.settings")) } catch (e: Exception) { err = e.message } }
    fun savePeriods(p: List<Triple<String, String, String>>) {
        scope.launch {
            try {
                val arr = JSONArray(p.map { jsonOf("name" to it.first, "from" to it.second, "to" to it.third) })
                apply(Router.get("cooker.periods_save", JSONObject().put("periods", arr))); Toasts.show("已保存")
            } catch (e: Exception) { Toasts.show(e.message ?: "保存失败") }
        }
    }
    fun saveParam(v: String, value: Any) {
        scope.launch { try { apply(Router.get("cooker.param_save", jsonOf("var" to v, "value" to value))); Toasts.show("已保存") } catch (e: Exception) { Toasts.show(e.message ?: "保存失败") } }
    }

    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
        BackBar("电饭锅设置")
        err?.let { Section { Text(it, color = RK.down, modifier = Modifier.padding(vertical = 10.dp)) } }
        val c = cfg
        if (c != null) {
            Section("饭点", footer = "每一顿的时段。可以跨零点，比如早餐 20:00–09:00（头天晚上预约）。点时间修改。") {
                periods.forEachIndexed { i, p ->
                    if (i > 0) RowDivider()
                    Row(Modifier.fillMaxWidth().padding(vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text(p.first, modifier = Modifier.weight(1f))
                        TextButton(onClick = { timeEdit = i to true }) { Text(p.second) }
                        Text("–")
                        TextButton(onClick = { timeEdit = i to false }) { Text(p.third) }
                    }
                }
            }
            val params = c.objs("params")
            if (params.isNotEmpty()) Section("提醒") {
                params.forEachIndexed { i, p ->
                    if (i > 0) RowDivider()
                    if (p.str("type") == "bool") SwitchRow(p.str("label", p.str("var")), p.bool("on")) { saveParam(p.str("var"), it) }
                    else LabelRow(p.str("label", p.str("var")), sub = p.str("value").ifEmpty { "（空）" }, onClick = { paramEdit = p }) {}
                }
            }
            Section(footer = "电饭锅换了 IP 找不到时，可以填固定地址。不填就自动找。") {
                LabelRow("电饭锅固定地址", sub = c.str("ip").ifEmpty { "自动找" }, onClick = { ipEdit = true }) {}
            }
        }
        Gap(30)
    }
    timeEdit?.let { (i, isFrom) ->
        val p = periods.getOrNull(i)
        if (p != null) TimePickDialog(if (isFrom) p.second else p.third, onDismiss = { timeEdit = null }) { t ->
            timeEdit = null
            savePeriods(periods.mapIndexed { j, x -> if (j == i) (if (isFrom) x.copy(second = t) else x.copy(third = t)) else x })
        }
    }
    paramEdit?.let { p ->
        var v by remember(p) { mutableStateOf(p.str("value")) }
        AlertDialog(onDismissRequest = { paramEdit = null }, title = { Text(p.str("label", p.str("var"))) },
            text = {
                val opts = p.strs("options")
                if (opts.isNotEmpty()) PickRow("选一个", v, opts.map { it to it }) { v = it } else OutlinedTextField(v, { v = it }, singleLine = true)
            },
            confirmButton = { TextButton(onClick = { paramEdit = null; saveParam(p.str("var"), v) }) { Text("保存") } },
            dismissButton = { TextButton(onClick = { paramEdit = null }) { Text("取消") } })
    }
    if (ipEdit) {
        var v by remember { mutableStateOf(cfg?.str("ip") ?: "") }
        AlertDialog(onDismissRequest = { ipEdit = false }, title = { Text("电饭锅固定地址") },
            text = { OutlinedTextField(v, { v = it.trim() }, singleLine = true, placeholder = { Text("例如 192.168.31.166，留空 = 自动找") }) },
            confirmButton = { TextButton(onClick = {
                ipEdit = false
                scope.launch { try { apply(Router.get("cooker.ip_save", jsonOf("ip" to v), timeoutMs = 20_000)); Toasts.show("已保存") } catch (e: Exception) { Toasts.show(e.message ?: "保存失败") } }
            }) { Text("保存") } },
            dismissButton = { TextButton(onClick = { ipEdit = false }) { Text("取消") } })
    }
}

// ================= 路由器文件（只在家里 Wi-Fi） =================

/** 改文件要输一次路由器 root 密码，15 分钟内有效 */
object FsAuth {
    var key: String? = null
    var until = 0L
    val valid: Boolean get() = key != null && System.currentTimeMillis() < until
}

@Composable
fun FilesScreen(path: String) {
    val nav = LocalNav.current
    var cur by remember { mutableStateOf(path) }
    var items by remember { mutableStateOf<List<JSONObject>>(emptyList()) }
    var parent by remember { mutableStateOf<String?>(null) }
    var err by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(cur) {
        try {
            val r = Router.lan("fs.list", jsonOf("path" to cur), timeoutMs = 15_000)
            items = r.objs("items"); parent = r.strOrNull("parent"); cur = r.str("path", cur); err = null
        } catch (e: Exception) { err = e.message }
    }
    LazyColumn(Modifier.fillMaxSize()) {
        item { BackBar("文件") }
        item { Text(cur, fontFamily = FontFamily.Monospace, fontSize = 12.sp, color = RK.dim, modifier = Modifier.padding(horizontal = 20.dp)) }
        err?.let { item { Section { Text(it, color = RK.down, modifier = Modifier.padding(vertical = 10.dp)) } } }
        parent?.let { p -> item { Section { LabelRow("⬆️ 上一级", onClick = { cur = p }) {} } } }
        item {
            Section(footer = "只能在家里 Wi-Fi 下浏览。改文件要输路由器 root 密码，保存前会备份原文件。") {
                items.forEachIndexed { i, it ->
                    if (i > 0) RowDivider()
                    val full = (if (cur.endsWith("/")) cur else "$cur/") + it.str("name")
                    LabelRow((if (it.bool("dir")) "📁 " else "📄 ") + it.str("name"),
                        sub = if (it.bool("dir")) it.str("mtime") else "${sizeText(it.int("size"))} · ${it.str("mtime")}",
                        onClick = { if (it.bool("dir")) cur = full else nav.push(Page.FileView(full)) }) {
                        if (it.bool("dir")) Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, null, tint = RK.dim)
                    }
                }
            }
        }
        item { Gap(30) }
    }
}

fun sizeText(b: Int): String = when {
    b < 1024 -> "$b B"
    b < 1024 * 1024 -> "${b / 1024} KB"
    else -> String.format("%.1f MB", b / 1048576.0)
}

@Composable
fun FileViewScreen(path: String) {
    val scope = rememberCoroutineScope()
    var r by remember { mutableStateOf<JSONObject?>(null) }
    var text by remember { mutableStateOf("") }
    var editing by remember { mutableStateOf(false) }
    var err by remember { mutableStateOf<String?>(null) }
    var askPw by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var conflict by remember { mutableStateOf(false) }
    var restart by remember { mutableStateOf(false) }

    suspend fun load() {
        try { val x = Router.lan("fs.read", jsonOf("path" to path), timeoutMs = 15_000); r = x; text = x.str("text"); err = null } catch (e: Exception) { err = e.message }
    }
    LaunchedEffect(Unit) { load() }

    fun save(force: Boolean) {
        val x = r ?: return
        busy = true
        scope.launch {
            try {
                val res = Router.lan("fs.write", jsonOf("path" to path, "text" to text, "key" to FsAuth.key, "mtime" to x.str("mtime"), "force" to force), timeoutMs = 20_000)
                Toasts.show(res.str("msg", "已保存"))
                editing = false
                load()
                if (path.endsWith(".py")) restart = true
            } catch (e: Exception) {
                val m = e.message ?: ""
                if (m.contains("改过") || m.contains("mtime") || m.contains("变了")) conflict = true
                else if (m.contains("密码") || m.contains("过期")) { FsAuth.key = null; askPw = true } else err = m
            } finally { busy = false }
        }
    }

    Column(Modifier.fillMaxSize()) {
        BackBar(path.substringAfterLast('/')) {
            val x = r
            if (x != null && !x.bool("binary") && !x.bool("truncated")) {
                if (editing) IconButton(enabled = !busy, onClick = { save(false) }) { Icon(Icons.Default.Check, "保存") }
                else IconButton(onClick = { if (FsAuth.valid) editing = true else askPw = true }) { Icon(Icons.Default.Edit, "修改") }
            }
        }
        err?.let { Section { Text(it, color = RK.down, modifier = Modifier.padding(vertical = 10.dp)) } }
        val x = r
        if (x != null) {
            Text(path + " · " + sizeText(x.int("size")) + (if (x.bool("truncated")) " · 太大，只显示开头，不能改" else ""), fontSize = 11.sp, color = RK.dim,
                modifier = Modifier.padding(horizontal = 16.dp))
            if (x.bool("binary")) Section { Text("这是二进制文件，不能显示", color = RK.dim, modifier = Modifier.padding(vertical = 12.dp)) }
            else if (editing) {
                OutlinedTextField(text, { text = it }, textStyle = androidx.compose.ui.text.TextStyle(fontFamily = FontFamily.Monospace, fontSize = 12.sp),
                    modifier = Modifier.fillMaxSize().padding(8.dp))
            } else {
                Box(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).horizontalScroll(rememberScrollState()).padding(12.dp)) {
                    Text(text, fontFamily = FontFamily.Monospace, fontSize = 11.sp)
                }
            }
        }
    }

    if (askPw) {
        var pw by remember { mutableStateOf("") }
        AlertDialog(onDismissRequest = { askPw = false }, title = { Text("输入路由器 root 密码") },
            text = {
                Column {
                    OutlinedTextField(pw, { pw = it }, singleLine = true, visualTransformation = PasswordVisualTransformation())
                    Text("就是 SSH 登录路由器的密码。验证后 15 分钟内可以改文件。连续输错 5 次会锁 10 分钟。", fontSize = 12.sp, color = RK.dim, modifier = Modifier.padding(top = 6.dp))
                }
            },
            confirmButton = { TextButton(enabled = pw.isNotEmpty(), onClick = {
                scope.launch {
                    try {
                        val res = Router.lan("fs.unlock", jsonOf("password" to pw), timeoutMs = 15_000)
                        FsAuth.key = res.str("key"); FsAuth.until = System.currentTimeMillis() + res.int("ttl", 900) * 1000L
                        askPw = false; editing = true
                    } catch (e: Exception) { Toasts.show(e.message ?: "密码不对") }
                }
            }) { Text("确定") } },
            dismissButton = { TextButton(onClick = { askPw = false }) { Text("取消") } })
    }
    if (conflict) ConfirmDialog("文件在你打开后被改过", "还要用你改的内容覆盖吗？", confirm = "覆盖", danger = true, onDismiss = { conflict = false }) { save(true) }
    if (restart) ConfirmDialog("改的是 Python 文件", "要重启路由管家服务让它生效吗？（大约 10 秒）", confirm = "重启", onDismiss = { restart = false }) {
        scope.launch { try { Toasts.show(Router.lan("fs.restart", jsonOf("key" to FsAuth.key)).str("msg")) } catch (e: Exception) { Toasts.show(e.message ?: "重启失败") } }
    }
}

// ================= 小米账号 =================

@Composable
fun MiAccountScreen() {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var st by remember { mutableStateOf<JSONObject?>(null) }
    var err by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    var user by remember { mutableStateOf("") }
    var pw by remember { mutableStateOf("") }
    var verifyUrl by remember { mutableStateOf<String?>(null) }
    var captcha by remember { mutableStateOf<String?>(null) }      // base64 图
    var capText by remember { mutableStateOf("") }
    var manual by remember { mutableStateOf(false) }
    var keepPw by remember { mutableStateOf(true) }
    var needSms by remember { mutableStateOf(false) }
    var smsCode by remember { mutableStateOf("") }
    var smsSetup by remember { mutableStateOf<JSONObject?>(null) }
    var uid by remember { mutableStateOf("") }
    var tok by remember { mutableStateOf("") }

    suspend fun load() { try { st = Router.get("mi.status"); err = null } catch (e: Exception) { err = e.message } }
    LaunchedEffect(Unit) { load() }

    fun handle(r: JSONObject) {
        when {
            r.bool("need_sms") -> { needSms = true; smsCode = ""; Toasts.show(r.str("msg")) }
            r.bool("need_verify") -> { verifyUrl = r.str("url"); Toasts.show(r.str("msg")); runCatching { ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(r.str("url")))) } }
            r.bool("need_captcha") -> { captcha = r.str("image"); capText = ""; Toasts.show(r.str("msg")) }
            else -> { verifyUrl = null; captcha = null; needSms = false; pw = ""; Toasts.show(r.str("msg", "好了")); st = r; scope.launch { runCatching { st = Router.get("mi.status") } } }
        }
    }

    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
        BackBar("小米账号")
        err?.let { Section { Text(it, color = RK.down, modifier = Modifier.padding(vertical = 10.dp)) } }
        val s = st
        if (s != null) {
            val ok = s.str("state") == "ok"
            Section(footer = "小爱念消息、厨房人体检测、米家门窗传感器都要用小米账号登录云端。路由器每 6 小时自己查一次。") {
                LabelRow(if (ok) "✅ 登录正常" else if (s.str("state") == "unknown") "还没检查" else "⚠️ 登录失效", sub = listOf(s.str("user").takeIf { it.isNotEmpty() }?.let { "账号 $it" }, s.str("at").takeIf { it.isNotEmpty() }).filterNotNull().joinToString(" · "))
                if (s.str("err").isNotEmpty()) Text(s.str("err"), fontSize = 12.sp, color = RK.dim, modifier = Modifier.padding(bottom = 8.dp))
                RowDivider()
                LabelRow("现在检查一次", onClick = if (!busy) ({
                    busy = true
                    scope.launch { try { val r = Router.get("mi.check", timeoutMs = 40_000); st = r; Toasts.show(r.str("msg")) } catch (e: Exception) { Toasts.show(e.message ?: "检查失败") } finally { busy = false } }
                }) else null) { Text(if (busy) "…" else "检查", color = RK.accent) }
                RowDivider()
                PushToRow("milogin", "失效提醒推给")
                RowDivider()
                SwitchRow("登录失效时，音箱先不管有没有人都念", s.bool("failopen", true), sub = "厨房传感器查不了时不至于一直不念") { on ->
                    scope.launch { try { st = Router.get("mi.save", jsonOf("failopen" to on)) } catch (e: Exception) { Toasts.show(e.message ?: "保存失败") } }
                }
            }
        }
        val auto = st?.optJSONObject("auto")
        val saved = auto?.bool("saved") == true
        Section("让路由器自己登录（推荐）", footer = if (saved) "账号密码记在路由器上（只有 root 能读的文件里，做了混淆但不是加密）。登录失效时路由器会自己重新登录；小米要短信验证码的话，手机会收到短信，设好下面的快捷指令就能自动转给路由器。" else "路由器用自己固定的设备号直接登录小米，拿到的凭据不会因为「换设备用」被作废。小米要验证身份时会给你手机发短信验证码，填到下面就行。勾上「记住账号密码」，以后登录失效路由器会自己重新登录。只能在家里 Wi-Fi 下用。") {
            if (saved) {
                LabelRow("已记住：${auto!!.str("user")}", sub = listOf(auto.str("saved_at").takeIf { it.isNotEmpty() }?.let { "记于 $it" },
                    auto.str("last").takeIf { it.isNotEmpty() }?.let { "上次自动登录 ${auto.str("last_at")}：$it" }).filterNotNull().joinToString("\n").ifEmpty { null })
                SwitchRow("登录失效时自动重新登录", auto.bool("auto_login", true)) { on ->
                    scope.launch { runCatching { Router.get("mi.auto_status", jsonOf("auto_login" to on)) }; runCatching { st = Router.get("mi.status") } }
                }
                BigButton(if (busy) "登录中…" else "用记住的账号重新登录", enabled = !busy) {
                    busy = true
                    scope.launch { try { handle(Router.lan("mi.pw_start", jsonOf("saved" to true), timeoutMs = 60_000)) } catch (e: Exception) { Toasts.show(e.message ?: "登录失败") } finally { busy = false } }
                }
                TextButton(onClick = { scope.launch { try { Router.lan("mi.cred_clear"); st = Router.get("mi.status"); Toasts.show("已删掉记住的账号密码") } catch (e: Exception) { Toasts.show(e.message ?: "失败") } } }) {
                    Text("删掉记住的账号密码", color = RK.down)
                }
            }
            if (needSms || auto?.bool("waiting_sms") == true) {
                OutlinedTextField(smsCode, { smsCode = it.filter { c -> c.isDigit() }.take(8) }, label = { Text("短信验证码") }, singleLine = true, modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp))
                BigButton(if (busy) "提交中…" else "提交验证码", enabled = !busy && smsCode.length >= 4) {
                    busy = true
                    scope.launch { try { handle(Router.get("mi.sms_code", jsonOf("code" to smsCode), timeoutMs = 60_000)) } catch (e: Exception) { Toasts.show(e.message ?: "没通过") } finally { busy = false } }
                }
            }
        }
        if (!saved) Section {
            OutlinedTextField(user, { user = it.trim() }, label = { Text("小米账号（手机号 / 邮箱 / 小米 ID）") }, singleLine = true, modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp))
            OutlinedTextField(pw, { pw = it }, label = { Text("密码") }, singleLine = true, visualTransformation = PasswordVisualTransformation(), modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp))
            captcha?.let { b64 ->
                val bmp = remember(b64) { runCatching { val b = Base64.decode(b64, Base64.DEFAULT); BitmapFactory.decodeByteArray(b, 0, b.size) }.getOrNull() }
                bmp?.let { Image(it.asImageBitmap(), "验证码", modifier = Modifier.height(60.dp).padding(vertical = 4.dp)) }
                OutlinedTextField(capText, { capText = it.trim() }, label = { Text("图形验证码") }, singleLine = true, modifier = Modifier.fillMaxWidth())
            }
            SwitchRow("记住账号密码（失效时自动重新登录）", keepPw) { keepPw = it }
            BigButton(if (busy) "登录中…" else "让路由器登录", enabled = !busy && user.isNotEmpty() && pw.isNotEmpty()) {
                busy = true
                scope.launch {
                    try {
                        val d = jsonOf("user" to user, "password" to pw, "remember" to keepPw)
                        if (captcha != null && capText.isNotEmpty()) d.put("captcha", capText)
                        handle(Router.lan("mi.pw_start", d, timeoutMs = 40_000))
                    } catch (e: Exception) { Toasts.show(e.message ?: "登录失败") } finally { busy = false }
                }
            }
            verifyUrl?.let { u ->
                TextButton(onClick = { runCatching { ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(u))) } }) { Text("重新打开验证页面") }
                BigButton("验证完成", enabled = !busy) {
                    busy = true
                    scope.launch { try { handle(Router.lan("mi.pw_finish", timeoutMs = 40_000)) } catch (e: Exception) { Toasts.show(e.message ?: "还没成功") } finally { busy = false } }
                }
            }
        }
        Section("快捷指令自动转发验证码", footer = "设好后，自动重新登录要短信验证码时不用你动手：\n" +
                "1. 快捷指令 → 自动化 → 新建 →「信息」，发件人留空，「信息包含」填「小米」，选「立即运行」。\n" +
                "2. 动作加「获取 URL 内容」：地址 https://你的EMQX地址:8443/api/v5/publish，方法 POST，头部 Authorization = Basic 加空格加「App ID:App Secret」的 Base64（和看板倒计时用的一样）。\n" +
                "3. 请求体选 JSON，三个字段：topic 填 ${smsSetup?.str("topic") ?: "home/mi/sms"}；qos 填数字 1；payload 选文本，先粘贴下面复制的口令，后面接着插入变量「快捷指令输入」（就是短信内容）。\n" +
                "口令只能用来交验证码，路由器只在它自己发起登录、正在等验证码时才收。") {
            LabelRow(if (smsSetup == null) "复制口令（要在家里 Wi-Fi）" else "复制口令：${smsSetup!!.str("key")}", onClick = {
                scope.launch {
                    try {
                        val r = smsSetup ?: Router.lan("mi.sms_setup").also { smsSetup = it }
                        (ctx.getSystemService(android.content.Context.CLIPBOARD_SERVICE) as android.content.ClipboardManager)
                            .setPrimaryClip(android.content.ClipData.newPlainText("口令", r.str("payload")))
                        Toasts.show("已复制，粘到 payload 里，后面再插入「快捷指令输入」")
                    } catch (e: Exception) { Toasts.show(e.message ?: "要在家里 Wi-Fi 下") }
                }
            }) {}
            if (saved) LabelRow("现在试一次自动登录", onClick = {
                scope.launch { try { Toasts.show(Router.get("mi.auto_test").str("msg")) ; st = Router.get("mi.status") } catch (e: Exception) { Toasts.show(e.message ?: "失败") } }
            }) { Text("试试", color = RK.accent) }
        }
        Section(footer = "别的工具拿到的 userId 和 passToken（V1: 开头的一长串）。一般用上面的「让路由器登录」更省事。") {
            LabelRow(if (manual) "收起" else "手动填 passToken", onClick = { manual = !manual }) {}
            if (manual) {
                OutlinedTextField(uid, { uid = it.trim() }, label = { Text("userId（纯数字）") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                OutlinedTextField(tok, { tok = it.trim() }, label = { Text("passToken") }, modifier = Modifier.fillMaxWidth())
                BigButton("更新", enabled = !busy && uid.isNotEmpty() && tok.isNotEmpty()) {
                    busy = true
                    scope.launch {
                        try { val r = Router.get("mi.update", jsonOf("user_id" to uid, "pass_token" to tok), timeoutMs = 60_000); st = r; Toasts.show(r.str("msg", "已更新")); tok = "" }
                        catch (e: Exception) { Toasts.show(e.message ?: "更新失败") } finally { busy = false }
                    }
                }
            }
        }
        Gap(30)
    }
}

// ================= 云端兜底 =================

@Composable
fun CloudScreen() {
    val scope = rememberCoroutineScope()
    var c by remember { mutableStateOf<JSONObject?>(null) }
    var channels by remember { mutableStateOf<List<Channel>>(emptyList()) }
    var err by remember { mutableStateOf<String?>(null) }
    var url by remember { mutableStateOf("") }
    var key by remember { mutableStateOf("") }
    var worker by remember { mutableStateOf<JSONObject?>(null) }
    LaunchedEffect(Unit) {
        try {
            val r = Router.get("cloud.get"); c = r; url = r.str("url")
            channels = runCatching { Channel.list(Router.get("channels.list")) }.getOrDefault(emptyList())
            worker = runCatching { Router.get("cloud.status", timeoutMs = 20_000) }.getOrNull()
        } catch (e: Exception) { err = e.message }
    }
    var afterEdit by remember { mutableStateOf(false) }
    // 路由器那边是整份覆盖，所以每次都带上全部字段
    fun save(extra: JSONObject) {
        val x = c ?: return
        val d = jsonOf("url" to x.str("url"), "fallback" to x.str("fallback"), "offline_enabled" to x.bool("offline_enabled"),
            "offline_after" to maxOf(x.int("offline_after", 70), 70))
        d.put("offline_channels", JSONArray(x.strs("offline_channels")))
        extra.keys().forEach { k -> d.put(k, extra.get(k)) }
        scope.launch { try { c = Router.get("cloud.save", d, timeoutMs = 20_000); Toasts.show("已保存") } catch (e: Exception) { Toasts.show(e.message ?: "保存失败") } }
    }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
        BackBar("云端兜底")
        err?.let { Section { Text(it, color = RK.down, modifier = Modifier.padding(vertical = 10.dp)) } }
        val x = c
        if (x != null) {
            Section(footer = "路由器断电、断网时，由 Cloudflare Worker 按时补发没发出去的消息，并在路由器离线时提醒你。Worker 的部署方法看仓库里的 CLOUD.md。") {
                OutlinedTextField(url, { url = it.trim() }, label = { Text("Worker 地址") }, singleLine = true, modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp))
                OutlinedTextField(key, { key = it.trim() }, label = { Text(if (x.bool("key_set")) "密钥（已设 ${x.str("key_masked")}，不改就留空）" else "密钥") }, singleLine = true,
                    visualTransformation = PasswordVisualTransformation(), modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp))
                BigButton("保存") { val d = jsonOf("url" to url); if (key.isNotEmpty()) d.put("key", key); save(d); key = "" }
                LabelRow("测试连接", onClick = { scope.launch { try { Toasts.show(Router.get("cloud.test", timeoutMs = 25_000).str("msg")) } catch (e: Exception) { Toasts.show(e.message ?: "连不上") } } }) { Text("测试", color = RK.accent) }
            }
            Section("状态") {
                LabelRow("上次同步规则", sub = (x.strOrNull("last_sync") ?: "还没同步") + if (x.boolOrNull("last_sync_ok") == false) "（失败）" else "")
                LabelRow("上次心跳", sub = x.strOrNull("last_beat") ?: "—")
                if (x.str("last_error").isNotEmpty()) Text(x.str("last_error"), fontSize = 12.sp, color = RK.down)
                worker?.let { w -> LabelRow("Worker", sub = "v${w.str("version")}" + (if (w.str("latest").isNotEmpty() && w.str("version") != w.str("latest")) "（最新 v${w.str("latest")}，有空重新部署）" else "") + " · ${w.int("rules")} 条规则有兜底") }
            }
            Section("路由器离线提醒", footer = "路由器每小时向云端报一次平安（Cloudflare 免费版每天只能写 1000 次），所以最快 70 分钟才算离线。没按时发的消息照样按补发延迟补发，不受影响。") {
                SwitchRow("路由器离线时提醒我", x.bool("offline_enabled")) { save(jsonOf("offline_enabled" to it)) }
                if (x.bool("offline_enabled")) {
                    NavRow("离线多久提醒", "${maxOf(x.int("offline_after", 70), 70)} 分钟") { afterEdit = true }
                    val sel = x.strs("offline_channels")
                    channels.forEach { ch ->
                        val on = sel.contains(ch.id)
                        LabelRow(ch.name, onClick = { save(JSONObject().put("offline_channels", JSONArray(if (on) sel - ch.id else sel + ch.id))) }) {
                            if (on) Icon(Icons.Default.Check, null, tint = RK.accent)
                        }
                    }
                }
            }
        }
        Gap(30)
    }
    if (afterEdit) NumberDialog("离线多久提醒", maxOf(c?.int("offline_after", 70) ?: 70, 70), "分钟", null, 70..360, { afterEdit = false }) { save(jsonOf("offline_after" to it)) }
}

// ================= 代理（mihomo） =================

@Composable
fun ProxyScreen() {
    val scope = rememberCoroutineScope()
    var st by remember { mutableStateOf<JSONObject?>(null) }
    var res by remember { mutableStateOf<List<JSONObject>?>(null) }
    var err by remember { mutableStateOf<String?>(null) }
    var testing by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) { try { st = Router.get("proxy.status", timeoutMs = 20_000) } catch (e: Exception) { err = e.message } }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
        BackBar("代理")
        err?.let { Section { Text(it, color = RK.down, modifier = Modifier.padding(vertical = 10.dp)) } }
        st?.let { s ->
            Section {
                LabelRow("mihomo", sub = if (!s.bool("installed")) "没装" else if (s.bool("running")) "运行中" + (s.intOrNull("rss_mb")?.let { " · 内存 $it MB" } ?: "") else "没运行")
                LabelRow("端口 ${s.int("port")}", sub = if (s.bool("listening")) "在监听" else "没监听")
                s.strOrNull("node")?.let { LabelRow("当前节点", sub = (s.strOrNull("group")?.let { g -> "$g → " } ?: "") + it) }
            }
            val provs = s.objs("providers")
            if (provs.isNotEmpty()) Section("订阅") {
                provs.forEachIndexed { i, p ->
                    if (i > 0) RowDivider()
                    LabelRow(p.str("name"), sub = "${p.int("nodes")} 个节点 · 更新于 ${p.strOrNull("updated") ?: "—"}")
                }
            }
            Section {
                BigButton(if (testing) "测试中…" else "测一下能不能上网", enabled = !testing) {
                    testing = true
                    scope.launch { try { res = Router.get("proxy.test", timeoutMs = 40_000).objs("results") } catch (e: Exception) { Toasts.show(e.message ?: "测试失败") } finally { testing = false } }
                }
                res?.forEach { r ->
                    val d = r.intOrNull("direct_ms")
                    val p = r.intOrNull("proxy_ms")
                    Text(r.str("name") + "：直连 " + (d?.let { "$it ms" } ?: "不通") + " · 代理 " + (p?.let { "$it ms" } ?: "不通"),
                        fontSize = 13.sp, modifier = Modifier.padding(vertical = 2.dp))
                }
            }
        }
        Gap(30)
    }
}

// ================= 内存与运行状态 =================

@Composable
fun MemScreen() {
    var m by remember { mutableStateOf<JSONObject?>(null) }
    var err by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(Unit) {
        while (true) {
            try { m = Router.get("system.mem", jsonOf("detail" to true), timeoutMs = 20_000); err = null } catch (e: Exception) { err = e.message }
            delay(10_000)
        }
    }
    LazyColumn(Modifier.fillMaxSize()) {
        item { BackBar("内存与运行状态") }
        err?.let { item { Section { Text(it, color = RK.down, modifier = Modifier.padding(vertical = 10.dp)) } } }
        m?.let { x ->
            item {
                Section(footer = "路由管家服务自己用的内存。超过上限会自动重启服务。") {
                    LabelRow("现在用了", sub = "${x.optDouble("rss", 0.0).toInt()} MB / 上限 ${x.int("limit")} MB")
                    LabelRow("线程", sub = "${x.int("threads")} 个")
                    LabelRow("在跑的任务", sub = "${x.int("run")} 个")
                }
            }
            val top = x.optJSONArray("top")
            if (top != null && top.length() > 0) item {
                Section("占用最多的对象") {
                    for (i in 0 until top.length()) {
                        val a = top.optJSONArray(i) ?: continue
                        Text("${a.optString(0)} × ${a.optString(1)}", fontFamily = FontFamily.Monospace, fontSize = 11.sp)
                    }
                }
            }
        }
        item { Gap(30) }
    }
}
