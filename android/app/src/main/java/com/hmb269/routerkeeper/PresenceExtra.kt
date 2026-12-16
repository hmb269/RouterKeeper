package com.hmb269.routerkeeper

import android.util.Base64
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.AddCircle
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.RemoveCircle
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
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
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONArray
import java.security.MessageDigest

// ================= 虚拟设备 =================

@Composable
fun PresenceVirtualScreen() {
    val scope = rememberCoroutineScope()
    val live = rememberEspLive()
    var edit by remember { mutableStateOf<Esp.VDev?>(null) }
    val e = live.esp
    LazyColumn(Modifier.fillMaxSize()) {
        item { BackBar("虚拟设备") { IconButton(onClick = { edit = Esp.VDev(0, "", "switch", 0, false, false) }) { Icon(Icons.Default.Add, "添加") } } }
        item {
            Section(footer = "在家庭 App 里是一个开关或按钮，可以给自动化用：比如「门磁打开时 → 打开「开门了」开关」，再让「门磁确认出门」用它。点名字修改。") {
                if (e == null) Text(live.err ?: "读取中…", color = RK.dim, modifier = Modifier.padding(vertical = 12.dp))
                else if (e.virtual.isEmpty()) Text("还没有，点右上角 + 添加", color = RK.dim, modifier = Modifier.padding(vertical = 12.dp))
                e?.virtual?.forEachIndexed { i, v ->
                    if (i > 0) RowDivider()
                    Row(Modifier.fillMaxWidth().clickable { edit = v }.padding(vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            Text(v.name, fontSize = 15.sp)
                            Text((if (v.type == "button") "按钮" else "开关") + (if (v.autoOff > 0) " · ${PFmt.seconds(v.autoOff)}后自动关" else "") +
                                (if (v.persist) " · 断电记住" else ""), fontSize = 12.sp, color = RK.dim)
                        }
                        if (v.type == "button") {
                            OutlinedButton(onClick = { scope.launch { espDo("presence.virtual_set", jsonOf("id" to v.id, "press" to 0), okMsg = "按了一下「${v.name}」") } }) { Text("按一下") }
                        } else {
                            Switch(checked = v.on, onCheckedChange = { on ->
                                scope.launch { espDo("presence.virtual_set", jsonOf("id" to v.id, "on" to on), okMsg = if (on) "已打开" else "已关上"); live.load() }
                            })
                        }
                    }
                }
            }
        }
        item { Gap(30) }
    }
    edit?.let { v -> VirtualDialog(v, onDismiss = { edit = null }) { scope.launch { live.load() } } }
}

@Composable
private fun VirtualDialog(v: Esp.VDev, onDismiss: () -> Unit, onDone: () -> Unit) {
    val scope = rememberCoroutineScope()
    var name by remember { mutableStateOf(v.name) }
    var type by remember { mutableStateOf(v.type) }
    var autoOff by remember { mutableStateOf(v.autoOff.toString()) }
    var persist by remember { mutableStateOf(v.persist) }
    var del by remember { mutableStateOf(false) }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(if (v.id == 0) "添加虚拟设备" else "编辑「${v.name}」") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                OutlinedTextField(name, { name = it.take(20) }, label = { Text("名字") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                if (v.id == 0) Segmented(listOf("switch" to "开关", "button" to "按钮"), type) { type = it }
                if (type != "button") {
                    OutlinedTextField(autoOff, { autoOff = it.filter { c -> c.isDigit() }.take(5) }, label = { Text("打开后几秒自动关（0 = 不自动关）") }, singleLine = true,
                        modifier = Modifier.fillMaxWidth().padding(top = 6.dp))
                    SwitchRow("断电重启后记住开关状态", persist) { persist = it }
                }
                if (v.id != 0) TextButton(onClick = { del = true }) { Text("删除", color = RK.down) }
            }
        },
        confirmButton = {
            TextButton(enabled = name.isNotBlank(), onClick = {
                scope.launch {
                    if (espDo("presence.virtual", jsonOf("id" to v.id, "name" to name.trim(), "type" to type,
                            "auto_off" to (autoOff.toIntOrNull() ?: 0), "persist" to persist))) { onDone(); onDismiss() }
                }
            }) { Text("保存") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("取消") } },
    )
    if (del) ConfirmDialog("删除「${v.name}」？", "家庭 App 里它也会消失，用到它的自动化要重新设。", confirm = "删除", danger = true, onDismiss = { del = false }) {
        scope.launch { if (espDo("presence.virtual_del", jsonOf("id" to v.id))) { onDone(); onDismiss() } }
    }
}

