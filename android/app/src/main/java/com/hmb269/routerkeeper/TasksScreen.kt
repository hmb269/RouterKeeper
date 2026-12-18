package com.hmb269.routerkeeper

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Description
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Router
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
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

/** 没连上时显示 */
@Composable
fun GateCard() {
    val status by Router.status.collectAsState()
    Section(footer = "在外面走 MQTT（EMQX），在家里有些操作走内网。") {
        Gap(8)
        val (title, sub) = when (val s = status) {
            ConnStatus.Connecting -> "正在连接…" to "连 ${Router.settings.value.host}"
            is ConnStatus.Failed -> "没连上" to s.msg
            else -> if (Router.isConfigured) "未连接" to "点下面重新连接" else "还没设置" to "先到「设置」里填服务器地址和令牌，或者粘贴苹果版复制的连接设置"
        }
        Text(title, fontSize = 20.sp, fontWeight = FontWeight.Bold)
        Text(sub, color = RK.dim, fontSize = 13.sp)
        if (Router.isConfigured) BigButton("重新连接", enabled = status != ConnStatus.Connecting) { Router.reconnect() }
        Gap(4)
    }
}

/** 标题栏：返回 + 标题 */
@Composable
fun BackBar(title: String, trailing: @Composable () -> Unit = {}) {
    val nav = LocalNav.current
    Row(Modifier.fillMaxWidth().padding(horizontal = 4.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        IconButton(onClick = { nav.pop() }) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "返回") }
        Text(title, fontSize = 20.sp, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
        trailing()
    }
}

fun shortTime(s: String?): String {
    if (s == null) return ""
    // "2026-12-16 08:00:01" → "12-16 08:00"
    return if (s.length >= 16) s.substring(5, 16) else s
}

@Composable
fun TasksScreen() {
    val status by Router.status.collectAsState()
    val gen by Router.generation.collectAsState()
    val nav = LocalNav.current
    val scope = rememberCoroutineScope()
    var tasks by remember { mutableStateOf<List<TaskItem>>(emptyList()) }
    var info by remember { mutableStateOf<PingInfo?>(null) }
    var confirm by remember { mutableStateOf<TaskItem?>(null) }

    suspend fun loadTasks() {
        try { tasks = TaskItem.list(Router.get("tasks.list")) } catch (e: Exception) { Toasts.show(e.message ?: "读不到任务") }
    }

    LaunchedEffect(gen, status) {
        if (status != ConnStatus.Connected) return@LaunchedEffect
        info = runCatching { PingInfo.from(Router.get("ping")) }.getOrNull()
        loadTasks()
        while (true) {
            delay(3000)
            if (tasks.any { it.running }) loadTasks()
        }
    }

    val builtin = tasks.filter { !it.isScript }
    val subtitle = if (status != ConnStatus.Connected) "未连接" else info?.let { "TR3000 · ${it.weekday} ${it.time.takeLast(8).take(5)}" } ?: "TR3000"

    LazyColumn(Modifier.fillMaxSize()) {
        item {
            PageHeader("路由管家", subtitle) {
                if (status == ConnStatus.Connected) {
                    IconButton(onClick = { nav.push(Page.Log) }) { Icon(Icons.Default.Description, "日志") }
                    IconButton(onClick = { scope.launch { info = runCatching { PingInfo.from(Router.get("ping")) }.getOrNull(); loadTasks() } }) {
                        Icon(Icons.Default.Refresh, "刷新")
                    }
                }
            }
        }
        if (status != ConnStatus.Connected) {
            item { GateCard() }
        } else {
            info?.let { i -> item { RouterHero(i) } }
            item { PresenceCardSmall() }
            item { SpeakerCard() }
            item { CookerCard() }
            item {
                Section("看板和空气") {
                    NavRow("家庭看板", "iPad / 手机看板的地址、主题、内容") { nav.push(Page.Board) }
                    RowDivider()
                    NavRow("空气", "读数、历史曲线、超标规则、推送") { nav.push(Page.Air) }
                }
            }
            items(builtin.chunked(2)) { row ->
                Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    row.forEach { t ->
                        TaskCard(t, Modifier.weight(1f), onOpen = { nav.push(Page.TaskDetail(t)) }, onRun = { confirm = t })
                    }
                    if (row.size == 1) Spacer(Modifier.weight(1f))
                }
            }
            item {
                Text("点 ▶ 直接运行；点卡片看详情。自己写的脚本在「脚本」页。", fontSize = 12.sp, color = RK.dim,
                    modifier = Modifier.padding(horizontal = 22.dp, vertical = 8.dp))
            }
        }
        item { Gap(24) }
    }

    confirm?.let { t ->
        ConfirmDialog("运行「${t.displayName}」？", confirm = "运行", onDismiss = { confirm = null }) {
            scope.launch {
                try { Toasts.show(Router.get("tasks.run", jsonOf("name" to t.name)).str("msg", "已开始")) } catch (e: Exception) { Toasts.show(e.message ?: "运行失败") }
                loadTasks()
            }
        }
    }
}

