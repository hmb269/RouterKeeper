package com.hmb269.routerkeeper

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ArrowDropDown
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.AssistChip
import androidx.compose.material3.DatePicker
import androidx.compose.material3.DatePickerDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SelectableDates
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TimePicker
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.rememberDatePickerState
import androidx.compose.material3.rememberTimePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneOffset

object RK {
    val accent = Color(0xFFB79BFF)
    val bg = Color(0xFF120F1F)
    val card = Color(0xFF221D33)
    val up = Color(0xFF4CD787)
    val down = Color(0xFFFF6B6B)
    val orange = Color(0xFFFFA04D)
    val dim = Color(0xFF9A93B0)

    val colors = darkColorScheme(
        primary = accent,
        onPrimary = Color(0xFF1B1430),
        secondary = Color(0xFF8FB8FF),
        background = bg,
        surface = Color(0xFF1A1629),
        surfaceVariant = card,
        surfaceContainer = Color(0xFF1E1930),
        surfaceContainerHigh = Color(0xFF2A2440),
        surfaceContainerHighest = Color(0xFF332C4C),
        onSurface = Color(0xFFF1EEF8),
        onSurfaceVariant = dim,
        error = down,
    )
}

@Composable
fun RKTheme(content: @Composable () -> Unit) {
    MaterialTheme(colorScheme = RK.colors, content = content)
}

/** 页面大标题 */
@Composable
fun PageHeader(title: String, subtitle: String? = null, trailing: @Composable () -> Unit = {}) {
    Row(Modifier.fillMaxWidth().padding(start = 20.dp, end = 12.dp, top = 16.dp, bottom = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(title, fontSize = 30.sp, fontWeight = FontWeight.Bold)
            if (subtitle != null) Text(subtitle, color = RK.dim, fontSize = 13.sp)
        }
        trailing()
    }
}

/** 一块圆角卡片，上面可以有小标题，下面可以有说明 */
@Composable
fun Section(title: String? = null, footer: String? = null, modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) {
    Column(modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp)) {
        if (title != null) Text(title, color = RK.dim, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(start = 6.dp, bottom = 6.dp))
        Column(
            Modifier.fillMaxWidth().clip(RoundedCornerShape(22.dp)).background(RK.card).padding(horizontal = 16.dp, vertical = 6.dp),
            content = content,
        )
        if (footer != null) Text(footer, color = RK.dim, fontSize = 12.sp, modifier = Modifier.padding(start = 6.dp, top = 6.dp, end = 6.dp))
    }
}

@Composable
fun RowDivider() = HorizontalDivider(color = Color.White.copy(alpha = 0.08f))

/** 一行：左边文字，右边内容，可点 */
@Composable
fun LabelRow(label: String, sub: String? = null, onClick: (() -> Unit)? = null, trailing: @Composable () -> Unit = {}) {
    Row(
        Modifier.fillMaxWidth().let { if (onClick != null) it.clickable(onClick = onClick) else it }.padding(vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text(label, fontSize = 15.sp)
            if (sub != null) Text(sub, fontSize = 12.sp, color = RK.dim)
        }
        trailing()
    }
}

@Composable
fun SwitchRow(label: String, checked: Boolean, sub: String? = null, enabled: Boolean = true, onChange: (Boolean) -> Unit) {
    LabelRow(label, sub, onClick = if (enabled) ({ onChange(!checked) }) else null) {
        Switch(checked = checked, onCheckedChange = onChange, enabled = enabled)
    }
}

/** 下拉选择：一行文字，点开选 */
@Composable
fun <T> PickRow(label: String, value: T, options: List<Pair<T, String>>, onPick: (T) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box {
        LabelRow(label, onClick = { open = true }) {
            Text(options.firstOrNull { it.first == value }?.second ?: "请选择", color = RK.accent, maxLines = 1,
                overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(start = 12.dp).width(180.dp), textAlign = androidx.compose.ui.text.style.TextAlign.End)
            Icon(Icons.Default.ArrowDropDown, null, tint = RK.accent)
        }
        DropdownMenu(open, { open = false }, modifier = Modifier.align(Alignment.TopEnd)) {
            options.forEach { (v, t) ->
                DropdownMenuItem(text = { Text(t) }, onClick = { open = false; onPick(v) })
            }
        }
    }
}