// ================= 米家门窗传感器 =================

@Composable
fun PresenceMiScreen() {
    val scope = rememberCoroutineScope()
    val live = rememberEspLive()
    var adding by remember { mutableStateOf(false) }
    var rename by remember { mutableStateOf<Esp.MiSensor?>(null) }
    var del by remember { mutableStateOf<Esp.MiSensor?>(null) }
    val list = live.esp?.mi
    LazyColumn(Modifier.fillMaxSize()) {
        item { BackBar("米家门窗传感器") { if (list != null) IconButton(onClick = { adding = true }) { Icon(Icons.Default.Add, "添加") } } }
        item {
            Section("已添加", footer = "ESP32 直接收传感器的蓝牙广播，用小米云端给的密钥解开，不经过米家网关。家庭 App 里会多出一个同名的门窗传感器。勾了「当大门门磁用」的，开门、关门都算一次开关门信号，给「门磁确认出门」用。") {
                when {
                    live.esp == null -> Text(live.err ?: "读取中…", color = RK.dim, modifier = Modifier.padding(vertical = 12.dp))
                    list == null -> Text("要先把 ESP32 固件升级到 1.6.0 以上", color = RK.orange, modifier = Modifier.padding(vertical = 12.dp))
                    list.isEmpty() -> Text("还没有，点右上角 + 从小米账号里添加。", color = RK.dim, modifier = Modifier.padding(vertical = 12.dp))
                }
                list?.forEachIndexed { i, m ->
                    if (i > 0) RowDivider()
                    Column(Modifier.padding(vertical = 8.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Column(Modifier.weight(1f)) {
                                Text(m.name, fontWeight = FontWeight.SemiBold)
                                val parts = mutableListOf<String>()
                                if (m.mac == "00:00:00:00:00:00") parts.add("还没认出它：开关一下这扇门窗，ESP32 会自动认出来")
                                else parts.add(if (m.seen < 0) "还没收到它的信号" else "${PFmt.seconds(m.seen)}前收到")
                                if (m.chg >= 0) parts.add("${PFmt.seconds(m.chg)}前" + if (m.st == 1) "打开" else "关上")
                                if (m.bat >= 0) parts.add("电量 ${m.bat}%")
                                Text(parts.joinToString(" · "), fontSize = 12.sp, color = RK.dim)
                            }
                            Text(when (m.st) { 1 -> "开着"; 0 -> "关着"; else -> "等信号" }, fontWeight = FontWeight.Bold,
                                color = when (m.st) { 1 -> RK.orange; 0 -> RK.up; else -> RK.dim })
                        }
                        SwitchRow("当大门门磁用", m.door) { on ->
                            scope.launch { espDo("presence.mi_edit", jsonOf("id" to m.id, "name" to m.name, "door" to on), okMsg = "已保存"); live.load() }
                        }
                        Row {
                            TextButton(onClick = { rename = m }) { Text("改名字") }
                            TextButton(onClick = { del = m }) { Text("删除", color = RK.down) }
                        }
                    }
                }
            }
        }
        item { Gap(30) }
    }
    if (adding) MiAddDialog(list ?: emptyList(), onDismiss = { adding = false }) { scope.launch { live.load() } }
    rename?.let { m ->
        var t by remember(m) { mutableStateOf(m.name) }
        AlertDialog(onDismissRequest = { rename = null }, title = { Text("改名字") },
            text = { OutlinedTextField(t, { t = it.take(24) }, singleLine = true, supportingText = { Text("家庭 App 里也会用这个名字") }) },
            confirmButton = { TextButton(enabled = t.isNotBlank(), onClick = {
                rename = null
                scope.launch { espDo("presence.mi_edit", jsonOf("id" to m.id, "name" to t.trim(), "door" to m.door), okMsg = "已改名"); live.load() }
            }) { Text("保存") } },
            dismissButton = { TextButton(onClick = { rename = null }) { Text("取消") } })
    }
    del?.let { m ->
        ConfirmDialog("删除「${m.name}」？", confirm = "删除", danger = true, onDismiss = { del = null }) {
            scope.launch { espDo("presence.mi_del", jsonOf("id" to m.id)); live.load() }
        }
    }
}

