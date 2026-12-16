package com.hmb269.routerkeeper

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.media.MediaRecorder
import android.os.Build
import android.util.Base64
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Mic
import androidx.compose.material.icons.filled.Speaker
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.io.File
import java.util.UUID

/** 小爱音箱的状态 */
data class SpeakerStatus(
    val loaded: Boolean, val ok: Boolean, val msg: String, val switch: Boolean?, val sensor: Boolean?, val presence: Boolean?,
    val master: Boolean?, val result: String?,
) {
    /** 一句话说明现在会不会念 */
    val summary: String
        get() {
            if (!loaded) return "播报模块没加载"
            if (master == false) return "总开关关了，都不念"
            if (sensor == false) return "全部都念"
            if (sensor == true) {
                return when (switch) {
                    true -> if (presence == true) "有人，会念" else "开着，会念"
                    false -> if (presence == false) "没人，暂时不念" else "关着，暂时不念"
                    null -> "有人才念"
                }
            }
            switch?.let { return if (it) "开着" else "关着" }
            return msg.ifEmpty { "—" }
        }

    val willSpeak: Boolean? get() = if (!loaded || master == false) false else if (sensor == false) true else switch

    companion object {
        fun from(o: JSONObject) = SpeakerStatus(
            o.bool("loaded"), o.bool("ok"), o.str("msg"), o.boolOrNull("switch"), o.boolOrNull("sensor"), o.boolOrNull("presence"),
            o.boolOrNull("master"), o.strOrNull("result"),
        )
    }
}

/** 按住录音：AAC 单声道 16kHz（跟苹果版一样） */
class VoiceRecorder(private val ctx: Context) {
    private var rec: MediaRecorder? = null
    private var file: File? = null
    private var started = 0L

    fun start(): String? {
        return try {
            val f = File(ctx.cacheDir, "talk-${UUID.randomUUID().toString().take(6)}.m4a")
            @Suppress("DEPRECATION")
            val r = if (Build.VERSION.SDK_INT >= 31) MediaRecorder(ctx) else MediaRecorder()
            r.setAudioSource(MediaRecorder.AudioSource.MIC)
            r.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
            r.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
            r.setAudioSamplingRate(16000)
            r.setAudioChannels(1)
            r.setAudioEncodingBitRate(32000)
            r.setMaxDuration(60_000)
            r.setOutputFile(f.absolutePath)
            r.prepare()
            r.start()
            rec = r
            file = f
            started = System.currentTimeMillis()
            null
        } catch (e: Exception) {
            "录不了音：${e.message}"
        }
    }

    /** 停止，返回录好的文件（太短返回 null） */
    fun stop(): File? {
        val r = rec ?: return null
        rec = null
        val ok = try { r.stop(); true } catch (e: Exception) { false }
        r.release()
        val f = file
        file = null
        if (!ok || f == null || System.currentTimeMillis() - started < 600) { f?.delete(); return null }
        return f
    }
}

/** 录音按 4 万字符一段发（单条 MQTT 消息有大小上限），路由器收齐了拼起来播 */
suspend fun sendVoice(f: File, force: Boolean): String {
    try {
        val data = f.readBytes()
        if (data.size <= 1500) throw ApiException("录得太短了")
        val b64 = Base64.encodeToString(data, Base64.NO_WRAP)
        val chunks = b64.chunked(40_000)
        if (chunks.size > 50) throw ApiException("录音太长了")
        val id = UUID.randomUUID().toString().take(8)
        var last = ""
        chunks.forEachIndexed { i, c ->
            val d = jsonOf("id" to id, "seq" to i + 1, "total" to chunks.size, "data" to c, "from" to "路由管家")
            if (force) d.put("sensor", "off")
            last = Router.get("speaker.voice_part", d, timeoutMs = if (i == chunks.size - 1) 45_000 else 15_000).str("msg")
        }
        return last.ifEmpty { "已发给音箱" }
    } finally {
        f.delete()
    }
}

