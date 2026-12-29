package com.hmb269.routerkeeper

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Check
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

/** 改一项字符串的小弹窗 */
@Composable
fun TextEditDialog(title: String, initial: String, help: String? = null, multiline: Boolean = false, onDismiss: () -> Unit, onSave: (String) -> Unit) {
    var v by remember { mutableStateOf(initial) }
    AlertDialog(onDismissRequest = onDismiss, title = { Text(title) },
        text = {
            Column {
                OutlinedTextField(v, { v = it }, singleLine = !multiline, minLines = if (multiline) 4 else 1, modifier = Modifier.fillMaxWidth())
                help?.let { Text(it, fontSize = 12.sp, color = RK.dim, modifier = Modifier.padding(top = 6.dp)) }
            }
        },
        confirmButton = { TextButton(onClick = { onDismiss(); onSave(v) }) { Text("保存") } },
        dismissButton = { TextButton(onClick = onDismiss) { Text("取消") } })
}

// ================= 家庭看板 =================

@Composable
fun BoardScreen() {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var b by remember { mutableStateOf<JSONObject?>(null) }
    var err by remember { mutableStateOf<String?>(null) }
    var edit by remember { mutableStateOf<String?>(null) }
    var timeEdit by remember { mutableStateOf<String?>(null) }

    suspend fun load() { try { b = Router.get("board.get", timeoutMs = 20_000); err = null } catch (e: Exception) { err = e.message } }
    LaunchedEffect(Unit) { load() }
    fun save(d: JSONObject) {
        scope.launch { try { Router.get("board.save", d, timeoutMs = 20_000); load(); Toasts.show("已保存") } catch (e: Exception) { Toasts.show(e.message ?: "保存失败") } }
    }

    val r = b
    val c = r?.obj("cfg")
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
        BackBar("家庭看板")
        err?.let { Section { Text(it, color = RK.down, modifier = Modifier.padding(vertical = 10.dp)) } }
        if (r != null && c != null) {
            val url = "http://${Router.settings.value.lanHost}:${r.int("port", Router.LAN_PORT)}${r.str("path")}"
            Section(footer = "在 iPad、手机的浏览器里打开这个地址（要连家里 Wi-Fi），添加到主屏幕后就是全屏看板。手机打开是手机版。") {
                LabelRow("看板地址", sub = url, onClick = {
                    (ctx.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager).setPrimaryClip(ClipData.newPlainText("看板", url))
                    Toasts.show("地址已复制")
                }) { Text("复制", color = RK.accent) }
            }
            Section("推送显示") {
                SwitchRow("iPad 上显示推送", c.bool("ipad_show", true)) { save(jsonOf("ipad_show" to it)) }
                RowDivider()
                SwitchRow("iPad 自动朗读推送", c.bool("ipad_tts"), sub = "要先在 iPad 上点一下屏幕；跟小爱开没开无关") { save(jsonOf("ipad_tts" to it)) }
            }
            Section("外观") {
                val themes = r.obj("themes")
                val opts = mutableListOf<Pair<String, String>>()
                themes?.keys()?.forEach { k -> opts.add(k to (themes.optJSONObject(k)?.str("name") ?: k)) }
                opts.add("custom" to "自定义")
                PickRow("主题", c.str("theme", "midnight"), opts) { save(jsonOf("theme" to it)) }
                RowDivider()
                SwitchRow("背景光晕慢慢流动", c.bool("glow", true)) { save(jsonOf("glow" to it)) }
                RowDivider()
                SwitchRow("时钟显示秒", c.bool("seconds", true)) { save(jsonOf("seconds" to it)) }
                RowDivider()
                PickRow("平时显示", c.str("mode", "full"), listOf("full" to "完整看板", "clock" to "大时钟", "clockw" to "大时钟 + 天气")) { save(jsonOf("mode" to it)) }
                val night = c.obj("night") ?: JSONObject()
                RowDivider()
                SwitchRow("夜间调暗", night.bool("on", true)) { save(JSONObject().put("night", JSONObject(night.toString()).put("on", it))) }
                if (night.bool("on", true)) {
                    LabelRow("从", onClick = { timeEdit = "night_from" }) { Text(night.str("from", "23:00"), color = RK.accent) }
                    LabelRow("到", onClick = { timeEdit = "night_to" }) { Text(night.str("to", "06:30"), color = RK.accent) }
                }
            }
            Section("内容") {
                LabelRow("城市（天气）", sub = c.str("city"), onClick = { edit = "city" }) {}
                RowDivider()
                LabelRow("看板上的留言", sub = c.str("message").ifEmpty { "（没有）" }, onClick = { edit = "message" }) {}
                RowDivider()
                LabelRow("关注的 NBA 球队", sub = c.strs("nba_teams").joinToString("、"), onClick = { edit = "nba_teams" }) {}
                RowDivider()
                LabelRow("常用的话（点了让小爱说）", sub = c.strs("says").joinToString("、"), onClick = { edit = "says" }) {}
                RowDivider()
                LabelRow("倒计时按钮（分钟）", sub = c.ints("timers").joinToString("、"), onClick = { edit = "timers" }) {}
                RowDivider()
                SwitchRow("倒计时到了让小爱也说一声", c.bool("timer_speak", true)) { save(jsonOf("timer_speak" to it)) }
                RowDivider()
                LabelRow("空气传感器地址", sub = c.str("air_host").ifEmpty { "不显示空气" }, onClick = { edit = "air_host" }) {}
            }
            Section("天气数据", footer = "不填就用免费的 Open-Meteo。填了彩云令牌天气更准，出错会自动退回 Open-Meteo；和风只用来取分钟级降雨。") {
                LabelRow("彩云天气令牌", sub = if (c.bool("caiyun_set")) c.str("caiyun_token") else "没填", onClick = { edit = "caiyun_token" }) {}
                RowDivider()
                LabelRow("和风 API Key", sub = if (c.str("qweather_key").isNotEmpty()) c.str("qweather_key") else "没填", onClick = { edit = "qweather_key" }) {}
                RowDivider()
                LabelRow("和风 API Host", sub = c.str("qweather_host").ifEmpty { "没填" }, onClick = { edit = "qweather_host" }) {}
            }
        }
        Gap(30)
    }

    val cfg = c
    edit?.let { k ->
        if (cfg != null) {
            val listKey = k in listOf("nba_teams", "says", "timers")
            val init = when (k) {
                "nba_teams", "says" -> cfg.strs(k).joinToString("\n")
                "timers" -> cfg.ints(k).joinToString("\n")
                "caiyun_token", "qweather_key" -> ""
                else -> cfg.str(k)
            }
            val help = when (k) {
                "nba_teams" -> "一行一个球队缩写，比如 LAL、PHI"
                "says" -> "一行一句"
                "timers" -> "一行一个分钟数，最多 3 个"
                "caiyun_token", "qweather_key" -> "原值不显示；留空保存 = 清掉"
                "air_host" -> "大金空气传感器的 IP，比如 192.168.31.217；留空 = 看板不显示空气"
                else -> null
            }
            TextEditDialog(k.let { mapOf("city" to "城市", "message" to "留言", "nba_teams" to "NBA 球队", "says" to "常用的话", "timers" to "倒计时按钮",
                "air_host" to "空气传感器地址", "caiyun_token" to "彩云天气令牌", "qweather_key" to "和风 API Key", "qweather_host" to "和风 API Host")[it] ?: it },
                init, help, multiline = listKey || k == "message", onDismiss = { edit = null }) { v ->
                val d = JSONObject()
                when (k) {
                    "nba_teams", "says" -> d.put(k, JSONArray(v.lines().map { it.trim() }.filter { it.isNotEmpty() }))
                    "timers" -> d.put(k, JSONArray(v.lines().mapNotNull { it.trim().toIntOrNull() }.take(3)))
                    "city" -> { d.put("city", v.trim()); d.put("lat", cfg.optDouble("lat")); d.put("lon", cfg.optDouble("lon")) }
                    else -> d.put(k, v.trim())
                }
                save(d)
            }
        }
    }
    timeEdit?.let { k ->
        val night = cfg?.obj("night") ?: JSONObject()
        val field = if (k == "night_from") "from" else "to"
        TimePickDialog(night.str(field, if (field == "from") "23:00" else "06:30"), onDismiss = { timeEdit = null }) { t ->
            timeEdit = null
            save(JSONObject().put("night", JSONObject(night.toString()).put(field, t)))
        }
    }
}