@Composable
private fun MiAddDialog(existing: List<Esp.MiSensor>, onDismiss: () -> Unit, onDone: () -> Unit) {
    val scope = rememberCoroutineScope()
    var list by remember { mutableStateOf<List<org.json.JSONObject>?>(null) }
    var err by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf<String?>(null) }
    var asDoor by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        try { list = Router.get("presence.mi_cloud", timeoutMs = 25_000).objs("devices") } catch (e: Exception) { err = e.message }
    }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("从小米账号添加") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                SwitchRow("当大门门磁用", asDoor) { asDoor = it }
                err?.let { Text(it, color = RK.down, fontSize = 13.sp, modifier = Modifier.padding(vertical = 6.dp)) }
                if (list == null && err == null) Text("正在从小米账号里找…", color = RK.dim)
                list?.let { l -> if (l.isEmpty()) Text("小米账号里没找到门窗传感器", color = RK.dim) }
                list?.forEach { d ->
                    val did = d.str("did")
                    val model = d.str("model")
                    val mac = d.str("mac").uppercase()
                    val zigbee = model.startsWith("lumi.")
                    val added = mac.isNotEmpty() && existing.any { it.mac.uppercase() == mac }
                    Row(Modifier.fillMaxWidth().clickable(enabled = busy == null && !zigbee && !added) {
                        busy = did
                        err = null
                        scope.launch {
                            try {
                                val r = Router.get("presence.mi_add", jsonOf("did" to did, "name" to d.str("name"), "door" to asDoor), timeoutMs = 30_000)
                                Toasts.show(r.str("msg", "已添加「${d.str("name")}」，去开关一下门试试"))
                                onDone(); onDismiss()
                            } catch (e: Exception) { err = "「${d.str("name")}」：" + (e.message ?: "没添加成功") } finally { busy = null }
                        }
                    }.padding(vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            Text(d.str("name"), color = if (zigbee) RK.dim else androidx.compose.ui.graphics.Color.Unspecified)
                            Text(if (zigbee) "$model · 绿米 Zigbee 款，不发蓝牙，接不了" else model, fontSize = 11.sp, color = RK.dim)
                        }
                        Text(when { busy == did -> "添加中…"; added -> "已添加"; else -> "" }, fontSize = 12.sp, color = RK.dim)
                    }
                }
                Text("只支持蓝牙款（米家门窗传感器 2）。路由器会从小米云端拿它的解密钥交给 ESP32，以后不经过云端。", fontSize = 11.sp, color = RK.dim, modifier = Modifier.padding(top = 8.dp))
            }
        },
        confirmButton = { TextButton(onClick = onDismiss) { Text("关闭") } },
    )
}

// ================= 区域 =================

