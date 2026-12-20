package com.hmb269.routerkeeper

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.AddCircle
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.RemoveCircle
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.InputChip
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
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun RuleEditor(initial: Rule) {
    val nav = LocalNav.current
    val scope = rememberCoroutineScope()
    var r by remember { mutableStateOf(initial) }
    var lists by remember { mutableStateOf(RuleLists()) }
    var loading by remember { mutableStateOf(true) }
    var saving by remember { mutableStateOf(false) }
    var err by remember { mutableStateOf<String?>(null) }
    var byDate by remember { mutableStateOf(initial.dates.isNotEmpty()) }
    var timeEdit by remember { mutableStateOf<Int?>(null) }      // 改第几个时间；-1 = 新加
    var dateDialog by remember { mutableStateOf(false) }
    var winEdit by remember { mutableStateOf<String?>(null) }     // "from" / "to"
    var condDialog by remember { mutableStateOf(false) }
    var stepEdit by remember { mutableStateOf<Pair<Int, RuleStep>?>(null) }   // 第几个（-1 = 新加）
    val isNew = initial.id.isEmpty()
    val st = lists.presence

    LaunchedEffect(Unit) {
        lists = loadRuleLists()
        loading = false
    }

    fun save() {
        var x = r
        if (x.isEvent) {
            x = x.copy(times = emptyList(), cloud = false, dates = emptyList())
        } else {
            if (x.times.isEmpty()) { err = "至少要一个时间"; return }
            x = x.copy(times = x.times.distinct().sorted())
            if (byDate) {
                if (x.dates.isEmpty()) { err = "选至少一个日期"; return }
                x = x.copy(days = listOf(1, 2, 3, 4, 5, 6, 7), dates = x.dates.distinct().sorted())
            } else {
                x = x.copy(dates = emptyList())
            }
        }
        if (x.name.isBlank()) { err = "名字不能为空"; return }
        saving = true
        err = null
        scope.launch {
            try {
                val saved = Rule.from(Router.get("rules.save", jsonOf("rule" to x.toJson())).optJSONObject("rule") ?: x.toJson())
                if (x.dates.isNotEmpty() && saved.dates.isEmpty()) {
                    r = saved
                    err = "路由器端版本太旧，不认「指定日期」，现在会按星期每天执行！先连家里 Wi-Fi 打开 App 让路由器自动更新（或「设置 → 路由器端」点更新），再回来保存一次。"
                } else {
                    Toasts.show("已保存「${saved.name}」")
                    nav.pop()
                }
            } catch (e: Exception) {
                err = e.message
            } finally {
                saving = false
            }
        }
    }

    Column(Modifier.fillMaxSize()) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 4.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            IconButton(onClick = { nav.pop() }) { Icon(Icons.Default.Close, "取消") }
            Text(if (isNew) "新建规则" else "编辑规则", fontSize = 20.sp, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
            if (saving) CircularProgressIndicator(Modifier.padding(12.dp)) else
                IconButton(onClick = { save() }, enabled = r.name.isNotBlank()) { Icon(Icons.Default.Check, "保存") }
        }
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
            err?.let { e -> Section { Text(e, color = RK.down, modifier = Modifier.padding(vertical = 10.dp)) } }

            Section(footer = if (r.isEvent) "事情一发生就做：有人到家 / 出门、家里没人了、传感器触发、虚拟开关被打开、按钮被按……" else null) {
                OutlinedTextField(r.name, { r = r.copy(name = it.take(30)) }, label = { Text(if (r.isEvent) "名字，比如「到家开灯」" else "名字，比如「早安提醒」") },
                    singleLine = true, modifier = Modifier.fillMaxWidth().padding(vertical = 6.dp))
                Segmented(listOf("time" to "到点", "event" to "当……时"), r.trigger) { r = r.copy(trigger = it) }
            }

            if (!r.isEvent) {
                Section("什么时候", footer = if (byDate) "只在选中的那几天执行，每天按上面的时间点各执行一次。比如选 25、26、27 号，时间 08:00 和 16:00，一共发 6 次。日子都过了以后这条规则就不会再执行。"
                    else if (r.times.size > 1) "每个时间点都会执行一次。" else null) {
                    r.times.forEachIndexed { i, t ->
                        LabelRow(if (r.times.size > 1) "时间 ${i + 1}" else "时间", onClick = { timeEdit = i }) {
                            Text(t, fontSize = 22.sp, fontWeight = FontWeight.Bold, color = RK.accent)
                            if (r.times.size > 1) {
                                IconButton(onClick = { r = r.copy(times = r.times.filterIndexed { j, _ -> j != i }) }) {
                                    Icon(Icons.Default.RemoveCircle, "删掉", tint = RK.down)
                                }
                            }
                        }
                        RowDivider()
                    }
                    if (r.times.size < 12) {
                        LabelRow("再加一个时间", onClick = { timeEdit = -1 }) { Icon(Icons.Default.AddCircle, null, tint = RK.accent) }
                        RowDivider()
                    }
                    Segmented(
                        listOf("all" to "每天", "work" to "工作日", "weekend" to "周末", "custom" to "自定义", "dates" to "指定日期"),
                        if (byDate) "dates" else Weekday.preset(r.days),
                    ) { v ->
                        if (v == "dates") byDate = true else {
                            byDate = false
                            Weekday.daysFor(v)?.let { r = r.copy(days = it) }
                        }
                    }
                    if (byDate) {
                        FlowRow(Modifier.fillMaxWidth().padding(vertical = 6.dp)) {
                            r.dates.sorted().forEach { d ->
                                InputChip(selected = true, onClick = { r = r.copy(dates = r.dates - d) },
                                    label = { Text(Rule.datesText(listOf(d))) },
                                    trailingIcon = { Icon(Icons.Default.Close, "去掉", Modifier.padding(start = 2.dp)) },
                                    modifier = Modifier.padding(end = 6.dp))
                            }
                        }
                        LabelRow("加日期", sub = if (r.dates.isEmpty()) "还没选" else "已选：" + r.datesText, onClick = { dateDialog = true }) {
                            Icon(Icons.Default.AddCircle, null, tint = RK.accent)
                        }
                    } else {
                        WeekdayChips(r.days) { r = r.copy(days = it) }
                    }
                }
                if (st != null || r.conds.isNotEmpty()) CondsSection(r, st, onChange = { r = r.copy(conds = it) }, onAdd = { condDialog = true })
            } else {
                EventSections(r, st, onChange = { r = it }, onWin = { winEdit = it }, onAddCond = { condDialog = true })
            }

            // 做什么
            Section("做什么", footer = when (r.action) {
                "speak" -> "到点让小爱音箱念这句话。「照样念」= 不管厨房有没有人都念；「有人才念」= 没人就不念。音箱在路由器上，云端兜底替不了。"
                "cooker" -> "到点检查这一顿（早餐 / 午饭 / 晚饭）有没有煮：没煮就推送提醒，煮了或正在煮就不打扰。只读，不会控制电饭锅。时间要设在某一顿的时段里，比如午饭设 11:00。"
                "task" -> "任务自己会推送的内容照常发到它自己设置的渠道，这里不用管。"
                else -> null
            }) {
                Segmented(listOf("message" to "发消息", "task" to "跑任务", "cooker" to "电饭锅", "speak" to "音箱", "virtual" to "虚拟"), r.action) {
                    r = r.copy(action = it)
                }
                when (r.action) {
                    "message" -> {
                        OutlinedTextField(r.title, { r = r.copy(title = it) }, label = { Text("标题（可不填）") }, singleLine = true,
                            modifier = Modifier.fillMaxWidth().padding(vertical = 6.dp))
                        VarTextField(r.content, { r = r.copy(content = it) }, "消息内容")
                    }
                    "speak" -> {
                        VarTextField(r.content, { r = r.copy(content = it) }, "音箱要念的话", minLines = 2)
                        PickRow("口音", r.speakLang, listOf("" to "默认", "普通话" to "普通话", "粤语" to "粤语")) { r = r.copy(speakLang = it) }
                        PickRow("没人的时候", r.speakSensor, listOf("" to "按音箱设置", "off" to "照样念", "on" to "有人才念")) { r = r.copy(speakSensor = it) }
                    }
                    "virtual" -> VirtualPickers(r.vid, r.vop, st) { v, o -> r = r.copy(vid = v, vop = o) }
                    "cooker" -> {
                        val names = lists.channels.filter { it.id.startsWith("wecom:") }.map { it.id.removePrefix("wecom:") }
                        PickRow("提醒发给", r.cookerTo, listOf("" to "电饭锅默认", "全部" to "全部") + names.map { it to it }) { r = r.copy(cookerTo = it) }
                    }
                    else -> {
                        val opts = listOf("" to "请选择") + lists.tasks.filter { it.isScript }.map { it.name to "📜 " + it.displayName } +
                            lists.tasks.filter { !it.isScript }.map { it.name to it.displayName }
                        PickRow("任务", r.task, opts) { r = r.copy(task = it) }
                    }
                }
            }

            // 接着做
            Section("接着做（可选）", footer = "上面的动作做完，按顺序接着做这些。比如：打开「回家模式」→ 音箱念「欢迎回家」→ 推送到企业微信。点一项修改。") {
                r.then.forEachIndexed { i, s ->
                    LabelRow("${i + 2}. " + RuleText.step(s, st, lists.channels, lists.tasks), onClick = { stepEdit = i to s }) {
                        IconButton(onClick = { r = r.copy(then = r.then.filterIndexed { j, _ -> j != i }) }) {
                            Icon(Icons.Default.RemoveCircle, "删掉", tint = RK.down)
                        }
                    }
                    RowDivider()
                }
                if (r.then.size < 8) {
                    LabelRow("再加一个动作", onClick = { stepEdit = -1 to RuleStep() }) { Icon(Icons.Default.AddCircle, null, tint = RK.accent) }
                }
            }

            if (r.action == "task") {
                Section("额外提醒（可选）", footer = "云端没法替路由器跑任务，只能在路由器断电、断网没运行时发一条「没执行」提醒。需要先在苹果版「设置 → 云端兜底」里配好。") {
                    SwitchRow("跑完再推一条「成功 / 失败」", r.notifyResult) { r = r.copy(notifyResult = it) }
                    if (!r.isEvent) {
                        RowDivider()
                        SwitchRow("路由器没按时运行时，云端提醒我", r.cloud) { r = r.copy(cloud = it) }
                        if (r.cloud) StepperRow("超过几分钟没运行就提醒", "${r.cloudDelay} 分钟",
                            { r = r.copy(cloudDelay = (r.cloudDelay - 1).coerceAtLeast(2)) }, { r = r.copy(cloudDelay = (r.cloudDelay + 1).coerceAtMost(60)) })
                    }
                }
            }

            if (r.action == "message" || (r.action == "task" && (r.notifyResult || r.cloud))) {
                Section(if (r.action == "task") "没执行 / 失败时通知谁" else "推送到", footer = if (r.action == "task") "这里只发运行情况（没执行、成功 / 失败），不是提醒内容；提醒内容由脚本自己推，在脚本里设发给谁。" else "可以多选。Webhook 在「提醒」页右上角菜单 →「推送渠道」里添加。") {
                    if (lists.channels.isEmpty()) Text(if (loading) "正在读取推送渠道…" else "没读到推送渠道", color = RK.dim, modifier = Modifier.padding(vertical = 12.dp))
                    lists.channels.forEachIndexed { i, c ->
                        if (i > 0) RowDivider()
                        val on = r.channels.contains(c.id)
                        LabelRow(c.name, sub = if (c.isWebhook) WebhookKind.of(c.kind).title else "企业微信应用",
                            onClick = { r = r.copy(channels = if (on) r.channels - c.id else r.channels + c.id) }) {
                            if (on) Icon(Icons.Default.Check, null, tint = RK.accent)
                        }
                    }
                }
            }

            if (r.action == "message" && !r.isEvent) {
                Section(footer = "路由器到点没发出去（断电、断网）时，由 Cloudflare 把没发成功的渠道补发一遍。需要先配好云端兜底。「指定日期」的规则要云端 Worker 新版才有兜底。") {
                    SwitchRow("云端兜底", r.cloud) { r = r.copy(cloud = it) }
                    if (r.cloud) StepperRow("没发出去的话，几分钟后补发", "${r.cloudDelay} 分钟",
                        { r = r.copy(cloudDelay = (r.cloudDelay - 1).coerceAtLeast(2)) }, { r = r.copy(cloudDelay = (r.cloudDelay + 1).coerceAtMost(60)) })
                }
            }

            r.lastRun?.let { lr ->
                Section("上次执行") {
                    Text(lr, modifier = Modifier.padding(top = 8.dp))
                    r.lastMsg?.takeIf { it.isNotEmpty() }?.let { Text(it, fontSize = 12.sp, color = if (r.lastOk == true) RK.up else RK.down, modifier = Modifier.padding(bottom = 8.dp)) }
                }
            }
            Gap(40)
        }
    }

    // ---------- 弹窗 ----------
    timeEdit?.let { i ->
        val init = if (i >= 0) r.times.getOrElse(i) { "06:30" } else (r.times.lastOrNull()?.let { plusHour(it) } ?: "06:30")
        TimePickDialog(init, onDismiss = { timeEdit = null }) { t ->
            r = r.copy(times = if (i >= 0) r.times.mapIndexed { j, x -> if (j == i) t else x } else r.times + t)
            timeEdit = null
        }
    }
    if (dateDialog) {
        DatePickDialog(onDismiss = { dateDialog = false }) { d ->
            if (!r.dates.contains(d)) r = r.copy(dates = (r.dates + d).sorted())
            Toasts.show("已加上 " + Rule.datesText(listOf(d)) + "，可以接着选，选完点「完成」")
        }
    }
    winEdit?.let { w ->
        TimePickDialog(if (w == "from") r.winFrom.ifEmpty { "18:00" } else r.winTo.ifEmpty { "23:00" }, onDismiss = { winEdit = null }) { t ->
            r = if (w == "from") r.copy(winFrom = t) else r.copy(winTo = t)
            winEdit = null
        }
    }
    if (condDialog && st != null) {
        CondDialog(st, allowSensor = r.isEvent || true, onDismiss = { condDialog = false }) { c -> r = r.copy(conds = r.conds + c) }
    }
    stepEdit?.let { (i, s) ->
        StepDialog(s, lists, onDismiss = { stepEdit = null }) { saved ->
            r = r.copy(then = if (i >= 0) r.then.mapIndexed { j, x -> if (j == i) saved else x } else r.then + saved)
            stepEdit = null
        }
    }
}

