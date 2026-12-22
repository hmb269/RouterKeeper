package com.hmb269.routerkeeper

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Checkbox
import androidx.compose.material3.TextButton
import androidx.compose.ui.Alignment
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch
import org.json.JSONObject

/** 推送管理：路由器上所有会推送的来源单独开关；推送账号和开关导入导出（和苹果版同一套接口） */
data class PushItem(val key: String, val label: String, val group: String, val desc: String, val on: Boolean,
                    val count: Int, val lastAt: String?, val last: String, val to: List<String> = emptyList(), val defaultTo: String = "") {
    companion object {
        fun list(o: JSONObject): List<PushItem> {
            val a = o.optJSONArray("items") ?: return emptyList()
            return (0 until a.length()).map { i ->
                val x = a.getJSONObject(i)
                PushItem(x.optString("key"), x.optString("label"), x.optString("group"), x.optString("desc"),
                    x.optBoolean("on", true), x.optInt("count"), if (x.isNull("last_at")) null else x.optString("last_at").ifEmpty { null },
                    x.optString("last"),
                    x.optJSONArray("to")?.let { t -> (0 until t.length()).map { t.optString(it) } } ?: emptyList(),
                    x.optString("default_to"))
            }
        }
    }
}

data class PushChan(val id: String, val name: String)

private fun pushChans(o: JSONObject): List<PushChan> {
    val a = o.optJSONArray("channels") ?: return emptyList()
    return (0 until a.length()).map { PushChan(a.getJSONObject(it).optString("id"), a.getJSONObject(it).optString("name")) }
}

private val pushGroups = listOf("系统功能", "自动化", "我的脚本", "定时任务", "其它")

private fun pushFooter(g: String): String? = when (g) {
    "系统功能" -> "关掉后这个功能照常运行，只是不推送。"
    "自动化" -> "只管规则里的推送，规则本身还会执行（要停规则到「自动化」里关）。"
    "我的脚本" -> "脚本照常跑，里面 push() 发的消息不再推。"
    "定时任务" -> "路由器上定时任务直接发的企业微信（摄像头视频、电饭锅等），推过一次才会出现在这里。"
    else -> null
}

