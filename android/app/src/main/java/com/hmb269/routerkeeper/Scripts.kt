package com.hmb269.routerkeeper

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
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
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

data class Script(
    val id: String, val name: String, val desc: String, val timeout: Int, val channels: List<String>, val proxy: Boolean,
    val updated: String, val size: Int, val lastAt: String?, val lastRc: Int?, val lastSecs: Double?, val running: Boolean,
) {
    companion object {
        fun from(o: JSONObject) = Script(
            o.str("id"), o.str("name"), o.str("desc"), o.int("timeout", 600), o.strs("channels"), o.bool("proxy"), o.str("updated"),
            o.int("size"), o.strOrNull("last_at"), o.intOrNull("last_rc"), o.dbl("last_secs"), o.bool("running"),
        )
    }

    val statusText: String
        get() = when {
            running -> "运行中"
            lastAt == null -> "还没运行过"
            else -> (if (lastRc == 0) "成功 · " else "失败 · ") + shortTime(lastAt)
        }
}

@Composable
fun ScriptsScreen() {
    val status by Router.status.collectAsState()
    val gen by Router.generation.collectAsState()
    val nav = LocalNav.current
    var list by remember { mutableStateOf<List<Script>>(emptyList()) }
    var loaded by remember { mutableStateOf(false) }

    LaunchedEffect(gen, status) {
        if (status != ConnStatus.Connected) return@LaunchedEffect
        while (true) {
            try { list = Router.get("scripts.list").objs("scripts").map { Script.from(it) }; loaded = true } catch (e: Exception) { Toasts.show(e.message ?: "读不到脚本") }
            delay(if (list.any { it.running }) 3000 else 15000)
        }
    }

    Box(Modifier.fillMaxSize()) {
        LazyColumn(Modifier.fillMaxSize()) {
            item { PageHeader("脚本", if (status == ConnStatus.Connected) "${list.size} 个自己写的脚本" else "未连接") }
            if (status != ConnStatus.Connected) item { GateCard() } else {
                if (loaded && list.isEmpty()) item {
                    Section(footer = "自己写的 Python 脚本放在路由器上，可以手动运行，也能在「自动化」里定时跑。新建、改代码、删除只能在家里 Wi-Fi 下做。") {
                        Text("还没有脚本", color = RK.dim, modifier = Modifier.padding(vertical = 14.dp))
                    }
                }
                items(list, key = { it.id }) { s ->
                    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp).clip(RoundedCornerShape(20.dp)).background(RK.card)
                        .clickable { nav.push(Page.ScriptDetail(s.id)) }.padding(16.dp)) {
                        Text("📜 " + s.name, fontWeight = FontWeight.SemiBold, fontSize = 16.sp)
                        if (s.desc.isNotEmpty()) Text(s.desc, fontSize = 12.sp, color = RK.dim, maxLines = 2, overflow = TextOverflow.Ellipsis)
                        Text(s.statusText, fontSize = 12.sp, color = if (s.running) RK.orange else if (s.lastRc == 0) RK.up else RK.dim)
                    }
                }
            }
            item { Gap(90) }
        }
        if (status == ConnStatus.Connected) {
            FloatingActionButton(onClick = { nav.push(Page.ScriptEdit(null)) }, modifier = Modifier.align(Alignment.BottomEnd).padding(20.dp),
                containerColor = RK.accent) { Icon(Icons.Default.Add, "新建") }
        }
    }
}