private fun plusHour(t: String): String {
    val p = t.split(":").mapNotNull { it.toIntOrNull() }
    if (p.size != 2) return "06:30"
    return String.format("%02d:%02d", (p[0] + 1) % 24, p[1])
}

/** 事件规则：当……时 / 哪几天什么时间段 / 条件 / 时机 */
@Composable
private fun EventSections(r: Rule, st: PresenceState?, onChange: (Rule) -> Unit, onWin: (String) -> Unit, onAddCond: () -> Unit) {
    Section("当……时", footer = if (st == null) "读不到在家检测（ESP32）。事件规则靠它发现「谁到家了」「开关被按了」这些事。" else "现在是：当" + RuleText.event(r, st)) {
        PickRow("事件", r.event.type, RuleText.eventNames) { t ->
            var e = r.event.copy(type = t)
            e = when (t) {
                "sensor_on", "sensor_off" -> e.copy(target = st?.sensors?.firstOrNull()?.id ?: 0)
                "virtual_on", "virtual_off" -> e.copy(target = st?.switches?.firstOrNull()?.id ?: 0)
                "button" -> e.copy(target = st?.buttons?.firstOrNull()?.id ?: 0)
                "device_zone" -> e.copy(target = if (st?.device(e.target) != null) e.target else 0)
                else -> e.copy(target = 0)
            }
            e = if (t in listOf("zone_on", "zone_off", "device_zone")) {
                if (st?.zone(e.zone) == null) e.copy(zone = st?.zones?.firstOrNull()?.id ?: 0) else e
            } else e.copy(zone = 0)
            onChange(r.copy(event = e))
        }
        val ev = r.event
        when (ev.type) {
            "arrive", "leave" -> PickRow("谁", ev.target, listOf(0 to "任何人") + (st?.people ?: emptyList()).map { it.id to it.name }) {
                onChange(r.copy(event = ev.copy(target = it)))
            }
            "sensor_on", "sensor_off" -> PickRow("传感器", ev.target, listOf(0 to "请选择") + (st?.sensors ?: emptyList()).map { it.id to it.name }) {
                onChange(r.copy(event = ev.copy(target = it)))
            }
            "zone_on", "zone_off" -> PickRow("区域", ev.zone, listOf(0 to "请选择") + (st?.zones ?: emptyList()).map { it.id to it.name }) {
                onChange(r.copy(event = ev.copy(zone = it)))
            }
            "device_zone" -> {
                PickRow("设备", ev.target, listOf(0 to "任意设备") + (st?.devices ?: emptyList()).map { it.id to st!!.fullName(it) }) {
                    onChange(r.copy(event = ev.copy(target = it)))
                }
                PickRow("区域", ev.zone, listOf(0 to "请选择") + (st?.zones ?: emptyList()).map { it.id to it.name }) {
                    onChange(r.copy(event = ev.copy(zone = it)))
                }
            }
            "virtual_on", "virtual_off" -> PickRow("虚拟设备", ev.target, listOf(0 to "请选择") + (st?.switches ?: emptyList()).map { it.id to it.name }) {
                onChange(r.copy(event = ev.copy(target = it)))
            }
            "button" -> {
                PickRow("按钮", ev.target, listOf(0 to "请选择") + (st?.buttons ?: emptyList()).map { it.id to it.name }) {
                    onChange(r.copy(event = ev.copy(target = it)))
                }
                Segmented(RuleText.pressNames, ev.press) { onChange(r.copy(event = ev.copy(press = it))) }
            }
        }
    }
    val useWindow = r.winFrom.isNotEmpty()
    Section("哪几天、什么时间段", footer = if (useWindow) "可以跨零点，比如 22:00 到 07:00。" else "不限时间段：任何时候发生都算。") {
        WeekdayChips(r.days) { onChange(r.copy(days = it)) }
        SwitchRow("只在某段时间", useWindow) { on ->
            onChange(if (on) r.copy(winFrom = "18:00", winTo = "23:00") else r.copy(winFrom = "", winTo = ""))
        }
        if (useWindow) {
            LabelRow("从", onClick = { onWin("from") }) { Text(r.winFrom, color = RK.accent, fontSize = 18.sp) }
            LabelRow("到", onClick = { onWin("to") }) { Text(r.winTo, color = RK.accent, fontSize = 18.sp) }
        }
    }
    CondsSection(r, st, onChange = { onChange(r.copy(conds = it)) }, onAdd = onAddCond)
    Section("时机", footer = "「等多久再做」：比如到家 2 分钟后再念，等的这段时间结束后会重新检查条件。「多久内不重复」：防止进进出出时一直触发。") {
        StepperRow("等多久再做", if (r.delay == 0) "马上" else RuleText.seconds(r.delay),
            { onChange(r.copy(delay = (r.delay - if (r.delay <= 60) 5 else 30).coerceAtLeast(0))) },
            { onChange(r.copy(delay = (r.delay + if (r.delay < 60) 5 else 30).coerceAtMost(3600))) })
        StepperRow("多久内不重复", if (r.cooldown == 0) "不限" else RuleText.seconds(r.cooldown),
            { onChange(r.copy(cooldown = (r.cooldown - if (r.cooldown <= 300) 30 else 300).coerceAtLeast(0))) },
            { onChange(r.copy(cooldown = (r.cooldown + if (r.cooldown < 300) 30 else 300).coerceAtMost(86400))) })
    }
}

