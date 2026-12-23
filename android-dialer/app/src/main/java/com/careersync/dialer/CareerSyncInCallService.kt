package com.careersync.dialer

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Intent
import android.content.Context
import android.content.SharedPreferences
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.telecom.Call
import android.telecom.DisconnectCause
import android.telecom.InCallService
import android.telecom.TelecomManager
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.time.Instant
import java.util.UUID
import java.util.concurrent.Executors

internal class CareerSyncInCallService : InCallService() {
    private val main = Handler(Looper.getMainLooper())
    private val trackers = mutableMapOf<Call, Tracker>()
    private val pulse = object : Runnable {
        override fun run() {
            trackers.values.forEach { it.send() }
            if (trackers.isNotEmpty()) main.postDelayed(this, 10000)
        }
    }
    private class IncomingCall(val number: String, val rangAt: Instant,
                               val ref: String = UUID.randomUUID().toString(), var activeAt: Long? = null)
    private val incoming = mutableMapOf<Call, IncomingCall>()
    private val listener = object : Call.Callback() {
        override fun onStateChanged(call: Call, state: Int) {
            track(call, state)
            incoming[call]?.let { if (state == Call.STATE_ACTIVE && it.activeAt == null) it.activeAt = SystemClock.elapsedRealtime() }
            refreshPhone()
        }

        override fun onDetailsChanged(call: Call, details: Call.Details) {
            if (trackers[call] == null) track(call, call.state)
        }
    }

    override fun onCallAdded(call: Call) {
        super.onCallAdded(call)
        current = this
        callsForUi.add(call)
        call.registerCallback(listener, main)
        track(call, call.state)
        identifyIncoming(call)
        refreshPhone()
    }

