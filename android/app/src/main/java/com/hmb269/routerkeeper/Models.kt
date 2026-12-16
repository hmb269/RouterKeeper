package com.hmb269.routerkeeper

import org.json.JSONArray
import org.json.JSONObject
import java.time.LocalDate
import java.time.format.DateTimeFormatter

// 路由器 app_api.py 返回的数据（JSON 下划线命名）

data class PingInfo(
    val version: String,
    val time: String,
    val weekday: String,
    val zone: String,
    val uptimeH: Double?,
    val load: String,
    val memTotalMb: Int?,
    val memFreeMb: Int?,
) {
    companion object {
        fun from(o: JSONObject) = PingInfo(
            o.str("version"), o.str("time"), o.str("weekday"), o.str("zone"), o.dbl("uptime_h"),
            o.str("load"), o.intOrNull("mem_total_mb"), o.intOrNull("mem_free_mb"),
        )
    }
}

data class TaskItem(
    val name: String,
    val desc: String,
    val script: String?,
    val running: Boolean,
    val startedAt: String?,
    val finishedAt: String?,
    val returncode: Int?,
    val source: String?,
) {
    val isScript: Boolean get() = name.startsWith("sc_")
    val displayName: String get() = desc.removePrefix("📜 ")

    companion object {
        fun from(o: JSONObject) = TaskItem(
            o.str("name"), o.str("desc"), o.strOrNull("script"), o.bool("running"), o.strOrNull("started_at"),
            o.strOrNull("finished_at"), o.intOrNull("returncode"), o.strOrNull("source"),
        )

        fun list(o: JSONObject) = o.objs("tasks").map { from(it) }
    }
}

data class Channel(
    val id: String = "",
    val type: String = "webhook",       // wecom / webhook
    val name: String = "",
    val kind: String = "wecom_bot",
    val kindName: String? = null,
    val url: String = "",
    val method: String = "POST",
    val contentType: String = "json",
    val headers: String = "",
    val body: String = "",
    val secret: String = "",
    val enabled: Boolean = true,
) {
    val isWebhook: Boolean get() = type == "webhook"

    fun toJson(): JSONObject = jsonOf(
        "id" to id, "type" to type, "name" to name, "kind" to kind, "url" to url, "method" to method,
        "content_type" to contentType, "headers" to headers, "body" to body, "secret" to secret, "enabled" to enabled,
    )

    companion object {
        fun from(o: JSONObject) = Channel(
            id = o.str("id"), type = o.str("type", "webhook"), name = o.str("name"), kind = o.str("kind", "wecom_bot"),
            kindName = o.strOrNull("kind_name"), url = o.str("url"), method = o.str("method", "POST").ifBlank { "POST" },
            contentType = o.str("content_type", "json").ifBlank { "json" }, headers = o.str("headers"), body = o.str("body"),
            secret = o.str("secret"), enabled = o.bool("enabled", true),
        )

        fun list(o: JSONObject) = o.objs("channels").map { from(it) }
    }
}

enum class WebhookKind(val id: String, val title: String, val placeholder: String, val help: String) {
    WecomBot("wecom_bot", "企业微信群机器人", "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=…", "在企业微信群里「添加群机器人」，复制 Webhook 地址。"),
    Dingtalk("dingtalk", "钉钉机器人", "https://oapi.dingtalk.com/robot/send?access_token=…", "群设置 → 机器人 → 自定义。安全设置选「加签」就把密钥填到下面；选「关键词」的话，消息内容里要带上那个关键词。"),
    Feishu("feishu", "飞书机器人", "https://open.feishu.cn/open-apis/bot/v2/hook/…", "群设置 → 群机器人 → 自定义机器人。开了「签名校验」就把密钥填到下面。"),
    Bark("bark", "Bark", "https://api.day.app/你的Key", "打开 Bark App，复制首页的地址（https://api.day.app/ 后面那段就是 Key）。"),
    ServerChan("serverchan", "Server酱", "https://sctapi.ftqq.com/你的SendKey.send", "在 sct.ftqq.com 登录后复制 SendKey，地址格式 https://sctapi.ftqq.com/SendKey.send。"),
    Custom("custom", "自定义", "https://example.com/hook", "任意接口。模板里可以用 {title} 标题、{content} 内容、{text} 带时间的完整消息、{time} 时间，URL 里也能用。");

