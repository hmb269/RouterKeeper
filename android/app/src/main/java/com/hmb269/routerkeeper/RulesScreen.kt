package com.hmb269.routerkeeper

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Bolt
import androidx.compose.material.icons.filled.CalendarMonth
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.Icon
import androidx.compose.material3.Switch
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
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch
import java.time.Duration
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.LocalTime

/** 规则页要用的几样东西：渠道、任务、在家检测状态 */
data class RuleLists(val channels: List<Channel> = emptyList(), val tasks: List<TaskItem> = emptyList(), val presence: PresenceState? = null)

suspend fun loadRuleLists(): RuleLists {
    val ch = runCatching { Channel.list(Router.get("channels.list")) }.getOrDefault(emptyList())
    val ts = runCatching { TaskItem.list(Router.get("tasks.list")) }.getOrDefault(emptyList())
    val st = runCatching { PresenceState.from(Router.get("presence.state", timeoutMs = 15_000)) }.getOrNull()
    return RuleLists(ch, ts, st)
}

/** 下一个要执行的规则 */
data class NextRun(val rule: Rule, val at: LocalDateTime) {
    val dayText: String
        get() {
            val d = at.toLocalDate()
            val today = LocalDate.now()
            return when {
                d == today -> "今天"
                d == today.plusDays(1) -> "明天"
                rule.dates.isNotEmpty() || d.isAfter(today.plusDays(6)) -> "${d.monthValue}月${d.dayOfMonth}日"
                else -> "周" + Weekday.names[d.dayOfWeek.value - 1]
            }
        }
    val timeText: String get() = String.format("%02d:%02d", at.hour, at.minute)
    val countdown: String
        get() {
            val m = Duration.between(LocalDateTime.now(), at).toMinutes()
            return when {
                m < 1 -> "马上"
                m < 60 -> "$m 分钟后"
                m < 24 * 60 -> "${m / 60} 小时 ${m % 60} 分后"
                else -> "${m / (24 * 60)} 天后"
            }
        }

    companion object {
        fun find(rules: List<Rule>): NextRun? {
            val now = LocalDateTime.now()
            var best: NextRun? = null
            for (r in rules) {
                if (!r.enabled || r.isEvent) continue
                for (t in r.times) {
                    val hm = t.split(":").mapNotNull { it.toIntOrNull() }
                    if (hm.size != 2) continue
                    val span = if (r.dates.isEmpty()) 8 else 400
                    for (off in 0 until span) {
                        val day = now.toLocalDate().plusDays(off.toLong())
                        val at = LocalDateTime.of(day, LocalTime.of(hm[0], hm[1]))
                        if (at.isAfter(now) && r.runsOn(day)) {
                            if (best == null || at.isBefore(best.at)) best = NextRun(r, at)
                            break
                        }
                    }
                }
            }
            return best
        }
    }
}