@Composable
fun ScriptDetailScreen(id: String) {
    val nav = LocalNav.current
    val scope = rememberCoroutineScope()
    var s by remember { mutableStateOf<Script?>(null) }
    var code by remember { mutableStateOf("") }
    var params by remember { mutableStateOf<List<JSONObject>>(emptyList()) }
    var log by remember { mutableStateOf<List<String>>(emptyList()) }
    var err by remember { mutableStateOf<String?>(null) }
    var showCode by remember { mutableStateOf(false) }
    var paramEdit by remember { mutableStateOf<JSONObject?>(null) }
    var del by remember { mutableStateOf(false) }

    suspend fun load() {
        try {
            val r = Router.get("scripts.get", jsonOf("id" to id))
            s = r.obj("script")?.let { Script.from(it) }
            code = r.str("code")
            params = r.objs("params")
            err = null
        } catch (e: Exception) { err = e.message }
    }
    suspend fun loadLog() {
        try {
            val r = Router.get("scripts.log", jsonOf("id" to id))
            log = r.strs("lines")
            s = s?.copy(running = r.bool("running"))
        } catch (_: Exception) {}
    }

    LaunchedEffect(Unit) {
        load(); loadLog()
        while (true) { delay(3000); if (s?.running == true) loadLog() }
    }

    val sc = s
    LazyColumn(Modifier.fillMaxSize()) {
        item {
            BackBar(sc?.name ?: "脚本") {
                IconButton(onClick = { scope.launch { load(); loadLog() } }) { Icon(Icons.Default.Refresh, "刷新") }
            }
        }
        err?.let { item { Section { Text(it, color = RK.down, modifier = Modifier.padding(vertical = 10.dp)) } } }
        if (sc != null) {
            item {
                Section {
                    LabelRow("状态", sub = sc.statusText + (sc.lastSecs?.let { " · 用时 ${"%.1f".format(it)} 秒" } ?: ""))
                    if (sc.desc.isNotEmpty()) { RowDivider(); LabelRow("说明", sub = sc.desc) }
                    RowDivider()
                    LabelRow("超时", sub = "${sc.timeout} 秒" + if (sc.proxy) " · 走代理" else "")
                    if (sc.running) BigButton("停止", color = RK.down) { scope.launch { try { Toasts.show(Router.get("scripts.stop", jsonOf("id" to id)).str("msg")); loadLog() } catch (e: Exception) { Toasts.show(e.message ?: "停不了") } } }
                    else BigButton("运行") { scope.launch { try { Toasts.show(Router.get("scripts.run", jsonOf("id" to id)).str("msg")); delay(1000); loadLog() } catch (e: Exception) { Toasts.show(e.message ?: "运行失败") } } }
                }
            }
            if (params.isNotEmpty()) item {
                Section("参数", footer = "脚本开头写好的参数，改这里不用动代码。") {
                    params.forEachIndexed { i, p ->
                        if (i > 0) RowDivider()
                        val t = p.str("type")
                        when (t) {
                            "bool" -> SwitchRow(p.str("label", p.str("var")), p.bool("on")) { on ->
                                scope.launch {
                                    try { params = Router.get("scripts.param_save", jsonOf("id" to id, "var" to p.str("var"), "value" to on)).objs("params") } catch (e: Exception) { Toasts.show(e.message ?: "保存失败") }
                                }
                            }
                            else -> LabelRow(p.str("label", p.str("var")), sub = when (t) {
                                "list" -> p.strs("items").joinToString("、").ifEmpty { "（空）" }
                                "secret" -> if (p.bool("is_set")) p.str("value") else "未设置"
                                else -> p.str("value").ifEmpty { "（空）" }
                            }, onClick = { paramEdit = p }) {}
                        }
                    }
                }
            }
            item {
                Section("最近一次输出") {
                    if (log.isEmpty()) Text("没有输出", color = RK.dim, modifier = Modifier.padding(vertical = 10.dp))
                    Column(Modifier.heightIn(max = 400.dp).verticalScroll(rememberScrollState())) {
                        log.takeLast(200).forEach { Text(it, fontFamily = FontFamily.Monospace, fontSize = 11.sp) }
                    }
                }
            }
            item {
                Section(footer = "改代码、删除要连家里 Wi-Fi。") {
                    LabelRow(if (showCode) "收起代码" else "看代码", onClick = { showCode = !showCode }) {}
                    if (showCode) {
                        Box(Modifier.fillMaxWidth().heightIn(max = 500.dp).verticalScroll(rememberScrollState()).horizontalScroll(rememberScrollState())) {
                            Text(code, fontFamily = FontFamily.Monospace, fontSize = 11.sp)
                        }
                    }
                    RowDivider()
                    LabelRow("改代码", onClick = { nav.push(Page.ScriptEdit(id)) }) {}
                    RowDivider()
                    LabelRow("删除这个脚本", onClick = { del = true }) { Text("删除", color = RK.down) }
                }
            }
        }
        item { Gap(30) }
    }

    paramEdit?.let { p ->
        val t = p.str("type")
        var v by remember(p) { mutableStateOf(if (t == "list") p.strs("items").joinToString("\n") else if (t == "secret") "" else p.str("value")) }
        AlertDialog(onDismissRequest = { paramEdit = null }, title = { Text(p.str("label", p.str("var"))) },
            text = {
                Column {
                    val opts = p.strs("options")
                    if (opts.isNotEmpty()) PickRow("选一个", v, opts.map { it to it }) { v = it }
                    else OutlinedTextField(v, { v = it }, minLines = if (t == "list") 4 else 1,
                        label = { Text(when (t) { "list" -> "一行一个"; "secret" -> "新的值（原值不显示）"; else -> "值" }) })
                }
            },
            confirmButton = { TextButton(onClick = {
                paramEdit = null
                scope.launch {
                    val value: Any = if (t == "list") JSONArray(v.lines().map { it.trim() }.filter { it.isNotEmpty() }) else v
                    try { params = Router.get("scripts.param_save", jsonOf("id" to id, "var" to p.str("var"), "value" to value)).objs("params"); Toasts.show("已保存") }
                    catch (e: Exception) { Toasts.show(e.message ?: "保存失败") }
                }
            }) { Text("保存") } },
            dismissButton = { TextButton(onClick = { paramEdit = null }) { Text("取消") } })
    }
    if (del) ConfirmDialog("删除「${sc?.name}」？", "用到它的自动化规则会失效。删除要连家里 Wi-Fi。", confirm = "删除", danger = true, onDismiss = { del = false }) {
        scope.launch {
            try { Router.lan("scripts.delete", jsonOf("id" to id)); Toasts.show("已删除"); nav.pop() } catch (e: Exception) { Toasts.show(e.message ?: "删不了") }
        }
    }
}