    val needsSecret: Boolean get() = this == Dingtalk || this == Feishu

    companion object {
        fun of(id: String) = entries.firstOrNull { it.id == id } ?: WecomBot
    }
}

data class SendResult(val name: String, val ok: Boolean, val msg: String) {
    companion object {
        fun list(o: JSONObject) = o.objs("results").map { SendResult(it.str("name"), it.bool("ok"), it.str("msg")) }
    }
}

// ---------- 规则 ----------

data class RuleEvent(val type: String = "arrive", val target: Int = 0, val zone: Int = 0, val press: String = "") {
    fun toJson(): JSONObject = jsonOf("type" to type, "target" to target, "zone" to zone, "press" to press)

    companion object {
        fun from(o: JSONObject?) = if (o == null) RuleEvent() else
            RuleEvent(o.str("type", "arrive"), o.int("target"), o.int("zone"), o.str("press"))
    }
}

data class Cond(val kind: Int, val target: Int = 0, val zone: Int = 0, val neg: Boolean = false, val a: Int? = null, val b: Int? = null) {
    fun toJson(): JSONObject {
        val o = jsonOf("kind" to kind, "target" to target, "zone" to zone, "neg" to neg)
        if (a != null) o.put("a", a)
        if (b != null) o.put("b", b)
        return o
    }

    companion object {
        fun from(o: JSONObject) = Cond(o.int("kind"), o.int("target"), o.int("zone"), o.bool("neg"), o.intOrNull("a"), o.intOrNull("b"))
    }
}

data class RuleStep(
    val action: String = "speak",
    val title: String = "",
    val content: String = "",
    val task: String = "",
    val channels: List<String> = emptyList(),
    val notifyResult: Boolean = false,
    val cookerTo: String = "",
    val speakLang: String = "",
    val speakSensor: String = "off",
    val vid: Int = 0,
    val vop: String = "on",
    val key: Long = System.nanoTime(),
) {
    fun toJson(): JSONObject = jsonOf(
        "action" to action, "title" to title, "content" to content, "task" to task, "channels" to channels,
        "notify_result" to notifyResult, "cooker_to" to cookerTo, "speak_lang" to speakLang,
        "speak_sensor" to speakSensor, "vid" to vid, "vop" to vop,
    )

    companion object {
        fun from(o: JSONObject) = RuleStep(
            action = o.str("action", "speak"), title = o.str("title"), content = o.str("content"), task = o.str("task"),
            channels = o.strs("channels"), notifyResult = o.bool("notify_result"), cookerTo = o.str("cooker_to"),
            speakLang = o.str("speak_lang"), speakSensor = o.str("speak_sensor"), vid = o.int("vid"), vop = o.str("vop", "on"),
        )
    }
}