@Composable
fun PresenceZonesScreen() {
    val scope = rememberCoroutineScope()
    val live = rememberEspLive()
    var edit by remember { mutableStateOf<Pair<Int, Esp.Zone>?>(null) }   // 排第几 + 区域
    val e = live.esp
    LazyColumn(Modifier.fillMaxSize()) {
        item { BackBar("区域（分房间）") { IconButton(onClick = { edit = (e?.zones?.size ?: 0) to Esp.Zone(0, "", -40, -60, false) }) { Icon(Icons.Default.Add, "添加") } } }
        item {
            Section(footer = "只有一块 ESP32 时，靠信号强弱判断离板子多远：信号强（例如 -40 ~ -60）= 离板子近的房间，信号弱（-75 ~ -90）= 远的房间。每个区域在家庭 App 里有一个「xx有人」传感器。范围有重叠时，排在前面的优先。") {
                if (e == null) Text(live.err ?: "读取中…", color = RK.dim, modifier = Modifier.padding(vertical = 12.dp))
                else if (e.zones.isEmpty()) Text("还没有区域，点右上角 + 添加，例如：卧室 -40 ~ -62、客厅 -63 ~ -75、厨房 -76 ~ -88。", color = RK.dim, modifier = Modifier.padding(vertical = 12.dp))
                e?.zones?.forEachIndexed { i, z ->
                    if (i > 0) RowDivider()
                    LabelRow("${i + 1}. ${z.name}", sub = "${z.hi} ~ ${z.lo} dBm" + if (z.occ) " · 现在有人" else "", onClick = { edit = i to z }) {
                        if (z.occ) Text("有人", color = RK.up)
                    }
                }
            }
        }
        e?.let { esp ->
            item {
                Section("现在收到的信号（参考）") {
                    esp.devices.forEachIndexed { i, d ->
                        if (i > 0) RowDivider()
                        LabelRow((esp.person(d.person)?.name ?: "") + "的" + d.name, sub = esp.zone(d.zone)?.name?.let { "在$it" }) {
                            Text(if (d.age < 0) "没信号" else "${d.rssi} dBm", color = RK.accent)
                        }
                    }
                }
            }
        }
        item { Gap(30) }
    }
    edit?.let { (idx, z) ->
        var name by remember(z) { mutableStateOf(z.name) }
        var hi by remember(z) { mutableStateOf(z.hi.toString()) }
        var lo by remember(z) { mutableStateOf(z.lo.toString()) }
        var del by remember(z) { mutableStateOf(false) }
        val h = hi.toIntOrNull()
        val l = lo.toIntOrNull()
        AlertDialog(onDismissRequest = { edit = null }, title = { Text(if (z.id == 0) "添加区域" else "编辑「${z.name}」") },
            text = {
                Column {
                    OutlinedTextField(name, { name = it.take(20) }, label = { Text("名字") }, singleLine = true)
                    OutlinedTextField(hi, { hi = it.take(4) }, label = { Text("强的一端（离板子近），例如 -40") }, singleLine = true)
                    OutlinedTextField(lo, { lo = it.take(4) }, label = { Text("弱的一端（离板子远），例如 -62") }, singleLine = true)
                    if (z.id != 0) TextButton(onClick = { del = true }) { Text("删除这个区域", color = RK.down) }
                }
            },
            confirmButton = { TextButton(enabled = name.isNotBlank() && h != null && l != null && h > l, onClick = {
                edit = null
                scope.launch { espDo("presence.zone", jsonOf("id" to z.id, "name" to name.trim(), "hi" to h, "lo" to l, "index" to idx)); live.load() }
            }) { Text("保存") } },
            dismissButton = { TextButton(onClick = { edit = null }) { Text("取消") } })
        if (del) ConfirmDialog("删除「${z.name}」？", "自定义传感器里用到这个区域的条件也会一起删掉。", confirm = "删除", danger = true, onDismiss = { del = false }) {
            edit = null
            scope.launch { espDo("presence.zone_del", jsonOf("id" to z.id)); live.load() }
        }
    }
}

// ================= 自定义传感器 =================

@Composable
fun PresenceSensorsScreen() {
    val scope = rememberCoroutineScope()
    val live = rememberEspLive()
    var edit by remember { mutableStateOf<Esp.Sensor?>(null) }
    val e = live.esp
    LazyColumn(Modifier.fillMaxSize()) {
        item { BackBar("自定义传感器") { IconButton(onClick = { edit = Esp.Sensor(0, "", 0, 0, 0, false, emptyList(), 0, 10) }) { Icon(Icons.Default.Add, "添加") } } }
        item {
            Section(footer = "把几个条件组合起来，满足时传感器就「已触发」，在家庭 App 里是人体传感器。例如「手表不在家 + 手机在家 → 出门运动」。也可以设成「变化时触发一下」，在家庭 App 里是运动传感器，自动化选「检测到运动时」。") {
                if (e == null) Text(live.err ?: "读取中…", color = RK.dim, modifier = Modifier.padding(vertical = 12.dp))
                else if (e.sensors.isEmpty()) Text("还没有，点右上角 + 添加", color = RK.dim, modifier = Modifier.padding(vertical = 12.dp))
                e?.sensors?.forEachIndexed { i, s ->
                    if (i > 0) RowDivider()
                    val st = e.rulesView
                    LabelRow(s.name, sub = s.conds.joinToString(if (s.mode == 1) " 或 " else " 且 ") { st.describe(it) }, onClick = { edit = s }) {
                        Text(if (s.state) "已触发" else "未触发", color = if (s.state) RK.orange else RK.dim)
                    }
                }
            }
        }
        item { Gap(30) }
    }
    val esp = e
    edit?.let { s -> if (esp != null) SensorEditor(s, esp, onDismiss = { edit = null }) { scope.launch { live.load() } } }
}