// ================= 空气 =================

private val AIR_KEYS = listOf("co2" to "CO₂", "pm25" to "PM2.5", "temp" to "温度", "hum" to "湿度", "tvoc" to "TVOC")
private val AIR_UNIT = mapOf("co2" to " ppm", "pm25" to "", "temp" to "°", "hum" to "%", "tvoc" to "")

private fun airTone(k: String, v: Double?): Color {
    if (v == null) return RK.dim
    val t = when (k) {
        "co2" -> if (v <= 800) 0 else if (v <= 1000) 1 else if (v <= 1500) 2 else 3
        "pm25" -> if (v <= 35) 0 else if (v <= 75) 1 else if (v <= 115) 2 else 3
        "tvoc" -> if (v <= 300) 0 else if (v <= 600) 1 else if (v <= 1000) 2 else 3
        "hum" -> if (v < 35 || v > 70) 2 else 0
        "temp" -> if (v < 16) 4 else if (v <= 28) 0 else 2
        else -> 1
    }
    return when (t) { 0 -> RK.up; 1 -> Color(0xFFFFD54F); 2 -> RK.orange; 3 -> RK.down; else -> Color(0xFF73BFFF) }
}

private fun airVal(k: String, v: Double?) = if (v == null) "--" else (if (k == "temp") String.format("%.1f", v) else String.format("%.0f", v)) + (AIR_UNIT[k] ?: "")