/** 分段选择 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun Segmented(options: List<Pair<String, String>>, selected: String, modifier: Modifier = Modifier, onSelect: (String) -> Unit) {
    SingleChoiceSegmentedButtonRow(modifier.fillMaxWidth().padding(vertical = 6.dp)) {
        options.forEachIndexed { i, (v, t) ->
            SegmentedButton(
                selected = v == selected,
                onClick = { onSelect(v) },
                shape = SegmentedButtonDefaults.itemShape(i, options.size),
                icon = {},
                label = { Text(t, fontSize = 13.sp, maxLines = 1) },
            )
        }
    }
}

/** 数字加减 */
@Composable
fun StepperRow(label: String, valueText: String, onMinus: () -> Unit, onPlus: () -> Unit) {
    LabelRow(label) {
        TextButton(onClick = onMinus) { Text("－", fontSize = 18.sp) }
        Text(valueText, color = RK.accent, modifier = Modifier.padding(horizontal = 4.dp))
        TextButton(onClick = onPlus) { Text("＋", fontSize = 18.sp) }
    }
}

/** 一到日七个圆点，可点 */
@Composable
fun WeekdayChips(days: List<Int>, enabled: Boolean = true, onChange: (List<Int>) -> Unit) {
    Row(Modifier.fillMaxWidth().padding(vertical = 8.dp), horizontalArrangement = Arrangement.SpaceBetween) {
        for (d in 1..7) {
            val on = days.contains(d)
            Box(
                Modifier.size(36.dp).clip(CircleShape).background(if (on) RK.accent else Color.White.copy(alpha = 0.08f))
                    .clickable(enabled = enabled) {
                        val n = if (on) days - d else (days + d).sorted()
                        if (n.isNotEmpty()) onChange(n)
                    },
                contentAlignment = Alignment.Center,
            ) {
                Text(Weekday.names[d - 1], color = if (on) Color(0xFF1B1430) else RK.dim, fontWeight = if (on) FontWeight.Bold else FontWeight.Normal)
            }
        }
    }
}

/** 只看的小圆点 */
@Composable
fun WeekDots(days: List<Int>, on: Boolean = true) {
    Row(horizontalArrangement = Arrangement.spacedBy(5.dp)) {
        for (d in 1..7) {
            val a = days.contains(d)
            Box(
                Modifier.size(22.dp).clip(CircleShape).background(if (a) (if (on) RK.accent else Color.Gray) else Color.White.copy(alpha = 0.08f)),
                contentAlignment = Alignment.Center,
            ) {
                Text(Weekday.names[d - 1], fontSize = 11.sp, color = if (a) Color(0xFF1B1430) else RK.dim)
            }
        }
    }
}

@Composable
fun Pill(text: String, color: Color = RK.dim) {
    Text(
        text, fontSize = 11.sp, color = color,
        modifier = Modifier.clip(RoundedCornerShape(50)).background(Color.White.copy(alpha = 0.08f)).padding(horizontal = 8.dp, vertical = 3.dp),
    )
}