data class Rule(
    val id: String = "",
    val name: String = "",
    val enabled: Boolean = true,
    val times: List<String> = listOf("06:30"),
    val days: List<Int> = listOf(1, 2, 3, 4, 5, 6, 7),
    val dates: List<String> = emptyList(),
    val action: String = "message",
    val title: String = "",
    val content: String = "",
    val task: String = "",
    val channels: List<String> = emptyList(),
    val notifyResult: Boolean = true,
    val cloud: Boolean = false,
    val cloudDelay: Int = 5,
    val cookerTo: String = "",
    val speakLang: String = "",
    val speakSensor: String = "",
    val vid: Int = 0,
    val vop: String = "on",
    val trigger: String = "time",
    val event: RuleEvent = RuleEvent(),
    val conds: List<Cond> = emptyList(),
    val winFrom: String = "",
    val winTo: String = "",
    val delay: Int = 0,
    val cooldown: Int = 60,
    val then: List<RuleStep> = emptyList(),
    val lastRun: String? = null,
    val lastOk: Boolean? = null,
    val lastMsg: String? = null,
) {
    val isEvent: Boolean get() = trigger == "event"

    fun toJson(): JSONObject {
        val o = jsonOf(
            "id" to id, "name" to name, "enabled" to enabled, "time" to (times.firstOrNull() ?: ""),
            "times" to times, "days" to days, "dates" to dates, "action" to action, "title" to title,
            "content" to content, "task" to task, "channels" to channels, "notify_result" to notifyResult,
            "cloud" to cloud, "cloud_delay" to cloudDelay, "cooker_to" to cookerTo, "speak_lang" to speakLang,
            "speak_sensor" to speakSensor, "vid" to vid, "vop" to vop, "trigger" to trigger,
            "win_from" to winFrom, "win_to" to winTo, "delay" to delay, "cooldown" to cooldown,
        )
        o.put("event", event.toJson())
        o.put("conds", JSONArray(conds.map { it.toJson() }))
        o.put("then", JSONArray(then.map { it.toJson() }))
        return o
    }

    /** 这一天会不会执行（指定日期优先，没有就看星期） */
    fun runsOn(day: LocalDate): Boolean =
        if (dates.isNotEmpty()) dates.contains(day.format(DAY)) else days.contains(day.dayOfWeek.value)

    val datesAllPast: Boolean get() = dates.maxOrNull()?.let { it < LocalDate.now().format(DAY) } ?: false

    /** 「12月25日、26日、27日」 */
    val datesText: String get() = datesText(dates)

    companion object {
        val DAY: DateTimeFormatter = DateTimeFormatter.ofPattern("yyyy-MM-dd")

        fun datesText(dates: List<String>): String {
            val out = mutableListOf<String>()
            var lastYM = ""
            val thisYear = LocalDate.now().year
            for (d in dates.sorted()) {
                val p = d.split("-").mapNotNull { it.toIntOrNull() }
                if (p.size != 3) continue
                val ym = "${p[0]}-${p[1]}"
                if (ym == lastYM) out.add("${p[2]}日") else {
                    out.add((if (p[0] != thisYear) "${p[0]}年" else "") + "${p[1]}月${p[2]}日")
                    lastYM = ym
                }
            }
            return out.joinToString("、")
        }

        fun from(o: JSONObject): Rule {
            val time = o.str("time", "06:30")
            val ts = o.strs("times")
            return Rule(
                id = o.str("id"), name = o.str("name"), enabled = o.bool("enabled", true),
                times = ts.ifEmpty { if (time.isEmpty()) emptyList() else listOf(time) },
                days = o.ints("days"), dates = o.strs("dates"), action = o.str("action", "message"),
                title = o.str("title"), content = o.str("content"), task = o.str("task"), channels = o.strs("channels"),
                notifyResult = o.bool("notify_result", true), cloud = o.bool("cloud"), cloudDelay = o.int("cloud_delay", 5),
                cookerTo = o.str("cooker_to"), speakLang = o.str("speak_lang"), speakSensor = o.str("speak_sensor"),
                vid = o.int("vid"), vop = o.str("vop", "on"), trigger = o.str("trigger", "time"),
                event = RuleEvent.from(o.obj("event")), conds = o.objs("conds").map { Cond.from(it) },
                winFrom = o.str("win_from"), winTo = o.str("win_to"), delay = o.int("delay"), cooldown = o.int("cooldown", 60),
                then = o.objs("then").map { RuleStep.from(it) },
                lastRun = o.strOrNull("last_run"), lastOk = o.boolOrNull("last_ok"), lastMsg = o.strOrNull("last_msg"),
            )
        }

        fun list(o: JSONObject) = o.objs("rules").map { from(it) }
    }
}

object Weekday {
    val names = listOf("一", "二", "三", "四", "五", "六", "日")

    fun describe(days: List<Int>): String {
        val s = days.toSet()
        if (s.size == 7) return "每天"
        if (s == setOf(1, 2, 3, 4, 5)) return "工作日"
        if (s == setOf(6, 7)) return "周末"
        return "每周" + days.sorted().joinToString("、") { names[it - 1] }
    }

    fun preset(days: List<Int>): String {
        val s = days.toSet()
        return when {
            s.size == 7 -> "all"
            s == setOf(1, 2, 3, 4, 5) -> "work"
            s == setOf(6, 7) -> "weekend"
            else -> "custom"
        }
    }

    fun daysFor(preset: String): List<Int>? = when (preset) {
        "all" -> listOf(1, 2, 3, 4, 5, 6, 7)
        "work" -> listOf(1, 2, 3, 4, 5)
        "weekend" -> listOf(6, 7)
        else -> null
    }
}