@Composable
fun AirScreen() {
    val scope = rememberCoroutineScope()
    val ctx = LocalContext.current
    var st by remember { mutableStateOf<JSONObject?>(null) }
    var err by remember { mutableStateOf<String?>(null) }
    var hostEdit by remember { mutableStateOf(false) }
    var ruleEdit by remember { mutableStateOf<JSONObject?>(null) }
    var metric by remember { mutableStateOf("co2") }
    var hours by remember { mutableStateOf(24) }
    var hist by remember { mutableStateOf<JSONArray?>(null) }
    var timeEdit by remember { mutableStateOf<String?>(null) }
    var led by remember { mutableStateOf<JSONObject?>(null) }
    var ledErr by remember { mutableStateOf<String?>(null) }
    var hourEdit by remember { mutableStateOf<String?>(null) }
    var hk by remember { mutableStateOf<JSONObject?>(null) }
    var hkErr by remember { mutableStateOf<String?>(null) }

    suspend fun load() { try { st = Router.get("air.status", jsonOf("virtual" to true), timeoutMs = 20_000); err = null } catch (e: Exception) { err = e.message } }
    fun ledCall(d: JSONObject, ok: String? = null) {
        scope.launch {
            try {
                led = Router.get("air.led", d, timeoutMs = 25_000); ledErr = null
                if (ok != null && led?.bool("fw", true) == true && led?.bool("online", true) == true) Toasts.show(ok)
            } catch (e: Exception) { ledErr = e.message; if (led != null) Toasts.show(e.message ?: "失败") }
        }
    }
    fun hkCall(d: JSONObject, ok: String? = null) {
        scope.launch {
            try { hk = Router.get("air.homekit", d, timeoutMs = 25_000); hkErr = null; if (ok != null) Toasts.show(ok) }
            catch (e: Exception) { hkErr = e.message; if (hk != null) Toasts.show(e.message ?: "失败") }
        }
    }
    LaunchedEffect(Unit) { ledCall(JSONObject()); hkCall(JSONObject()) }
    LaunchedEffect(Unit) { while (true) { load(); delay(15_000) } }
    LaunchedEffect(hours) {
        val now = System.currentTimeMillis() / 1000
        hist = runCatching { Router.get("air.hist", jsonOf("from" to now - hours * 3600L, "to" to now, "max" to 300), timeoutMs = 20_000).optJSONArray("rows") }.getOrNull()
    }
    fun save(d: JSONObject) {
        scope.launch { try { st = Router.get("air.save", d, timeoutMs = 20_000); Toasts.show("已保存") } catch (e: Exception) { Toasts.show(e.message ?: "保存失败") } }
    }

    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
        BackBar("空气") { IconButton(onClick = { ruleEdit = JSONObject() }) { Icon(Icons.Default.Add, "加规则") } }
        err?.let { Section { Text(it, color = RK.down, modifier = Modifier.padding(vertical = 10.dp)) } }
        val s = st
        if (s != null) {
            val now = s.obj("now")
            Section(footer = if (s.str("host").isEmpty()) "还没填空气传感器地址" else "传感器 ${s.str("host")} · " + if (s.obj("link")?.str("mode") == "live") "实时连接" else "定时读取") {
                if (now == null) Text("还没读到", color = RK.dim, modifier = Modifier.padding(vertical = 12.dp))
                else AIR_KEYS.forEach { (k, n) ->
                    val v = if (now.has(k) && !now.isNull(k)) now.optDouble(k) else null
                    LabelRow(n) { Text(airVal(k, v), color = airTone(k, v), fontSize = 18.sp, fontWeight = FontWeight.Bold) }
                }
                RowDivider()
                LabelRow("传感器地址", sub = s.str("host").ifEmpty { "没填" }, onClick = { hostEdit = true }) {}
                LabelRow("推送一份现在的空气报告", onClick = {
                    scope.launch { try { Router.get("air.report", jsonOf("push" to true), timeoutMs = 20_000); Toasts.show("已推送") } catch (e: Exception) { Toasts.show(e.message ?: "推送失败") } }
                }) { Text("推送", color = RK.accent) }
            }
            Section(footer = "给「阿波精简版」的空气小组件用，在外面也能看。这个码只能看空气读数，不能控制路由器的任何东西。") {
                LabelRow("复制给家人的空气连接码", onClick = {
                    val c = Router.settings.value
                    val key = s.obj("push")?.str("key").orEmpty()
                    if (key.isEmpty() || c.host.isEmpty()) Toasts.show("还没读到看板密钥，或者还没设置外网连接")
                    else {
                        val j = jsonOf("h" to c.host, "p" to c.port, "u" to c.username, "w" to c.password, "k" to key).toString()
                        val code = "RKAIR:" + android.util.Base64.encodeToString(j.toByteArray(), android.util.Base64.NO_WRAP)
                        (ctx.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager).setPrimaryClip(ClipData.newPlainText("空气连接码", code))
                        Toasts.show("已复制，发给家人在「阿波精简版 → 设置 → 空气」里粘贴")
                    }
                }) { Text("复制", color = RK.accent) }
            }
            val l = led
            Section("大金指示灯", footer = "报警灯：CO₂/PM2.5/TVOC 超过大金网页里的报警线时闪。夜间关灯：这段时间所有灯都不亮。接入苹果家庭后，家庭 App 里多一个开关（ESP32「阿波在家」提供），两边会同步。") {
                when {
                    l == null -> Text(ledErr ?: "正在读取…", color = if (ledErr != null) RK.down else RK.dim, modifier = Modifier.padding(vertical = 12.dp))
                    !l.bool("fw", true) -> Text("大金还是旧固件，没有这些开关。先在大金网页最下面「OTA Update」上传 daikin-abo-night-led.ota.bin。", color = RK.down, modifier = Modifier.padding(vertical = 12.dp))
                    !l.bool("online", true) -> Text("连不上大金，看看它有没有通电", color = RK.down, modifier = Modifier.padding(vertical = 12.dp))
                    else -> {
                        SwitchRow("超标报警灯", l.bool("alarm", true)) { ledCall(jsonOf("alarm" to it), if (it) "超标会闪灯" else "超标不闪灯了") }
                        SwitchRow("夜间自动关灯", l.bool("night", true)) { ledCall(jsonOf("night" to it), if (it) "夜间关灯已打开" else "夜间关灯已关闭") }
                        if (l.bool("night", true)) {
                            LabelRow("从", onClick = { hourEdit = "start" }) { Text("%02d:00".format(l.int("start", 22)), color = RK.accent) }
                            LabelRow("到", onClick = { hourEdit = "end" }) { Text("%02d:00".format(l.int("end", 7)), color = RK.accent) }
                        }
                        val clk = l.str("clock")
                        LabelRow("大金现在") { Text(clk.ifEmpty { "固件太旧，看不到" }, color = if (clk.isEmpty() || clk.contains("没对上")) RK.down else RK.dim) }
                        RowDivider()
                        listOf("alarm" to "超标报警灯", "night" to "夜间自动关灯").forEach { (k, t) ->
                            val vid = l.int(k + "_vid")
                            if (vid > 0) LabelRow("「$t」已接入苹果家庭", sub = l.str(k + "_vname"), onClick = {
                                ledCall(JSONObject().put("homekit", jsonOf("key" to k, "on" to false)), "已从苹果家庭删掉")
                            }) { Text("删掉", color = RK.down) }
                            else LabelRow("把「$t」接入苹果家庭", onClick = {
                                ledCall(JSONObject().put("homekit", jsonOf("key" to k, "on" to true)), "已接入，打开家庭 App 看看")
                            }) { Text("接入", color = RK.accent) }
                        }
                    }
                }
            }
            val h = hk
            Section("苹果家庭", footer = "打开后，苹果家庭 App 里会多一个「大金空气」：温度、湿度、二氧化碳、空气质量（PM2.5）。由 ESP32「阿波在家」提供，固件要 1.8.0 以上。") {
                when {
                    h == null -> Text(hkErr ?: "正在读取…", color = if (hkErr != null) RK.down else RK.dim, modifier = Modifier.padding(vertical = 12.dp))
                    !h.bool("online", true) -> Text(h.str("err").ifEmpty { "连不上 ESP32" }, color = RK.down, modifier = Modifier.padding(vertical = 12.dp))
                    !h.bool("fw", true) -> Text("先把 ESP32 固件升级到 1.8.0（现在 ${h.str("ver")}）", color = RK.down, modifier = Modifier.padding(vertical = 12.dp))
                    else -> {
                        SwitchRow("大金读数接入苹果家庭", h.bool("on")) { hkCall(jsonOf("on" to it), if (it) "已接入，打开家庭 App 看看" else "已从苹果家庭移除") }
                        if (h.str("err").isNotEmpty()) Text(h.str("err"), color = RK.down, modifier = Modifier.padding(vertical = 8.dp))
                    }
                }
            }
            Section("历史") {
                Segmented(AIR_KEYS.map { it.first to it.second }, metric) { metric = it }
                Segmented(listOf("3" to "3 小时", "24" to "24 小时", "168" to "7 天"), hours.toString()) { hours = it.toInt() }
                AirChart(hist, AIR_KEYS.indexOfFirst { it.first == metric } + 1, metric)
            }
            val rules = s.objs("rules")
            Section("规则", footer = "读数超过设定时，让一个虚拟设备打开（家庭 App 里能用来做自动化），恢复后关上；也会推送提醒。点一条修改。") {
                if (rules.isEmpty()) Text("还没有，点右上角 + 添加，比如「CO₂ 高于 1000 持续 10 分钟 → 该通风了」", color = RK.dim, modifier = Modifier.padding(vertical = 12.dp))
                rules.forEachIndexed { i, r ->
                    if (i > 0) RowDivider()
                    val k = r.str("metric")
                    val cond = when (r.str("mode")) {
                        "above" -> "高于 ${fmtNum(r.optDouble("lo"))}"
                        "below" -> "低于 ${fmtNum(r.optDouble("lo"))}"
                        "between" -> "在 ${fmtNum(r.optDouble("lo"))}~${fmtNum(r.optDouble("hi"))} 之间"
                        else -> "超出 ${fmtNum(r.optDouble("lo"))}~${fmtNum(r.optDouble("hi"))}"
                    }
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            LabelRow(r.str("name"), sub = (AIR_KEYS.firstOrNull { it.first == k }?.second ?: k) + " " + cond +
                                (if (r.int("hold") > 0) "，持续 ${r.int("hold") / 60} 分钟" else "") + (if (r.bool("active")) " · 正在触发" else "") +
                                (if (r.str("dev_name").isNotEmpty()) " → ${r.str("dev_name")}" else ""), onClick = { ruleEdit = r }) {}
                        }
                        androidx.compose.material3.Switch(checked = r.bool("on", true), onCheckedChange = { on ->
                            save(JSONObject().put("toggle", jsonOf("id" to r.str("id"), "on" to on)))
                        })
                    }
                }
            }
            val push = s.obj("push")
            if (push != null) Section("推送") {
                SwitchRow("超标时提醒", push.bool("alert", true)) { save(JSONObject().put("push", jsonOf("alert" to it))) }
                SwitchRow("恢复时也说一声", push.bool("recover", true)) { save(JSONObject().put("push", jsonOf("recover" to it))) }
                SwitchRow("传感器断线提醒", push.bool("offline", true)) { save(JSONObject().put("push", jsonOf("offline" to it))) }
                SwitchRow("每天早上发昨晚的空气报告", push.bool("daily", true)) { save(JSONObject().put("push", jsonOf("daily" to it))) }
                if (push.bool("daily", true)) {
                    LabelRow("几点发", onClick = { timeEdit = "daily_at" }) { Text(push.str("daily_at", "07:30"), color = RK.accent) }
                    LabelRow("「昨晚」从几点算", onClick = { timeEdit = "night_from" }) { Text(push.str("night_from", "22:00"), color = RK.accent) }
                }
                RowDivider()
                PushToRow("air:offline", "断线提醒推给")
                RowDivider()
                PushToRow("air:daily", "每日报告推给")
                Text("每个虚拟传感器推给谁，在「设置 → 推送管理 → 空气」里选。", fontSize = 12.sp, color = RK.dim, modifier = Modifier.padding(vertical = 6.dp))
            }
        }
        Gap(30)
    }

    if (hostEdit) TextEditDialog("空气传感器地址", st?.str("host") ?: "", "大金空气传感器（ESPHome）的 IP；留空 = 不用", onDismiss = { hostEdit = false }) { save(jsonOf("host" to it.trim())) }
    timeEdit?.let { k ->
        TimePickDialog(st?.obj("push")?.str(k) ?: "07:30", onDismiss = { timeEdit = null }) { t -> timeEdit = null; save(JSONObject().put("push", jsonOf(k to t))) }
    }
    hourEdit?.let { k ->
        TimePickDialog("%02d:00".format(led?.int(k, if (k == "start") 22 else 7) ?: 22), onDismiss = { hourEdit = null }) { t ->
            hourEdit = null
            val h = t.substringBefore(":").toIntOrNull() ?: 0
            ledCall(jsonOf(k to h), "已改成 $h 点（只按整点）")
        }
    }
    ruleEdit?.let { r0 -> AirRuleDialog(r0, st?.objs("virtual") ?: emptyList(), onDismiss = { ruleEdit = null }, onSaved = { st = it }) }
}

