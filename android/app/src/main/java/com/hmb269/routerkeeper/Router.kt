package com.hmb269.routerkeeper

import android.content.Context
import android.content.SharedPreferences
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import org.eclipse.paho.client.mqttv3.IMqttActionListener
import org.eclipse.paho.client.mqttv3.IMqttDeliveryToken
import org.eclipse.paho.client.mqttv3.IMqttToken
import org.eclipse.paho.client.mqttv3.MqttAsyncClient
import org.eclipse.paho.client.mqttv3.MqttCallback
import org.eclipse.paho.client.mqttv3.MqttConnectOptions
import org.eclipse.paho.client.mqttv3.MqttMessage
import org.eclipse.paho.client.mqttv3.persist.MemoryPersistence
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.net.ConnectException
import java.net.HttpURLConnection
import java.net.NoRouteToHostException
import java.net.SocketTimeoutException
import java.net.URL
import java.net.UnknownHostException
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

// ---------- JSON 小工具（路由器返回的字段可能缺，缺的用默认值） ----------

fun JSONObject.str(k: String, d: String = ""): String = if (has(k) && !isNull(k)) optString(k, d) else d
fun JSONObject.strOrNull(k: String): String? = if (has(k) && !isNull(k)) optString(k) else null
fun JSONObject.int(k: String, d: Int = 0): Int = if (has(k) && !isNull(k)) optInt(k, d) else d
fun JSONObject.intOrNull(k: String): Int? = if (has(k) && !isNull(k)) optInt(k) else null
fun JSONObject.dbl(k: String): Double? = if (has(k) && !isNull(k)) optDouble(k) else null
fun JSONObject.bool(k: String, d: Boolean = false): Boolean = if (has(k) && !isNull(k)) optBoolean(k, d) else d
fun JSONObject.boolOrNull(k: String): Boolean? = if (has(k) && !isNull(k)) optBoolean(k) else null
fun JSONObject.obj(k: String): JSONObject? = optJSONObject(k)

fun JSONObject.objs(k: String): List<JSONObject> {
    val a = optJSONArray(k) ?: return emptyList()
    return (0 until a.length()).mapNotNull { a.optJSONObject(it) }
}

fun JSONObject.strs(k: String): List<String> {
    val a = optJSONArray(k) ?: return emptyList()
    return (0 until a.length()).mapNotNull { if (a.isNull(it)) null else a.optString(it) }
}

fun JSONObject.ints(k: String): List<Int> {
    val a = optJSONArray(k) ?: return emptyList()
    return (0 until a.length()).map { a.optInt(it) }
}

fun jsonOf(vararg pairs: Pair<String, Any?>): JSONObject {
    val o = JSONObject()
    for ((k, v) in pairs) {
        when (v) {
            null -> o.put(k, JSONObject.NULL)
            is List<*> -> o.put(k, JSONArray(v))
            else -> o.put(k, v)
        }
    }
    return o
}

class ApiException(msg: String) : Exception(msg)

// ---------- 连接设置 ----------

data class ConnSettings(
    val host: String = "",
    val port: String = "8883",
    val username: String = "",
    val password: String = "",
    val token: String = "",
    val lanHost: String = "192.168.31.2",
) {
    fun toJson(): JSONObject = jsonOf(
        "host" to host, "port" to port, "username" to username, "password" to password,
        "token" to token, "lanHost" to lanHost,
    )

    companion object {
        fun fromJson(o: JSONObject) = ConnSettings(
            host = o.str("host"),
            port = o.str("port", "8883").ifBlank { "8883" },
            username = o.str("username"),
            password = o.str("password"),
            token = o.str("token"),
            lanHost = o.str("lanHost", "192.168.31.2").ifBlank { "192.168.31.2" },
        )

        /** 苹果版「设置 → 只复制连接设置」复制出来的那串：路由管家设置:<base64 JSON> */
        fun fromIosExport(text: String): ConnSettings? {
            var t = text.trim()
            val p = "路由管家设置:"
            val i = t.indexOf(p)
            if (i >= 0) t = t.substring(i + p.length)
            t = t.filterNot { it.isWhitespace() }
            return try {
                val raw = String(android.util.Base64.decode(t, android.util.Base64.DEFAULT), Charsets.UTF_8)
                val o = JSONObject(raw)
                val c = o.optJSONObject("conn") ?: o
                fromJson(c).takeIf { it.host.isNotBlank() }
            } catch (e: Exception) {
                null
            }
        }
    }
}