@Composable
private fun SensorEditor(s: Esp.Sensor, e: Esp, onDismiss: () -> Unit, onDone: () -> Unit) {
    val scope = rememberCoroutineScope()
    var name by remember { mutableStateOf(s.name) }
    var mode by remember { mutableStateOf(s.mode) }
    var conds by remember { mutableStateOf(s.conds) }
    var onDelay by remember { mutableStateOf(s.onDelay.toString()) }
    var offDelay by remember { mutableStateOf(s.offDelay.toString()) }
    var trig by remember { mutableStateOf(s.trig) }
    var pulse by remember { mutableStateOf(s.pulse.toString()) }
    var addCond by remember { mutableStateOf(false) }
    var del by remember { mutableStateOf(false) }
    val st = e.rulesView
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(if (s.id == 0) "添加传感器" else "编辑「${s.name}」") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                OutlinedTextField(name, { name = it.take(24) }, label = { Text("名字") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                Text("条件", color = RK.dim, fontSize = 12.sp, modifier = Modifier.padding(top = 8.dp))
                conds.forEachIndexed { i, c ->
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(st.describe(c), modifier = Modifier.weight(1f))
                        IconButton(onClick = { conds = conds.filterIndexed { j, _ -> j != i } }) { Icon(Icons.Default.RemoveCircle, "删掉", tint = RK.down) }
                    }
                }
                if (conds.size < 6) TextButton(onClick = { addCond = true }) { Icon(Icons.Default.AddCircle, null); Text(" 添加条件") }
                if (conds.size > 1) Segmented(listOf("0" to "全部满足", "1" to "任一满足"), mode.toString()) { mode = it.toInt() }
                PickRow("触发方式", trig, listOf(0 to "条件满足期间一直触发", 1 to "变成满足时，触发一下", 2 to "变成不满足时，触发一下", 3 to "两种变化都触发一下")) { trig = it }
                if (trig == 0) {
                    OutlinedTextField(onDelay, { onDelay = it.filter { c -> c.isDigit() }.take(4) }, label = { Text("持续多久才触发（秒）") }, singleLine = true)
                    OutlinedTextField(offDelay, { offDelay = it.filter { c -> c.isDigit() }.take(4) }, label = { Text("不满足多久后恢复（秒）") }, singleLine = true)
                } else {
                    OutlinedTextField(pulse, { pulse = it.filter { c -> c.isDigit() }.take(3) }, label = { Text("触发一下持续（秒）") }, singleLine = true)
                }
                if (s.id != 0) TextButton(onClick = { del = true }) { Text("删除这个传感器", color = RK.down) }
            }
        },
        confirmButton = {
            TextButton(enabled = name.isNotBlank() && conds.isNotEmpty(), onClick = {
                scope.launch {
                    val body = jsonOf("id" to s.id, "name" to name.trim(), "mode" to mode, "on_delay" to (onDelay.toIntOrNull() ?: 0),
                        "off_delay" to (offDelay.toIntOrNull() ?: 0), "trig" to trig, "pulse" to (pulse.toIntOrNull() ?: 10))
                    body.put("conds", JSONArray(conds.map { it.toJson() }))
                    if (espDo("presence.sensor", body)) { onDone(); onDismiss() }
                }
            }) { Text("保存") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("取消") } },
    )
    if (addCond) CondDialog(st, allowSensor = false, onDismiss = { addCond = false }) { conds = conds + it }
    if (del) ConfirmDialog("删除「${s.name}」？", "家庭 App 里它也会消失，用到它的自动化要重新设。", confirm = "删除", danger = true, onDismiss = { del = false }) {
        scope.launch { if (espDo("presence.sensor_del", jsonOf("id" to s.id))) { onDone(); onDismiss() } }
    }
}

// ================= 到家 / 出门通知 =================

