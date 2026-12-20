package com.hmb269.routerkeeper

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Check
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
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
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch
import org.json.JSONObject

@Composable
fun ChannelsScreen() {
    val status by Router.status.collectAsState()
    val gen by Router.generation.collectAsState()
    val nav = LocalNav.current
    val scope = rememberCoroutineScope()
    var channels by remember { mutableStateOf<List<Channel>>(emptyList()) }
    var del by remember { mutableStateOf<Channel?>(null) }
    var results by remember { mutableStateOf<List<SendResult>?>(null) }

    suspend fun load() {
        try { channels = Channel.list(Router.get("channels.list")) } catch (e: Exception) { Toasts.show(e.message ?: "读不到渠道") }
    }

    fun test(c: Channel) {
        scope.launch {
            try { results = SendResult.list(Router.get("channels.test", jsonOf("id" to c.id), timeoutMs = 30_000)) } catch (e: Exception) { Toasts.show(e.message ?: "测试失败") }
        }
    }

    LaunchedEffect(gen, status) { if (status == ConnStatus.Connected) load() }

    val wecom = channels.filter { !it.isWebhook }
    val hooks = channels.filter { it.isWebhook }

    Box(Modifier.fillMaxSize()) {
        LazyColumn(Modifier.fillMaxSize()) {
            item {
                BackBar("推送渠道")
                Text(if (status == ConnStatus.Connected) "${wecom.size} 个企业微信应用 · ${hooks.size} 个 Webhook" else "未连接", color = RK.dim, fontSize = 13.sp, modifier = Modifier.padding(start = 20.dp, bottom = 6.dp))
            }
            if (status != ConnStatus.Connected) {
                item { GateCard() }
            } else {
                item {
                    Section("企业微信应用", footer = "读取路由器上 camera_config.py 里的配置") {
                        if (wecom.isEmpty()) Text("没读到企业微信应用", color = RK.dim, modifier = Modifier.padding(vertical = 12.dp))
                        wecom.forEachIndexed { i, c ->
                            if (i > 0) RowDivider()
                            ChannelRow(c, "企业微信应用", onTest = { test(c) })
                        }
                    }
                }
                item {
                    Section("Webhook", footer = "支持企业微信群机器人、钉钉、飞书、Bark、Server酱和自定义接口，可以加任意多个。点一项编辑，长按删除。") {
                        if (hooks.isEmpty()) Text("还没有，点右下角 ＋ 添加", color = RK.dim, modifier = Modifier.padding(vertical = 12.dp))
                        hooks.forEachIndexed { i, c ->
                            if (i > 0) RowDivider()
                            ChannelRow(c, WebhookKind.of(c.kind).title + if (c.enabled) "" else " · 已停用",
                                onOpen = { nav.push(Page.EditChannel(c)) }, onLong = { del = c }, onTest = { test(c) })
                        }
                    }
                }
            }
            item { Gap(90) }
        }
        if (status == ConnStatus.Connected) {
            FloatingActionButton(onClick = { nav.push(Page.EditChannel(Channel())) }, modifier = Modifier.align(Alignment.BottomEnd).padding(20.dp),
                containerColor = RK.accent) { Icon(Icons.Default.Add, "添加") }
        }
    }

    del?.let { c ->
        ConfirmDialog("删除「${c.name}」？", "用到它的规则会少一个推送渠道。", confirm = "删除", danger = true, onDismiss = { del = null }) {
            scope.launch {
                try { Router.get("channels.delete", jsonOf("id" to c.id)); load() } catch (e: Exception) { Toasts.show(e.message ?: "删不了") }
            }
        }
    }
    results?.let { rs -> ResultsDialog(rs) { results = null } }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun ChannelRow(c: Channel, sub: String, onOpen: (() -> Unit)? = null, onLong: (() -> Unit)? = null, onTest: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().combinedClickable(enabled = onOpen != null || onLong != null, onClick = { onOpen?.invoke() }, onLongClick = onLong)
            .padding(vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text(c.name, fontSize = 15.sp)
            Text(sub, fontSize = 12.sp, color = RK.dim)
        }
        OutlinedButton(onClick = onTest) { Text("测试") }
    }
}

@Composable
fun ResultsDialog(rs: List<SendResult>, onDismiss: () -> Unit) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("测试结果") },
        text = {
            Column {
                if (rs.isEmpty()) Text("没有发送")
                rs.forEach { r -> Text((if (r.ok) "✅ " else "❌ ") + r.name + if (r.msg.isNotEmpty()) "：${r.msg}" else "", modifier = Modifier.padding(vertical = 4.dp)) }
            }
        },
        confirmButton = { TextButton(onClick = onDismiss) { Text("好") } },
    )
}

