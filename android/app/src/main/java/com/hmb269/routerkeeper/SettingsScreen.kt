package com.hmb269.routerkeeper

import android.content.ClipboardManager
import android.content.Context
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.OutlinedTextField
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
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch

@Composable
fun SettingsScreen() {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val saved by Router.settings.collectAsState()
    val status by Router.status.collectAsState()
    val gen by Router.generation.collectAsState()
    var s by remember(saved) { mutableStateOf(saved) }
    var info by remember { mutableStateOf<PingInfo?>(null) }
    var busy by remember { mutableStateOf(false) }
    var confirmUpdate by remember { mutableStateOf(false) }
    var confirmRestart by remember { mutableStateOf(false) }

    LaunchedEffect(gen, status) {
        if (status == ConnStatus.Connected) info = runCatching { PingInfo.from(Router.get("ping")) }.getOrNull()
    }

    val statusText = when (val x = status) {
        ConnStatus.Connected -> "✅ 已连接"
        ConnStatus.Connecting -> "正在连接…"
        is ConnStatus.Failed -> "❌ " + x.msg
        ConnStatus.Idle -> "未连接"
    }

    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
        PageHeader("设置", statusText)

        Section("连接", footer = "跟苹果版填的一样：MQTT 服务器（EMQX，TLS）、用户名密码、路由器端令牌。路由器内网地址用于在家时更新路由器端。") {
            Field("服务器地址", s.host) { s = s.copy(host = it.trim()) }
            Field("端口", s.port, KeyboardType.Number) { s = s.copy(port = it.trim()) }
            Field("用户名", s.username) { s = s.copy(username = it.trim()) }
            Field("密码", s.password, secret = true) { s = s.copy(password = it) }
            Field("令牌", s.token, secret = true) { s = s.copy(token = it.trim()) }
            Field("路由器内网地址", s.lanHost) { s = s.copy(lanHost = it.trim()) }
            BigButton("保存并连接", enabled = s.host.isNotBlank() && s.token.isNotBlank()) {
                Router.save(s)
                Toasts.show("已保存，正在连接")
            }
        }

        Section(footer = "在苹果版「设置 → 备份 → 只复制连接设置」，把复制的那串发到这台手机（比如发给自己的微信），复制后点这里。") {
            LabelRow("粘贴苹果版的连接设置", onClick = {
                val cm = ctx.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                val text = cm.primaryClip?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.coerceToText(ctx)?.toString() ?: ""
                val c = ConnSettings.fromIosExport(text)
                if (c == null) Toasts.show("剪贴板里没有路由管家的连接设置") else {
                    s = c
                    Router.save(c)
                    Toasts.show("已导入连接设置，正在连接")
                }
            }) { Text("粘贴", color = RK.accent) }
        }

        Section("路由器端", footer = "App 里带了最新的路由器端程序，连上家里 Wi-Fi 打开 App 时会自动更新。也可以在这里手动更新。" +
            (Router.pref().getString("routerAutoUpdateErr", null)?.let { "\n上次：$it" } ?: "")) {
            LabelRow("路由器上的版本") { Text(info?.version?.let { "v$it" } ?: "—", color = RK.dim) }
            RowDivider()
            LabelRow("App 里带的版本") { Text(BundledRouter.version?.let { "v$it" } ?: "—", color = RK.dim) }
            RowDivider()
            val canUpdate = BundledRouter.version != null && info != null && BundledRouter.newer(BundledRouter.version!!, info!!.version)
            LabelRow(if (canUpdate) "更新路由器端" else "重新安装路由器端", sub = "要连家里 Wi-Fi", onClick = if (!busy && BundledRouter.code != null) ({ confirmUpdate = true }) else null) {
                Text(if (busy) "…" else "更新", color = RK.accent)
            }
            RowDivider()
            LabelRow("重启路由管家服务", sub = "内网通道卡住时用，在外面也能点", onClick = if (status == ConnStatus.Connected) ({ confirmRestart = true }) else null) {
                Text("重启", color = RK.orange)
            }
        }

        val nav = LocalNav.current
        Section("更多") {
            NavRow("家庭看板", "iPad / 手机看板的地址、主题、内容") { nav.push(Page.Board) }
            RowDivider()
            NavRow("空气", "读数、历史曲线、超标规则、推送") { nav.push(Page.Air) }
            RowDivider()
            NavRow("摄像头体检", "家庭 App 里的摄像头能不能看") { nav.push(Page.CamHealth) }
            RowDivider()
            NavRow("备份", "导出 / 恢复全部设置") { nav.push(Page.Backup) }
            RowDivider()
            NavRow("小米账号", "小爱、厨房传感器、米家门窗都要用") { nav.push(Page.MiAccount) }
            RowDivider()
            NavRow("云端兜底", "路由器掉线时由云端补发、提醒") { nav.push(Page.Cloud) }
            RowDivider()
            NavRow("代理", "mihomo 状态、测试能不能上网") { nav.push(Page.Proxy) }
            RowDivider()
            NavRow("内存与运行状态") { nav.push(Page.Mem) }
            RowDivider()
            NavRow("路由器文件", "浏览、修改路由器上的文件（要连家里 Wi-Fi）") { nav.push(Page.Files("/root")) }
        }

        Section("关于") {
            val v = runCatching { ctx.packageManager.getPackageInfo(ctx.packageName, 0).versionName }.getOrNull() ?: "?"
            LabelRow("路由管家 安卓版") { Text("v$v", color = RK.dim) }
            RowDivider()
            LabelRow("本机 ID", sub = Router.clientId)
        }
        Text("桌面小组件：长按桌面空白处 → 小组件 → 找「路由管家」拖到桌面，点一下刷新。", fontSize = 12.sp, color = RK.dim,
            modifier = Modifier.padding(horizontal = 22.dp, vertical = 8.dp))
        Gap(40)
    }

    if (confirmUpdate) {
        ConfirmDialog("更新路由器端到 v${BundledRouter.version}？", "路由器会先检查、备份旧版，再替换并重启服务（大约 10 秒）。", confirm = "更新", onDismiss = { confirmUpdate = false }) {
            busy = true
            scope.launch {
                try {
                    val r = Router.lan("system.update", jsonOf("code" to (BundledRouter.code ?: "")), timeoutMs = 45_000)
                    Toasts.show(r.str("msg", "已更新"))
                    Router.pref().edit().remove("routerAutoUpdateErr").apply()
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
private fun Field(label: String, value: String, type: KeyboardType = KeyboardType.Text, secret: Boolean = false, onChange: (String) -> Unit) {
    OutlinedTextField(
        value, onChange, label = { Text(label) }, singleLine = true,
        visualTransformation = if (secret) PasswordVisualTransformation() else androidx.compose.ui.text.input.VisualTransformation.None,
        keyboardOptions = KeyboardOptions(keyboardType = if (secret) KeyboardType.Password else type),
        modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp),
    )
}