@Composable
fun PushCenterScreen() {
    val status by Router.status.collectAsState()
    val gen by Router.generation.collectAsState()
    val nav = LocalNav.current
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var items by remember { mutableStateOf<List<PushItem>>(emptyList()) }
    var chans by remember { mutableStateOf<List<PushChan>>(emptyList()) }
    var routing by remember { mutableStateOf<PushItem?>(null) }
    var busy by remember { mutableStateOf(false) }
    var pendingImport by remember { mutableStateOf<String?>(null) }
    var pendingSave by remember { mutableStateOf<String?>(null) }

    suspend fun load() {
        try { val r = Router.get("push.list"); items = PushItem.list(r); chans = pushChans(r) } catch (e: Exception) {
            val m = e.message ?: "读不到"
            Toasts.show(if (m.contains("不认识")) "路由器端要更新到 13.2：打开路由管家会自动更新" else m)
        }
    }
    LaunchedEffect(gen, status) { if (status == ConnStatus.Connected) load() }

    fun toggle(it: PushItem, on: Boolean) {
        items = items.map { x -> if (x.key == it.key) x.copy(on = on) else x }
        scope.launch {
            try {
                Router.get("push.toggle", jsonOf("key" to it.key, "on" to on))
                Toasts.show(if (on) "「${it.label}」推送已打开" else "「${it.label}」推送已关闭")
            } catch (e: Exception) {
                items = items.map { x -> if (x.key == it.key) x.copy(on = !on) else x }
                Toasts.show(e.message ?: "改不了")
            }
        }
    }

    val saver = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/json")) { uri ->
        val text = pendingSave
        pendingSave = null
        if (uri == null || text == null) return@rememberLauncherForActivityResult
        try {
            ctx.contentResolver.openOutputStream(uri)?.use { it.write(text.toByteArray(Charsets.UTF_8)) }
            Toasts.show("已导出。文件里有企业微信密钥，别发给别人")
        } catch (e: Exception) { Toasts.show("保存失败：${e.message}") }
    }
    val opener = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri == null) return@rememberLauncherForActivityResult
        val t = runCatching { ctx.contentResolver.openInputStream(uri)?.use { it.readBytes().toString(Charsets.UTF_8) } }.getOrNull()
        if (t == null || !t.contains("rk_push")) Toasts.show("这不是路由管家导出的推送设置") else pendingImport = t
    }

    fun export(copy: Boolean) {
        busy = true
        scope.launch {
            try {
                val r = Router.lan("push.export", timeoutMs = 15_000)
                val text = r.optString("text")
                if (copy) {
                    (ctx.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager).setPrimaryClip(ClipData.newPlainText("推送设置", text))
                    Toasts.show("已复制：${r.optString("summary")}。里面有密钥，别乱贴")
                } else {
                    pendingSave = text
                    saver.launch("路由管家推送设置.json")
                }
            } catch (e: Exception) { Toasts.show(e.message ?: "导出失败") }
            busy = false
        }
    }

    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
        BackBar("推送管理")
        val off = items.count { !it.on }
        Text(if (status == ConnStatus.Connected) "${items.size} 个推送" + if (off > 0) " · 关了 $off 个" else " · 全部开着" else "未连接",
            color = RK.dim, fontSize = 13.sp, modifier = Modifier.padding(start = 20.dp, bottom = 6.dp))
        if (status != ConnStatus.Connected) {
            GateCard()
        } else {
            pushGroups.forEach { g ->
                val list = items.filter { it.group == g }
                if (list.isNotEmpty()) {
                    Section(g, footer = pushFooter(g)) {
                        list.forEachIndexed { i, it ->
                            if (i > 0) RowDivider()
                            val sub = listOfNotNull(it.desc.ifEmpty { null },
                                it.lastAt?.let { at -> "最近 ${at.take(16)}" + (if (it.last.isNotEmpty()) " · ${it.last}" else "") + " · 共 ${it.count} 次" })
                                .joinToString("\n").ifEmpty { null }
                            SwitchRow(it.label, it.on, sub = sub) { v -> toggle(it, v) }
                            val toTxt = if (it.to.isNotEmpty()) "推给：" + it.to.joinToString("、") { id -> chans.firstOrNull { c -> c.id == id }?.name ?: id }
                                else "推给：" + it.defaultTo.ifEmpty { "原来的设置" } + "（默认）"
                            Text("$toTxt  ›", color = RK.accent, fontSize = 12.sp,
                                modifier = Modifier.clickable { routing = it }.padding(bottom = 10.dp))
                        }
                    }
                }
            }
            Section("推送账号", footer = "企业微信自建应用在路由器的 camera_config.py 里；Webhook（群机器人、Bark、钉钉、飞书……）在这里加。") {
                NavRow("企业微信应用 / Webhook") { nav.push(Page.Channels) }
            }
            Section("导入导出", footer = "导出的文件里有企业微信的 Secret 和 Webhook 地址，只自己留着用（换路由器、重装时导回去）。导入、导出要连着家里 Wi-Fi。") {
                NavRow("导出成文件", enabled = !busy) { export(false) }
                RowDivider()
                NavRow("复制到剪贴板", enabled = !busy) { export(true) }
                RowDivider()
                NavRow("从文件导入", enabled = !busy) { opener.launch(arrayOf("application/json", "text/plain", "*/*")) }
                RowDivider()
                NavRow("从剪贴板导入", enabled = !busy) {
                    val t = (ctx.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager).primaryClip?.getItemAt(0)?.text?.toString()
                    if (t != null && t.contains("rk_push")) pendingImport = t else Toasts.show("剪贴板里没有导出的推送设置")
                }
            }
        }
        Gap(90)
    }

    routing?.let { item ->
        var picked by remember(item.key) { mutableStateOf(item.to.toSet()) }
        AlertDialog(
            onDismissRequest = { routing = null },
            title = { Text("「${item.label}」推给谁") },
            text = {
                Column {
                    Row(Modifier.fillMaxWidth().clickable { picked = emptySet() }.padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                        Checkbox(picked.isEmpty(), onCheckedChange = { picked = emptySet() })
                        Column {
                            Text("用原来的设置")
                            Text(item.defaultTo.ifEmpty { "这个功能自己设置的推送对象" }, color = RK.dim, fontSize = 12.sp)
                        }
                    }
                    chans.forEach { c ->
                        Row(Modifier.fillMaxWidth().clickable { picked = if (c.id in picked) picked - c.id else picked + c.id }.padding(vertical = 4.dp),
                            verticalAlignment = Alignment.CenterVertically) {
                            Checkbox(c.id in picked, onCheckedChange = { v -> picked = if (v) picked + c.id else picked - c.id })
                            Text(c.name)
                        }
                    }
                }
            },
            confirmButton = {
                TextButton(onClick = {
                    val to = chans.map { it.id }.filter { it in picked }
                    routing = null
                    scope.launch {
                        try {
                            Router.get("push.route", jsonOf("key" to item.key, "to" to org.json.JSONArray(to)))
                            items = items.map { x -> if (x.key == item.key) x.copy(to = to) else x }
                            Toasts.show(if (to.isEmpty()) "「${item.label}」改回原来的推送对象" else "「${item.label}」改好了")
                        } catch (e: Exception) {
                            val m = e.message ?: "改不了"
                            Toasts.show(if (m.contains("不认识")) "路由器端要更新到 13.3：打开路由管家会自动更新" else m)
                        }
                    }
                }) { Text("保存", color = RK.accent) }
            },
            dismissButton = { TextButton(onClick = { routing = null }) { Text("取消") } },
        )
    }

    pendingImport?.let { text ->
        ConfirmDialog("导入推送设置？", "企业微信应用会写进路由器的 camera_config.py（旧的自动备份成 .bak），Webhook 按 id 合并，推送开关整体换成文件里的。",
            confirm = "导入", onDismiss = { pendingImport = null }) {
            pendingImport = null
            busy = true
            scope.launch {
                try {
                    val r = Router.lan("push.import", jsonOf("data" to text), timeoutMs = 20_000)
                    Toasts.show(r.optString("msg").ifEmpty { "已导入" })
                    load()
                } catch (e: Exception) { Toasts.show(e.message ?: "导入失败") }
                busy = false
            }
        }
    }
}