@Composable
private fun CondsSection(r: Rule, st: PresenceState?, onChange: (List<Cond>) -> Unit, onAdd: () -> Unit) {
    Section("条件（可选，都满足才做）", footer = if (r.isEvent) "事情发生时再看一眼这些条件，都满足才做。" else "到点时看一眼这些条件，不满足这次就不做，比如「有人在家才播报」。") {
        r.conds.forEachIndexed { i, c ->
            LabelRow((if (i == 0) "要 " else "并且 ") + (st?.describe(c) ?: "条件 ${i + 1}")) {
                IconButton(onClick = { onChange(r.conds.filterIndexed { j, _ -> j != i }) }) { Icon(Icons.Default.RemoveCircle, "删掉", tint = RK.down) }
            }
            RowDivider()
        }
        if (r.conds.size < 8) {
            LabelRow("添加条件", sub = if (st == null) "读不到在家检测（ESP32）" else null, onClick = if (st != null) onAdd else null) {
                Icon(Icons.Default.AddCircle, null, tint = if (st != null) RK.accent else RK.dim)
            }
        }
    }
}

@Composable
fun VirtualPickers(vid: Int, vop: String, st: PresenceState?, onChange: (Int, String) -> Unit) {
    val list = st?.virtual ?: emptyList()
    if (list.isEmpty()) {
        Text(if (st == null) "读不到在家检测（ESP32）" else "还没有虚拟设备，先在苹果版「在家 → 进阶 → 虚拟设备」里建", color = RK.dim, modifier = Modifier.padding(vertical = 12.dp))
        return
    }
    val isButton = list.firstOrNull { it.id == vid }?.type == "button"
    PickRow("虚拟设备", vid, listOf(0 to "请选择") + list.map { it.id to it.name }) { v ->
        val b = list.firstOrNull { it.id == v }?.type == "button"
        val op = if (b && vop !in listOf("single", "double", "long")) "single" else if (!b && vop !in listOf("on", "off", "toggle")) "on" else vop
        onChange(v, op)
    }
    Segmented(if (isButton) listOf("single" to "单击", "double" to "双击", "long" to "长按") else listOf("on" to "打开", "off" to "关掉", "toggle" to "切换"), vop) {
        onChange(vid, it)
    }
}