    private fun identifyIncoming(call: Call) {
        val isIncoming = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q)
            call.details.callDirection == Call.Details.DIRECTION_INCOMING
        else @Suppress("DEPRECATION") (call.state == Call.STATE_RINGING)
        val handle = call.details.handle
        if (!isIncoming || handle?.scheme != "tel") return
        val number = handle.schemeSpecificPart.orEmpty()
        if (number.count(Char::isDigit) < 10) return
        incoming[call] = IncomingCall(number, Instant.now())
        CallerId.lookup(this, number) { info ->
            if (info != null && callsForUi.contains(call)) {
                callerInfo[call] = info
                refreshPhone()
            }
        }
    }

    private fun track(call: Call, state: Int) {
        val details = call.details
        trackers[call]?.let {
            it.transition(state, details.connectTimeMillis, details.disconnectCause?.code)
            return
        }
        val request = pending
        if (request != null && matchesPendingCall(details, request)) {
            pending = null
            val tracker = Tracker(request, telemetryOutbox(this))
            trackers[call] = tracker
            request.lead?.let { leadInfo[call] = it }
            tracker.transition(state, details.connectTimeMillis, details.disconnectCause?.code)
            main.removeCallbacks(pulse)
            main.postDelayed(pulse, 10000)
        }
    }

    private fun matchesPendingCall(details: Call.Details, request: PendingDial): Boolean {
        val handle = details.handle ?: return false
        if (handle.scheme != "tel" || SystemClock.elapsedRealtime() - request.preparedAt !in 0L..30_000L)
            return false
        val expected = request.uri.removePrefix("tel:")
        val actual = handle.schemeSpecificPart
        if (actual != expected && actual != expected.removePrefix("+91")) return false
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && details.callDirection == Call.Details.DIRECTION_INCOMING)
            return false
        val reference = sequenceOf(details.intentExtras, details.extras).filterNotNull().mapNotNull { extras ->
            extras.getString(REFERENCE) ?: extras.getBundle(TelecomManager.EXTRA_OUTGOING_CALL_EXTRAS)?.getString(REFERENCE)
        }.firstOrNull()
        if (reference != null) return reference == request.reference
        // Some Telecom implementations omit custom extras. Match only an outgoing call created immediately after our handoff.
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q &&
            details.callDirection == Call.Details.DIRECTION_OUTGOING &&
            details.creationTimeMillis - request.dialedAt.toEpochMilli() in 0L..5_000L
    }

    override fun onCallRemoved(call: Call) {
        trackers.remove(call)?.transition(Call.STATE_DISCONNECTED, 0L, call.details.disconnectCause?.code)
        leadInfo.remove(call)
        val ringing = incoming.remove(call)
        // Log only calls from an identified candidate; other numbers never leave the phone a second time.
        if (ringing != null && callerInfo.remove(call) != null) {
            val talk = ringing.activeAt?.let { (SystemClock.elapsedRealtime() - it) / 1000 } ?: 0L
            CallerId.log(this, ringing.number, ringing.ref, ringing.rangAt, ringing.activeAt != null, talk)
        }
        call.unregisterCallback(listener)
        callsForUi.remove(call)
        refreshPhone()
        super.onCallRemoved(call)
    }

    override fun onDestroy() {
        main.removeCallbacks(pulse)
        callsForUi.clear()
        callerInfo.clear()
        leadInfo.clear()
        incoming.clear()
        current = null
        getSystemService(NotificationManager::class.java).cancel(CALL_NOTIFICATION)
        onUiChange?.invoke()
        super.onDestroy()
    }

    private fun refreshPhone() {
        onUiChange?.invoke()
        val manager = getSystemService(NotificationManager::class.java)
        val incoming = callsForUi.firstOrNull { it.state == Call.STATE_RINGING }
        val call = incoming ?: callsForUi.firstOrNull { it.state != Call.STATE_DISCONNECTED }
        if (call == null) {
            manager.cancel(CALL_NOTIFICATION)
            return
        }
        val channel = if (incoming == null) ONGOING_CHANNEL else INCOMING_CHANNEL
        val notificationChannel = NotificationChannel(channel,
            if (incoming == null) "Ongoing phone calls" else "Incoming phone calls",
            if (incoming == null) NotificationManager.IMPORTANCE_LOW else NotificationManager.IMPORTANCE_HIGH)
        if (incoming != null) notificationChannel.setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE),
            AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE).build())
        manager.createNotificationChannel(notificationChannel)
        val open = PendingIntent.getActivity(this, 1, Intent(this, PhoneActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val candidate = callerInfo[call]
        val notification = Notification.Builder(this, channel)
            .setSmallIcon(android.R.drawable.sym_call_incoming)
            .setContentTitle(when {
                candidate != null && incoming != null -> "Incoming call · ${candidate.name} (${candidate.code})"
                candidate != null -> "Call · ${candidate.name} (${candidate.code})"
                incoming == null -> "Phone call"
                else -> "Incoming phone call"
            })
            .setContentText(if (candidate != null) "Your CareerSync candidate · ${candidate.status}" else "Open call controls")
            .setContentIntent(open).setCategory(Notification.CATEGORY_CALL)
            .setVisibility(Notification.VISIBILITY_PRIVATE).setOngoing(true)
        if (incoming != null) notification.setFullScreenIntent(open, true)
        manager.notify(CALL_NOTIFICATION, notification.build())
    }

    private class Tracker(private val request: PendingDial, private val outbox: SharedPreferences) {
        private val intervals = JSONArray()
        private var state = "dialing"
        private var activeSince: Instant? = null
        private var finishedAt: Instant? = null
        private var sequence = 0

        private fun now(): Instant = request.dialedAt.plusMillis(SystemClock.elapsedRealtime() - request.preparedAt)

        fun transition(callState: Int, connectedAtMillis: Long = 0L, cause: Int? = null) {
            if (finishedAt != null) return
            val next = when (callState) {
                Call.STATE_ACTIVE -> "active"
                Call.STATE_HOLDING -> "held"
                Call.STATE_DISCONNECTED -> "ended"
                else -> if (activeSince == null && intervals.length() == 0) "dialing" else return
            }
            val time = now()
            if (next != "active") {
                activeSince?.let { intervals.put(JSONArray().put(it.toString()).put(time.toString())) }
                activeSince = null
            }
            if (next == "active" && activeSince == null) {
                val connectedAt = Instant.ofEpochMilli(connectedAtMillis)
                activeSince = if (state == "dialing" && intervals.length() == 0 &&
                    !connectedAt.isBefore(request.dialedAt) && !connectedAt.isAfter(time)) connectedAt else time
            }
            if (next == "ended") {
                finishedAt = time
                // A call the network never placed (no signal, SIM error) is not a "no answer".
                lastEnded = Ended(request.id, intervals.length() == 0 && connectedAtMillis <= 0L && cause in RANG_OUT)
            }
            state = next
            send()
        }

        fun send() {
            val payload = JSONObject().put("operation", "phase3_android_call_telemetry")
                .put("input", JSONObject().put("command_id", request.id).put("device_key", request.device)
                    .put("dialed_at", request.dialedAt.toString()).put("state", state)
                    .put("sequence", ++sequence).put("observed_at", now().toString())
                    .put("active_since", activeSince?.toString()).put("disconnected_at", finishedAt?.toString())
                    .put("segments", intervals))
                .toString()
            val terminal = state == "ended"
            val key = "${request.device}:${request.id}"
            synchronized(outboxLock) { outbox.edit().putString(key, payload).apply() }
            sync.execute {
                repeat(if (terminal) 4 else 1) {
                    if (outbox.getString(key, null) != payload) return@execute
                    if (post(payload, request.token)) {
                        ackTelemetry(outbox, key, payload)
                        return@execute
                    }
                    if (terminal) Thread.sleep(2000L * (it + 1))
                }
            }
        }
    }

    private data class PendingDial(
        val id: String, val uri: String, val dialedAt: Instant, val device: String, val token: String,
        val lead: Lead?, val reference: String = UUID.randomUUID().toString(), val preparedAt: Long = SystemClock.elapsedRealtime(),
    )

    /** What the call screen shows about the candidate: details, and the calling script from the CRM. */
    class Lead(val details: String, val script: JSONObject?, val quick: QuickDetails.Details)

    /** The last CRM call that ended on this phone, and whether it was dialed but never picked up. */
    data class Ended(val id: String, val unanswered: Boolean)

    companion object {
        private val RANG_OUT = setOf(DisconnectCause.LOCAL, DisconnectCause.REMOTE, DisconnectCause.CANCELED,
            DisconnectCause.MISSED, DisconnectCause.REJECTED, DisconnectCause.BUSY)
        private const val REFERENCE = "com.careersync.dialer.CRM_CALL_REFERENCE"
        private const val INCOMING_CHANNEL = "careersync.incoming"
        private const val ONGOING_CHANNEL = "careersync.ongoing"
        private const val CALL_NOTIFICATION = 420
        private val sync = Executors.newSingleThreadExecutor()
        private val outboxLock = Any()

        fun telemetryOutbox(context: Context): SharedPreferences =
            context.getSharedPreferences("careersync-call-telemetry", Context.MODE_PRIVATE)

        fun ackTelemetry(outbox: SharedPreferences, key: String, payload: String) {
            synchronized(outboxLock) {
                if (outbox.getString(key, null) == payload) outbox.edit().remove(key).apply()
            }
        }
        private var pending: PendingDial? = null
        var current: CareerSyncInCallService? = null
            private set
        val callsForUi = mutableListOf<Call>()
        val callerInfo = mutableMapOf<Call, CallerId.Info>()
        val leadInfo = mutableMapOf<Call, Lead>()
        var lastEnded: Ended? = null
            private set
        var onUiChange: (() -> Unit)? = null

        fun prepare(id: String, uri: String, dialedAt: Instant, device: String, token: String, lead: Lead? = null): Bundle {
            val request = PendingDial(id, uri, dialedAt, device, token, lead)
            pending = request
            Handler(Looper.getMainLooper()).postDelayed({ if (pending === request) pending = null }, 30000)
            return Bundle().apply {
                putBundle(TelecomManager.EXTRA_OUTGOING_CALL_EXTRAS, Bundle().apply {
                    putString(REFERENCE, request.reference)
                })
            }
        }

        /** Sends quick details now; if that fails, the dialer's next sync sends them again. */
        fun sendDetails(context: Context, details: QuickDetails.Details) {
            val payload = JSONObject().put("operation", "phase3_android_call_details")
                .put("input", JSONObject().put("command_id", details.commandId).put("device_key", details.device)
                    .put("details", details.changed)).toString()
            val outbox = telemetryOutbox(context)
            val key = "${details.device}:${details.commandId}:details"
            synchronized(outboxLock) { outbox.edit().putString(key, payload).apply() }
            sync.execute {
                if (outbox.getString(key, null) == payload && post(payload, details.token)) ackTelemetry(outbox, key, payload)
            }
        }

        fun cancel(id: String) {
            if (pending?.id == id) pending = null
        }

        private fun post(payload: String, token: String): Boolean = runCatching {
            val connection = URL(BuildConfig.CRM_ENDPOINT).openConnection() as HttpURLConnection
            try {
                connection.requestMethod = "POST"
                connection.instanceFollowRedirects = false
                connection.connectTimeout = 3000
                connection.readTimeout = 3500
                connection.doOutput = true
                connection.setRequestProperty("Content-Type", "application/json")
                connection.setRequestProperty("Authorization", "Bearer " + token)
                connection.outputStream.use { it.write(payload.toByteArray(Charsets.UTF_8)) }
                connection.responseCode == 200 &&
                    JSONObject(connection.inputStream.bufferedReader().use { it.readText() }).optString("state") == "recorded"
            } finally {
                connection.disconnect()
            }
        }.getOrDefault(false)
    }
}