sealed class ConnStatus {
    object Idle : ConnStatus()
    object Connecting : ConnStatus()
    object Connected : ConnStatus()
    data class Failed(val msg: String) : ConnStatus()
}

/** 弹一句提示（底部 Snackbar） */
object Toasts {
    val flow = MutableSharedFlow<String>(extraBufferCapacity = 8)
    fun show(msg: String) { flow.tryEmit(msg) }
}

/**
 * 跟路由器上的 app_api.py 对话（跟苹果版一样）：
 * 在外面走 MQTT：发到 home/app/req，路由器把结果回到 home/app/resp/<本机ID>；
 * 在家里有些操作（更新路由器端、改脚本、改文件）只能走内网 http://路由器:8089。
 */
object Router {
    private const val REQ_TOPIC = "home/app/req"
    const val LAN_PORT = 8089

    private lateinit var prefs: SharedPreferences
    lateinit var app: Context
        private set

    val settings = MutableStateFlow(ConnSettings())
    val status = MutableStateFlow<ConnStatus>(ConnStatus.Idle)
    /** 每次连上 +1，页面用它来触发刷新 */
    val generation = MutableStateFlow(0)

    lateinit var clientId: String
        private set

    /** App 在前台（小组件后台刷新完要不要断开看这个） */
    @Volatile var foreground = false

    @Volatile private var client: MqttAsyncClient? = null
    private val pending = ConcurrentHashMap<String, CompletableDeferred<Any?>>()

    fun init(ctx: Context) {
        if (::prefs.isInitialized) return
        app = ctx.applicationContext
        prefs = app.getSharedPreferences("rk", Context.MODE_PRIVATE)
        settings.value = prefs.getString("conn", null)?.let {
            runCatching { ConnSettings.fromJson(JSONObject(it)) }.getOrNull()
        } ?: ConnSettings()
        clientId = prefs.getString("clientId", null)
            ?: ("rk-android-" + UUID.randomUUID().toString().take(8)).also { prefs.edit().putString("clientId", it).apply() }
    }

    fun pref(): SharedPreferences = prefs

    val isConfigured: Boolean get() = settings.value.host.isNotBlank() && settings.value.token.isNotEmpty()
    val isConnected: Boolean get() = status.value == ConnStatus.Connected
    private val replyTopic: String get() = "home/app/resp/$clientId"

    fun save(s: ConnSettings) {
        settings.value = s
        prefs.edit().putString("conn", s.toJson().toString()).apply()
        reconnect()
    }

    // ---------- 连接 ----------

    fun connect() {
        if (!isConfigured) {
            status.value = ConnStatus.Failed("先在「设置」里填好服务器地址和令牌")
            return
        }
        val st = status.value
        if (st == ConnStatus.Connecting || st == ConnStatus.Connected) return
        start()
    }

    fun reconnect() {
        teardown("重新连接")
        if (isConfigured) start() else status.value = ConnStatus.Failed("先在「设置」里填好服务器地址和令牌")
    }

    fun disconnect() {
        teardown(null)
        status.value = ConnStatus.Idle
    }