private fun fmtNum(d: Double) = if (d == Math.floor(d)) d.toLong().toString() else d.toString()

@Composable
private fun AirChart(rows: JSONArray?, idx: Int, k: String) {
    val pts = mutableListOf<Pair<Double, Double>>()
    if (rows != null) for (i in 0 until rows.length()) {
        val r = rows.optJSONArray(i) ?: continue
        if (r.isNull(idx)) continue
        pts.add(r.optDouble(0) to r.optDouble(idx))
    }
    if (pts.size < 2) { Text("这段时间没有数据", color = RK.dim, modifier = Modifier.padding(vertical = 12.dp)); return }
    val minV = pts.minOf { it.second }
    val maxV = pts.maxOf { it.second }
    val t0 = pts.first().first
    val t1 = pts.last().first
    Text("最低 ${airVal(k, minV)} · 最高 ${airVal(k, maxV)} · 现在 ${airVal(k, pts.last().second)}", fontSize = 12.sp, color = RK.dim, modifier = Modifier.padding(top = 6.dp))
    val color = airTone(k, pts.last().second)
    Canvas(Modifier.fillMaxWidth().height(140.dp).padding(vertical = 8.dp)) {
        val span = (maxV - minV).takeIf { it > 0 } ?: 1.0
        val path = Path()
        pts.forEachIndexed { i, (t, v) ->
            val x = ((t - t0) / (t1 - t0).coerceAtLeast(1.0) * size.width).toFloat()
            val y = (size.height - (v - minV) / span * size.height).toFloat()
            if (i == 0) path.moveTo(x, y) else path.lineTo(x, y)
        }
        drawLine(Color.White.copy(alpha = 0.1f), Offset(0f, size.height), Offset(size.width, size.height))
        drawPath(path, color, style = Stroke(width = 4f))
    }
}