@Composable
fun RouterHero(info: PingInfo) {
    val uptime = info.uptimeH?.let { if (it >= 48) String.format("%.0f 天", it / 24) else String.format("%.1f 时", it) } ?: "—"
    val mem = info.memFreeMb?.let { "$it MB" } ?: "—"
    val load1 = info.load.split(" ").firstOrNull() ?: info.load
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp).clip(RoundedCornerShape(26.dp)).background(RK.card).padding(18.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(50.dp).clip(RoundedCornerShape(14.dp)).background(RK.accent), contentAlignment = Alignment.Center) {
                Icon(Icons.Default.Router, null, tint = Color(0xFF1B1430), modifier = Modifier.size(30.dp))
            }
            Column(Modifier.weight(1f).padding(start = 14.dp)) {
                Text("TR3000", fontSize = 24.sp, fontWeight = FontWeight.Bold)
                Text("ImmortalWrt · 路由管家 v${info.version}", fontSize = 12.sp, color = RK.dim)
            }
            Row(Modifier.clip(RoundedCornerShape(50)).background(RK.up.copy(alpha = 0.15f)).padding(horizontal = 10.dp, vertical = 4.dp),
                verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.size(7.dp).clip(CircleShape).background(RK.up))
                Text(" 在线", fontSize = 12.sp, color = RK.up, fontWeight = FontWeight.SemiBold)
            }
        }
        Gap(14)
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Chip("已运行", uptime, Color(0xFF6BDBFF), Modifier.weight(1f))
            Chip("负载", load1, Color(0xFFFF9E59), Modifier.weight(1f))
            Chip("可用内存", mem, Color(0xFFB38CFF), Modifier.weight(1f))
        }
        if (!(info.zone.contains("Shanghai") || info.zone.contains("CST"))) {
            Text("⚠️ 路由器时区不是北京时间，定时规则会按路由器的时间执行", color = RK.orange, fontSize = 12.sp, modifier = Modifier.padding(top = 10.dp))
        }
    }
}

@Composable
private fun Chip(label: String, value: String, color: Color, modifier: Modifier) {
    Column(modifier.clip(RoundedCornerShape(14.dp)).background(color.copy(alpha = 0.12f)).padding(10.dp)) {
        Text(label, fontSize = 11.sp, color = RK.dim)
        Text(value, fontSize = 16.sp, fontWeight = FontWeight.Bold, color = color)
    }
}