@Composable
fun ChannelEditor(initial: Channel) {
    val nav = LocalNav.current
    val scope = rememberCoroutineScope()
    var c by remember { mutableStateOf(initial.copy(type = "webhook")) }
    var busy by remember { mutableStateOf(false) }
    var err by remember { mutableStateOf<String?>(null) }
    var results by remember { mutableStateOf<List<SendResult>?>(null) }
    var kindMenu by remember { mutableStateOf(false) }
    val kind = WebhookKind.of(c.kind)
    val isNew = initial.id.isEmpty()

    fun payload(): JSONObject = c.toJson()

    Column(Modifier.fillMaxSize()) {
        BackBar(if (isNew) "添加 Webhook" else "编辑 Webhook") {
            if (busy) CircularProgressIndicator(Modifier.padding(12.dp)) else
                IconButton(enabled = c.name.isNotBlank() && c.url.isNotBlank(), onClick = {
                    busy = true
                    scope.launch {
                        try {
                            Router.get("channels.save", jsonOf("channel" to payload()))
                            Toasts.show("已保存「${c.name}」")
                            nav.pop()
                        } catch (e: Exception) { err = e.message } finally { busy = false }
                    }
                }) { Icon(Icons.Default.Check, "保存") }
        }
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
            err?.let { Section { Text(it, color = RK.down, modifier = Modifier.padding(vertical = 10.dp)) } }
            Section {
                OutlinedTextField(c.name, { c = c.copy(name = it) }, label = { Text("名字，比如「家人群」") }, singleLine = true,
                    modifier = Modifier.fillMaxWidth().padding(vertical = 6.dp))
                Box {
                    LabelRow("类型", onClick = { kindMenu = true }) { Text(kind.title, color = RK.accent) }
                    DropdownMenu(kindMenu, { kindMenu = false }) {
                        WebhookKind.entries.forEach { k ->
                            DropdownMenuItem(text = { Text(k.title) }, onClick = { kindMenu = false; c = c.copy(kind = k.id) })
                        }
                    }
                }
                SwitchRow("启用", c.enabled) { c = c.copy(enabled = it) }
            }
            Section("地址", footer = kind.help) {
                OutlinedTextField(c.url, { c = c.copy(url = it.trim()) }, placeholder = { Text(kind.placeholder, fontSize = 12.sp) }, minLines = 2,
                    modifier = Modifier.fillMaxWidth().padding(vertical = 6.dp))
                if (kind.needsSecret) {
                    OutlinedTextField(c.secret, { c = c.copy(secret = it.trim()) }, label = { Text("加签密钥（没开就不填）") }, singleLine = true,
                        modifier = Modifier.fillMaxWidth().padding(vertical = 6.dp))
                }
            }
            if (kind == WebhookKind.Custom) {
                Section("自定义请求", footer = "默认模板：JSON 为 {\"title\":\"{title}\",\"content\":\"{text}\"}，表单为 title={title}&content={text}。") {
                    Segmented(listOf("POST" to "POST", "GET" to "GET"), c.method) { c = c.copy(method = it) }
                    if (c.method == "POST") {
                        Segmented(listOf("json" to "JSON", "form" to "表单", "text" to "纯文本"), c.contentType) { c = c.copy(contentType = it) }
                        OutlinedTextField(c.body, { c = c.copy(body = it) }, label = { Text("消息模板（留空用默认）") }, minLines = 3,
                            modifier = Modifier.fillMaxWidth().padding(vertical = 6.dp))
                    }
                    OutlinedTextField(c.headers, { c = c.copy(headers = it) }, label = { Text("请求头 JSON（可不填）") }, minLines = 2,
                        modifier = Modifier.fillMaxWidth().padding(vertical = 6.dp))
                }
            }
            Section(footer = "测试不用先保存，按当前填写的内容发送。") {
                LabelRow("发一条测试消息", onClick = if (c.url.isNotBlank()) ({
                    scope.launch {
                        try { results = SendResult.list(Router.get("channels.test", jsonOf("channel" to payload()), timeoutMs = 30_000)) } catch (e: Exception) { err = e.message }
                    }
                }) else null) { Text("发送", color = if (c.url.isNotBlank()) RK.accent else RK.dim, fontWeight = FontWeight.SemiBold) }
            }
            Gap(40)
        }
    }
    results?.let { rs -> ResultsDialog(rs) { results = null } }
}