@Composable
private fun AirRuleDialog(r: JSONObject, virt: List<JSONObject>, onDismiss: () -> Unit, onSaved: (JSONObject) -> Unit) {
    val scope = rememberCoroutineScope()
    val isNew = r.str("id").isEmpty()
    var name by remember { mutableStateOf(r.str("name")) }
    var metric by remember { mutableStateOf(r.str("metric", "co2")) }
    var mode by remember { mutableStateOf(r.str("mode", "above")) }
    var lo by remember { mutableStateOf(if (r.has("lo")) fmtNum(r.optDouble("lo")) else "1000") }
    var hi by remember { mutableStateOf(if (r.has("hi") && !r.isNull("hi")) fmtNum(r.optDouble("hi")) else "") }
    var hold by remember { mutableStateOf((r.int("hold") / 60).toString()) }
    var clear by remember { mutableStateOf((r.int("clear") / 60).toString()) }
    var vid by remember { mutableStateOf(r.int("vid")) }
    var newType by remember { mutableStateOf("occupancy") }
    var del by remember { mutableStateOf(false) }
    val needHi = mode == "between" || mode == "outside"
    AlertDialog(onDismissRequest = onDismiss, title = { Text(if (isNew) "添加空气规则" else "编辑「${r.str("name")}」") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                OutlinedTextField(name, { name = it.take(16) }, label = { Text("名字，比如「该通风了」") }, singleLine = true)
                PickRow("看哪个读数", metric, AIR_KEYS) { metric = it }
                PickRow("条件", mode, listOf("above" to "高于", "below" to "低于", "between" to "在区间内", "outside" to "超出区间")) { mode = it }
                OutlinedTextField(lo, { lo = it.take(8) }, label = { Text(if (needHi) "下限" else "数值") }, singleLine = true)
                if (needHi) OutlinedTextField(hi, { hi = it.take(8) }, label = { Text("上限") }, singleLine = true)
                OutlinedTextField(hold, { hold = it.filter { c -> c.isDigit() }.take(3) }, label = { Text("持续几分钟才算（0 = 马上）") }, singleLine = true)
                OutlinedTextField(clear, { clear = it.filter { c -> c.isDigit() }.take(3) }, label = { Text("恢复后几分钟才关（0 = 马上）") }, singleLine = true)
                PickRow("打开哪个虚拟设备", vid, listOf(0 to "新建一个") + virt.map { it.int("id") to it.str("name") }) { vid = it }
                if (vid == 0) PickRow("新建成什么", newType, listOf("occupancy" to "人体传感器", "motion" to "运动传感器", "contact" to "门窗传感器", "switch" to "开关")) { newType = it }
                if (!isNew) TextButton(onClick = { del = true }) { Text("删除这条规则", color = RK.down) }
            }
        },
        confirmButton = { TextButton(enabled = name.isNotBlank() && lo.toDoubleOrNull() != null && (!needHi || hi.toDoubleOrNull() != null), onClick = {
            scope.launch {
                try {
                    val rule = jsonOf("id" to r.str("id"), "name" to name.trim(), "on" to r.bool("on", true), "metric" to metric, "mode" to mode,
                        "lo" to lo.toDouble(), "hold" to (hold.toIntOrNull() ?: 0) * 60, "clear" to (clear.toIntOrNull() ?: 0) * 60, "vid" to vid, "new_type" to newType, "dev_name" to name.trim())
                    if (needHi) rule.put("hi", hi.toDouble())
                    onSaved(Router.get("air.save", JSONObject().put("rule", rule), timeoutMs = 20_000))
                    Toasts.show("已保存")
                    onDismiss()
                } catch (e: Exception) { Toasts.show(e.message ?: "保存失败") }
            }
        }) { Text("保存") } },
        dismissButton = { TextButton(onClick = onDismiss) { Text("取消") } })
    if (del) ConfirmDialog("删除「${r.str("name")}」？", "它用的虚拟设备也会一起删掉（没有别的规则在用的话）。", confirm = "删除", danger = true, onDismiss = { del = false }) {
        scope.launch {
            try { onSaved(Router.get("air.rule_del", jsonOf("id" to r.str("id"), "del_dev" to true), timeoutMs = 20_000)); onDismiss() } catch (e: Exception) { Toasts.show(e.message ?: "删不了") }
        }
    }
}

