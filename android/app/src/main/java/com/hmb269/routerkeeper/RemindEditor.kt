package com.hmb269.routerkeeper

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.AddCircle
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.RemoveCircle
import androidx.compose.material.icons.filled.RadioButtonUnchecked
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DatePicker
import androidx.compose.material3.DatePickerDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.InputChip
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberDatePickerState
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
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneOffset

// ================= 加提醒 / 改提醒（和网页版、苹果版一样的项目） =================

class TxStep(val n: Int, val v: String)
class TxMon(val byDay: Boolean = true, val daysText: String = "1", val nth: Int = 1, val dow: Int = 1, val v: String = "")

/** AI 规律提醒的规律：按天数轮着 / 按星期几 / 按每月 */
data class TxPlan(
    val from: LocalDate = LocalDate.now(),
    val until: LocalDate? = null,
    val steps: List<TxStep> = listOf(TxStep(1, ""), TxStep(1, "")),
    val after: String = "loop",
    val wk: List<String>? = null,
    val mon: List<TxMon>? = null,
) {
    /** 0 按天数，1 按星期几，2 按每月 */
    val kind: Int get() = if (wk != null) 1 else if (!mon.isNullOrEmpty()) 2 else 0

    fun dict(): JSONObject {
        val d = JSONObject()
        d.put("from", from.toString())
        d.put("steps", JSONArray().also { a -> steps.forEach { a.put(JSONObject().put("n", it.n).put("v", it.v.trim())) } })
        d.put("after", after)
        until?.let { d.put("until", it.toString()) }
        if (wk != null && wk.size == 7) d.put("wk", JSONArray().also { a -> wk.forEach { a.put(it.trim()) } })
        else if (!mon.isNullOrEmpty()) {
            d.put("mon", JSONArray().also { a ->
                mon.forEach { m ->
                    val v = m.v.trim()
                    if (m.byDay) {
                        val ds = parseDays(m.daysText).ifEmpty { listOf(1) }
                        a.put(JSONObject().put("days", JSONArray(ds)).put("v", v))
                    } else a.put(JSONObject().put("nth", m.nth).put("dow", m.dow).put("v", v))
                }
            })
        }
        return d
    }

    companion object {
        fun from(p: JSONObject): TxPlan {
            val steps = p.objs("steps").map { TxStep(maxOf(1, it.int("n", 1)), it.opt("v")?.toString() ?: "") }.ifEmpty { listOf(TxStep(1, "")) }
            val w = p.optJSONArray("wk")?.takeIf { it.length() == 7 }?.let { a -> (0 until 7).map { a.opt(it)?.toString() ?: "" } }
            val m = if (w == null) p.objs("mon").takeIf { it.isNotEmpty() }?.map { x ->
                val ds = x.optJSONArray("days")
                if (ds != null) {
                    val t = (0 until ds.length()).map { ds.optInt(it) }.joinToString(",") { n -> if (n == -1) "最后" else if (n < -1) "倒${-n}" else "$n" }
                    TxMon(true, t, 1, 1, x.opt("v")?.toString() ?: "")
                } else TxMon(false, "1", x.int("nth", 1), x.int("dow", 1), x.opt("v")?.toString() ?: "")
            } else null
            return TxPlan(
                from = parseDate(p.strOrNull("from")) ?: LocalDate.now(),
                until = parseDate(p.strOrNull("until")),
                steps = steps, after = p.str("after", "loop"), wk = w, mon = m,
            )
        }

        fun parseDays(t: String): List<Int> {
            val out = mutableListOf<Int>()
            for (x in t.split(',', '，', '、', ' ').filter { it.isNotBlank() }) {
                val n: Int? = when {
                    x.contains("最后") || x.contains("月底") -> -1
                    x.contains("倒") -> -(x.filter { it.isDigit() }.toIntOrNull() ?: 1).coerceIn(1, 3)
                    else -> x.trim().toIntOrNull()
                }
                if (n != null && (n in 1..31 || n in -3..-1) && n !in out) out.add(n)
            }
            return out
        }
    }
}

fun parseDate(s: String?): LocalDate? = runCatching { LocalDate.parse(s ?: return null) }.getOrNull()