    private fun start() {
        status.value = ConnStatus.Connecting
        val s = settings.value
        val port = s.port.trim().toIntOrNull() ?: 8883
        try {
            val c = MqttAsyncClient("ssl://${s.host.trim()}:$port", clientId, MemoryPersistence())
            client = c
            c.setCallback(object : MqttCallback {
                override fun connectionLost(cause: Throwable?) {
                    if (client !== c) return
                    client = null
                    failAll("连接断开了")
                    status.value = ConnStatus.Failed("连接断开了" + (cause?.message?.let { "：$it" } ?: ""))
                }

                override fun messageArrived(topic: String?, message: MqttMessage?) {
                    if (topic == replyTopic && message != null) handleReply(message.payload)
                }

                override fun deliveryComplete(token: IMqttDeliveryToken?) {}
            })
            val opts = MqttConnectOptions().apply {
                isCleanSession = true
                keepAliveInterval = 30
                connectionTimeout = 10
                isAutomaticReconnect = false
                if (s.username.isNotEmpty()) userName = s.username
                if (s.password.isNotEmpty()) password = s.password.toCharArray()
            }
            c.connect(opts, null, object : IMqttActionListener {
                override fun onSuccess(asyncActionToken: IMqttToken?) {
                    if (client !== c) return
                    try {
                        c.subscribe(replyTopic, 1, null, object : IMqttActionListener {
                            override fun onSuccess(t: IMqttToken?) {
                                if (client !== c) return
                                status.value = ConnStatus.Connected
                                generation.value = generation.value + 1
                            }

                            override fun onFailure(t: IMqttToken?, e: Throwable?) {
                                if (client !== c) return
                                status.value = ConnStatus.Failed("订阅失败：${e?.message ?: ""}")
                            }
                        })
                    } catch (e: Exception) {
                        status.value = ConnStatus.Failed("订阅失败：${e.message}")
                    }
                }

                override fun onFailure(asyncActionToken: IMqttToken?, exception: Throwable?) {
                    if (client !== c) return
                    client = null
                    status.value = ConnStatus.Failed("连不上服务器：" + friendly(exception))
                }
            })
        } catch (e: Exception) {
            client = null
            status.value = ConnStatus.Failed("连不上服务器：" + friendly(e))
        }
    }

    private fun friendly(e: Throwable?): String {
        if (e == null) return "未知原因"
        val msg = (e.cause?.message ?: e.message ?: e.toString())
        return when {
            msg.contains("Not authorized", true) || msg.contains("Bad user name", true) -> "用户名或密码不对"
            msg.contains("timed out", true) || e.cause is SocketTimeoutException -> "连接超时（地址、端口对吗？网络通吗？）"
            e.cause is UnknownHostException -> "找不到这个服务器地址"
            else -> msg
        }
    }

    private fun teardown(reason: String?) {
        val c = client
        client = null
        failAll(reason ?: "连接已断开")
        if (c != null) {
            Thread {
                try { c.disconnectForcibly(500, 1000) } catch (_: Exception) {}
                try { c.close() } catch (_: Exception) {}
            }.start()
        }
    }

    private fun failAll(msg: String) {
        val all = pending.values.toList()
        pending.clear()
        all.forEach { it.completeExceptionally(ApiException(msg)) }
    }

    private fun handleReply(payload: ByteArray) {
        val o = runCatching { JSONObject(String(payload, Charsets.UTF_8)) }.getOrNull() ?: return
        val id = o.str("id")
        val d = pending.remove(id) ?: return
        if (o.bool("ok")) {
            d.complete(if (o.has("data") && !o.isNull("data")) o.get("data") else JSONObject())
        } else {
            d.completeExceptionally(ApiException(o.str("msg", "路由器返回失败")))
        }
    }

    // ---------- 请求 ----------

