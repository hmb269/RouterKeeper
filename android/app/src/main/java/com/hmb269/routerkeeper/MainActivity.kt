package com.hmb269.routerkeeper

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.Alarm
import androidx.compose.material.icons.filled.Code
import androidx.compose.material.icons.filled.Notifications
import androidx.compose.material.icons.filled.PlayCircle
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.Icon
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.runtime.mutableIntStateOf

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Router.init(this)
        enableEdgeToEdge()
        setContent { RKTheme { App() } }
    }

    override fun onStart() {
        super.onStart()
        Router.foreground = true
        if (Router.isConfigured) Router.connect()
    }

    override fun onStop() {
        super.onStop()
        Router.foreground = false
        Router.disconnect()          // 退到后台就断开，省电
    }
}

/** 二级页面 */
sealed class Page {
    data class TaskDetail(val task: TaskItem) : Page()
    object Log : Page()
    data class EditRule(val rule: Rule) : Page()
    data class EditChannel(val channel: Channel) : Page()
    object Presence : Page()
    object PresenceVirtual : Page()
    object PresenceMi : Page()
    object PresenceZones : Page()
    object PresenceSensors : Page()
    object PresenceNotify : Page()
    object PresenceLog : Page()
    object PresenceFirmware : Page()
    data class ScriptDetail(val id: String) : Page()
    data class ScriptEdit(val id: String?) : Page()
    object CookerSettings : Page()
    data class Files(val path: String) : Page()
    data class FileView(val path: String) : Page()
    object MiAccount : Page()
    object Cloud : Page()
    object Proxy : Page()
    object Mem : Page()
    object Board : Page()
    object Air : Page()
    object CamHealth : Page()
    object Backup : Page()
    object Channels : Page()
    object PushCenter : Page()
    object RemindAdmin : Page()
    object RemindXfer : Page()
    data class RemindEdit(val raw: org.json.JSONObject?, val bday: Boolean, val draft: Boolean = false) : Page()
}

class Nav(private val stack: MutableList<Page>) {
    fun push(p: Page) { stack.add(p) }
    fun pop() { if (stack.isNotEmpty()) stack.removeAt(stack.lastIndex) }
}

val LocalNav = staticCompositionLocalOf<Nav> { error("no nav") }

@Composable
fun App() {
    val stack = remember { mutableStateListOf<Page>() }
    val nav = remember { Nav(stack) }
    var tab by rememberSaveable { mutableIntStateOf(if (Router.isConfigured) 0 else 4) }
    val snack = remember { SnackbarHostState() }
    val gen by Router.generation.collectAsState()

    LaunchedEffect(Unit) { Toasts.flow.collect { snack.showSnackbar(it) } }
    // 一连上就看路由器端是不是旧版，旧就自动更新（要在家里 Wi-Fi 下；不在家就下次再试）
    LaunchedEffect(gen) { if (gen > 0) { autoUpdateRouter(); autoUpdateFirmware() } }

    BackHandler(enabled = stack.isNotEmpty()) { nav.pop() }

    CompositionLocalProvider(LocalNav provides nav) {
        Scaffold(
            snackbarHost = { SnackbarHost(snack) },
            bottomBar = {
                if (stack.isEmpty()) {
                    NavigationBar {
                        tabs.forEachIndexed { i, (t, icon) ->
                            NavigationBarItem(selected = tab == i, onClick = { tab = i },
                                icon = { Icon(icon, null) }, label = { Text(t) })
                        }
                    }
                }
            },
        ) { pad ->
            Box(Modifier.fillMaxSize().padding(pad)) {
                when (val p = stack.lastOrNull()) {
                    null -> when (tab) {
                        0 -> TasksScreen()
                        1 -> RulesScreen()
                        2 -> ScriptsScreen()
                        3 -> RemindScreen()
                        else -> SettingsScreen()
                    }
                    is Page.TaskDetail -> TaskDetailScreen(p.task)
                    Page.Log -> LogScreen()
                    is Page.EditRule -> RuleEditor(p.rule)
                    is Page.EditChannel -> ChannelEditor(p.channel)
                    Page.Presence -> PresenceScreen()
                    Page.PresenceVirtual -> PresenceVirtualScreen()
                    Page.PresenceMi -> PresenceMiScreen()
                    Page.PresenceZones -> PresenceZonesScreen()
                    Page.PresenceSensors -> PresenceSensorsScreen()
                    Page.PresenceNotify -> PresenceNotifyScreen()
                    Page.PresenceLog -> PresenceLogScreen()
                    Page.PresenceFirmware -> PresenceFirmwareScreen()
                    is Page.ScriptDetail -> ScriptDetailScreen(p.id)
                    is Page.ScriptEdit -> ScriptEditScreen(p.id)
                    Page.CookerSettings -> CookerSettingsScreen()
                    is Page.Files -> FilesScreen(p.path)
                    is Page.FileView -> FileViewScreen(p.path)
                    Page.MiAccount -> MiAccountScreen()
                    Page.Cloud -> CloudScreen()
                    Page.Proxy -> ProxyScreen()
                    Page.Mem -> MemScreen()
                    Page.Board -> BoardScreen()
                    Page.Air -> AirScreen()
                    Page.CamHealth -> CamHealthScreen()
                    Page.Backup -> BackupScreen()
                    Page.Channels -> ChannelsScreen()
                    Page.PushCenter -> PushCenterScreen()
                    Page.RemindAdmin -> RemindAdminScreen()
                    Page.RemindXfer -> RemindXferScreen()
                    is Page.RemindEdit -> RemindEditor(p)
                }
            }
        }
    }
}