// ---------- 在家检测（规则里选「谁」「哪个区域」「哪个虚拟设备」要用） ----------

data class PresenceState(
    val people: List<Person>,
    val devices: List<Device>,
    val zones: List<Named>,
    val sensors: List<Named>,
    val virtual: List<VDev>,
    val sunOk: Boolean,
    val sunRise: Int,
    val sunSet: Int,
) {
    data class Person(val id: Int, val name: String, val home: Boolean)
    data class Device(val id: Int, val person: Int, val name: String)
    data class Named(val id: Int, val name: String)
    data class VDev(val id: Int, val name: String, val type: String, val on: Boolean)

    fun person(id: Int) = people.firstOrNull { it.id == id }
    fun device(id: Int) = devices.firstOrNull { it.id == id }
    fun zone(id: Int) = if (id == 0) null else zones.firstOrNull { it.id == id }
    fun fullName(d: Device) = (person(d.person)?.name ?: "") + "的" + d.name

    val switches: List<VDev> get() = virtual.filter { it.type != "button" }
    val buttons: List<VDev> get() = virtual.filter { it.type == "button" }

    fun sunText(name: String, base: Int, off: Int): String {
        var t = if (off == 0) name else if (off < 0) "${name}前 ${-off} 分钟" else "${name}后 $off 分钟"
        if (base >= 0 && sunOk) {
            val m = ((base + off) % 1440 + 1440) % 1440
            t += String.format(" %02d:%02d", m / 60, m % 60)
        }
        return t
    }

    /** 条件的中文说明 */
    fun describe(c: Cond): String {
        val zn = zone(c.zone)?.name ?: "?"
        return when (c.kind) {
            1 -> (device(c.target)?.let { fullName(it) } ?: "?") + if (c.neg) " 不在家" else " 在家"
            2 -> (person(c.target)?.name ?: "?") + if (c.neg) " 不在家" else " 在家"
            3 -> (device(c.target)?.let { fullName(it) } ?: "?") + (if (c.neg) " 不在" else " 在") + zn
            4 -> (person(c.target)?.name ?: "?") + (if (c.neg) " 不在" else " 在") + zn
            5 -> if (c.neg) "家里没人" else "有人在家"
            6 -> zn + if (c.neg) "没人" else "有人"
            7 -> "「" + (virtual.firstOrNull { it.id == c.target }?.name ?: "?") + "」" + if (c.neg) "关着" else "开着"
            8 -> "「" + (sensors.firstOrNull { it.id == c.target }?.name ?: "?") + "」" + if (c.neg) "没触发" else "触发了"
            9 -> {
                val r = sunText("日出", sunRise, c.a ?: 0)
                val s = sunText("日落", sunSet, c.b ?: 0)
                if (c.neg) "天黑了（$s → $r）" else "天亮着（$r → $s）"
            }
            else -> "?"
        }
    }

    companion object {
        fun from(o: JSONObject): PresenceState {
            val sun = o.obj("sun")
            return PresenceState(
                people = o.objs("people").map { Person(it.int("id"), it.str("name"), it.bool("home")) },
                devices = o.objs("devices").map { Device(it.int("id"), it.int("person"), it.str("name")) },
                zones = o.objs("zones").map { Named(it.int("id"), it.str("name")) },
                sensors = o.objs("sensors").map { Named(it.int("id"), it.str("name")) },
                virtual = o.objs("virtual").map { VDev(it.int("id"), it.str("name"), it.str("type"), it.bool("on")) },
                sunOk = sun?.bool("ok") ?: false, sunRise = sun?.int("rise", -1) ?: -1, sunSet = sun?.int("set", -1) ?: -1,
            )
        }
    }
}

object RuleText {
    val eventNames = listOf(
        "arrive" to "有人到家", "leave" to "有人出门", "first_home" to "有人回家（家里原来没人）", "nobody" to "家里没人了",
        "sensor_on" to "自定义传感器触发", "sensor_off" to "自定义传感器恢复",
        "zone_on" to "某个区域有人了", "zone_off" to "某个区域没人了", "device_zone" to "某台设备进入某个区域",
        "virtual_on" to "虚拟设备被打开", "virtual_off" to "虚拟设备被关闭", "button" to "虚拟按钮被按",
    )
    val pressNames = listOf("" to "任意", "single" to "单击", "double" to "双击", "long" to "长按")