private val modes = listOf("daily" to "每天", "workday" to "工作日", "weekly" to "每周几", "every" to "每隔几天", "monthly" to "每月", "yearly" to "每年", "dates" to "指定日期")
private val tokens = listOf("几号" to "{几号}", "几月几日" to "{月日}", "星期几" to "{星期}", "几点" to "{时间}", "农历日期" to "{农历}", "还有几天" to "{倒数}", "几岁" to "{几岁}")
private val bdayTokens = listOf("还有几天" to "{倒数}", "谁" to "{谁}", "几岁" to "{几岁}", "农历日期" to "{农历}", "几月几日" to "{月日}")
private val planTokens = listOf("当天的量" to "{量}", "明天的量" to "{明天量}", "第几天" to "{第几天}", "几号" to "{几号}", "几月几日" to "{月日}", "星期几" to "{星期}", "几点" to "{时间}")
private val preOpts = listOf(0, 1, 2, 3, 4, 5, 6, 7, 10, 15, 30)
private val everyOpts = listOf(2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 14, 15, 20, 21, 28, 30, 45, 60, 90)
private val stepOpts = listOf(1, 2, 3, 4, 5, 6, 7, 10, 14, 15, 21, 28, 30, 60, 90)
private fun preName(n: Int) = if (n == 0) "不提前，当天发" else "提前 $n 天开始，每天都发"
private fun nthName(n: Int) = if (n == -1) "最后" else "第${n}个"
private fun dowName(n: Int) = "周" + "一二三四五六日"[(n - 1).coerceIn(0, 6)]
private fun withCur(o: List<Int>, cur: Int) = if (cur in o) o else (o + cur).sorted()

fun leadText(t: String): String {
    if (t.contains("{倒数}") || t.contains("{还有几天}")) return t
    val r = Regex("大后天|后天|明天|今天|[0-9一二两三四五六七八九十]+天(?:以)?后").find(t)
    if (r != null) return t.replaceRange(r.range, "{倒数}")
    return if (t.isEmpty()) "{倒数}" else "{倒数}：$t"
}