    suspend fun call(action: String, data: JSONObject = JSONObject(), timeoutMs: Long = 15_000): Any? {
        if (status.value != ConnStatus.Connected) {
            connect()
            var i = 0
            while (status.value == ConnStatus.Connecting && i < 50) { delay(200); i++ }
        }
        val c = client
        val st = status.value
        if (st != ConnStatus.Connected || c == null) {
            throw ApiException(if (st is ConnStatus.Failed) st.msg else "还没连上路由器")
        }
        val id = UUID.randomUUID().toString().take(8)
        val req = JSONObject()
            .put("id", id)
            .put("token", settings.value.token)
            .put("action", action)
            .put("data", data)
            .put("reply", replyTopic)
        val d = CompletableDeferred<Any?>()
        pending[id] = d
        try {
            withContext(Dispatchers.IO) { c.publish(REQ_TOPIC, req.toString().toByteArray(Charsets.UTF_8), 1, false) }
        } catch (e: Exception) {
            pending.remove(id)
            throw ApiException("发不出去：${e.message}")
        }
        return try {
            withTimeout(timeoutMs) { d.await() }
        } catch (e: TimeoutCancellationException) {
            pending.remove(id)
            throw ApiException("路由器没有回应。确认路由器端已安装并重启了 task-trigger")
        }
    }

    /** 返回 data 对象 */
    suspend fun get(action: String, data: JSONObject = JSONObject(), timeoutMs: Long = 15_000): JSONObject =
        (call(action, data, timeoutMs) as? JSONObject) ?: JSONObject()


    /** 内网通道（只在家里 Wi-Fi 下能用） */
    suspend fun lan(action: String, data: JSONObject = JSONObject(), timeoutMs: Int = 8_000): JSONObject =
        withContext(Dispatchers.IO) {
            val host = settings.value.lanHost.trim()
            if (host.isEmpty()) throw ApiException("先在设置里填路由器内网地址")
            val body = JSONObject()
                .put("id", UUID.randomUUID().toString())
                .put("token", settings.value.token)
                .put("action", action)
                .put("data", data)
            val text: String
            try {
                val conn = URL("http://$host:$LAN_PORT/").openConnection() as HttpURLConnection
                conn.connectTimeout = minOf(timeoutMs, 5_000)
                conn.readTimeout = timeoutMs
                conn.requestMethod = "POST"
                conn.doOutput = true
                conn.setRequestProperty("Content-Type", "application/json")
                conn.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
                val code = conn.responseCode
                val stream = if (code >= 400) conn.errorStream else conn.inputStream
                text = stream?.bufferedReader(Charsets.UTF_8)?.use(BufferedReader::readText) ?: ""
                conn.disconnect()
            } catch (e: SocketTimeoutException) {
                throw ApiException("连不上路由器内网（$host）：等了 ${timeoutMs / 1000} 秒没回复（要连家里 Wi-Fi）")
            } catch (e: ConnectException) {
                throw ApiException("连不上路由器内网（$host）：$LAN_PORT 端口没响应，或者手机没连家里 Wi-Fi")
            } catch (e: NoRouteToHostException) {
                throw ApiException("连不上路由器内网（$host）：手机到不了这个地址，要连家里 Wi-Fi")
            } catch (e: Exception) {
                throw ApiException("连不上路由器内网（$host）：${e.message}")
            }
            val o = runCatching { JSONObject(text) }.getOrNull() ?: throw ApiException("路由器返回的数据看不懂")
            if (!o.bool("ok")) throw ApiException(o.str("msg", "路由器返回失败"))
            o.optJSONObject("data") ?: JSONObject()
        }
}

/** App 里带的路由器端 app_api.py（编译时从仓库 router/ 复制进来） */
object BundledRouter {
    val code: String? by lazy {
        runCatching { Router.app.assets.open("app_api.py").bufferedReader(Charsets.UTF_8).use { it.readText() } }.getOrNull()
    }

    val version: String? by lazy {
        code?.lineSequence()?.firstOrNull { it.startsWith("VERSION = \"") }
            ?.removePrefix("VERSION = ")?.replace("\"", "")?.trim()
    }

    /** "1.10" > "1.9" 这种按数字比 */
    fun newer(a: String, than: String): Boolean {
        val x = a.split(".").mapNotNull { it.toIntOrNull() }
        val y = than.split(".").mapNotNull { it.toIntOrNull() }
        for (i in 0 until maxOf(x.size, y.size)) {
            val p = x.getOrElse(i) { 0 }
            val q = y.getOrElse(i) { 0 }
            if (p != q) return p > q
        }
        return false
    }
}