// ================= 摄像头体检 =================

@Composable
fun CamHealthScreen() {
    val scope = rememberCoroutineScope()
    var st by remember { mutableStateOf<JSONObject?>(null) }
    var channels by remember { mutableStateOf<List<Channel>>(emptyList()) }
    var err by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf<String?>(null) }
    var timeEdit by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(Unit) {
        try { st = Router.get("camhealth.status", timeoutMs = 20_000) } catch (e: Exception) { err = e.message }
        channels = runCatching { Channel.list(Router.get("channels.list")) }.getOrDefault(emptyList())
    }
    fun save(d: JSONObject) {
        scope.launch { try { st = Router.get("camhealth.save", d, timeoutMs = 20_000) } catch (e: Exception) { Toasts.show(e.message ?: "保存失败") } }
    }
    fun run(label: String, action: String, data: JSONObject, timeout: Long) {
        busy = label
        scope.launch {
            try { val r = Router.get(action, data, timeoutMs = timeout); st = r; Toasts.show(r.str("msg", "好了")) } catch (e: Exception) { Toasts.show(e.message ?: "失败") } finally { busy = null }
        }
    }

    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
        BackBar("摄像头体检")
        err?.let { Section { Text(it, color = RK.down, modifier = Modifier.padding(vertical = 10.dp)) } }
        val s = st
        if (s != null) {
            val cams = s.objs("cams")
            Section(footer = "定时检查家庭 App 里的摄像头（go2rtc）能不能看，看不了会推送原因，能自动修的会自己修。") {
                if (cams.isEmpty()) Text("还没有摄像头", color = RK.dim, modifier = Modifier.padding(vertical = 12.dp))
                cams.forEachIndexed { i, c ->
                    if (i > 0) RowDivider()
                    val ok = if (c.has("ok") && !c.isNull("ok")) c.optBoolean("ok") else null
                    LabelRow(c.str("name"), sub = (c.obj("problem")?.str("title") ?: if (ok == true) "正常" else if (ok == null) "还没查过" else "有问题") +
                        (c.strOrNull("checked")?.let { " · $it" } ?: "")) {
                        Text(if (!c.bool("on", true)) "不查" else if (ok == true) "✅" else if (ok == false) "❌" else "—")
                    }
                }
                BigButton(if (busy == "check") "体检中…（最多 3 分钟）" else "现在体检一次", enabled = busy == null) { run("check", "camhealth.check", JSONObject(), 180_000) }
                val bases = cams.flatMap { c -> c.objs("nodes").map { it.str("base") } }.filter { it.isNotEmpty() }.distinct()
                bases.forEach { b ->
                    LabelRow("重启 go2rtc", sub = b, onClick = if (busy == null) ({ run("restart", "camhealth.restart", jsonOf("base" to b), 200_000) }) else null) {
                        Text(if (busy == "restart") "…" else "重启", color = RK.orange)
                    }
                }
            }
            val c = s.obj("cfg")
            if (c != null) {
                Section("设置") {
                    SwitchRow("定时体检", c.bool("on", true)) { save(jsonOf("on" to it)) }
                    if (c.bool("on", true)) PickRow("多久查一次", c.int("interval", 10), listOf(5 to "5 分钟", 10 to "10 分钟", 15 to "15 分钟", 30 to "30 分钟", 60 to "1 小时")) { save(jsonOf("interval" to it)) }
                    SwitchRow("能修的自动修（重启 go2rtc 等）", c.bool("auto_fix", true)) { save(jsonOf("auto_fix" to it)) }
                    SwitchRow("修好了也推送一下", c.bool("notify_fixed", true)) { save(jsonOf("notify_fixed" to it)) }
                    SwitchRow("免打扰时段", c.bool("quiet")) { save(jsonOf("quiet" to it)) }
                    if (c.bool("quiet")) {
                        LabelRow("从", onClick = { timeEdit = "quiet_from" }) { Text(c.str("quiet_from", "23:00"), color = RK.accent) }
                        LabelRow("到", onClick = { timeEdit = "quiet_to" }) { Text(c.str("quiet_to", "07:00"), color = RK.accent) }
                    }
                }
                Section("推送到", footer = "和「设置 → 推送管理」里是同一个设置。") {
                    PushToRow("camera")
                    RowDivider()
                    LabelRow("发一条测试", onClick = { scope.launch { try { Toasts.show(Router.get("camhealth.test", timeoutMs = 25_000).str("msg")) } catch (e: Exception) { Toasts.show(e.message ?: "失败") } } }) {
                        Text("测试", color = RK.accent)
                    }
                }
            }
        }
        Gap(30)
    }
    timeEdit?.let { k ->
        TimePickDialog(st?.obj("cfg")?.str(k) ?: "23:00", onDismiss = { timeEdit = null }) { t -> timeEdit = null; save(jsonOf(k to t)) }
    }
}