@Composable
fun TaskCard(t: TaskItem, modifier: Modifier, onOpen: () -> Unit, onRun: () -> Unit) {
    val statusText = when {
        t.running -> "运行中"
        t.finishedAt == null -> "这次开机还没运行"
        else -> (if (t.returncode == 0) "成功 · " else "失败 · ") + shortTime(t.finishedAt)
    }
    val statusColor = when {
        t.running -> RK.orange
        t.finishedAt == null -> Color.White.copy(alpha = 0.3f)
        t.returncode == 0 -> RK.up
        else -> RK.down
    }
    Column(modifier.clip(RoundedCornerShape(22.dp)).background(RK.card).clickable(onClick = onOpen).padding(14.dp)) {
        Row(verticalAlignment = Alignment.Top) {
            Text(t.displayName, fontWeight = FontWeight.SemiBold, fontSize = 15.sp, maxLines = 2, overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f).heightIn(min = 42.dp))
            if (t.running) {
                CircularProgressIndicator(Modifier.size(28.dp), strokeWidth = 3.dp)
            } else {
                Box(Modifier.size(34.dp).clip(CircleShape).background(RK.accent).clickable(onClick = onRun), contentAlignment = Alignment.Center) {
                    Icon(Icons.Default.PlayArrow, "运行", tint = Color(0xFF1B1430))
                }
            }
        }
        Gap(8)
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(6.dp).clip(CircleShape).background(statusColor))
            Text(" $statusText", fontSize = 12.sp, color = RK.dim, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

@Composable
fun TaskDetailScreen(task: TaskItem) {
    val scope = rememberCoroutineScope()
    var t by remember { mutableStateOf(task) }
    var rules by remember { mutableStateOf<List<Rule>>(emptyList()) }
    var confirm by remember { mutableStateOf(false) }

    suspend fun reload() {
        runCatching { TaskItem.list(Router.get("tasks.list")).firstOrNull { it.name == task.name } }.getOrNull()?.let { t = it }
    }

    LaunchedEffect(Unit) {
        rules = runCatching { Rule.list(Router.get("rules.list")).filter { it.action == "task" && it.task == task.name || it.then.any { s -> s.action == "task" && s.task == task.name } } }.getOrDefault(emptyList())
        while (true) {
            reload()
            delay(3000)
        }
    }

    LazyColumn(Modifier.fillMaxSize()) {
        item { BackBar(t.displayName) }
        item {
            Section {
                LabelRow("状态") {
                    Text(when {
                        t.running -> "运行中"
                        t.finishedAt == null -> "这次开机还没运行"
                        t.returncode == 0 -> "成功"
                        else -> "失败（退出码 ${t.returncode}）"
                    }, color = if (t.running) RK.orange else if (t.returncode == 0) RK.up else RK.dim)
                }
                t.startedAt?.let { RowDivider(); LabelRow("上次开始") { Text(it, color = RK.dim, fontSize = 13.sp) } }
                t.finishedAt?.let { RowDivider(); LabelRow("上次结束") { Text(it, color = RK.dim, fontSize = 13.sp) } }
                t.source?.let { RowDivider(); LabelRow("谁触发的") { Text(it, color = RK.dim, fontSize = 13.sp) } }
                t.script?.let { RowDivider(); LabelRow("脚本", sub = it) }
            }
        }
        item {
            Section {
                BigButton(if (t.running) "运行中…" else "立即运行", enabled = !t.running) { confirm = true }
            }
        }
        item { TaskSettingsSection(t.script) }
        item {
            Section("什么时候自动运行", footer = "在「自动化」里加一条「跑任务」的规则就能定时运行。") {
                if (rules.isEmpty()) Text("没有自动化规则运行它", color = RK.dim, modifier = Modifier.padding(vertical = 12.dp))
                rules.forEachIndexed { i, r ->
                    if (i > 0) RowDivider()
                    LabelRow(r.name, sub = if (r.isEvent) "当" + RuleText.event(r, null) else
                        (if (r.dates.isNotEmpty()) r.datesText else Weekday.describe(r.days)) + " " + r.times.joinToString(" ")) {
                        Text(if (r.enabled) "开" else "关", color = if (r.enabled) RK.up else RK.dim)
                    }
                }
            }
        }
        item { Gap(24) }
    }

    if (confirm) {
        ConfirmDialog("运行「${t.displayName}」？", confirm = "运行", onDismiss = { confirm = false }) {
            scope.launch {
                try { Toasts.show(Router.get("tasks.run", jsonOf("name" to t.name)).str("msg", "已开始")) } catch (e: Exception) { Toasts.show(e.message ?: "运行失败") }
                reload()
            }
        }
    }
}

@Composable
fun LogScreen() {
    val scope = rememberCoroutineScope()
    var lines by remember { mutableStateOf<List<String>>(emptyList()) }
    var err by remember { mutableStateOf<String?>(null) }
    suspend fun load() {
        try { lines = Router.get("log.tail", jsonOf("n" to 150)).strs("lines"); err = null } catch (e: Exception) { err = e.message }
    }
    LaunchedEffect(Unit) { load() }
    LazyColumn(Modifier.fillMaxSize()) {
        item {
            BackBar("日志") { IconButton(onClick = { scope.launch { load() } }) { Icon(Icons.Default.Refresh, "刷新") } }
        }
        err?.let { e -> item { Text(e, color = RK.down, modifier = Modifier.padding(16.dp)) } }
        items(lines) { l ->
            Text(l, fontFamily = FontFamily.Monospace, fontSize = 11.sp, modifier = Modifier.padding(horizontal = 12.dp, vertical = 2.dp))
        }
        item { Gap(24) }
    }
}

