package com.hmb269.routerkeeper

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.AddCircle
import androidx.compose.material.icons.filled.Home
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONObject

/** 定时读 ESP32 状态 */
class EspLive {
    var esp by mutableStateOf<Esp?>(null)
    var err by mutableStateOf<String?>(null)

    suspend fun load() {
        try {
            esp = Esp.from(Router.get("presence.state", timeoutMs = 15_000))
            err = null
        } catch (e: Exception) {
            err = e.message
        }
    }
}

@Composable
fun rememberEspLive(every: Long = 3000): EspLive {
    val l = remember { EspLive() }
    LaunchedEffect(Unit) {
        while (true) {
            l.load()
            delay(every)
        }
    }
    return l
}

/** 调 ESP32 的接口：成功弹 msg，失败弹原因；返回是否成功 */
suspend fun espDo(action: String, data: JSONObject = JSONObject(), timeoutMs: Long = 20_000, okMsg: String? = null): Boolean {
    return try {
        val r = Router.get(action, data, timeoutMs)
        val m = okMsg ?: r.str("msg", "好了")
        Toasts.show(if (r.bool("reboot")) "$m（ESP32 正在重启，大约 15 秒）" else m)
        true
    } catch (e: Exception) {
        Toasts.show(e.message ?: "失败")
        false
    }
}

/** 一行，点进去 */
@Composable
fun NavRow(title: String, sub: String? = null, enabled: Boolean = true, onClick: () -> Unit) {
    LabelRow(title, sub, onClick = if (enabled) onClick else null) {
        Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, null, tint = if (enabled) RK.dim else RK.dim.copy(alpha = 0.4f))
    }
}

/** 填数字 */
@Composable
fun NumberDialog(title: String, initial: Int, unit: String, help: String? = null, range: IntRange, onDismiss: () -> Unit, onSave: (Int) -> Unit) {
    var t by remember { mutableStateOf(initial.toString()) }
    val v = t.trim().toIntOrNull()
    val ok = v != null && v in range
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(title) },
        text = {
            Column {
                OutlinedTextField(t, { t = it }, singleLine = true, suffix = { Text(unit) },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number), modifier = Modifier.fillMaxWidth())
                Text("范围 ${range.first} ~ ${range.last}" + (help?.let { "\n$it" } ?: ""), fontSize = 12.sp, color = if (ok) RK.dim else RK.down,
                    modifier = Modifier.padding(top = 6.dp))
            }
        },
        confirmButton = { TextButton(onClick = { if (v != null) { onSave(v); onDismiss() } }, enabled = ok) { Text("保存") } },
        dismissButton = { TextButton(onClick = onDismiss) { Text("取消") } },
    )
}

/** 任务页上的在家卡片 */
@Composable
fun PresenceCardSmall() {
    val nav = LocalNav.current
    val live = rememberEspLive(10_000)
    val e = live.esp
    Column(
        Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp).clip(RoundedCornerShape(22.dp)).background(RK.card)
            .clickable { nav.push(Page.Presence) }.padding(16.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(36.dp).clip(RoundedCornerShape(10.dp)).background(Color(0xFF4CD787)), contentAlignment = Alignment.Center) {
                Icon(Icons.Default.Home, null, tint = Color(0xFF103020))
            }
            Column(Modifier.weight(1f).padding(start = 12.dp)) {
                Text("在家", fontSize = 13.sp, color = RK.dim)
                Text(e?.summary ?: (live.err?.let { "读不到 ESP32" } ?: "读取中…"), fontSize = 18.sp, fontWeight = FontWeight.Bold)
            }
            Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, null, tint = RK.dim)
        }
        if (e != null && e.people.isNotEmpty()) {
            Row(Modifier.padding(top = 10.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                e.people.forEach { p ->
                    Text(p.name, fontSize = 13.sp, color = if (p.home) Color(0xFF103020) else RK.dim,
                        modifier = Modifier.clip(RoundedCornerShape(50)).background(if (p.home) RK.up else Color.White.copy(alpha = 0.08f))
                            .padding(horizontal = 10.dp, vertical = 4.dp))
                }
            }
        }
    }
}