/** 添加条件 */
@Composable
fun CondDialog(st: PresenceState, allowSensor: Boolean, onDismiss: () -> Unit, onAdd: (Cond) -> Unit) {
    var kind by remember { mutableStateOf(5) }
    var target by remember { mutableStateOf(0) }
    var zone by remember { mutableStateOf(0) }
    var neg by remember { mutableStateOf(false) }
    val kinds = buildList {
        add(5 to "家里有没有人"); add(2 to "某个人在不在家"); add(1 to "某台设备在不在家"); add(4 to "某个人在不在某区域")
        add(3 to "某台设备在不在某区域"); add(6 to "某区域有没有人")
        if (st.switches.isNotEmpty()) add(7 to "某个虚拟设备开没开")
        if (allowSensor && st.sensors.isNotEmpty()) add(8 to "某个自定义传感器触发没")
        add(9 to "日出日落（天亮着 / 天黑了）")
    }
    val needsDevice = kind == 1 || kind == 3
    val needsPerson = kind == 2 || kind == 4
    val needsZone = kind == 3 || kind == 4 || kind == 6
    val c = if (kind == 9) Cond(9, 0, 0, neg, 0, 0) else Cond(kind, target, zone, neg)
    val valid = (!needsDevice || st.device(target) != null) && (!needsPerson || st.person(target) != null) && (!needsZone || st.zone(zone) != null) &&
        (kind != 7 || st.switches.any { it.id == target }) && (kind != 8 || st.sensors.any { it.id == target })
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("添加条件") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                PickRow("看什么", kind, kinds) { kind = it; target = 0; zone = 0 }
                if (needsDevice) PickRow("设备", target, listOf(0 to "请选择") + st.devices.map { it.id to st.fullName(it) }) { target = it }
                if (needsPerson) PickRow("成员", target, listOf(0 to "请选择") + st.people.map { it.id to it.name }) { target = it }
                if (kind == 7) PickRow("虚拟设备", target, listOf(0 to "请选择") + st.switches.map { it.id to it.name }) { target = it }
                if (kind == 8) PickRow("传感器", target, listOf(0 to "请选择") + st.sensors.map { it.id to it.name }) { target = it }
                if (needsZone) PickRow("区域", zone, listOf(0 to "请选择") + st.zones.map { it.id to it.name }) { zone = it }
                SwitchRow(when (kind) {
                    9 -> "反过来（天黑了）"
                    7 -> "反过来（关着）"
                    8 -> "反过来（没触发）"
                    5, 6 -> "反过来（没人）"
                    else -> "反过来（不在）"
                }, neg) { neg = it }
                Text("要：" + st.describe(c), color = RK.accent, modifier = Modifier.padding(top = 8.dp))
            }
        },
        confirmButton = { TextButton(onClick = { onAdd(c); onDismiss() }, enabled = valid) { Text("加上") } },
        dismissButton = { TextButton(onClick = onDismiss) { Text("取消") } },
    )
}