private val tabs: List<Pair<String, ImageVector>> = listOf(
    "任务" to Icons.Default.PlayCircle,
    "自动化" to Icons.Default.Alarm,
    "脚本" to Icons.Default.Code,
    "提醒" to Icons.Default.Notifications,
    "设置" to Icons.Default.Settings,
)

private var autoTried: String? = null
private var fwTried: String? = null

/** ESP32「阿波在家」固件：App 里带的比板子上的新，就在家里 Wi-Fi 下自动刷上 */
private suspend fun autoUpdateFirmware() {
    val bundled = BundledFirmware.version ?: return
    val data = BundledFirmware.bytes ?: return
    if (fwTried == bundled) return
    val st = runCatching { Esp.from(Router.get("presence.state", timeoutMs = 15_000)) }.getOrNull() ?: return
    if (!BundledRouter.newer(bundled, st.v)) return
    fwTried = bundled
    val old = st.v
    try {
        val part = 900 * 1024
        var off = 0
        while (off < data.size) {
            val end = minOf(data.size, off + part)
            val chunk = android.util.Base64.encodeToString(data.copyOfRange(off, end), android.util.Base64.NO_WRAP)
            Router.lan("presence.ota_chunk", jsonOf("offset" to off, "data" to chunk), timeoutMs = 60_000)
            off = end
        }
        val sha = java.security.MessageDigest.getInstance("SHA-256").digest(data).joinToString("") { "%02x".format(it) }
        Router.lan("presence.ota_flash", jsonOf("sha256" to sha), timeoutMs = 180_000)
        Toasts.show("ESP32 正在自动升级固件 v$old → v$bundled，大约 1 分钟")
        for (i in 0 until 30) {
            kotlinx.coroutines.delay(3000)
            val n = runCatching { Esp.from(Router.get("presence.state", timeoutMs = 8_000)) }.getOrNull()
            if (n != null && n.v == bundled) { Toasts.show("ESP32 固件已自动升级：v$old → v$bundled"); return }
        }
    } catch (e: Exception) {
        // 不在家（内网连不上）就跳过，下次打开 App 再试
        fwTried = null
        Router.pref().edit().putString("firmwareAutoUpdateErr", "ESP32 固件自动升级没成功：${e.message}").apply()
    }
}

private suspend fun autoUpdateRouter() {
    val bundled = BundledRouter.version ?: return
    val code = BundledRouter.code ?: return
    if (autoTried == bundled) return
    val info = runCatching { PingInfo.from(Router.get("ping")) }.getOrNull() ?: return
    if (!BundledRouter.newer(bundled, info.version)) return
    for (attempt in 0 until 2) {
        try {
            Router.lan("system.update", jsonOf("code" to code), timeoutMs = 45_000)
            autoTried = bundled
            Toasts.show("路由器端已自动更新：v${info.version} → v$bundled")
            Router.pref().edit().remove("routerAutoUpdateErr").apply()
            return
        } catch (e: Exception) {
            // 不在家（内网连不上）就安静地跳过，下次打开 App 再试；原因记下来，设置页里能看到
            Router.pref().edit().putString("routerAutoUpdateErr", "自动更新没成功：${e.message}").apply()
            if (attempt == 0) kotlinx.coroutines.delay(4000)
        }
    }
}
