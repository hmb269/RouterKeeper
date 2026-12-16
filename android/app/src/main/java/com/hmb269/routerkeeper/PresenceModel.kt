package com.hmb269.routerkeeper

import org.json.JSONArray
import org.json.JSONObject

/** ESP32「阿波在家」的完整状态（presence.state 原样转过来的） */
data class Esp(
    val raw: JSONObject,
    val v: String,
    val node: String,
    val up: Int?,
    val ip: String?,
    val wrssi: Int?,
    val people: List<Person>,
    val devices: List<Device>,
    val zones: List<Zone>,
    val sensors: List<Sensor>,
    val virtual: List<VDev>,
    val mi: List<MiSensor>?,
    val enroll: Enroll?,
    val hkPaired: Boolean?,
    val hkCode: String,
    val mqttOn: Boolean?,
    val s: Conf,
    val host: String,
    val autoHost: Boolean,
    val bridgeOk: Boolean?,
) {
    data class Person(val id: Int, val name: String, val rule: Int, val main: Int, val home: Boolean)
    data class Device(
        val id: Int, val person: Int, val name: String, val type: String, val ip: String, val age: Int, val rssi: Int,
        val wifi: Boolean?, val here: Boolean, val zone: Int, val gap: Double?,
    )
    data class Zone(val id: Int, val name: String, val hi: Int, val lo: Int, val occ: Boolean)
    data class Sensor(
        val id: Int, val name: String, val mode: Int, val onDelay: Int, val offDelay: Int, val state: Boolean,
        val conds: List<Cond>, val trig: Int, val pulse: Int,
    )
    data class VDev(val id: Int, val name: String, val type: String, val autoOff: Int, val persist: Boolean, val on: Boolean)
    data class MiSensor(val id: Int, val name: String, val mac: String, val door: Boolean, val st: Int, val bat: Int, val seen: Int, val chg: Int)
    data class Enroll(val on: Boolean, val left: Int, val person: Int, val type: String, val result: String)
    data class Conf(
        val away: Int, val hold: Int?, val door: Int?, val dw: Int?, val dm: Int?, val dago: Int?, val rssi: Int?, val lb: Int?,
        val zh: Int?, val zs: Int?, val scan: Int?,
    )

    fun person(id: Int) = people.firstOrNull { it.id == id }
    fun devicesOf(p: Person) = devices.filter { it.person == p.id }
    fun zone(id: Int) = if (id == 0) null else zones.firstOrNull { it.id == id }
    val rulesView: PresenceState get() = PresenceState.from(raw)

    val summary: String
        get() {
            val home = people.filter { it.home }.map { it.name }
            return when {
                people.isEmpty() -> "还没有成员"
                home.isEmpty() -> "家里没人"
                home.size == people.size && people.size > 1 -> "都在家"
                else -> home.joinToString("、") + " 在家"
            }
        }

    fun ruleText(p: Person): String {
        if (p.rule == 2) devices.firstOrNull { it.id == p.main && it.person == p.id }?.let { return "以「${it.name}」为准" }
        return if (p.rule == 0) "以手表为准" else "任一设备在家就算"
    }

    companion object {
        fun from(o: JSONObject): Esp {
            val s = o.obj("s") ?: JSONObject()
            val e = o.obj("enroll")
            val hk = o.obj("hk")
            return Esp(
                raw = o, v = o.str("v"), node = o.str("node"), up = o.intOrNull("up"), ip = o.strOrNull("ip"), wrssi = o.intOrNull("wrssi"),
                people = o.objs("people").map { Person(it.int("id"), it.str("name"), it.int("rule"), it.int("main"), it.bool("home")) },
                devices = o.objs("devices").map {
                    Device(it.int("id"), it.int("person"), it.str("name"), it.str("type", "watch"), it.str("ip"), it.int("age", -1),
                        it.int("rssi"), it.boolOrNull("wifi"), it.bool("here"), it.int("zone"), it.dbl("gap"))
                },
                zones = o.objs("zones").map { Zone(it.int("id"), it.str("name"), it.int("hi", -40), it.int("lo", -60), it.bool("occ")) },
                sensors = o.objs("sensors").map {
                    Sensor(it.int("id"), it.str("name"), it.int("mode"), it.int("on_delay"), it.int("off_delay"), it.bool("state"),
                        it.objs("conds").map { c -> Cond.from(c) }, it.int("trig"), it.int("pulse", 10))
                },
                virtual = o.objs("virtual").map { VDev(it.int("id"), it.str("name"), it.str("type", "switch"), it.int("auto_off"), it.bool("persist"), it.bool("on")) },
                mi = if (o.has("mi")) o.objs("mi").map {
                    MiSensor(it.int("id"), it.str("name"), it.str("mac"), it.bool("door"), it.int("st", -1), it.int("bat", -1), it.int("seen", -1), it.int("chg", -1))
                } else null,
                enroll = e?.let { Enroll(it.bool("on"), it.int("left"), it.int("person"), it.str("type"), it.str("result")) },
                hkPaired = hk?.bool("paired"), hkCode = hk?.str("code") ?: "",
                mqttOn = o.obj("mqtt")?.bool("on"),
                s = Conf(s.int("away", 30), s.intOrNull("hold"), s.intOrNull("door"), s.intOrNull("dw"), s.intOrNull("dm"), s.intOrNull("dago"),
                    s.intOrNull("rssi"), s.intOrNull("lb"), s.intOrNull("zh"), s.intOrNull("zs"), s.intOrNull("scan")),
                host = o.str("host"), autoHost = o.bool("auto_host"), bridgeOk = o.obj("bridge")?.bool("ok"),
            )
        }
    }
}

object PFmt {
    fun ago(s: Int): String = when {
        s < 0 -> "未检测到"
        s < 5 -> "刚刚"
        s < 60 -> "$s 秒前"
        s < 3600 -> "${s / 60} 分钟前"
        else -> "${s / 3600} 小时前"
    }

    fun typeName(t: String) = when (t) { "watch" -> "手表"; "phone" -> "手机"; else -> "其他" }
    fun typeIcon(t: String) = when (t) { "watch" -> "⌚"; "phone" -> "📱"; else -> "📡" }

    fun seconds(s: Int): String = when {
        s == 0 -> "0 秒"
        s < 60 -> "$s 秒"
        s % 60 == 0 -> "${s / 60} 分钟"
        else -> "${s / 60} 分 ${s % 60} 秒"
    }

    fun detail(d: Esp.Device, zone: String?): String {
        val parts = mutableListOf<String>()
        if (zone != null) parts.add("在$zone")
        parts.add(if (d.age < 0) "蓝牙未检测到" else "蓝牙 ${d.rssi} dBm · ${ago(d.age)}")
        val g = d.gap
        if (g != null && g >= 0 && d.age >= 0) parts.add("最长断 " + (if (g < 10) String.format("%.1f", g) else g.toInt().toString()) + " 秒")
        d.wifi?.let { parts.add(if (it) "Wi-Fi 在线" else "Wi-Fi 离线") }
        return parts.joinToString(" · ")
    }

    fun condsJson(conds: List<Cond>): JSONArray = JSONArray(conds.map { it.toJson() })
}
