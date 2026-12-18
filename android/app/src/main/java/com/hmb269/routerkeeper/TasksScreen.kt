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
import androidx.compose.material.icons.filled.SwapVert
import androidx.compose.material.icons.filled.KeyboardArrowUp
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.TextButton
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
    var showOrder by remember { mutableStateOf(false) }
    var order by remember { mutableStateOf(HomeCard.order(Router.pref().getString("homeCardOrder", "") ?: "")) }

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
                IconButton(onClick = { showOrder = true }) { Icon(Icons.Default.SwapVert, "调整卡片顺序") }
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
            order.forEach { k ->
                when (k) {
                    HomeCard.Router -> info?.let { i -> item(key = "router") { RouterHero(i) { scope.launch { delay(12_000); info = runCatching { PingInfo.from(Router.get("ping")) }.getOrNull() } } } }
                    HomeCard.Presence -> item(key = "presence") { PresenceCardSmall() }
                    HomeCard.Speaker -> item(key = "speaker") { SpeakerCard() }
                    HomeCard.Cooker -> item(key = "cooker") { CookerCard() }
                    HomeCard.BoardAir -> item(key = "boardAir") {
                        Section("看板和空气") {
                            NavRow("家庭看板", "iPad / 手机看板的地址、主题、内容") { nav.push(Page.Board) }
                            RowDivider()
                            NavRow("空气", "读数、历史曲线、超标规则、推送") { nav.push(Page.Air) }
                        }
                    }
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

    if (showOrder) {
        var list by remember { mutableStateOf(order) }
        fun move(i: Int, d: Int) {
            val j = i + d
            if (j !in list.indices) return
            list = list.toMutableList().also { val x = it[i]; it[i] = it[j]; it[j] = x }
        }
        AlertDialog(
            onDismissRequest = { showOrder = false },
            title = { Text("卡片顺序") },
            text = {
                Column {
                    list.forEachIndexed { i, c ->
                        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                            Text(c.title, Modifier.weight(1f))
                            IconButton(onClick = { move(i, -1) }, enabled = i > 0) { Icon(Icons.Default.KeyboardArrowUp, "上移") }
                            IconButton(onClick = { move(i, 1) }, enabled = i < list.size - 1) { Icon(Icons.Default.KeyboardArrowDown, "下移") }
                        }
                    }
                    Text("顺序只存在这台手机里。", fontSize = 12.sp, color = RK.dim)
                }
            },
            confirmButton = {
                TextButton(onClick = {
                    order = list
                    Router.pref().edit().putString("homeCardOrder", list.joinToString(",") { it.key }).apply()
                    showOrder = false
                }) { Text("完成") }
            },
            dismissButton = {
                TextButton(onClick = {
                    order = HomeCard.entries.toList()
                    Router.pref().edit().remove("homeCardOrder").apply()
                    showOrder = false
                }) { Text("恢复默认") }
            },
        )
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

/** 任务页上面那几张卡片，顺序可以自己调（存在这台手机里） */
enum class HomeCard(val key: String, val title: String) {
    Router("router", "TR3000 路由器"), Presence("presence", "在家"), Speaker("speaker", "小爱音箱"),
    Cooker("cooker", "电饭锅"), BoardAir("boardAir", "看板和空气");

    companion object {
        fun order(raw: String): List<HomeCard> {
            val list = raw.split(",").mapNotNull { k -> entries.firstOrNull { it.key == k } }.distinct().toMutableList()
            entries.forEach { if (it !in list) list.add(it) }
            return list
        }
    }
}

@Composable
fun RouterHero(info: PingInfo, onUpdated: () -> Unit = {}) {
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
        Gap(12)
        RouterHeroTools(info, onUpdated)
    }
}

/** TR3000 卡片里的：路由器端更新、内存与运行状态、重启服务、代理、路由器文件（从设置页挪过来的） */
@Composable
private fun RouterHeroTools(info: PingInfo, onUpdated: () -> Unit) {
    val nav = LocalNav.current
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var confirmUpdate by remember { mutableStateOf(false) }
    var confirmRestart by remember { mutableStateOf(false) }
    var proxy by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(Unit) {
        proxy = runCatching {
            val s = Router.get("proxy.status", timeoutMs = 20_000)
            when {
                !s.bool("installed") -> "路由器上没装 mihomo"
                !s.bool("running") -> "mihomo 没在运行"
                else -> "运行中" + (s.intOrNull("rss_mb")?.let { " · 占内存 $it MB" } ?: "") +
                    s.objs("providers").sumOf { it.int("nodes") }.let { if (it > 0) " · $it 个节点" else "" }
            }
        }.getOrNull()
    }
    val bundled = BundledRouter.version
    val canUpdate = bundled != null && BundledRouter.newer(bundled, info.version)
    Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(18.dp)).background(Color.White.copy(alpha = 0.05f)).padding(horizontal = 4.dp)) {
        LabelRow(if (canUpdate) "路由器端有新版本" else "路由器端已是最新",
            sub = "路由器 v${info.version} · App 内置 v${bundled ?: "?"}" + (if (canUpdate) Router.pref().getString("routerAutoUpdateErr", null)?.let { "\n上次：$it" } ?: "" else ""),
            onClick = if (!busy && BundledRouter.code != null) ({ confirmUpdate = true }) else null) {
            Text(if (busy) "…" else if (canUpdate) "更新" else "重新安装", color = RK.accent)
        }
        RowDivider()
        NavRow("内存与运行状态") { nav.push(Page.Mem) }
        RowDivider()
        LabelRow("重启路由管家服务", sub = "内网通道卡住时用，在外面也能点", onClick = { confirmRestart = true }) {
            Text("重启", color = RK.orange)
        }
        RowDivider()
        NavRow("代理", proxy ?: "脚本「走代理」时用路由器上的 mihomo") { nav.push(Page.Proxy) }
        RowDivider()
        NavRow("路由器文件", "只在家里 Wi-Fi 下能用，改之前自动备份原文件") { nav.push(Page.Files("/root")) }
    }
    if (confirmUpdate) {
        ConfirmDialog("${if (canUpdate) "更新" else "重新安装"}路由器端 v$bundled？", "要连家里 Wi-Fi。路由器会先检查、备份旧版，再替换并重启服务（大约 10 秒）。",
            confirm = if (canUpdate) "更新" else "重新安装", onDismiss = { confirmUpdate = false }) {
            busy = true
            scope.launch {
                try {
                    val r = Router.lan("system.update", jsonOf("code" to (BundledRouter.code ?: "")), timeoutMs = 45_000)
                    Toasts.show(r.str("msg", "已更新"))
                    Router.pref().edit().remove("routerAutoUpdateErr").apply()
                    onUpdated()
                } catch (e: Exception) {
                    Toasts.show(e.message ?: "更新失败")
                } finally { busy = false }
            }
        }
    }
    if (confirmRestart) {
        ConfirmDialog("重启路由管家服务？", "大约 10 秒后恢复。", confirm = "重启", onDismiss = { confirmRestart = false }) {
            scope.launch {
                try { Toasts.show(Router.get("system.restart").str("msg", "正在重启")) } catch (e: Exception) { Toasts.show(e.message ?: "重启失败") }
            }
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