@Composable
fun PresenceNotifyScreen() {
    val scope = rememberCoroutineScope()
    var n by remember { mutableStateOf<org.json.JSONObject?>(null) }
    var channels by remember { mutableStateOf<List<Channel>>(emptyList()) }
    var err by remember { mutableStateOf<String?>(null) }
    var timeEdit by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(Unit) {
        try {
            val r = Router.get("presence.notify")
            n = r.obj("notify")
            channels = Channel.list(r)
        } catch (e: Exception) { err = e.message }
    }
    fun save(k: String, v: Any) {
        val cur = n ?: return
        val x = org.json.JSONObject(cur.toString()).put(k, v)
        n = x
        scope.launch {
            try {
                val body = org.json.JSONObject(x.toString()).put("save", true)
                n = Router.get("presence.notify", body).obj("notify") ?: x
            } catch (e: Exception) { Toasts.show(e.message ?: "保存失败") }
        }
    }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
        BackBar("到家 / 出门通知")
        err?.let { Section { Text(it, color = RK.down, modifier = Modifier.padding(vertical = 10.dp)) } }
        val c = n
        if (c != null) {
            Section {
                SwitchRow("推送通知", c.bool("on")) { save("on", it) }
                if (c.bool("on")) {
                    RowDivider(); SwitchRow("有人到家", c.bool("arrive")) { save("arrive", it) }
                    RowDivider(); SwitchRow("有人出门", c.bool("leave")) { save("leave", it) }
                    RowDivider(); SwitchRow("家里没人了", c.bool("nobody")) { save("nobody", it) }
                }
                RowDivider(); SwitchRow("到家时让小爱念「xx 回来了」", c.bool("speak_arrive")) { save("speak_arrive", it) }
                RowDivider(); SwitchRow("免打扰时段（不推送、不念）", c.bool("quiet")) { save("quiet", it) }
                if (c.bool("quiet")) {
                    LabelRow("从", onClick = { timeEdit = "quiet_from" }) { Text(c.str("quiet_from", "23:00"), color = RK.accent) }
                    LabelRow("到", onClick = { timeEdit = "quiet_to" }) { Text(c.str("quiet_to", "07:00"), color = RK.accent) }
                }
            }
            if (c.bool("on")) {
                val sel = c.strs("channels")
                Section("推送到") {
                    channels.forEachIndexed { i, ch ->
                        if (i > 0) RowDivider()
                        val on = sel.contains(ch.id)
                        LabelRow(ch.name, onClick = { save("channels", JSONArray(if (on) sel - ch.id else sel + ch.id)) }) {
                            if (on) Icon(Icons.Default.Check, null, tint = RK.accent)
                        }
                    }
                }
                Section {
                    LabelRow("发一条测试通知", onClick = { scope.launch { espDo("presence.notify_test", okMsg = "已发送测试通知") } }) { Text("发送", color = RK.accent) }
                }
            }
        } else if (err == null) Text("读取中…", color = RK.dim, modifier = Modifier.padding(20.dp))
        Gap(30)
    }
    timeEdit?.let { k ->
        TimePickDialog(n?.str(k) ?: "23:00", onDismiss = { timeEdit = null }) { t -> timeEdit = null; save(k, t) }
    }
}

// ================= 记录 =================

@Composable
fun PresenceLogScreen() {
    var events by remember { mutableStateOf<List<org.json.JSONObject>>(emptyList()) }
    var withDev by remember { mutableStateOf(false) }
    var err by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(withDev) {
        try { events = Router.get("presence.log", jsonOf("limit" to 200, "devices" to withDev)).objs("events"); err = null } catch (e: Exception) { err = e.message }
    }
    LazyColumn(Modifier.fillMaxSize()) {
        item { BackBar("记录") }
        item { Section { SwitchRow("也显示每台设备的变化", withDev) { withDev = it } } }
        err?.let { item { Text(it, color = RK.down, modifier = Modifier.padding(16.dp)) } }
        if (events.isEmpty() && err == null) item { Text("还没有记录。有人到家或出门会记在这里。", color = RK.dim, modifier = Modifier.padding(20.dp)) }
        items(events) { ev ->
            val icon = when (ev.str("kind")) { "arrive" -> "🏠"; "leave" -> "🚶"; "nobody" -> "🏚"; "dev" -> PFmt.typeIcon(ev.str("dev")); else -> "⚠️" }
            Row(Modifier.fillMaxWidth().padding(horizontal = 18.dp, vertical = 6.dp)) {
                Text(icon, fontSize = 18.sp, modifier = Modifier.padding(end = 10.dp))
                Column(Modifier.weight(1f)) {
                    Text(ev.str("text"), fontSize = 14.sp)
                    Text(ev.str("at"), fontSize = 11.sp, color = RK.dim)
                    ev.strOrNull("detail")?.takeIf { it.isNotEmpty() }?.let { Text(it, fontSize = 11.sp, color = RK.dim) }
                }
            }
        }
        item { Gap(30) }
    }
}