/** 新建 / 改代码（只能走内网） */
@Composable
fun ScriptEditScreen(id: String?) {
    val nav = LocalNav.current
    val scope = rememberCoroutineScope()
    var name by remember { mutableStateOf("") }
    var desc by remember { mutableStateOf("") }
    var timeout by remember { mutableStateOf("600") }
    var proxy by remember { mutableStateOf(false) }
    var channels by remember { mutableStateOf<List<String>>(emptyList()) }
    var code by remember { mutableStateOf(if (id == null) "# 写 Python 代码，print 的内容会显示在输出里\nprint(\"你好\")\n" else "") }
    var allCh by remember { mutableStateOf<List<Channel>>(emptyList()) }
    var busy by remember { mutableStateOf(false) }
    var err by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(Unit) {
        allCh = runCatching { Channel.list(Router.get("channels.list")) }.getOrDefault(emptyList())
        if (id != null) {
            try {
                val r = Router.get("scripts.get", jsonOf("id" to id))
                val s = r.obj("script")?.let { Script.from(it) }
                if (s != null) { name = s.name; desc = s.desc; timeout = s.timeout.toString(); proxy = s.proxy; channels = s.channels }
                code = r.str("code")
            } catch (e: Exception) { err = e.message }
        }
    }

    Column(Modifier.fillMaxSize()) {
        BackBar(if (id == null) "新建脚本" else "改代码") {
            IconButton(enabled = !busy && name.isNotBlank() && code.isNotBlank(), onClick = {
                busy = true
                scope.launch {
                    try {
                        val sc = jsonOf("id" to (id ?: ""), "name" to name.trim(), "desc" to desc, "timeout" to (timeout.toIntOrNull() ?: 600),
                            "proxy" to proxy, "code" to code)
                        sc.put("channels", JSONArray(channels))
                        Router.lan("scripts.save", jsonOf("script" to sc), timeoutMs = 30_000)
                        Toasts.show("已保存「${name.trim()}」")
                        nav.pop()
                    } catch (e: Exception) { err = e.message } finally { busy = false }
                }
            }) { Icon(Icons.Default.Check, "保存") }
        }
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
            err?.let { Section { Text(it, color = RK.down, modifier = Modifier.padding(vertical = 10.dp)) } }
            Section(footer = "保存时路由器会先检查语法；保存、删除只能在家里 Wi-Fi 下做。") {
                OutlinedTextField(name, { name = it.take(30) }, label = { Text("名字") }, singleLine = true, modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp))
                OutlinedTextField(desc, { desc = it.take(200) }, label = { Text("说明（可不填）") }, modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp))
                OutlinedTextField(timeout, { timeout = it.filter { c -> c.isDigit() }.take(4) }, label = { Text("最多跑多少秒") }, singleLine = true,
                    modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp))
                SwitchRow("联网走代理", proxy) { proxy = it }
            }
            Section("代码") {
                OutlinedTextField(code, { code = it }, textStyle = androidx.compose.ui.text.TextStyle(fontFamily = FontFamily.Monospace, fontSize = 12.sp),
                    minLines = 12, modifier = Modifier.fillMaxWidth().padding(vertical = 6.dp))
                LabelRow("检查语法", onClick = {
                    scope.launch { try { Toasts.show(Router.get("scripts.check", jsonOf("code" to code)).str("msg", "语法检查通过")) } catch (e: Exception) { err = e.message } }
                }) { Text("检查", color = RK.accent) }
            }
            // 代码里 push(..., to=...) 自己指定了收件人：默认渠道用不上，就不让人选
            val selfRouted = Regex("""\bpush\s*\((?:[^()]|\([^()]*\))*?\bto\s*=""").containsMatchIn(code)
            if (selfRouted) Section("脚本的推送发到", footer = "这个脚本在代码里自己指定了发给谁。要改发给谁，到「脚本详情」里改它的参数（比如「…发到哪里」），这里不用选。") {
                LabelRow("由脚本自己决定发给谁")
            }
            else if (allCh.isNotEmpty()) Section("脚本的推送发到", footer = "脚本里 push() 发的内容都到这里选的渠道。以后在「自动化」里给它设定时，不用再选推送。") {
                allCh.forEachIndexed { i, c ->
                    if (i > 0) RowDivider()
                    val on = channels.contains(c.id)
                    LabelRow(c.name, onClick = { channels = if (on) channels - c.id else channels + c.id }) { if (on) Icon(Icons.Default.Check, null, tint = RK.accent) }
                }
            }
            Gap(40)
        }
    }
}