/** 选时间 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun TimePickDialog(initial: String, onDismiss: () -> Unit, onPick: (String) -> Unit) {
    val p = initial.split(":").mapNotNull { it.toIntOrNull() }
    val st = rememberTimePickerState(initialHour = p.getOrElse(0) { 6 }, initialMinute = p.getOrElse(1) { 30 }, is24Hour = true)
    AlertDialog(
        onDismissRequest = onDismiss,
        confirmButton = { TextButton(onClick = { onPick(String.format("%02d:%02d", st.hour, st.minute)) }) { Text("好") } },
        dismissButton = { TextButton(onClick = onDismiss) { Text("取消") } },
        text = { TimePicker(state = st) },
    )
}

/** 选日期（今天以后），返回 yyyy-MM-dd */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun DatePickDialog(onDismiss: () -> Unit, onPick: (String) -> Unit) {
    val today = LocalDate.now().atStartOfDay().toInstant(ZoneOffset.UTC).toEpochMilli()
    val st = rememberDatePickerState(
        initialSelectedDateMillis = today,
        selectableDates = object : SelectableDates {
            override fun isSelectableDate(utcTimeMillis: Long): Boolean = utcTimeMillis >= today
        },
    )
    DatePickerDialog(
        onDismissRequest = onDismiss,
        confirmButton = {
            TextButton(onClick = {
                st.selectedDateMillis?.let { onPick(Instant.ofEpochMilli(it).atZone(ZoneOffset.UTC).toLocalDate().format(Rule.DAY)) }
            }) { Text("加上") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("完成") } },
    ) {
        DatePicker(state = st, showModeToggle = false)
    }
}

/** 确认框 */
@Composable
fun ConfirmDialog(title: String, text: String? = null, confirm: String = "好", danger: Boolean = false, onDismiss: () -> Unit, onConfirm: () -> Unit) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(title) },
        text = if (text != null) ({ Text(text) }) else null,
        confirmButton = { TextButton(onClick = { onDismiss(); onConfirm() }) { Text(confirm, color = if (danger) RK.down else RK.accent) } },
        dismissButton = { TextButton(onClick = onDismiss) { Text("取消") } },
    )
}

/** 能在光标处插入 {日期} 这类变量的输入框 */
@Composable
fun VarTextField(value: String, onChange: (String) -> Unit, label: String, minLines: Int = 3) {
    var tfv by remember { mutableStateOf(TextFieldValue(value, TextRange(value.length))) }
    LaunchedEffect(value) { if (value != tfv.text) tfv = TextFieldValue(value, TextRange(value.length)) }
    OutlinedTextField(
        value = tfv,
        onValueChange = { tfv = it; if (it.text != value) onChange(it.text) },
        label = { Text(label) },
        minLines = minLines,
        modifier = Modifier.fillMaxWidth().padding(vertical = 6.dp),
    )
    Row(Modifier.horizontalScroll(rememberScrollState()), verticalAlignment = Alignment.CenterVertically) {
        Text("插入：", fontSize = 12.sp, color = RK.dim)
        for (v in listOf("{日期}", "{月日}", "{几号}", "{时间}", "{星期}")) {
            AssistChip(
                onClick = {
                    val s = tfv.selection
                    val t = tfv.text.replaceRange(s.min, s.max, v)
                    tfv = TextFieldValue(t, TextRange(s.min + v.length))
                    onChange(t)
                },
                label = { Text(v, fontSize = 12.sp) },
                modifier = Modifier.padding(end = 6.dp),
            )
        }
    }
    Text("先点一下要插的位置，再点上面的按钮。发出去时会换成真的：{日期}=2026-12-25，{月日}=12月25日，{几号}=25，{时间}=08:00，{星期}=星期五",
        fontSize = 11.sp, color = RK.dim, modifier = Modifier.padding(bottom = 6.dp))
}

/** 两边留白的大按钮 */
@Composable
fun BigButton(text: String, enabled: Boolean = true, color: Color = RK.accent, onClick: () -> Unit) {
    Box(
        Modifier.fillMaxWidth().padding(vertical = 8.dp).clip(RoundedCornerShape(16.dp))
            .background(if (enabled) color else Color.Gray.copy(alpha = 0.4f))
            .clickable(enabled = enabled, onClick = onClick).padding(vertical = 14.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(text, color = Color(0xFF1B1430), fontWeight = FontWeight.Bold)
    }
}

@Composable
fun Gap(h: Int = 8) = Spacer(Modifier.height(h.dp))