@Composable
fun PresenceScreen() {
    val nav = LocalNav.current
    val scope = rememberCoroutineScope()
    val live = rememberEspLive()
    val e = live.esp
    var personEdit by remember { mutableStateOf<Esp.Person?>(null) }       // id = 0 新加
    var deviceEdit by remember { mutableStateOf<Esp.Device?>(null) }
    var enrollOpen by remember { mutableStateOf(false) }
    var irkOpen by remember { mutableStateOf(false) }
    var num by remember { mutableStateOf<String?>(null) }                   // 正在改哪个数字设置
    var confirmRestart by remember { mutableStateOf(false) }

    fun setting(k: String, v: Int) {
        scope.launch { espDo("presence.settings", jsonOf(k to v), okMsg = "已保存"); live.load() }
    }

    LazyColumn(Modifier.fillMaxSize()) {
        item { BackBar("在家") }
        if (e == null) {
            item {
                Section(footer = "ESP32「阿波在家」板子要通电、连上家里 Wi-Fi。") {
                    Text(live.err?.let { "连不上 ESP32：$it" } ?: "读取中…", color = if (live.err != null) RK.down else RK.dim, modifier = Modifier.padding(vertical = 14.dp))
                }
            }
        } else {
            item {
                Section {
                    LabelRow(e.summary, sub = "ESP32 v${e.v}" + (e.ip?.let { " · $it" } ?: "") + (e.wrssi?.let { " · Wi-Fi $it dBm" } ?: "") +
                        (e.up?.let { " · 已运行 " + if (it >= 86400) "${it / 86400} 天" else "${it / 3600} 小时" } ?: ""))
                    e.hkPaired?.let {
                        RowDivider()
                        LabelRow("家庭 App（HomeKit）", sub = if (it) "已配对" else "没配对，在家庭 App 里添加配件，配对码 ${e.hkCode}")
                    }
                }
            }
            // 成员和设备
            item {
                Section("成员", footer = "点成员改名字、改「怎么算在家」；点设备改名字、填固定 IP。") {
                    if (e.people.isEmpty()) Text("还没有成员，点下面「添加成员」", color = RK.dim, modifier = Modifier.padding(vertical = 12.dp))
                    e.people.forEachIndexed { i, p ->
                        if (i > 0) RowDivider()
                        Row(Modifier.fillMaxWidth().clickable { personEdit = p }.padding(vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                            Box(Modifier.size(10.dp).clip(CircleShape).background(if (p.home) RK.up else Color.Gray))
                            Column(Modifier.weight(1f).padding(start = 10.dp)) {
                                Text(p.name, fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
                                Text((if (p.home) "在家" else "不在家") + " · " + e.ruleText(p), fontSize = 12.sp, color = RK.dim)
                            }
                        }
                        e.devicesOf(p).forEach { d ->
                            Row(Modifier.fillMaxWidth().clickable { deviceEdit = d }.padding(start = 20.dp, top = 4.dp, bottom = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                                Text(PFmt.typeIcon(d.type), fontSize = 18.sp)
                                Column(Modifier.weight(1f).padding(start = 8.dp)) {
                                    Text(d.name + if (d.here) "" else "（不在）", fontSize = 14.sp, color = if (d.here) Color.Unspecified else RK.dim)
                                    Text(PFmt.detail(d, e.zone(d.zone)?.name), fontSize = 11.sp, color = RK.dim)
                                }
                            }
                        }
                    }
                    RowDivider()
                    LabelRow("添加成员", onClick = { personEdit = Esp.Person(0, "", 0, 0, false) }) { Icon(Icons.Default.AddCircle, null, tint = RK.accent) }
                    if (e.people.isNotEmpty()) {
                        RowDivider()
                        LabelRow("录入设备", sub = "手表、手机靠蓝牙配对一次就能认出来", onClick = { enrollOpen = true }) { Icon(Icons.Default.AddCircle, null, tint = RK.accent) }
                        RowDivider()
                        LabelRow("手动填 IRK 添加设备", onClick = { irkOpen = true }) { Icon(Icons.Default.AddCircle, null, tint = RK.dim) }
                    }
                }
            }
            // 离家判定
            item {
                val s = e.s
                Section("离家判定", footer = "「门磁确认出门」：开关门后一段时间内断了信号才算出门；没开关门的话要所有设备都没信号够久才算。门的信号可以来自虚拟开关（家庭 App 自动化）或米家门窗传感器（勾「当大门门磁用」）。") {
                    NavRow("最后一次收到信号后，过多久算出门", PFmt.seconds(s.away)) { num = "away" }
                    if (s.hold != null) { RowDivider(); NavRow("手机在家时多等", if (s.hold == 0) "不用" else PFmt.seconds(s.hold)) { num = "hold" } }
                    if (s.door != null) {
                        RowDivider()
                        PickRow("门磁确认出门", s.door, listOf(0 to "不用") + e.virtual.filter { it.type != "button" }.map { it.id to it.name }) { setting("door", it) }
                        if (s.door != 0) {
                            s.dw?.let { RowDivider(); NavRow("开关门后多久内没信号算出门", PFmt.seconds(it)) { num = "dw" } }
                            s.dm?.let { RowDivider(); NavRow("没开关门、但所有设备都没信号", if (it == 0) "不算出门" else PFmt.seconds(it) + " 后算出门") { num = "dm" } }
                        }
                    }
                    s.rssi?.let { RowDivider(); NavRow("信号门槛", "$it dBm（比这个弱的信号不算）") { num = "rssi" } }
                    s.scan?.let {
                        RowDivider()
                        PickRow("蓝牙扫描强度", it, listOf(0 to "省电 25%", 1 to "均衡 70%", 2 to "全力 100%")) { v -> setting("scan", v) }
                    }
                    s.lb?.let { RowDivider(); NavRow("板子指示灯亮度", "$it%") { num = "lb" } }
                }
            }
            item {
                Section("更多") {
                    NavRow("虚拟设备（开关 / 按钮）", "${e.virtual.size} 个") { nav.push(Page.PresenceVirtual) }
                    RowDivider()
                    NavRow("米家门窗传感器", e.mi?.let { if (it.isEmpty()) "蓝牙款直接接进家庭 App" else "${it.size} 个" } ?: "要 ESP32 固件 1.6.0", enabled = e.mi != null) { nav.push(Page.PresenceMi) }
                    RowDivider()
                    NavRow("区域（分房间）", "${e.zones.size} 个") { nav.push(Page.PresenceZones) }
                    RowDivider()
                    NavRow("自定义传感器", "${e.sensors.size} 个") { nav.push(Page.PresenceSensors) }
                    RowDivider()
                    NavRow("到家 / 出门通知", "推到企业微信 / Webhook，到家时让小爱念") { nav.push(Page.PresenceNotify) }
                    RowDivider()
                    NavRow("记录", "谁什么时候到家、出门") { nav.push(Page.PresenceLog) }
                    RowDivider()
                    NavRow("固件升级", "板子上 v${e.v}" + (BundledFirmware.version?.let { " · App 里带 v$it" } ?: "")) { nav.push(Page.PresenceFirmware) }
                    RowDivider()
                    LabelRow("重启 ESP32", sub = "大约 15 秒后恢复", onClick = { confirmRestart = true }) { Text("重启", color = RK.orange) }
                }
            }
        }
        item { Gap(30) }
    }

    // ---------- 弹窗 ----------
    val esp = e
    personEdit?.let { p ->
        if (esp != null) PersonDialog(p, esp, onDismiss = { personEdit = null }) { scope.launch { live.load() } }
    }
    deviceEdit?.let { d ->
        if (esp != null) DeviceDialog(d, esp, onDismiss = { deviceEdit = null }) { scope.launch { live.load() } }
    }
    if (enrollOpen && esp != null) EnrollDialog(esp, live, onDismiss = { enrollOpen = false })
    if (irkOpen && esp != null) DeviceDialog(Esp.Device(0, esp.people.first().id, "", "watch", "", -1, 0, null, false, 0, null), esp, irk = true,
        onDismiss = { irkOpen = false }) { scope.launch { live.load() } }
    num?.let { k ->
        val s = esp?.s
        if (s != null) {
            when (k) {
                "away" -> NumberDialog("过多久算出门", s.away, "秒", "最后一次收到蓝牙信号后，过多少秒算出门。0 = 一扫不到就算。", 0..3600, { num = null }) { setting("away", it) }
                "hold" -> NumberDialog("手机在家时多等", s.hold ?: 0, "秒", "手机还在家时，手表断了信号要多等这么久才算出门。0 = 不用。", 0..7200, { num = null }) { setting("hold", it) }
                "dw" -> NumberDialog("开关门后多久内没信号算出门", s.dw ?: 300, "秒", null, 60..3600, { num = null }) { setting("dw", it) }
                "dm" -> NumberDialog("没开关门时，所有设备没信号多久算出门", s.dm ?: 0, "秒", "0 = 没开关门就不算出门。", 0..43200, { num = null }) { setting("dm", it) }
                "rssi" -> NumberDialog("信号门槛", s.rssi ?: -90, "dBm", "门槛要比你在家里最远角落的信号再低 5 左右，不然在家也会被判成出门。", -110..-30, { num = null }) { setting("rssi", it) }
                "lb" -> NumberDialog("板子指示灯亮度", s.lb ?: 30, "%", "有人在家时的绿灯；0 = 不亮。", 0..100, { num = null }) { setting("lb", it) }
                else -> num = null
            }
        }
    }
    if (confirmRestart) {
        ConfirmDialog("重启 ESP32？", "大约 15 秒后恢复，期间家庭 App 里显示「未响应」。", confirm = "重启", onDismiss = { confirmRestart = false }) {
            scope.launch { espDo("presence.restart") }
        }
    }
}

@Composable
private fun PersonDialog(p: Esp.Person, e: Esp, onDismiss: () -> Unit, onDone: () -> Unit) {
    val scope = rememberCoroutineScope()
    var name by remember { mutableStateOf(p.name) }
    var rule by remember { mutableStateOf(p.rule) }
    var main by remember { mutableStateOf(p.main) }
    var confirmDel by remember { mutableStateOf(false) }
    val devs = e.devices.filter { it.person == p.id }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(if (p.id == 0) "添加成员" else "编辑「${p.name}」") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                OutlinedTextField(name, { name = it.take(20) }, label = { Text("名字") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                PickRow("怎么算在家", rule, listOf(1 to "任一设备在家就算", 0 to "以手表为准") + if (devs.isNotEmpty()) listOf(2 to "以某一台设备为准") else emptyList()) {
                    rule = it
                    if (it == 2 && devs.none { d -> d.id == main }) main = devs.firstOrNull()?.id ?: 0
                }
                if (rule == 2) PickRow("以哪台为准", main, devs.map { it.id to it.name }) { main = it }
                if (p.id == 0) Text("添加成员后 ESP32 会自动重启一下（大约 15 秒）。", fontSize = 12.sp, color = RK.dim)
                if (p.id != 0) TextButton(onClick = { confirmDel = true }) { Text("删除这个成员", color = RK.down) }
            }
        },
        confirmButton = {
            TextButton(enabled = name.isNotBlank(), onClick = {
                scope.launch {
                    if (espDo("presence.person", jsonOf("id" to p.id, "name" to name.trim(), "rule" to rule, "main" to main))) { onDone(); onDismiss() }
                }
            }) { Text("保存") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("取消") } },
    )
    if (confirmDel) {
        ConfirmDialog("删除「${p.name}」？", "他的设备也会一起删掉。ESP32 会自动重启，家庭 App 里对应的开关和传感器会消失。", confirm = "删除", danger = true,
            onDismiss = { confirmDel = false }) {
            scope.launch { if (espDo("presence.person_del", jsonOf("id" to p.id))) { onDone(); onDismiss() } }
        }
    }
}

@Composable
private fun DeviceDialog(d: Esp.Device, e: Esp, irk: Boolean = false, onDismiss: () -> Unit, onDone: () -> Unit) {
    val scope = rememberCoroutineScope()
    var name by remember { mutableStateOf(d.name) }
    var type by remember { mutableStateOf(d.type) }
    var ip by remember { mutableStateOf(d.ip) }
    var person by remember { mutableStateOf(d.person) }
    var irkText by remember { mutableStateOf("") }
    var confirmDel by remember { mutableStateOf(false) }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(if (d.id == 0) "手动添加设备" else "编辑「${d.name}」") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                OutlinedTextField(name, { name = it.take(20) }, label = { Text("名字") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                PickRow("谁的", person, e.people.map { it.id to it.name }) { person = it }
                Segmented(listOf("watch" to "手表", "phone" to "手机", "other" to "其他"), type) { type = it }
                OutlinedTextField(ip, { ip = it.trim() }, label = { Text("固定 IP（可不填）") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                Text("填了路由器会顺便 ping 它，蓝牙暂时没信号时也能靠 Wi-Fi 判断在家。手表一般不用填。", fontSize = 11.sp, color = RK.dim)
                if (irk) {
                    OutlinedTextField(irkText, { irkText = it.trim() }, label = { Text("IRK") }, singleLine = true, modifier = Modifier.fillMaxWidth().padding(top = 6.dp))
                    Text("从别的工具拿到的 IRK。一般直接用「录入设备」更省事。", fontSize = 11.sp, color = RK.dim)
                }
                if (d.id != 0) TextButton(onClick = { confirmDel = true }) { Text("删除这台设备", color = RK.down) }
            }
        },
        confirmButton = {
            TextButton(enabled = name.isNotBlank() && (!irk || irkText.length >= 16), onClick = {
                scope.launch {
                    val body = jsonOf("id" to d.id, "person" to person, "name" to name.trim(), "type" to type, "ip" to ip)
                    if (irk) body.put("irk", irkText)
                    if (espDo("presence.device", body)) { onDone(); onDismiss() }
                }
            }) { Text("保存") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("取消") } },
    )
    if (confirmDel) {
        ConfirmDialog("删除「${d.name}」？", "家庭 App 里它的传感器也会消失。以后想再用要重新录入。", confirm = "删除", danger = true, onDismiss = { confirmDel = false }) {
            scope.launch { if (espDo("presence.device_del", jsonOf("id" to d.id))) { onDone(); onDismiss() } }
        }
    }
}

/** 录入设备：ESP32 假装成心率带，2 分钟内在设备上配对一下 */
@Composable
private fun EnrollDialog(e: Esp, live: EspLive, onDismiss: () -> Unit) {
    val scope = rememberCoroutineScope()
    var person by remember { mutableStateOf(e.people.first().id) }
    var type by remember { mutableStateOf("watch") }
    var name by remember { mutableStateOf("") }
    var started by remember { mutableStateOf(false) }
    val en = live.esp?.enroll
    LaunchedEffect(started) {
        if (started) while (true) { live.load(); delay(1500) }
    }
    AlertDialog(
        onDismissRequest = {},
        title = { Text("录入设备") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                if (!started) {
                    PickRow("谁的", person, e.people.map { it.id to it.name }) { person = it }
                    Segmented(listOf("watch" to "手表", "phone" to "手机", "other" to "其他"), type) { type = it }
                    OutlinedTextField(name, { name = it.take(20) }, label = { Text("名字（可不填）") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                    Text("开始后 ESP32 会假装成一个心率带，2 分钟内在要录的设备上配对一下就行（手表：设置 → 蓝牙；手机：蓝牙设置里点「阿波在家」）。录入期间蓝牙检测暂停，不会误报离家。",
                        fontSize = 12.sp, color = RK.dim, modifier = Modifier.padding(top = 8.dp))
                } else {
                    when {
                        en == null -> Text("等 ESP32 回应…")
                        en.on -> {
                            Text("在设备的蓝牙列表里点「阿波在家」配对", fontWeight = FontWeight.SemiBold)
                            Text("还剩 ${en.left} 秒", color = RK.accent, modifier = Modifier.padding(vertical = 8.dp))
                            LinearProgressIndicator(progress = { (en.left / 120f).coerceIn(0f, 1f) }, modifier = Modifier.fillMaxWidth())
                        }
                        else -> {
                            Text(en.result.ifEmpty { "录入结束" }, fontWeight = FontWeight.SemiBold)
                            Text("最后一步：到这台设备的蓝牙列表里，把「阿波在家」点 ⓘ →「忽略此设备」，不影响检测。", fontSize = 12.sp, color = RK.dim, modifier = Modifier.padding(top = 8.dp))
                        }
                    }
                }
            }
        },
        confirmButton = {
            if (!started) {
                TextButton(onClick = {
                    scope.launch {
                        if (espDo("presence.enroll", jsonOf("person" to person, "type" to type, "name" to name.trim()), okMsg = "开始录入")) started = true
                    }
                }) { Text("开始录入") }
            } else {
                TextButton(onClick = onDismiss) { Text("完成") }
            }
        },
        dismissButton = {
            TextButton(onClick = {
                if (started && en?.on == true) scope.launch { espDo("presence.enroll_cancel", okMsg = "已取消录入") }
                onDismiss()
            }) { Text(if (started && en?.on == true) "取消录入" else "关闭") }
        },
    )
}