/** 「接着做」的一个动作 */
@Composable
private fun StepDialog(initial: RuleStep, lists: RuleLists, onDismiss: () -> Unit, onSave: (RuleStep) -> Unit) {
    var s by remember { mutableStateOf(initial) }
    val st = lists.presence
    val valid = when (s.action) {
        "message" -> s.content.isNotBlank() && s.channels.isNotEmpty()
        "speak" -> s.content.isNotBlank()
        "task" -> s.task.isNotEmpty()
        "virtual" -> s.vid != 0
        else -> true
    }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("接着做") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                PickRow("动作", s.action, listOf("speak" to "音箱念", "message" to "发消息", "virtual" to "虚拟设备", "task" to "跑任务")) { s = s.copy(action = it) }
                when (s.action) {
                    "speak" -> {
                        VarTextField(s.content, { s = s.copy(content = it) }, "音箱要念的话", minLines = 2)
                        PickRow("口音", s.speakLang, listOf("" to "默认", "普通话" to "普通话", "粤语" to "粤语")) { s = s.copy(speakLang = it) }
                        PickRow("没人的时候", s.speakSensor, listOf("" to "按音箱设置", "off" to "照样念", "on" to "有人才念")) { s = s.copy(speakSensor = it) }
                    }
                    "message" -> {
                        OutlinedTextField(s.title, { s = s.copy(title = it) }, label = { Text("标题（可不填）") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                        VarTextField(s.content, { s = s.copy(content = it) }, "消息内容", minLines = 2)
                        Text("推送到", color = RK.dim, fontSize = 12.sp, modifier = Modifier.padding(top = 6.dp))
                        lists.channels.forEach { c ->
                            val on = s.channels.contains(c.id)
                            Row(Modifier.fillMaxWidth().clickable { s = s.copy(channels = if (on) s.channels - c.id else s.channels + c.id) }.padding(vertical = 8.dp),
                                verticalAlignment = Alignment.CenterVertically) {
                                Text(c.name, modifier = Modifier.weight(1f))
                                if (on) Icon(Icons.Default.Check, null, tint = RK.accent)
                            }
                        }
                    }
                    "virtual" -> VirtualPickers(s.vid, s.vop, st) { v, o -> s = s.copy(vid = v, vop = o) }
                    "task" -> PickRow("任务", s.task, listOf("" to "请选择") + lists.tasks.map { it.name to it.displayName }) { s = s.copy(task = it) }
                }
            }
        },
        confirmButton = { TextButton(onClick = { onSave(s) }, enabled = valid) { Text("好") } },
        dismissButton = { TextButton(onClick = onDismiss) { Text("取消") } },
    )
}