private fun hmAdd(s: String, hours: Int): String {
    val p = s.split(":").mapNotNull { it.toIntOrNull() }
    val h = ((p.getOrElse(0) { 8 }) + hours).mod(24)
    return String.format("%02d:%02d", h, p.getOrElse(1) { 0 })
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun RemindEditor(target: Page.RemindEdit) {
    val nav = LocalNav.current
    val scope = rememberCoroutineScope()
    val raw0 = target.raw?.let { JSONObject(it.toString()) } ?: JSONObject()
    val isBday = target.bday
    val isNew = raw0.strOrNull("id")?.let { Tx.rems[it] == null } ?: true

    // ---- 读进来 ----
    var name by remember { mutableStateOf(raw0.str("name")) }
    var text by remember {
        val t = raw0.str("text").ifEmpty { if (isBday) "{倒数}是{谁}{几岁}生日啵 🎂" else "" }
        mutableStateOf(TextFieldValue(t, TextRange(t.length)))
    }
    var who by remember { mutableStateOf(raw0.str("who")) }
    var times by remember { mutableStateOf(raw0.strs("times").ifEmpty { listOf(if (isBday) "09:00" else "08:00") }) }
    var mode by remember { mutableStateOf(raw0.str("mode", "daily")) }
    var days by remember { mutableStateOf(raw0.ints("days")) }
    var mdays by remember { mutableStateOf(raw0.ints("mdays").toSet()) }
    val lunarDates = raw0.str("dcal") == "lunar"
    var dates by remember { mutableStateOf(raw0.strs("dates").sorted()) }
    var every by remember { mutableStateOf(maxOf(2, raw0.int("every", 2))) }
    var from by remember { mutableStateOf(parseDate(raw0.strOrNull("from")) ?: LocalDate.now()) }
    var ycal by remember { mutableStateOf(raw0.str("ycal", if (isBday) "lunar" else "solar")) }
    var ym by remember { mutableStateOf(raw0.int("ym", LocalDate.now().monthValue)) }
    var yd by remember { mutableStateOf(raw0.int("yd", LocalDate.now().dayOfMonth)) }
    var pre by remember { mutableStateOf(raw0.intOrNull("pre") ?: if (target.raw == null && isBday) 3 else 0) }
    var byear by remember { mutableStateOf(raw0.intOrNull("byear")?.toString() ?: "") }
    var to by remember { mutableStateOf(raw0.strs("to").ifEmpty { Tx.defaultTo() }.toSet()) }
    var on by remember { mutableStateOf(raw0.bool("on", true)) }
    var plan by remember { mutableStateOf(raw0.obj("plan")?.let { TxPlan.from(it) } ?: TxPlan()) }
    var planSay by remember { mutableStateOf("") }
    var planBusy by remember { mutableStateOf(false) }
    var saving by remember { mutableStateOf(false) }
    var testing by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var pv by remember { mutableStateOf<JSONObject?>(null) }

    var timeAt by remember { mutableStateOf<Int?>(null) }
    var addDate by remember { mutableStateOf(false) }
    var pickFrom by remember { mutableStateOf(false) }
    var pickPlanFrom by remember { mutableStateOf(false) }
    var pickUntil by remember { mutableStateOf(false) }

    /** 拼出要保存的提醒；strict 时检查必填项（预览时不检查） */
    fun build(strict: Boolean): JSONObject? {
        val r = JSONObject(raw0.toString())
        r.put("times", JSONArray(times.distinct().sorted()))
        r.put("to", JSONArray(Tx.channels.map { it.id }.filter { it in to }))
        r.put("on", on)
        r.put("pre", pre)
        val by = byear.trim().toIntOrNull()
        if (by != null && by in 1900..2100) r.put("byear", by) else r.remove("byear")
        if (isBday) {
            val w = who.trim()
            if (strict && w.isEmpty()) { error = "写一下是谁的生日"; return null }
            r.put("kind", "bday"); r.put("who", w); r.put("name", w + "生日"); r.put("text", text.text)
            r.put("mode", "yearly"); r.put("ycal", ycal); r.put("ym", ym); r.put("yd", minOf(yd, if (ycal == "lunar") 30 else 31))
        } else {
            val n = name.trim()
            val t = text.text.trim()
            if (strict && n.isEmpty() && t.isEmpty()) { error = "写一下名字或者内容"; return null }
            r.put("name", n)
            r.put("text", if (t.isEmpty()) n else text.text)
            r.put("mode", mode)
            when (mode) {
                "weekly" -> r.put("days", JSONArray(days.sorted()))
                "monthly" -> r.put("mdays", JSONArray(mdays.sorted()))
                "every" -> { r.put("every", every); r.put("from", from.toString()) }
                "yearly" -> { r.put("ycal", ycal); r.put("ym", ym); r.put("yd", minOf(yd, if (ycal == "lunar") 30 else 31)) }
                "plan" -> r.put("plan", plan.dict())
                "dates" -> if (!lunarDates) { r.put("dates", JSONArray(dates.sorted())); r.remove("dcal") }
            }
        }
        return r
    }

    fun setText(t: String) { text = TextFieldValue(t, TextRange(t.length)) }

    fun setPre(v: Int) {
        pre = v
        // 选了提前几天：内容里写死的「明天」等换成 {倒数}，不然每天发的都一样
        val t = text.text
        if (v > 0 && t.isNotEmpty() && !t.contains("{倒数}") && !t.contains("{还有几天}")) {
            setText(leadText(t))
            Toasts.show("内容里加了「还有几天」，每天发的会自动变成 3天后/后天/明天/今天")
        }
    }

    fun pickMode(m: String) {
        mode = m
        if (m == "plan") {
            if (!text.text.contains("{量}")) setText((if (text.text.isEmpty()) "今天 " else text.text + "：") + "{量}")
        }
        if (m == "weekly" && days.isEmpty()) days = listOf(LocalDate.now().dayOfWeek.value)
    }

    fun setPlanKind(k: Int) {
        val first = plan.steps.firstOrNull { it.v.isNotEmpty() }?.v ?: ""
        plan = when (k) {
            1 -> plan.copy(wk = plan.wk ?: List(7) { first }, mon = null)
            2 -> plan.copy(wk = null, mon = plan.mon?.takeIf { it.isNotEmpty() } ?: listOf(TxMon(true, "最后", 1, 1, first)))
            else -> plan.copy(wk = null, mon = null)
        }
        if (plan.steps.isEmpty()) plan = plan.copy(steps = listOf(TxStep(1, "")))
    }

    fun writePlan() {
        val v = planSay.trim()
        if (v.isEmpty()) { Toasts.show("先说一下规律，比如：今天 1.5 颗明天 1 颗，一直轮着来"); return }
        scope.launch {
            planBusy = true
            try {
                val j = TxNet.call("${Tx.base}/ai", jsonOf("say" to v, "plan" to 1))
                val d = j.obj("draft") ?: return@launch
                d.obj("plan")?.let { plan = TxPlan.from(it) }
                d.strs("times").takeIf { it.isNotEmpty() }?.let { times = it }
                if (name.isEmpty()) d.strOrNull("name")?.let { name = it }
                if (!text.text.contains("{量}")) d.strOrNull("text")?.let { setText(it) }
                Toasts.show("✨ 写好了，看下面的预览")
            } catch (e: Exception) { Toasts.show(e.message ?: "没写成") }
            planBusy = false
        }
    }

    fun test() {
        error = null
        val r = build(true) ?: return
        if ((r.optJSONArray("to")?.length() ?: 0) == 0) { error = "先勾选推给谁"; return }
        scope.launch {
            testing = true
            try {
                val j = TxNet.call(
                    "${Tx.base}/test",
                    JSONObject().put("name", r.str("name")).put("text", r.str("text")).put("to", r.optJSONArray("to"))
                        .put("at", pv?.dbl("at") ?: 0.0).put("r", r),
                )
                val bad = j.objs("results").filter { !it.bool("ok") }
                Toasts.show(if (bad.isEmpty()) "发出去了，看看手机收到没有" else bad.joinToString("\n") { "${it.str("ch")}：${it.str("err")}" })
            } catch (e: Exception) { Toasts.show(e.message ?: "没发出去") }
            testing = false
        }
    }

    fun save() {
        error = null
        val r = build(true) ?: return
        scope.launch {
            saving = true
            try {
                val id = Tx.save(r)
                Tx.tab = if (isBday) 1 else 0
                if (id != null) Tx.highlight = id
                nav.pop()
            } catch (e: Exception) { error = e.message }
            saving = false
        }
    }

    // 「收到的是」预览：停手 0.35 秒后问路由器
    val key = build(false).toString()
    LaunchedEffect(key) {
        delay(350)
        val r = build(false) ?: return@LaunchedEffect
        pv = try { TxNet.call("${Tx.base}/preview", JSONObject().put("r", r)) } catch (e: Exception) { null }
    }

    val tokenList = if (isBday) bdayTokens else if (mode == "plan") planTokens else tokens

    Column(Modifier.fillMaxSize().imePadding()) {
        BackBar(if (isBday) (if (isNew) "加生日" else "改生日") else (if (isNew) "加提醒" else "改提醒")) {
            if (saving) CircularProgressIndicator(Modifier.size(22.dp).padding(end = 4.dp), strokeWidth = 2.dp)
            else TextButton(onClick = { save() }) { Text("保存", fontWeight = FontWeight.Bold, fontSize = 16.sp) }
        }
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
            error?.let { Section { Text(it, color = RK.down, modifier = Modifier.padding(vertical = 10.dp)) } }

            @Composable
            fun timeRows() {
                times.forEachIndexed { i, t ->
                    LabelRow(if (times.size > 1) "时间 ${i + 1}" else "时间", onClick = { timeAt = i }) {
                        Text(t, fontSize = 17.sp, fontWeight = FontWeight.SemiBold, color = RK.accent)
                        if (times.size > 1) IconButton(onClick = { times = times.filterIndexed { j, _ -> j != i } }) {
                            Icon(Icons.Default.RemoveCircle, "去掉", tint = RK.down)
                        }
                    }
                    RowDivider()
                }
                if (times.size < 8) LabelRow("＋ 再加一个时间", onClick = { times = times + hmAdd(times.lastOrNull() ?: "08:00", 1) })
            }

            @Composable
            fun monthDay() {
                PickRow("月", ym, (1..12).map { it to (if (ycal == "lunar") "${TxLook.lunarMonths[it - 1]}月" else "${it}月") }) { ym = it }
                RowDivider()
                PickRow("日", minOf(yd, if (ycal == "lunar") 30 else 31), (1..(if (ycal == "lunar") 30 else 31)).map { it to (if (ycal == "lunar") TxLook.lunarDays[it - 1] else "${it}日") }) { yd = it }
            }

            @Composable
            fun byearField() {
                OutlinedTextField(
                    byear, { s -> byear = s.filter { it.isDigit() }.take(4) },
                    label = { Text("出生年份（算「几岁」用，可不填）") },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                    singleLine = true, modifier = Modifier.fillMaxWidth().padding(vertical = 6.dp),
                )
            }

            if (isBday) {
                Section("谁的生日") {
                    OutlinedTextField(who, { who = it }, placeholder = { Text("比如：妈妈") }, singleLine = true, modifier = Modifier.fillMaxWidth().padding(vertical = 8.dp))
                }
                Section("几点发") { timeRows() }
                Section(
                    "生日是哪天",
                    footer = (if (ycal == "lunar") "农历生日填农历的出生年。" else "") + "内容里插入「几岁」「还有几天」，会自动变成「60岁」「3天后 / 后天 / 明天 / 今天」",
                ) {
                    Box(Modifier.padding(vertical = 8.dp)) { Segmented(listOf("lunar" to "农历", "solar" to "公历"), ycal) { ycal = it } }
                    monthDay()
                    RowDivider()
                    PickRow("提前提醒", pre, preOpts.map { it to preName(it) }) { setPre(it) }
                    byearField()
                }
            } else {
                Section("名字") {
                    OutlinedTextField(name, { name = it }, placeholder = { Text("比如：早上吃药") }, singleLine = true, modifier = Modifier.fillMaxWidth().padding(vertical = 8.dp))
                }
                Section("几点发", footer = if (times.size > 1) "每个时间点都会推一次。" else null) { timeRows() }
                val footer = when (mode) {
                    "workday" -> "周一到周五发，节假日调休不会自动跳过"
                    "monthly" -> "选 29、30、31 号时，没有这一天的月份会在月底最后一天发" + (if (pre > 0) "。内容里插入「还有几天」，会自动变成「3天后 / 后天 / 明天 / 今天」" else "")
                    "yearly" -> if (ycal == "lunar") "比如生日、忌日、节日。闰月不会重复发；碰上小月没有三十，就在廿九发" else "公历 2 月 29 日这种，平年会在 2 月 28 日发"
                    else -> null
                }
                Section("哪几天", footer = footer) {
                    val list = if (Tx.plan || mode == "plan") modes + ("plan" to "✨ AI 规律") else modes
                    Gap(8)
                    list.chunked(4).forEach { row ->
                        Row(Modifier.fillMaxWidth().padding(bottom = 6.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            row.forEach { (k, label) ->
                                val sel = mode == k
                                Box(
                                    Modifier.weight(1f).height(40.dp).clip(RoundedCornerShape(10.dp))
                                        .background(if (sel) RK.accent.copy(alpha = 0.9f) else Color.White.copy(alpha = 0.08f))
                                        .clickable { pickMode(k) },
                                    contentAlignment = Alignment.Center,
                                ) {
                                    Text(label, fontSize = 13.sp, maxLines = 1, fontWeight = if (sel) FontWeight.Bold else FontWeight.Normal,
                                        color = if (sel) Color(0xFF1B1430) else Color.Unspecified)
                                }
                            }
                            repeat(4 - row.size) { Box(Modifier.weight(1f)) }
                        }
                    }
                    when (mode) {
                        "weekly" -> WeekdayChips(days) { days = it }
                        "every" -> {
                            PickRow("多久一次", every, withCur(everyOpts, every).map { it to "每 $it 天一次（中间隔${it - 1}天）" }) { every = it }
                            RowDivider()
                            LabelRow("从哪天开始", onClick = { pickFrom = true }) { Text(from.toString(), color = RK.accent) }
                        }
                        "monthly" -> {
                            (1..31).chunked(7).forEach { row ->
                                Row(Modifier.fillMaxWidth().padding(bottom = 6.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                    row.forEach { d ->
                                        val sel = d in mdays
                                        Box(
                                            Modifier.weight(1f).height(36.dp).clip(RoundedCornerShape(8.dp))
                                                .background(if (sel) RK.accent else Color.White.copy(alpha = 0.08f))
                                                .clickable { mdays = if (sel) mdays - d else mdays + d },
                                            contentAlignment = Alignment.Center,
                                        ) { Text("$d", fontSize = 13.sp, color = if (sel) Color(0xFF1B1430) else Color.Unspecified) }
                                    }
                                    repeat(7 - row.size) { Box(Modifier.weight(1f)) }
                                }
                            }
                        }
                        "yearly" -> {
                            Box(Modifier.padding(vertical = 8.dp)) { Segmented(listOf("solar" to "公历", "lunar" to "农历"), ycal) { ycal = it } }
                            monthDay()
                        }
                        "dates" -> {
                            if (lunarDates) {
                                val w = Tx.items.firstOrNull { it.id == raw0.str("id") }?.whenText ?: ""
                                Text("这条是按农历日期提醒的（$w），日期要在管理页里改。", fontSize = 13.sp, color = RK.dim, modifier = Modifier.padding(vertical = 8.dp))
                            } else {
                                if (dates.isNotEmpty()) FlowRow(Modifier.fillMaxWidth().padding(vertical = 6.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                    dates.forEach { d ->
                                        InputChip(selected = true, onClick = { dates = dates - d }, label = { Text(d) },
                                            trailingIcon = { Icon(Icons.Default.RemoveCircle, null, modifier = Modifier.size(16.dp)) })
                                    }
                                }
                                LabelRow("＋ 加日期", sub = if (dates.isNotEmpty()) "已选 ${dates.size} 天，点日期可以去掉" else null, onClick = { addDate = true })
                            }
                        }
                    }
                    if (mode in listOf("monthly", "yearly", "dates")) {
                        RowDivider()
                        PickRow("提前提醒", pre, preOpts.map { it to preName(it) }) { setPre(it) }
                        if (mode == "yearly") byearField()
                    }
                }
                if (mode == "plan") {
                    Section("说一句，让 AI 写规律") {
                        Row(Modifier.padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                            OutlinedTextField(planSay, { planSay = it }, placeholder = { Text("比如：今天 1.5 颗明天 1 颗，一直轮着来") },
                                maxLines = 3, modifier = Modifier.weight(1f))
                            Box(
                                Modifier.padding(start = 8.dp).clip(RoundedCornerShape(12.dp)).background(RK.accent)
                                    .clickable(enabled = !planBusy) { writePlan() }.padding(horizontal = 14.dp, vertical = 12.dp),
                            ) {
                                if (planBusy) CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp, color = Color(0xFF1B1430))
                                else Text("✨ 写", color = Color(0xFF1B1430), fontWeight = FontWeight.Bold)
                            }
                        }
                        pv?.strOrNull("planDesc")?.takeIf { it.isNotEmpty() }?.let {
                            Text("现在是：$it", fontSize = 13.sp, color = RK.dim, modifier = Modifier.padding(bottom = 8.dp))
                        }
                    }
                    Section("规律", footer = if (plan.kind == 2) "几号可以填几个，用逗号隔开；「最后」= 每月最后一天，「倒2」= 倒数第二天" else null) {
                        Box(Modifier.padding(vertical = 8.dp)) {
                            Segmented(listOf("0" to "按天数", "1" to "按星期几", "2" to "按每月"), plan.kind.toString()) { setPlanKind(it.toInt()) }
                        }
                        when (plan.kind) {
                            0 -> {
                                plan.steps.forEachIndexed { i, s ->
                                    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(vertical = 4.dp)) {
                                        Box(Modifier.width(92.dp)) {
                                            PickRow("", s.n, withCur(stepOpts, s.n).map { it to "$it 天" }) { v ->
                                                plan = plan.copy(steps = plan.steps.mapIndexed { j, x -> if (j == i) TxStep(v, x.v) else x })
                                            }
                                        }
                                        OutlinedTextField(s.v, { v -> plan = plan.copy(steps = plan.steps.mapIndexed { j, x -> if (j == i) TxStep(x.n, v) else x }) },
                                            placeholder = { Text("这几天提醒什么，空着=不提醒", fontSize = 13.sp) }, singleLine = true, modifier = Modifier.weight(1f))
                                        if (plan.steps.size > 1) IconButton(onClick = { plan = plan.copy(steps = plan.steps.filterIndexed { j, _ -> j != i }) }) {
                                            Icon(Icons.Default.RemoveCircle, "去掉", tint = RK.down)
                                        }
                                    }
                                }
                                if (plan.steps.size < 20) LabelRow("＋ 加一段", onClick = { plan = plan.copy(steps = plan.steps + TxStep(1, "")) })
                                RowDivider()
                                PickRow("这几段都过完以后", plan.after, listOf("loop" to "再从第一段开始，一直轮着", "last" to "一直按最后一段", "stop" to "就不提醒了")) {
                                    plan = plan.copy(after = it)
                                }
                            }
                            1 -> {
                                val w = plan.wk ?: List(7) { "" }
                                (0 until 7).forEach { i ->
                                    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(vertical = 3.dp)) {
                                        Text(dowName(i + 1), color = RK.dim, modifier = Modifier.width(44.dp))
                                        OutlinedTextField(w[i], { v -> plan = plan.copy(wk = w.mapIndexed { j, x -> if (j == i) v else x }) },
                                            placeholder = { Text("不提醒就空着", fontSize = 13.sp) }, singleLine = true, modifier = Modifier.weight(1f))
                                    }
                                }
                            }
                            else -> {
                                val ms = plan.mon ?: emptyList()
                                fun upd(i: Int, f: (TxMon) -> TxMon) { plan = plan.copy(mon = ms.mapIndexed { j, x -> if (j == i) f(x) else x }) }
                                ms.forEachIndexed { i, m ->
                                    Column(Modifier.padding(vertical = 6.dp)) {
                                        Row(verticalAlignment = Alignment.CenterVertically) {
                                            Box(Modifier.weight(1f)) {
                                                Segmented(listOf("d" to "几号", "n" to "第几个周几"), if (m.byDay) "d" else "n") { k ->
                                                    upd(i) { TxMon(k == "d", it.daysText, it.nth, it.dow, it.v) }
                                                }
                                            }
                                            if (ms.size > 1) IconButton(onClick = { plan = plan.copy(mon = ms.filterIndexed { j, _ -> j != i }) }) {
                                                Icon(Icons.Default.RemoveCircle, "去掉", tint = RK.down)
                                            }
                                        }
                                        if (m.byDay) {
                                            OutlinedTextField(m.daysText, { v -> upd(i) { TxMon(true, v, it.nth, it.dow, it.v) } },
                                                label = { Text("几号，比如：1,15,最后") }, singleLine = true, modifier = Modifier.fillMaxWidth().padding(top = 4.dp))
                                        } else {
                                            Row {
                                                Box(Modifier.weight(1f)) { PickRow("", m.nth, listOf(1, 2, 3, 4, -1).map { it to nthName(it) }) { v -> upd(i) { TxMon(false, it.daysText, v, it.dow, it.v) } } }
                                                Box(Modifier.weight(1f)) { PickRow("", m.dow, (1..7).map { it to dowName(it) }) { v -> upd(i) { TxMon(false, it.daysText, it.nth, v, it.v) } } }
                                            }
                                        }
                                        OutlinedTextField(m.v, { v -> upd(i) { TxMon(it.byDay, it.daysText, it.nth, it.dow, v) } },
                                            label = { Text("提醒什么") }, singleLine = true, modifier = Modifier.fillMaxWidth().padding(top = 4.dp))
                                    }
                                    RowDivider()
                                }
                                if (ms.size < 20) LabelRow("＋ 再加一条", onClick = { plan = plan.copy(mon = ms + TxMon()) })
                            }
                        }
                        RowDivider()
                        LabelRow("第一天", onClick = { pickPlanFrom = true }) { Text(plan.from.toString(), color = RK.accent) }
                        RowDivider()
                        SwitchRow("到某天为止", plan.until != null) { v ->
                            plan = plan.copy(until = if (v) (plan.until ?: plan.from.plusMonths(1)) else null)
                        }
                        plan.until?.let { u ->
                            RowDivider()
                            LabelRow("到哪天", onClick = { pickUntil = true }) { Text(u.toString(), color = RK.accent) }
                        }
                    }
                    val pd = pv?.objs("planDays")
                    if (pv?.has("planDays") == true && pd != null) {
                        Section("接下来会这样提醒", footer = "内容里的「当天的量」会换成这一天的内容。路由器每天照着规律算，不会每次都问 AI。") {
                            if (pv?.bool("planEmpty") == true) {
                                Text("⚠️ 按现在的规律，一次都不会提醒，检查一下上面的设置", fontSize = 13.sp, color = RK.down, modifier = Modifier.padding(top = 8.dp))
                            }
                            pd.forEach { d ->
                                val v = d.str("v")
                                Row(Modifier.fillMaxWidth().padding(vertical = 6.dp)) {
                                    Text(d.str("label"), fontSize = 14.sp, color = RK.dim, modifier = Modifier.weight(1f))
                                    Text(v.ifEmpty { "不提醒" }, fontSize = 14.sp, fontWeight = if (v.isEmpty()) FontWeight.Normal else FontWeight.SemiBold,
                                        color = if (v.isEmpty()) RK.dim else Color.Unspecified)
                                }
                            }
                        }
                    }
                }
            }

            // ---- 发什么 + 预览 ----
            Section("发什么", footer = if (!isBday && text.text.isEmpty()) "不填就推名字。" else null) {
                OutlinedTextField(
                    text, { text = it },
                    placeholder = { Text(if (isBday) "比如：{倒数}是{谁}{几岁}生日啵 🎂" else "比如：记得吃降压药，饭后吃") },
                    minLines = 3, modifier = Modifier.fillMaxWidth().padding(top = 8.dp),
                )
                Text("插入：", fontSize = 12.sp, color = RK.dim, modifier = Modifier.padding(top = 8.dp))
                FlowRow(Modifier.fillMaxWidth().padding(vertical = 6.dp), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    tokenList.forEach { (label, tok) ->
                        Text(
                            label, fontSize = 14.sp, color = RK.accent,
                            modifier = Modifier.clip(RoundedCornerShape(50)).background(RK.accent.copy(alpha = 0.15f))
                                .clickable {
                                    val s = text.selection
                                    val t = text.text.replaceRange(s.min, s.max, tok)
                                    text = TextFieldValue(t, TextRange(s.min + tok.length))
                                }.padding(horizontal = 12.dp, vertical = 6.dp),
                        )
                    }
                }
                // 收到的是
                Column(
                    Modifier.fillMaxWidth().padding(vertical = 8.dp).clip(RoundedCornerShape(14.dp))
                        .background(Color.White.copy(alpha = 0.06f)).padding(12.dp),
                ) {
                    val p = pv
                    SelectionContainer {
                        Column {
                            if (p != null) {
                                Text(p.str("title", "收到的是"), fontSize = 12.sp, color = RK.dim)
                                if (p.bool("same")) {
                                    Column(
                                        Modifier.fillMaxWidth().padding(vertical = 6.dp).clip(RoundedCornerShape(10.dp))
                                            .background(Color(0x26FF9500)).padding(8.dp),
                                    ) {
                                        Text("⚠️ 这几天发的内容一模一样。", fontSize = 12.sp)
                                        Text("帮我改成自动变「3天后/后天/明天/今天」", fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = RK.accent,
                                            modifier = Modifier.padding(top = 4.dp).clickable { p.str("lead").takeIf { it.isNotEmpty() }?.let { setText(it) } })
                                    }
                                }
                                val lines = p.objs("lines")
                                lines.forEach { l ->
                                    val head = l.str("head"); val body = l.str("body")
                                    if (lines.size > 1) {
                                        Column(Modifier.padding(top = 6.dp)) {
                                            Text(head, fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = RK.dim)
                                            Text(body, fontSize = 14.sp)
                                        }
                                    } else Text(if (head.isEmpty()) body else "$head\n$body", fontSize = 15.sp, modifier = Modifier.padding(top = 4.dp))
                                }
                            } else {
                                Text("收到的是", fontSize = 12.sp, color = RK.dim)
                                Text(text.text.ifEmpty { name.ifEmpty { "（还没写内容）" } }, fontSize = 15.sp, color = RK.dim)
                            }
                        }
                    }
                }
            }

            Section("推给谁") {
                if (Tx.channels.isEmpty()) Text("还没有推送对象，到管理页里加", color = RK.dim, modifier = Modifier.padding(vertical = 10.dp))
                Tx.channels.forEachIndexed { i, c ->
                    if (i > 0) RowDivider()
                    val sel = c.id in to
                    Row(
                        Modifier.fillMaxWidth().clickable { to = if (sel) to - c.id else to + c.id }.padding(vertical = 10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Icon(if (sel) Icons.Default.CheckCircle else Icons.Default.RadioButtonUnchecked, null,
                            tint = if (sel) RK.accent else RK.dim, modifier = Modifier.size(26.dp))
                        Column(Modifier.padding(start = 12.dp)) {
                            Text(c.name, fontSize = 15.sp)
                            if (c.hint.isNotEmpty()) Text(c.hint, fontSize = 12.sp, color = RK.dim)
                        }
                    }
                }
            }
            Section(footer = "关掉就先不提醒，数据留着。") { SwitchRow("开着", on) { on = it } }
            Section {
                Box(
                    Modifier.fillMaxWidth().clickable(enabled = !testing) { test() }.padding(vertical = 14.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    if (testing) CircularProgressIndicator(Modifier.size(22.dp), strokeWidth = 2.dp)
                    else Text("先发一条试试", color = RK.accent, fontWeight = FontWeight.SemiBold)
                }
            }
            Gap(40)
        }
    }

    timeAt?.let { i ->
        TimePickDialog(times.getOrElse(i) { "08:00" }, onDismiss = { timeAt = null }) { t ->
            times = times.mapIndexed { j, x -> if (j == i) t else x }
            timeAt = null
        }
    }
    if (addDate) DatePickDialog(onDismiss = { addDate = false }) { d -> if (d !in dates) dates = (dates + d).sorted() }
    if (pickFrom) AnyDateDialog(from, onDismiss = { pickFrom = false }) { from = it; pickFrom = false }
    if (pickPlanFrom) AnyDateDialog(plan.from, onDismiss = { pickPlanFrom = false }) { plan = plan.copy(from = it); pickPlanFrom = false }
    if (pickUntil) AnyDateDialog(plan.until ?: plan.from, onDismiss = { pickUntil = false }) { plan = plan.copy(until = it); pickUntil = false }
}

/** 选一个日期（不限今天以后） */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AnyDateDialog(initial: LocalDate, onDismiss: () -> Unit, onPick: (LocalDate) -> Unit) {
    val st = rememberDatePickerState(initialSelectedDateMillis = initial.atStartOfDay().toInstant(ZoneOffset.UTC).toEpochMilli())
    DatePickerDialog(
        onDismissRequest = onDismiss,
        confirmButton = {
            TextButton(onClick = {
                st.selectedDateMillis?.let { onPick(Instant.ofEpochMilli(it).atZone(ZoneOffset.UTC).toLocalDate()) } ?: onDismiss()
            }) { Text("好") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("取消") } },
    ) { DatePicker(state = st, showModeToggle = false) }
}
