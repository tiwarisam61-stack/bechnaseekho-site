package com.careersync.dialer

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

/**
 * Alerts the recruiter five minutes before each booked callback, also while the app is closed.
 * The list comes from the CRM (phase3_android_callbacks) and is replaced on every refresh, so a
 * callback that was moved, finished or reassigned loses its alarm.
 */
internal object CallbackAlerts {
    private const val STORE = "careersync-callback-alerts"
    private const val CHANNEL = "careersync.callbacks"
    private const val AHEAD_MILLIS = 5 * 60_000L
    private val clock = DateTimeFormatter.ofPattern("h:mm a", Locale.ENGLISH).withZone(ZoneId.of("Asia/Kolkata"))

    @Synchronized
    fun update(context: Context, rows: JSONArray) {
        val keep = ids(rows)
        for (id in ids(saved(context)) - keep) {
            alarms(context)?.cancel(alarm(context, id))
            notifications(context)?.cancel(id, 0)
        }
        val told = store(context).getStringSet("told", emptySet()).orEmpty().filter { it in keep }.toSet()
        store(context).edit().putString("rows", rows.toString()).putStringSet("told", told).apply()
        restore(context)
    }

    fun clear(context: Context) = update(context, JSONArray())

    /** Sets the alarms from the saved list; also used after the phone restarts. */
    @Synchronized
    fun restore(context: Context) {
        val now = System.currentTimeMillis()
        val told = store(context).getStringSet("told", emptySet()).orEmpty()
        for (row in rows(saved(context))) {
            val id = row.optString("id")
            val due = due(row)?.toEpochMilli() ?: continue
            if (id in told || due <= now) continue
            if (due - AHEAD_MILLIS <= now) { show(context, id); continue }
            val manager = alarms(context) ?: return
            val exact = Build.VERSION.SDK_INT < 31 || manager.canScheduleExactAlarms()
            if (exact) manager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, due - AHEAD_MILLIS, alarm(context, id))
            else manager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, due - AHEAD_MILLIS, alarm(context, id))
        }
    }

    @Synchronized
    fun show(context: Context, id: String) {
        val row = rows(saved(context)).firstOrNull { it.optString("id") == id } ?: return
        val due = due(row) ?: return
        val told = store(context).getStringSet("told", emptySet()).orEmpty()
        if (id in told) return
        store(context).edit().putStringSet("told", told + id).apply()
        val manager = notifications(context) ?: return
        manager.createNotificationChannel(NotificationChannel(CHANNEL, "Callback reminders", NotificationManager.IMPORTANCE_HIGH))
        val minutes = Math.ceil((due.toEpochMilli() - System.currentTimeMillis()) / 60_000.0).toInt()
        val open = PendingIntent.getActivity(context, 2, Intent(context, DialerActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        manager.notify(id, 0, Notification.Builder(context, CHANNEL)
            .setSmallIcon(android.R.drawable.ic_menu_recent_history)
            .setContentTitle(if (minutes > 0) "Callback in $minutes min" else "Callback due now")
            .setContentText("${row.optString("candidate_name")} · ${row.optString("candidate_code")} · ${clock.format(due)}")
            .setCategory(Notification.CATEGORY_REMINDER)
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .setContentIntent(open).setAutoCancel(true).build())
    }

    private fun store(context: Context) = context.getSharedPreferences(STORE, Context.MODE_PRIVATE)
    private fun saved(context: Context) =
        runCatching { JSONArray(store(context).getString("rows", "[]")) }.getOrDefault(JSONArray())
    private fun rows(list: JSONArray): List<JSONObject> = (0 until list.length()).mapNotNull(list::optJSONObject)
    private fun ids(list: JSONArray) = rows(list).map { it.optString("id") }.toSet()
    private fun due(row: JSONObject): Instant? =
        runCatching { OffsetDateTime.parse(row.getString("scheduled_at")).toInstant() }.getOrNull()
    private fun alarms(context: Context) = context.getSystemService(AlarmManager::class.java)
    private fun notifications(context: Context) = context.getSystemService(NotificationManager::class.java)
    private fun alarm(context: Context, id: String) = PendingIntent.getBroadcast(context, 0,
        Intent(context, CallbackAlertReceiver::class.java).setData(Uri.fromParts("careersync-callback", id, null)),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
}

class CallbackAlertReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == Intent.ACTION_BOOT_COMPLETED) CallbackAlerts.restore(context)
        else intent.data?.schemeSpecificPart?.let { CallbackAlerts.show(context, it) }
    }
}