    fun event(r: Rule, st: PresenceState?): String {
        val e = r.event
        val person = st?.person(e.target)?.name
        val zone = st?.zone(e.zone)?.name ?: "某区域"
        val vname = st?.virtual?.firstOrNull { it.id == e.target }?.name ?: "虚拟设备"
        val sname = st?.sensors?.firstOrNull { it.id == e.target }?.name ?: "传感器"
        return when (e.type) {
            "arrive" -> if (e.target == 0) "有人到家" else "${person ?: "某人"}到家"
            "leave" -> if (e.target == 0) "有人出门" else "${person ?: "某人"}出门"
            "first_home" -> "有人回家（家里原来没人）"
            "nobody" -> "家里没人了"
            "sensor_on" -> "「$sname」触发"
            "sensor_off" -> "「$sname」恢复"
            "zone_on" -> "${zone}有人了"
            "zone_off" -> "${zone}没人了"
            "device_zone" -> {
                val d = st?.device(e.target)?.let { st.fullName(it) }
                (if (e.target == 0) "有设备" else (d ?: "某设备")) + "进入$zone"
            }
            "virtual_on" -> "「$vname」被打开"
            "virtual_off" -> "「$vname」被关闭"
            "button" -> "「$vname」被" + (if (e.press.isEmpty()) "按" else pressNames.firstOrNull { it.first == e.press }?.second ?: "按")
            else -> "某件事发生"
        }
    }

    fun virtualOp(vid: Int, op: String, st: PresenceState?): String {
        val name = st?.virtual?.firstOrNull { it.id == vid }?.name ?: "虚拟设备 $vid"
        val o = when (op) {
            "off" -> "关掉"; "toggle" -> "切换"; "single" -> "单击"; "double" -> "双击"; "long" -> "长按"; else -> "打开"
        }
        return "$o「$name」"
    }

    fun seconds(s: Int): String = when {
        s < 60 -> "$s 秒"
        s % 3600 == 0 -> "${s / 3600} 小时"
        s >= 3600 -> "${s / 3600} 小时 ${(s % 3600) / 60} 分"
        s % 60 == 0 -> "${s / 60} 分钟"
        else -> "${s / 60} 分 ${s % 60} 秒"
    }

    fun extra(r: Rule): String {
        val parts = mutableListOf<String>()
        if (r.winFrom.isNotEmpty()) parts.add("${r.winFrom}–${r.winTo}")
        if (r.conds.isNotEmpty()) parts.add("${r.conds.size} 个条件")
        if (r.delay > 0) parts.add("等 ${seconds(r.delay)} 再做")
        return parts.joinToString(" · ")
    }

    fun step(s: RuleStep, st: PresenceState?, channels: List<Channel>, tasks: List<TaskItem>): String = when (s.action) {
        "message" -> {
            val names = s.channels.mapNotNull { id -> channels.firstOrNull { it.id == id }?.name }
            "推送到 " + (if (names.isEmpty()) "（没选渠道）" else names.joinToString("、")) + "：" + s.content
        }
        "task" -> "运行「" + (tasks.firstOrNull { it.name == s.task }?.displayName ?: s.task) + "」"
        "speak" -> "音箱念「${s.content}」"
        "virtual" -> virtualOp(s.vid, s.vop, st)
        "cooker" -> "检查电饭锅"
        else -> s.action
    }

    /** 规则卡片下面那行：做什么 */
    fun action(r: Rule, st: PresenceState?, channels: List<Channel>, tasks: List<TaskItem>): String = when (r.action) {
        "message" -> {
            val names = r.channels.mapNotNull { id -> channels.firstOrNull { it.id == id }?.name }
            "推送到 " + (if (names.isEmpty()) "（没选渠道）" else names.joinToString("、"))
        }
        "task" -> "运行「" + (tasks.firstOrNull { it.name == r.task }?.displayName ?: r.task) + "」"
        "speak" -> "音箱念「${r.content}」"
        "virtual" -> virtualOp(r.vid, r.vop, st)
        "cooker" -> "检查电饭锅有没有煮"
        else -> r.action
    }
}