// ================= 备份 =================

@Composable
fun BackupScreen() {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var msg by remember { mutableStateOf<Pair<Boolean, String>?>(null) }
    var busy by remember { mutableStateOf(false) }
    var pending by remember { mutableStateOf<String?>(null) }
    var pendingObj by remember { mutableStateOf<JSONObject?>(null) }

    val saver = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/json")) { uri ->
        val text = pending
        pending = null
        if (uri == null || text == null) return@rememberLauncherForActivityResult
        try {
            ctx.contentResolver.openOutputStream(uri)?.use { it.write(text.toByteArray(Charsets.UTF_8)) }
            msg = true to "已保存备份文件"
        } catch (e: Exception) { msg = false to "保存失败：${e.message}" }
    }
    val opener = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri == null) return@rememberLauncherForActivityResult
        try {
            val t = ctx.contentResolver.openInputStream(uri)?.use { it.readBytes().toString(Charsets.UTF_8) } ?: ""
            val o = JSONObject(t)
            if (o.str("kind") != "routerkeeper-full") throw ApiException("这不是路由管家的「全部备份」文件（苹果版自动备份是加密的，要用苹果版恢复）")
            pendingObj = o
        } catch (e: Exception) { msg = false to (e.message ?: "读不了这个文件") }
    }

    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
        BackBar("备份")
        Section(footer = "全部备份 = 本机的连接设置 + 路由器上的规则、推送渠道、脚本、云端兜底、脚本参数、电饭锅设置。文件里有密码和令牌，自己保管好，不要发给别人。跟苹果版的「全部备份」文件通用。") {
            BigButton(if (busy) "正在读路由器…" else "导出全部备份", enabled = !busy) {
                busy = true
                scope.launch {
                    try {
                        val router = Router.call("backup.export", timeoutMs = 40_000)
                        val app = jsonOf("v" to 1)
                        app.put("conn", Router.settings.value.toJson())
                        val full = jsonOf("kind" to "routerkeeper-full", "version" to 1)
                        full.put("app", app); full.put("router", router)
                        pending = full.toString(2)
                        val ts = java.text.SimpleDateFormat("yyyyMMdd-HHmm", java.util.Locale.CHINA).format(java.util.Date())
                        saver.launch("路由管家备份-$ts.json")
                    } catch (e: Exception) { msg = false to (e.message ?: "导出失败") } finally { busy = false }
                }
            }
            LabelRow("从备份文件恢复", sub = "路由器那部分要连家里 Wi-Fi", onClick = { opener.launch(arrayOf("application/json", "text/plain", "*/*")) }) { Text("选文件", color = RK.accent) }
            msg?.let { (ok, m) -> Text(m, color = if (ok) RK.up else RK.down, modifier = Modifier.padding(vertical = 8.dp)) }
        }
        Gap(30)
    }

    pendingObj?.let { o ->
        val r = o.optJSONObject("router")
        ConfirmDialog("恢复这份备份？", "会覆盖本机的连接设置" + (if (r != null) "，以及路由器上的规则、推送渠道、脚本等（路由器会先自己备份一份）" else "") + "。",
            confirm = "恢复", danger = true, onDismiss = { pendingObj = null }) {
            scope.launch {
                try {
                    o.optJSONObject("app")?.optJSONObject("conn")?.let { Router.save(ConnSettings.fromJson(it)) }
                    if (r != null) {
                        delay(1500)
                        val res = Router.lan("backup.import", jsonOf("backup" to r), timeoutMs = 60_000)
                        msg = true to res.str("msg", "已恢复")
                    } else msg = true to "连接设置已恢复"
                } catch (e: Exception) { msg = false to "连接设置已恢复，路由器上的内容没恢复：${e.message}。回家连上 Wi-Fi 再恢复一次。" }
            }
        }
    }
}