/** 任务页上的小爱音箱卡片：状态、总开关、开关、有人才念、打字念、按住喊话 */
@Composable
fun SpeakerCard() {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val gen by Router.generation.collectAsState()
    var st by remember { mutableStateOf<SpeakerStatus?>(null) }
    var err by remember { mutableStateOf<String?>(null) }
    var say by remember { mutableStateOf(false) }
    var recording by remember { mutableStateOf(false) }
    var secs by remember { mutableIntStateOf(0) }
    var sending by remember { mutableStateOf(false) }
    val recorder = remember { VoiceRecorder(ctx) }
    val permLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { ok ->
        Toasts.show(if (ok) "可以录音了，再按住说话" else "没有麦克风权限，到系统设置 → 应用 → 路由管家里打开")
    }

    suspend fun load() {
        try { st = SpeakerStatus.from(Router.get("speaker.status", timeoutMs = 20_000)); err = null } catch (e: Exception) { err = e.message }
    }

    fun cmd(action: String, data: JSONObject) {
        scope.launch {
            try {
                val s = SpeakerStatus.from(Router.get(action, data, timeoutMs = 20_000))
                st = s
                s.result?.takeIf { it.isNotEmpty() }?.let { Toasts.show(it) }
            } catch (e: Exception) { Toasts.show(e.message ?: "失败") }
        }
    }

    LaunchedEffect(gen) { load() }
    LaunchedEffect(recording) {
        secs = 0
        while (recording) { delay(1000); secs++ }
    }

    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp).clip(RoundedCornerShape(22.dp)).background(RK.card).padding(16.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(36.dp).clip(RoundedCornerShape(10.dp)).background(Color(0xFF73BFFF)), contentAlignment = Alignment.Center) {
                Icon(Icons.Default.Speaker, null, tint = Color(0xFF0E2238))
            }
            Column(Modifier.weight(1f).padding(start = 12.dp)) {
                Text("小爱音箱", fontSize = 13.sp, color = RK.dim)
                Text(st?.summary ?: (err ?: "读取中…"), fontSize = 17.sp, fontWeight = FontWeight.Bold,
                    color = if (st?.willSpeak == false) RK.dim else Color.Unspecified, maxLines = 2)
            }
        }
        val s = st
        if (s != null && s.loaded) {
            Gap(6)
            SwitchRow("总开关", s.master != false, sub = if (s.master == false) "关了什么都不念（App 里打字、喊话除外）" else "已开启") {
                cmd("speaker.master", jsonOf("on" to it))
            }
            if (s.master != false) {
                RowDivider()
                SwitchRow("有人才念（传感器模式）", s.sensor == true, sub = if (s.sensor == true) "厨房有人才念" else "不管有没有人都念") {
                    cmd("speaker.cmd", jsonOf("cmd" to if (it) "sensor_on" else "sensor_off"))
                }
                if (s.sensor == true) {
                    RowDivider()
                    SwitchRow("现在念不念", s.switch == true, sub = "有人自动开、没人自动关，也能手动开关") {
                        cmd("speaker.cmd", jsonOf("cmd" to if (it) "on" else "off"))
                    }
                }
            }
        }
        Gap(8)
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
            OutlinedButton(onClick = { say = true }, modifier = Modifier.weight(1f)) { Text("打字让它念") }
            Box(
                Modifier.weight(1f).clip(RoundedCornerShape(50)).background(if (recording) RK.down else RK.accent)
                    .pointerInput(Unit) {
                        detectTapGestures(onPress = {
                            if (sending) return@detectTapGestures
                            if (ctx.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                                permLauncher.launch(Manifest.permission.RECORD_AUDIO)
                                return@detectTapGestures
                            }
                            val e = recorder.start()
                            if (e != null) { Toasts.show(e); return@detectTapGestures }
                            recording = true
                            tryAwaitRelease()
                            recording = false
                            val f = recorder.stop()
                            if (f == null) { Toasts.show("录得太短了，按住说话"); return@detectTapGestures }
                            sending = true
                            scope.launch {
                                try { Toasts.show(sendVoice(f, force = true)) } catch (ex: Exception) { Toasts.show("喊话没发出去：" + (ex.message ?: "")) } finally { sending = false }
                            }
                        })
                    }
                    .padding(vertical = 10.dp),
                contentAlignment = Alignment.Center,
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Icon(Icons.Default.Mic, null, tint = Color(0xFF1B1430), modifier = Modifier.size(18.dp))
                    Text(when { recording -> " 松开发送 ${secs}s"; sending -> " 发送中…"; else -> " 按住喊话" }, color = Color(0xFF1B1430), fontWeight = FontWeight.SemiBold)
                }
            }
        }
    }

    if (say) SayDialog(onDismiss = { say = false })
}

@Composable
private fun SayDialog(onDismiss: () -> Unit) {
    val scope = rememberCoroutineScope()
    var text by remember { mutableStateOf("") }
    var lang by remember { mutableStateOf("") }
    var force by remember { mutableStateOf(true) }
    var busy by remember { mutableStateOf(false) }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("让小爱念") },
        text = {
            Column {
                OutlinedTextField(text, { text = it.take(500) }, label = { Text("要念的话") }, minLines = 3, modifier = Modifier.fillMaxWidth())
                Segmented(listOf("" to "默认", "普通话" to "普通话", "粤语" to "粤语"), lang) { lang = it }
                SwitchRow("不管有没有人都念", force) { force = it }
            }
        },
        confirmButton = {
            TextButton(enabled = text.isNotBlank() && !busy, onClick = {
                busy = true
                scope.launch {
                    try {
                        val d = jsonOf("text" to text.trim(), "lang" to lang)
                        if (force) d.put("sensor", "off")
                        Toasts.show(Router.get("speaker.say", d, timeoutMs = 20_000).str("msg", "已发给音箱"))
                        onDismiss()
                    } catch (e: Exception) { Toasts.show(e.message ?: "播报失败") } finally { busy = false }
                }
            }) { Text(if (busy) "发送中…" else "念") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("取消") } },
    )
}