@Composable
fun RulesScreen() {
    val status by Router.status.collectAsState()
    val gen by Router.generation.collectAsState()
    val nav = LocalNav.current
    val scope = rememberCoroutineScope()
    var rules by remember { mutableStateOf<List<Rule>>(emptyList()) }
    var lists by remember { mutableStateOf(RuleLists()) }
    var loaded by remember { mutableStateOf(false) }
    var del by remember { mutableStateOf<Rule?>(null) }

    suspend fun load() {
        try { rules = Rule.list(Router.get("rules.list")); loaded = true } catch (e: Exception) { Toasts.show(e.message ?: "读不到规则") }
    }

    LaunchedEffect(gen, status) {
        if (status != ConnStatus.Connected) return@LaunchedEffect
        load()
        lists = loadRuleLists()
    }

    Box(Modifier.fillMaxSize()) {
        LazyColumn(Modifier.fillMaxSize()) {
            item { PageHeader("自动化", if (status == ConnStatus.Connected) "${rules.size} 条规则" else "未连接") }
            if (status != ConnStatus.Connected) {
                item { GateCard() }
            } else {
                NextRun.find(rules)?.let { n ->
                    item {
                        Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp).clip(RoundedCornerShape(22.dp))
                            .background(RK.accent.copy(alpha = 0.18f)).padding(16.dp)) {
                            Text("下一个", fontSize = 12.sp, color = RK.dim)
                            Text("${n.dayText} ${n.timeText} · ${n.rule.name}", fontSize = 18.sp, fontWeight = FontWeight.Bold)
                            Text(n.countdown, fontSize = 12.sp, color = RK.accent)
                        }
                    }
                }
                if (loaded && rules.isEmpty()) {
                    item {
                        Section(footer = "点右下角 ＋ 新建：到点发消息、跑任务、让音箱念、检查电饭锅……也可以「当有人到家时」做。") {
                            Text("还没有规则", color = RK.dim, modifier = Modifier.padding(vertical = 16.dp))
                        }
                    }
                }
                items(rules, key = { it.id }) { r ->
                    RuleCard(r, lists,
                        onOpen = { nav.push(Page.EditRule(r)) },
                        onToggle = { on ->
                            scope.launch {
                                try {
                                    Router.get("rules.toggle", jsonOf("id" to r.id, "enabled" to on))
                                    rules = rules.map { if (it.id == r.id) it.copy(enabled = on) else it }
                                } catch (e: Exception) { Toasts.show(e.message ?: "改不了") }
                            }
                        },
                        onRun = {
                            scope.launch {
                                try { Toasts.show(Router.get("rules.run", jsonOf("id" to r.id)).str("msg", "已开始")) } catch (e: Exception) { Toasts.show(e.message ?: "执行失败") }
                            }
                        },
                        onDelete = { del = r },
                    )
                }
                item {
                    Text("点一条编辑，长按可以立即执行或删除。", fontSize = 12.sp, color = RK.dim, modifier = Modifier.padding(horizontal = 22.dp, vertical = 8.dp))
                }
            }
            item { Gap(90) }
        }
        if (status == ConnStatus.Connected) {
            FloatingActionButton(onClick = { nav.push(Page.EditRule(Rule())) }, modifier = Modifier.align(Alignment.BottomEnd).padding(20.dp),
                containerColor = RK.accent) {
                Icon(Icons.Default.Add, "新建")
            }
        }
    }

    del?.let { r ->
        ConfirmDialog("删除「${r.name}」？", confirm = "删除", danger = true, onDismiss = { del = null }) {
            scope.launch {
                try {
                    Router.get("rules.delete", jsonOf("id" to r.id))
                    rules = rules.filter { it.id != r.id }
                } catch (e: Exception) { Toasts.show(e.message ?: "删不了") }
            }
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
fun RuleCard(r: Rule, lists: RuleLists, onOpen: () -> Unit, onToggle: (Boolean) -> Unit, onRun: () -> Unit, onDelete: () -> Unit) {
    var menu by remember { mutableStateOf(false) }
    val dim = !r.enabled || (r.dates.isNotEmpty() && r.datesAllPast)
    Box(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp)) {
        Column(
            Modifier.fillMaxWidth().clip(RoundedCornerShape(22.dp)).background(RK.card)
                .combinedClickable(onClick = onOpen, onLongClick = { menu = true }).padding(16.dp),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    if (r.isEvent) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Icon(Icons.Default.Bolt, null, tint = Color(0xFFFFD54F), modifier = Modifier.size(16.dp))
                            Text(" 当", fontSize = 12.sp, color = RK.dim, fontWeight = FontWeight.Bold)
                        }
                        Text(RuleText.event(r, lists.presence), fontSize = 22.sp, fontWeight = FontWeight.Bold,
                            color = if (dim) RK.dim else Color.Unspecified, maxLines = 2)
                        if (r.conds.isNotEmpty() || r.winFrom.isNotEmpty()) Text(RuleText.extra(r), fontSize = 12.sp, color = RK.dim)
                    } else {
                        Text(r.times.joinToString("  "), fontSize = if (r.times.size == 1) 38.sp else if (r.times.size == 2) 30.sp else 22.sp,
                            fontWeight = FontWeight.Bold, color = if (dim) RK.dim else Color.Unspecified, maxLines = 2)
                    }
                    Gap(4)
                    if (r.dates.isEmpty()) {
                        WeekDots(r.days, on = r.enabled)
                    } else {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Icon(Icons.Default.CalendarMonth, null, tint = if (dim) RK.dim else RK.accent, modifier = Modifier.size(15.dp))
                            Text(" " + r.datesText, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = if (dim) RK.dim else RK.accent,
                                maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                            if (r.datesAllPast) { Text("  "); Pill("已过期") }
                        }
                    }
                }
                Switch(checked = r.enabled, onCheckedChange = onToggle)
            }
            Gap(8)
            RowDivider()
            Gap(8)
            Text(r.name, fontWeight = FontWeight.SemiBold, fontSize = 15.sp)
            Text(RuleText.action(r, lists.presence, lists.channels, lists.tasks) + if (r.then.isNotEmpty()) "，接着做 ${r.then.size} 件事" else "",
                fontSize = 12.sp, color = RK.dim, maxLines = 2, overflow = TextOverflow.Ellipsis)
            r.lastRun?.let { lr ->
                Text("上次 ${shortTime(lr)}" + (r.lastMsg?.takeIf { it.isNotEmpty() }?.let { " · $it" } ?: ""), fontSize = 11.sp,
                    color = if (r.lastOk == false) RK.down else RK.dim, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
        DropdownMenu(menu, { menu = false }) {
            DropdownMenuItem(text = { Text("立即执行一次") }, onClick = { menu = false; onRun() })
            DropdownMenuItem(text = { Text("删除", color = RK.down) }, onClick = { menu = false; onDelete() })
        }
    }
}