// ================= 固件升级 =================

/** App 里带的 ESP32 固件（编译时从仓库 firmware/ 复制进来） */
object BundledFirmware {
    val bytes: ByteArray? by lazy { runCatching { Router.app.assets.open("abo-presence.bin").use { it.readBytes() } }.getOrNull() }
    val version: String? by lazy {
        runCatching { Router.app.assets.open("abo-presence.version").bufferedReader().use { it.readText().trim() } }.getOrNull()
    }
}

@Composable
fun PresenceFirmwareScreen() {
    val scope = rememberCoroutineScope()
    val live = rememberEspLive(5000)
    var working by remember { mutableStateOf(false) }
    var step by remember { mutableStateOf("") }
    var progress by remember { mutableStateOf(0f) }
    var msg by remember { mutableStateOf<Pair<Boolean, String>?>(null) }
    var confirm by remember { mutableStateOf(false) }
    val cur = live.esp?.v
    val bv = BundledFirmware.version

    fun flash() {
        val data = BundledFirmware.bytes ?: return
        working = true
        msg = null
        scope.launch {
            val old = cur ?: ""
            try {
                val part = 900 * 1024
                var off = 0
                while (off < data.size) {
                    step = "传到路由器 ${off / 1024} KB / ${data.size / 1024} KB"
                    progress = off.toFloat() / data.size * 0.6f
                    val end = minOf(data.size, off + part)
                    val chunk = Base64.encodeToString(data.copyOfRange(off, end), Base64.NO_WRAP)
                    Router.lan("presence.ota_chunk", jsonOf("offset" to off, "data" to chunk), timeoutMs = 60_000)
                    off = end
                }
                step = "路由器正在写进 ESP32…"
                progress = 0.7f
                val sha = MessageDigest.getInstance("SHA-256").digest(data).joinToString("") { "%02x".format(it) }
                Router.lan("presence.ota_flash", jsonOf("sha256" to sha), timeoutMs = 180_000)
                step = "ESP32 重启中…"
                for (i in 0 until 30) {
                    progress = 0.75f + 0.25f * i / 30
                    delay(3000)
                    val st = runCatching { Esp.from(Router.get("presence.state", timeoutMs = 8_000)) }.getOrNull()
                    if (st != null && i > 2) {
                        live.esp = st
                        msg = true to (if (st.v == old) "ESP32 已重启，版本还是 v${st.v}（刷的是同一个版本）" else "升级好了：v$old → v${st.v}")
                        return@launch
                    }
                }
                msg = false to "固件已写入，但 1 分钟内没等到 ESP32 回来。看一下板子的灯。"
            } catch (e: Exception) {
                msg = false to (e.message ?: "升级失败")
            } finally {
                working = false
            }
        }
    }

    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
        BackBar("固件升级")
        Section(footer = "升级要连家里 Wi-Fi：App 把固件传给路由器，路由器再写进 ESP32。升级大约 1 分钟，期间家庭 App 里的配件会显示「未响应」。") {
            LabelRow("板子上的版本") { Text(cur?.let { "v$it" } ?: "—", color = RK.dim) }
            RowDivider()
            LabelRow("App 里带的版本") { Text(bv?.let { "v$it" } ?: "没有", color = RK.dim) }
            if (working) {
                Text(step, modifier = Modifier.padding(top = 10.dp))
                LinearProgressIndicator(progress = { progress }, modifier = Modifier.fillMaxWidth().padding(vertical = 10.dp))
            } else {
                BigButton(if (cur != null && bv != null && BundledRouter.newer(bv, cur)) "升级到 v$bv" else "重新刷 v${bv ?: "?"}",
                    enabled = BundledFirmware.bytes != null && cur != null) { confirm = true }
            }
            msg?.let { (ok, m) -> Text(m, color = if (ok) RK.up else RK.down, modifier = Modifier.padding(bottom = 10.dp)) }
        }
    }
    if (confirm) ConfirmDialog("刷入固件 v$bv？", "升级大约 1 分钟，期间家庭 App 里的配件会显示「未响应」。", confirm = "升级", onDismiss = { confirm = false }) { flash() }
}
