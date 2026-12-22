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
    val saved by Router.settings.collectAsState()
    val status by Router.status.collectAsState()
    var s by remember(saved) { mutableStateOf(saved) }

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
            RowDivider()
            LabelRow("粘贴苹果版的连接设置", sub = "苹果版「备份与恢复 → 只复制连接设置」，发到这台手机复制后点这里", onClick = {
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

        val nav = LocalNav.current
        Section(footer = "路由器上所有会推送的东西（在家检测、空气、摄像头、自动化、脚本、定时任务……）一个个开关；推送账号的导入导出也在里面。") {
            NavRow("推送管理", "每个推送单独开关 · 账号导入导出") { nav.push(Page.PushCenter) }
        }

        Section("备份与安全") {
            NavRow("备份", "导出 / 恢复全部设置") { nav.push(Page.Backup) }
            RowDivider()
            NavRow("云端兜底", "路由器没按时推送时由 Cloudflare 补发；离线时提醒你") { nav.push(Page.Cloud) }
        }

        Section("更多") {
            NavRow("摄像头体检", "家庭 App 里的摄像头能不能看") { nav.push(Page.CamHealth) }
            RowDivider()
            NavRow("小米账号", "小爱、厨房传感器、米家门窗都要用") { nav.push(Page.MiAccount) }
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