/** 任务详情里的「脚本参数」（Emby 账号密码这类） */
@Composable
fun TaskSettingsSection(script: String?) {
    val scope = rememberCoroutineScope()
    var group by remember { mutableStateOf<JSONObject?>(null) }
    var edit by remember { mutableStateOf<JSONObject?>(null) }
    LaunchedEffect(script) {
        if (script.isNullOrEmpty()) return@LaunchedEffect
        group = runCatching { Router.get("settings.list").objs("groups").firstOrNull { it.str("file") == script && it.bool("exists") } }.getOrNull()
    }
    val g = group ?: return
    Section("参数（${g.str("group")}）", footer = "改这里只改这几个变量，不动代码。" + if (g.int("backups") > 0) "改错了可以点「撤销上次修改」。" else "") {
        g.objs("items").forEachIndexed { i, it ->
            if (i > 0) RowDivider()
            LabelRow(it.str("label", it.str("var")), sub = if (!it.bool("found")) "脚本里没找到这个变量" else if (it.str("type") == "secret") (if (it.bool("is_set")) it.str("value") else "未设置") else it.str("value").ifEmpty { "（空）" },
                onClick = if (it.bool("found")) ({ edit = it }) else null) {}
        }
        if (g.int("backups") > 0) {
            RowDivider()
            LabelRow("撤销上次修改", onClick = {
                scope.launch { try { group = Router.get("settings.undo", jsonOf("file" to g.str("file"))); Toasts.show("已撤销") } catch (e: Exception) { Toasts.show(e.message ?: "撤销失败") } }
            }) { Text("撤销", color = RK.orange) }
        }
    }
    edit?.let { it0 ->
        val secret = it0.str("type") == "secret"
        var v by remember(it0) { mutableStateOf(if (secret) "" else it0.str("value")) }
        AlertDialog(onDismissRequest = { edit = null }, title = { Text(it0.str("label")) },
            text = {
                Column {
                    OutlinedTextField(v, { v = it }, singleLine = true, label = { Text(if (secret) "新的值（原值不显示）" else "值") })
                    if (it0.str("note").isNotEmpty()) Text(it0.str("note"), fontSize = 12.sp, color = RK.dim, modifier = Modifier.padding(top = 6.dp))
                }
            },
            confirmButton = { TextButton(enabled = !secret || v.isNotEmpty(), onClick = {
                edit = null
                scope.launch {
                    try { group = Router.get("settings.save", jsonOf("file" to g.str("file"), "var" to it0.str("var"), "value" to v)); Toasts.show("已保存") }
                    catch (e: Exception) { Toasts.show(e.message ?: "保存失败") }
                }
            }) { Text("保存") } },
            dismissButton = { TextButton(onClick = { edit = null }) { Text("取消") } })
    }
}
