package com.careersync.dialer

import android.content.Context
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import com.google.firebase.FirebaseApp
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.time.Instant
import java.util.concurrent.Executors

/**
 * Names incoming callers who are the recruiter's own assigned candidates. Works whenever the
 * recruiter has a saved sign-in and a paired phone, even if the Dialer screen is closed.
 * The server answers only for candidates assigned to this recruiter.
 */
internal object CallerId {
    data class Info(val code: String, val name: String, val status: String, val callbackAt: String?)

    private val worker = Executors.newSingleThreadExecutor()
    private val main = Handler(Looper.getMainLooper())
    @Volatile private var token: String? = null
    @Volatile private var tokenUntil = 0L

    fun lookup(context: Context, number: String, done: (Info?) -> Unit) {
        val app = context.applicationContext
        worker.execute {
            val info = runCatching {
                val reply = post(app, "phase3_android_caller_id", JSONObject().put("phone", number))
                if (reply == null || reply.optString("candidate_code").isBlank()) null
                else Info(reply.optString("candidate_code"), reply.optString("name"),
                    reply.optString("contact_status"), reply.optString("callback_at").ifBlank { null })
            }.getOrNull()
            main.post { done(info) }
        }
    }

    fun log(context: Context, number: String, ref: String, rangAt: Instant, answered: Boolean, talkSeconds: Long) {
        val app = context.applicationContext
        val input = JSONObject().put("phone", number).put("call_ref", ref).put("rang_at", rangAt.toString())
            .put("answered", answered).put("talk_seconds", if (answered) talkSeconds.coerceIn(0, 14_400) else 0)
        worker.execute {
            for (attempt in 0 until 4) {
                val state = runCatching { post(app, "phase3_android_incoming_log", JSONObject(input.toString()))?.optString("state") }
                    .getOrNull()
                if (state == "recorded" || state == "ignored") return@execute
                Thread.sleep(3000L * (attempt + 1))
            }
        }
    }

    private fun post(context: Context, operation: String, input: JSONObject): JSONObject? {
        val saved = SessionVault.load(context) ?: return null
        val device = context.getSharedPreferences("DialerActivity", Context.MODE_PRIVATE)
            .getString("device:${saved.uid}", null) ?: return null
        val body = JSONObject().put("operation", operation).put("input", input.put("device_key", device)).toString()
        var reply = request(BuildConfig.CRM_ENDPOINT, "application/json", body, idToken(context, saved.refreshToken, false))
        if (reply.first == 401) reply = request(BuildConfig.CRM_ENDPOINT, "application/json", body,
            idToken(context, saved.refreshToken, true))
        if (reply.first != 200) return null
        return if (reply.second.trim() == "null") null else JSONObject(reply.second)
    }

    @Synchronized
    private fun idToken(context: Context, refreshToken: String, force: Boolean): String {
        val current = token
        if (!force && current != null && SystemClock.elapsedRealtime() < tokenUntil) return current
        val app = FirebaseApp.getApps(context).firstOrNull {
            it.name == FirebaseApp.DEFAULT_APP_NAME && it.options.projectId == "careersync-crm-staging"
        } ?: throw IllegalStateException("Missing staging configuration")
        val endpoint = Uri.parse("https://securetoken.googleapis.com/v1/token").buildUpon()
            .appendQueryParameter("key", app.options.apiKey).build().toString()
        val reply = request(endpoint, "application/x-www-form-urlencoded",
            "grant_type=refresh_token&refresh_token=" + Uri.encode(refreshToken), null)
        if (reply.first != 200) throw IllegalStateException("Sign-in renewal failed")
        val json = JSONObject(reply.second)
        val fresh = json.getString("id_token")
        val lifetime = json.optString("expires_in").toLongOrNull() ?: 3600L
        token = fresh
        tokenUntil = SystemClock.elapsedRealtime() + (lifetime - 300).coerceAtLeast(60) * 1000
        return fresh
    }

    private fun request(url: String, contentType: String, body: String, bearer: String?): Pair<Int, String> {
        val connection = URL(url).openConnection() as HttpURLConnection
        try {
            connection.requestMethod = "POST"
            connection.instanceFollowRedirects = false
            connection.connectTimeout = 4000
            connection.readTimeout = 5000
            connection.doOutput = true
            connection.setRequestProperty("Content-Type", contentType)
            if (bearer != null) connection.setRequestProperty("Authorization", "Bearer $bearer")
            connection.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
            val status = connection.responseCode
            val text = if (status == 200) connection.inputStream.bufferedReader().use { it.readText() } else ""
            return status to text
        } finally {
            connection.disconnect()
        }
    }
}
