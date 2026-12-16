package com.hmb269.routerkeeper

import android.content.Context
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.action.ActionParameters
import androidx.glance.action.clickable
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetReceiver
import androidx.glance.appwidget.action.ActionCallback
import androidx.glance.appwidget.action.actionRunCallback
import androidx.glance.appwidget.action.actionStartActivity
import androidx.glance.appwidget.cornerRadius
import androidx.glance.appwidget.provideContent
import androidx.glance.appwidget.updateAll
import androidx.glance.background
import androidx.glance.layout.Column
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextStyle
import androidx.glance.unit.ColorProvider
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/** 小组件显示的内容：刷新时从路由器取，存在本机，显示时读本机的 */
object WidgetData {
    private const val KEY = "widgetData"

    fun load(ctx: Context): JSONObject? {
        Router.init(ctx)
        return Router.pref().getString(KEY, null)?.let { runCatching { JSONObject(it) }.getOrNull() }
    }

    suspend fun refresh(ctx: Context) {
        Router.init(ctx)
        if (!Router.isConfigured) return
        val out = load(ctx) ?: JSONObject()
        try {
            withTimeoutOrNull(30_000) {
                runCatching { Esp.from(Router.get("presence.state", timeoutMs = 12_000)) }.getOrNull()?.let { e ->
                    out.put("home", e.summary)
                    out.put("people", org.json.JSONArray(e.people.map { jsonOf("name" to it.name, "home" to it.home) }))
                }
                runCatching { Router.get("cooker.status", timeoutMs = 12_000) }.getOrNull()?.let { c ->
                    val meals = c.objs("meals").joinToString("  ") { m ->
                        m.str("name") + when {
                            m.bool("cooked") -> "✓"
                            m.bool("reserved") -> "预约"
                            m.str("stage") == "now" -> "该煮"
                            m.str("stage") == "past" -> "没煮"
                            else -> "—"
                        }
                    }
                    out.put("cooker", if (c.bool("online")) c.str("state") else "电饭锅连不上")
                    out.put("meals", meals)
                }
                runCatching { SpeakerStatus.from(Router.get("speaker.status", timeoutMs = 12_000)) }.getOrNull()?.let { out.put("speaker", it.summary) }
                out.put("at", SimpleDateFormat("HH:mm", Locale.CHINA).format(Date()))
                out.put("ts", System.currentTimeMillis())
                out.remove("err")
                true
            } ?: out.put("err", "连不上路由器")
        } catch (e: Exception) {
            out.put("err", e.message ?: "刷新失败")
        } finally {
            if (!Router.foreground) Router.disconnect()      // App 没开着就别一直连着
        }
        Router.pref().edit().putString(KEY, out.toString()).apply()
    }
}

class RkWidget : GlanceAppWidget() {
    override suspend fun provideGlance(context: Context, id: GlanceId) {
        var d = WidgetData.load(context)
        val age = System.currentTimeMillis() - (d?.optLong("ts") ?: 0L)
        if (d == null || age > 10 * 60_000) {
            WidgetData.refresh(context)
            d = WidgetData.load(context)
        }
        val data = d
        provideContent { WidgetContent(data) }
    }
}

private val bg = Color(0xFF1E1930)
private val fg = Color(0xFFF1EEF8)
private val dim = Color(0xFF9A93B0)
private val accent = Color(0xFFB79BFF)
private val green = Color(0xFF4CD787)

@Composable
private fun WidgetContent(d: JSONObject?) {
    Column(
        GlanceModifier.fillMaxSize().cornerRadius(20.dp).background(bg).padding(12.dp).clickable(actionRunCallback<RefreshAction>()),
    ) {
        Row(GlanceModifier.fillMaxWidth().clickable(actionStartActivity<MainActivity>())) {
            Text("路由管家", style = TextStyle(color = ColorProvider(accent), fontSize = 12.sp, fontWeight = FontWeight.Bold))
            Text("  " + (d?.optString("at")?.takeIf { it.isNotEmpty() }?.let { "$it 更新" } ?: "点一下刷新"),
                style = TextStyle(color = ColorProvider(dim), fontSize = 11.sp))
        }
        Spacer(GlanceModifier.height(6.dp))
        if (d == null) {
            Text("还没数据，点一下刷新（先在 App 里连好路由器）", style = TextStyle(color = ColorProvider(dim), fontSize = 12.sp))
            return@Column
        }
        Text("🏠 " + d.optString("home", "—"), style = TextStyle(color = ColorProvider(fg), fontSize = 16.sp, fontWeight = FontWeight.Bold))
        val people = d.optJSONArray("people")
        if (people != null && people.length() > 0) {
            Row {
                for (i in 0 until people.length()) {
                    val p = people.optJSONObject(i) ?: continue
                    val home = p.optBoolean("home")
                    Text(p.optString("name") + "  ", style = TextStyle(color = ColorProvider(if (home) green else dim), fontSize = 12.sp))
                }
            }
        }
        Spacer(GlanceModifier.height(6.dp))
        Text("🍚 " + d.optString("cooker", "—"), style = TextStyle(color = ColorProvider(fg), fontSize = 13.sp))
        d.optString("meals").takeIf { it.isNotEmpty() }?.let { Text(it, style = TextStyle(color = ColorProvider(dim), fontSize = 11.sp)) }
        Spacer(GlanceModifier.height(4.dp))
        Text("🔊 " + d.optString("speaker", "—"), style = TextStyle(color = ColorProvider(fg), fontSize = 13.sp))
        d.optString("err").takeIf { it.isNotEmpty() }?.let { Text("⚠️ $it", style = TextStyle(color = ColorProvider(Color(0xFFFF6B6B)), fontSize = 11.sp)) }
    }
}

class RefreshAction : ActionCallback {
    override suspend fun onAction(context: Context, glanceId: GlanceId, parameters: ActionParameters) {
        WidgetData.refresh(context)
        RkWidget().updateAll(context)
    }
}

class RkWidgetReceiver : GlanceAppWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = RkWidget()
}
