package com.careersync.manager

import android.app.Activity
import android.app.AlertDialog
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Base64
import android.view.Gravity
import android.view.View
import android.widget.Button
import android.widget.HorizontalScrollView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.security.SecureRandom
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import java.util.concurrent.Executors

/**
 * CareerSync Manager: Management's read-only view of calling records. Signs in with a code that
 * Management approves on the desktop CRM, then shows team totals and recruiter-wise dials,
 * connected calls and talk time for a chosen period (phase2_calling_report). The CRM decides
 * what each account may see; this app adds no access of its own.
 */
class ManagerActivity : Activity() {
    private class ManagerError(message: String, val httpStatus: Int = 0) : Exception(message)
    private data class Period(val label: String, val from: LocalDate, val to: LocalDate)

    private val india = ZoneId.of("Asia/Kolkata")
    private val handler = Handler(Looper.getMainLooper())
    private val worker = Executors.newSingleThreadExecutor()
    private val base64Flags = Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING

    @Volatile private var idToken = ""
    @Volatile private var refreshToken: String? = null
    @Volatile private var tokenRenewAt = 0L
    private var label = ""
    private var proof: String? = null
    private var proofDeadline = 0L
    private var period = periods().first()
    private var foreground = false
    private var loading = false

    private lateinit var signInView: LinearLayout
    private lateinit var reportView: LinearLayout
    private lateinit var status: TextView
    private lateinit var signInButton: Button
    private lateinit var account: TextView
    private lateinit var periodRow: LinearLayout
    private lateinit var heading: TextView
    private lateinit var totals: TextView
    private lateinit var recruiters: LinearLayout
    private lateinit var updated: TextView
    private lateinit var liveTab: Button
    private lateinit var recordsTab: Button
    private lateinit var liveView: LinearLayout
    private lateinit var recordsView: LinearLayout
    private lateinit var liveSummary: TextView
    private lateinit var liveList: LinearLayout
    private lateinit var liveUpdated: TextView
    private var showingLive = true
    private var lastLive: JSONObject? = null
    private var lastLiveAt = 0L
    private var liveLoading = false

    private val claimPoll = object : Runnable {
        override fun run() {
            val attempt = proof ?: return
            if (SystemClock.elapsedRealtime() > proofDeadline) {
                proof = null
                status.text = "The sign-in code expired. Tap Get sign-in code again."
                signInButton.isEnabled = true
                return
            }
            background({ claim(attempt) }, { session ->
                if (proof != attempt) return@background
                if (session == null) handler.postDelayed(this, 3000)
                else {
                    proof = null
                    showReport()
                }
            }, { error ->
                proof = null
                signInButton.isEnabled = true
                status.text = error.message ?: "Sign-in failed. Get a new code and try again."
            })
        }
    }

    private val refresh = object : Runnable {
        override fun run() {
            if (foreground && !showingLive && idToken.isNotEmpty() && period.to == LocalDate.now(india)) load(quiet = true)
            handler.postDelayed(this, 60_000)
        }
    }

    private val livePoll = object : Runnable {
        override fun run() {
            if (foreground && showingLive && idToken.isNotEmpty()) loadLive()
            handler.postDelayed(this, 5000)
        }
    }

    private val liveClock = object : Runnable {
        override fun run() {
            if (foreground && showingLive) lastLive?.let(::renderLive)
            handler.postDelayed(this, 1000)
        }
    }

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(18), dp(22), dp(18), dp(28))
            setBackgroundColor(0xfff4f7fc.toInt())
        }
        root.addView(TextView(this).apply {
            text = "CareerSync Manager"
            textSize = 24f
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(0xff10264b.toInt())
        })
        root.addView(TextView(this).apply {
            text = "Team calling records: dials, connected calls and talk time"
            setTextColor(0xff355277.toInt())
            setPadding(0, dp(2), 0, dp(14))
        })

        signInView = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        status = TextView(this).apply {
            textSize = 15f
            setTextColor(0xff10264b.toInt())
            setPadding(dp(14), dp(14), dp(14), dp(14))
            background = rounded(0xffffffff.toInt())
            text = "Sign in with your CareerSync Management account."
            accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        }
        signInButton = button("Get sign-in code") { beginSignIn() }
        signInView.addView(status)
        signInView.addView(signInButton)

        reportView = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; visibility = View.GONE }
        account = TextView(this).apply { setTextColor(0xff355277.toInt()) }
        val accountRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            addView(account, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
            addView(Button(this@ManagerActivity).apply { text = "Sign out"; setOnClickListener { confirmSignOut() } })
        }
        periodRow = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        heading = TextView(this).apply {
            textSize = 17f
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(0xff10264b.toInt())
            setPadding(0, dp(12), 0, dp(6))
        }
        totals = TextView(this).apply {
            textSize = 16f
            setTextColor(0xff10264b.toInt())
            setPadding(dp(16), dp(14), dp(16), dp(14))
            background = rounded(0xffe8f0ff.toInt())
            setLineSpacing(0f, 1.2f)
        }
        recruiters = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        updated = TextView(this).apply {
            setTextColor(0xff5b6b82.toInt())
            textSize = 13f
            setPadding(0, dp(10), 0, 0)
        }
        liveTab = Button(this).apply { text = "Live"; isAllCaps = false; setOnClickListener { selectTab(live = true) } }
        recordsTab = Button(this).apply { text = "Records"; isAllCaps = false; setOnClickListener { selectTab(live = false) } }
        val tabs = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(0, dp(8), 0, dp(4))
            addView(liveTab, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply { setMargins(0, 0, dp(6), 0) })
            addView(recordsTab, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply { setMargins(dp(6), 0, 0, 0) })
        }
        liveSummary = TextView(this).apply {
            textSize = 15f
            setTextColor(0xff10264b.toInt())
            setPadding(dp(16), dp(14), dp(16), dp(14))
            background = rounded(0xffe8f0ff.toInt())
            setLineSpacing(0f, 1.2f)
            text = "Loading live team status…"
        }
        liveList = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(0, dp(10), 0, 0) }
        liveUpdated = TextView(this).apply {
            setTextColor(0xff5b6b82.toInt())
            textSize = 13f
            setPadding(0, dp(6), 0, 0)
        }
        liveView = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            addView(liveSummary)
            addView(liveList)
            addView(liveUpdated)
        }
        recordsView = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; visibility = View.GONE }
        reportView.addView(accountRow)
        reportView.addView(tabs)
        reportView.addView(liveView)
        reportView.addView(recordsView)
        recordsView.addView(HorizontalScrollView(this).apply { isHorizontalScrollBarEnabled = false; addView(periodRow) })
        recordsView.addView(heading)
        recordsView.addView(totals)
        recordsView.addView(TextView(this).apply {
            text = "Recruiter-wise"
            textSize = 17f
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(0xff10264b.toInt())
            setPadding(0, dp(16), 0, dp(6))
        })
        recordsView.addView(recruiters)
        recordsView.addView(updated)
        recordsView.addView(button("Refresh") { load() })

        root.addView(signInView)
        root.addView(reportView)
        setContentView(ScrollView(this).apply { addView(root) })
        renderPeriods()

        SessionVault.load(this)?.let { saved ->
            refreshToken = saved.refreshToken
            label = saved.label
            status.text = "Signing in…"
            signInButton.isEnabled = false
            background({ freshToken(force = true); verifiedManager() }, { showReport() }, { error ->
                signInButton.isEnabled = true
                status.text = if ((error as? ManagerError)?.httpStatus == 401) "Your sign-in has ended. Get a new sign-in code."
                    else error.message ?: "Could not reach the CRM. Check your internet connection and reopen the app."
                if ((error as? ManagerError)?.httpStatus == 401) forget()
            })
        }
    }

    override fun onResume() {
        super.onResume()
        foreground = true
        handler.removeCallbacks(refresh)
        handler.postDelayed(refresh, 60_000)
        handler.removeCallbacks(livePoll)
        handler.post(livePoll)
        handler.removeCallbacks(liveClock)
        handler.postDelayed(liveClock, 1000)
    }

    override fun onPause() {
        super.onPause()
        foreground = false
    }

    override fun onDestroy() {
        handler.removeCallbacksAndMessages(null)
        worker.shutdownNow()
        super.onDestroy()
    }

    // --- Sign-in: the code shown here is approved by Management on the desktop CRM ---

    private fun beginSignIn() {
        val secret = Base64.encodeToString(ByteArray(32).also { SecureRandom().nextBytes(it) }, base64Flags)
        val code = MessageDigest.getInstance("SHA-256").digest(secret.toByteArray(Charsets.US_ASCII))
            .take(8).joinToString("") { "%02X".format(Locale.ROOT, it.toInt() and 0xff) }
            .chunked(4).joinToString("-")
        proof = secret
        proofDeadline = SystemClock.elapsedRealtime() + 300_000
        signInButton.isEnabled = false
        status.text = "On the desktop CRM, signed in as Management, open Dialer report → Approve Manager app sign-in, " +
            "and enter this code:\n\n$code\n\nKeep this app open. The code expires in five minutes."
        handler.removeCallbacks(claimPoll)
        handler.postDelayed(claimPoll, 3000)
    }

    /** Returns null while the code is still waiting for approval. */
    private fun claim(attempt: String): String? {
        val reply = post(JSONObject().put("proof", attempt), token = null)
        val desktopToken = reply.optString("idToken")
        if (desktopToken.isBlank()) return null
        val custom = reply.optString("customToken")
        val session = if (custom.isNotBlank()) runCatching {
            firebase("https://identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken", "application/json; charset=UTF-8",
                JSONObject().put("token", custom).put("returnSecureToken", true).toString())
        }.getOrNull() else null
        if (session != null) adopt(session.getString("idToken"), session.optString("refreshToken").ifBlank { null },
            session.optString("expiresIn", "3600").toLongOrNull() ?: 3600)
        else adopt(desktopToken, null, 3000)
        verifiedManager()
        refreshToken?.let { token ->
            runCatching { SessionVault.save(this, SessionVault.Saved(token, uid(idToken), label)) }
        }
        return idToken
    }

    private fun verifiedManager() {
        val session = authed(JSONObject().put("operation", "session").put("input", JSONObject()))
        if (session.optString("role") != "management") {
            forget()
            throw ManagerError("CareerSync Manager is for Management accounts. Recruiters use CareerSync Dialer.")
        }
        label = session.optString("label", "Management")
    }

    private fun adopt(token: String, refresh: String?, expiresIn: Long) {
        idToken = token
        if (refresh != null) refreshToken = refresh
        tokenRenewAt = System.currentTimeMillis() + (expiresIn - 300).coerceAtLeast(60) * 1000
    }

    @Synchronized
    private fun freshToken(force: Boolean = false): String {
        val refresh = refreshToken
        if (refresh != null && (force || idToken.isEmpty() || System.currentTimeMillis() >= tokenRenewAt)) {
            val renewed = firebase("https://securetoken.googleapis.com/v1/token", "application/x-www-form-urlencoded",
                "grant_type=refresh_token&refresh_token=" + Uri.encode(refresh))
            adopt(renewed.getString("id_token"), renewed.optString("refresh_token").ifBlank { null },
                renewed.optString("expires_in", "3600").toLongOrNull() ?: 3600)
        }
        if (idToken.isEmpty()) throw ManagerError("Sign in again.", 401)
        return idToken
    }

    private fun authed(body: JSONObject): JSONObject = try {
        post(body, freshToken())
    } catch (error: ManagerError) {
        if (error.httpStatus != 401 || refreshToken == null) throw error
        post(body, freshToken(force = true))
    }

    private fun confirmSignOut() {
        AlertDialog.Builder(this)
            .setTitle("Sign out of CareerSync Manager?")
            .setNegativeButton("Cancel", null)
            .setPositiveButton("Sign out") { _, _ ->
                forget()
                reportView.visibility = View.GONE
                signInView.visibility = View.VISIBLE
                signInButton.isEnabled = true
                status.text = "Signed out. Get a sign-in code to sign in again."
            }
            .show()
    }

    private fun forget() {
        idToken = ""
        refreshToken = null
        SessionVault.clear(this)
    }

    // --- Report ---

    private fun periods(): List<Period> {
        val today = LocalDate.now(ZoneId.of("Asia/Kolkata"))
        return listOf(
            Period("Today", today, today),
            Period("Yesterday", today.minusDays(1), today.minusDays(1)),
            Period("Last 7 days", today.minusDays(6), today),
            Period("This month", today.withDayOfMonth(1), today),
            Period("Last month", today.minusMonths(1).withDayOfMonth(1), today.withDayOfMonth(1).minusDays(1)),
        )
    }

    private fun renderPeriods() {
        periodRow.removeAllViews()
        for (choice in periods()) {
            periodRow.addView(Button(this).apply {
                text = choice.label
                isAllCaps = false
                val selected = choice.label == period.label
                background = rounded(if (selected) 0xff2455cf.toInt() else 0xffffffff.toInt())
                setTextColor(if (selected) 0xffffffff.toInt() else 0xff10264b.toInt())
                setOnClickListener {
                    period = choice
                    renderPeriods()
                    load()
                }
            }, LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT)
                .apply { setMargins(0, dp(8), dp(8), 0) })
        }
    }

    private fun showReport() {
        signInView.visibility = View.GONE
        reportView.visibility = View.VISIBLE
        account.text = "Signed in as $label"
        period = periods().first { it.label == period.label }
        renderPeriods()
        selectTab(live = showingLive)
    }

    private fun selectTab(live: Boolean) {
        showingLive = live
        liveView.visibility = if (live) View.VISIBLE else View.GONE
        recordsView.visibility = if (live) View.GONE else View.VISIBLE
        for ((tab, selected) in listOf(liveTab to live, recordsTab to !live)) {
            tab.background = rounded(if (selected) 0xff2455cf.toInt() else 0xffffffff.toInt())
            tab.setTextColor(if (selected) 0xffffffff.toInt() else 0xff10264b.toInt())
        }
        if (live) loadLive() else load()
    }

    // --- Live team status: the CRM's Real Time Panel (phase2_live_panel), refreshed every 5 seconds ---

    private fun loadLive() {
        if (liveLoading) return
        liveLoading = true
        worker.execute {
            val result = runCatching {
                authed(JSONObject().put("operation", "phase2_live_panel").put("input", JSONObject()))
            }
            handler.post {
                liveLoading = false
                if (isDestroyed) return@post
                result.fold({ panel ->
                    lastLive = panel
                    lastLiveAt = System.currentTimeMillis()
                    renderLive(panel)
                }, { error ->
                    if ((error as? ManagerError)?.httpStatus == 401) {
                        forget()
                        reportView.visibility = View.GONE
                        signInView.visibility = View.VISIBLE
                        signInButton.isEnabled = true
                        status.text = "Your sign-in has ended. Get a new sign-in code."
                    } else if (lastLive == null) liveSummary.text = error.message ?: "Could not load live status. It retries every 5 seconds."
                    else liveUpdated.text = "Couldn't refresh: " + (error.message ?: "connection problem") + " · retrying"
                })
            }
        }
    }

    private val statusLabels = mapOf(
        "on_call" to "On call", "held" to "On hold", "dialing" to "Dialing", "dial_started" to "Dial started",
        "waiting" to "Waiting for phone", "idle" to "Idle", "offline" to "Phone offline",
        "available" to "Available", "team" to "Team break", "lunch" to "Lunch break", "tea" to "Tea break",
        "bio" to "Bio break", "meeting" to "Meeting", "day_end" to "Day end",
    )
    private val breakStatuses = setOf("team", "lunch", "tea", "bio", "meeting", "day_end")
    private fun statusOrder(status: String) = when (status) {
        "on_call", "held" -> 0
        "dialing", "dial_started" -> 1
        "waiting" -> 2
        "idle", "available" -> 3
        in breakStatuses -> 4
        else -> 5
    }
    private fun statusColors(status: String): Pair<Int, Int> = when {
        status == "on_call" || status == "held" -> 0xff0b7a3e.toInt() to 0xffe3f6ea.toInt()
        status == "dialing" || status == "dial_started" || status == "waiting" -> 0xff1d4ed8.toInt() to 0xffe6eeff.toInt()
        status == "idle" || status == "available" -> 0xff0f766e.toInt() to 0xffe6f6f4.toInt()
        status in breakStatuses -> 0xffa16207.toInt() to 0xfffdf3dc.toInt()
        else -> 0xff6b7280.toInt() to 0xfff1f2f4.toInt()
    }

    private fun clock(seconds: Long): String {
        val safe = seconds.coerceAtLeast(0)
        return if (safe >= 3600) "%d:%02d:%02d".format(Locale.ROOT, safe / 3600, safe % 3600 / 60, safe % 60)
        else "%d:%02d".format(Locale.ROOT, safe / 60, safe % 60)
    }

    private fun secondsSince(iso: String?): Long = if (iso.isNullOrBlank() || iso == "null") 0 else
        runCatching { (System.currentTimeMillis() - Instant.parse(iso).toEpochMilli()) / 1000 }
            .getOrElse { runCatching { (System.currentTimeMillis() - java.time.OffsetDateTime.parse(iso).toInstant().toEpochMilli()) / 1000 }.getOrDefault(0) }

    private fun renderLive(panel: JSONObject) {
        val rows = panel.optJSONArray("rows")
        val list = (0 until (rows?.length() ?: 0)).map { rows!!.getJSONObject(it) }
            .sortedWith(compareBy({ statusOrder(it.optString("status")) }, { it.optString("label") }))
        fun count(vararg statuses: String) = list.count { it.optString("status") in statuses }
        val onBreak = list.count { it.optString("status") in breakStatuses }
        liveSummary.text = listOf(
            "On call ${count("on_call", "held")}   ·   Dialing ${count("dialing", "dial_started", "waiting")}",
            "Idle ${count("idle", "available")}   ·   On break $onBreak   ·   Offline ${count("offline")}",
            "Today: ${list.sumOf { it.optLong("total_dials") }} dials · ${list.sumOf { it.optLong("connected_calls") }} connected · " +
                talkTime(list.sumOf { it.optLong("talk_seconds") }) + " talk time",
        ).joinToString("\n")
        liveList.removeAllViews()
        if (list.isEmpty()) liveList.addView(TextView(this).apply { text = "No active recruiters in your scope." })
        for (row in list) {
            val state = row.optString("status")
            var label = statusLabels[state] ?: state.replace('_', ' ')
            if (state == "on_call") label += " · " + clock(row.optLong("active_seconds") + secondsSince(row.optString("active_since")))
            else if ((state == "dialing" || state == "dial_started") && row.has("dialed_at"))
                label += " · " + clock(secondsSince(row.optString("dialed_at")))
            val (ink, fill) = statusColors(state)
            val card = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(dp(14), dp(12), dp(14), dp(12))
                background = rounded(0xffffffff.toInt())
            }
            val top = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL }
            top.addView(TextView(this).apply {
                text = row.optString("label")
                textSize = 16f
                setTypeface(typeface, Typeface.BOLD)
                setTextColor(0xff10264b.toInt())
            }, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
            top.addView(TextView(this).apply {
                text = label
                textSize = 13f
                setTextColor(ink)
                setPadding(dp(10), dp(4), dp(10), dp(4))
                background = rounded(fill)
            })
            card.addView(top)
            card.addView(TextView(this).apply {
                text = row.optString("team") + "\n" +
                    "Today: ${row.optLong("total_dials")} dials · ${row.optLong("connected_calls")} connected · " +
                    "TT ${talkTime(row.optLong("talk_seconds"))} · ${row.optLong("interviews")} interviews"
                textSize = 14f
                setTextColor(0xff355277.toInt())
                setPadding(0, dp(4), 0, 0)
            })
            liveList.addView(card, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT)
                .apply { setMargins(0, 0, 0, dp(8)) })
        }
        val age = ((System.currentTimeMillis() - lastLiveAt) / 1000).coerceAtLeast(0)
        liveUpdated.text = "Updated ${if (age < 5) "just now" else "${age}s ago"} · refreshes every 5 seconds · " +
            "Phone offline means the Dialer hasn't checked in for 15 seconds"
    }

    private fun load(quiet: Boolean = false) {
        if (loading) return
        val chosen = periods().first { it.label == period.label }.also { period = it }
        if (!quiet) heading.text = "${chosen.label} · loading…"
        background({ report(chosen.from, chosen.to, null) }, { render(chosen, it) }, { error ->
            if ((error as? ManagerError)?.httpStatus == 401) {
                forget()
                reportView.visibility = View.GONE
                signInView.visibility = View.VISIBLE
                signInButton.isEnabled = true
                status.text = "Your sign-in has ended. Get a new sign-in code."
            } else heading.text = "${chosen.label} · " + (error.message ?: "could not load. Tap Refresh.")
        })
    }

    private fun report(from: LocalDate, to: LocalDate, recruiter: String?): JSONObject =
        authed(JSONObject().put("operation", "phase2_calling_report").put("input", JSONObject()
            .put("from", from.toString()).put("to", to.toString()).apply { if (recruiter != null) put("recruiter", recruiter) }))

    private fun render(chosen: Period, report: JSONObject) {
        val sum = report.optJSONObject("totals") ?: JSONObject()
        val range = if (chosen.from == chosen.to) chosen.from.format(dayFormat) else "${chosen.from.format(dayFormat)} – ${chosen.to.format(dayFormat)}"
        heading.text = "${chosen.label} · $range"
        totals.text = listOf(
            "Total dials   ${sum.optLong("total_dials")}",
            "Connected   ${sum.optLong("connected_calls")}  (${percent(sum.optLong("connected_calls"), sum.optLong("total_dials"))})",
            "Talk time   ${talkTime(sum.optLong("talk_seconds"))}",
            "No answer ${sum.optLong("unanswered")} · Busy ${sum.optLong("busy")} · Interviews ${sum.optLong("interviews")}",
            "${sum.optLong("recruiters")} recruiters",
        ).joinToString("\n")
        recruiters.removeAllViews()
        val rows = report.optJSONArray("rows")
        if (rows == null || rows.length() == 0) {
            recruiters.addView(TextView(this).apply { text = "No recruiters in your scope." })
        } else for (index in 0 until rows.length()) {
            val row = rows.getJSONObject(index)
            recruiters.addView(TextView(this).apply {
                text = "${row.optString("label")}  ·  ${row.optString("team")}\n" +
                    "Dials ${row.optLong("total_dials")}   Connected ${row.optLong("connected_calls")}   " +
                    "TT ${talkTime(row.optLong("talk_seconds"))}"
                textSize = 15f
                setTextColor(0xff10264b.toInt())
                setPadding(dp(14), dp(12), dp(14), dp(12))
                background = rounded(0xffffffff.toInt())
                setOnClickListener { showRecruiter(chosen, row) }
            }, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT)
                .apply { setMargins(0, 0, 0, dp(8)) })
        }
        updated.text = "Updated " + DateTimeFormatter.ofPattern("h:mm a", Locale.ENGLISH).format(Instant.now().atZone(india)) +
            " IST · tap a recruiter for day-by-day records" + if (chosen.to == LocalDate.now(india)) " · refreshes every minute" else ""
    }

    private fun showRecruiter(chosen: Period, row: JSONObject) {
        val name = row.optString("label")
        background({ report(chosen.from, chosen.to, row.getString("uid")) }, { detail ->
            val sum = detail.optJSONObject("totals") ?: JSONObject()
            val lines = mutableListOf(
                "Total dials: ${sum.optLong("total_dials")}  (${sum.optLong("unique_dials")} candidates)",
                "Connected: ${sum.optLong("connected_calls")}  (${percent(sum.optLong("connected_calls"), sum.optLong("total_dials"))})",
                "Talk time: ${talkTime(sum.optLong("talk_seconds"))}",
                "No answer: ${sum.optLong("unanswered")} · Busy: ${sum.optLong("busy")}",
                "Interviews arranged: ${sum.optLong("interviews")}",
            )
            val days = detail.optJSONArray("days")
            if (days != null && days.length() > 1) {
                lines += ""
                lines += "Day by day (dials · connected · talk time)"
                for (index in 0 until days.length()) {
                    val day = days.getJSONObject(index)
                    val date = runCatching { LocalDate.parse(day.getString("day")).format(dayFormat) }.getOrDefault(day.optString("day"))
                    lines += "$date   ${day.optLong("total_dials")} · ${day.optLong("connected_calls")} · ${talkTime(day.optLong("talk_seconds"))}"
                }
            }
            AlertDialog.Builder(this)
                .setTitle("$name · ${chosen.label}")
                .setMessage(lines.joinToString("\n"))
                .setPositiveButton("Close", null)
                .show()
        }, { error -> heading.text = error.message ?: "Could not load $name's records." })
    }

    private val dayFormat = DateTimeFormatter.ofPattern("EEE d MMM", Locale.ENGLISH)

    private fun percent(part: Long, whole: Long) = if (whole <= 0) "0%" else "${part * 100 / whole}%"

    private fun talkTime(seconds: Long): String = when {
        seconds >= 3600 -> "${seconds / 3600} h ${"%02d".format(Locale.ROOT, seconds % 3600 / 60)} min"
        seconds >= 60 -> "${seconds / 60} min ${"%02d".format(Locale.ROOT, seconds % 60)} s"
        else -> "$seconds s"
    }

    // --- Networking ---

    private fun <T> background(task: () -> T, success: (T) -> Unit, failure: (Throwable) -> Unit) {
        loading = true
        worker.execute {
            val result = runCatching(task)
            handler.post {
                if (isDestroyed) return@post
                loading = false
                result.fold(success, failure)
            }
        }
    }

    /** CRM call. With no token this is the desktop sign-in claim, which carries only the proof. */
    private fun post(body: JSONObject, token: String?): JSONObject {
        val connection = URL(BuildConfig.CRM_ENDPOINT).openConnection() as HttpURLConnection
        try {
            connection.requestMethod = "POST"
            connection.instanceFollowRedirects = false
            connection.connectTimeout = 6000
            connection.readTimeout = 15000
            connection.doOutput = true
            connection.setRequestProperty("Content-Type", "application/json")
            if (token == null) connection.setRequestProperty("X-CareerSync-Desktop-Sign-In", "claim")
            else connection.setRequestProperty("Authorization", "Bearer $token")
            connection.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
            val code = connection.responseCode
            if (code != 200) throw ManagerError(when (code) {
                401 -> "Your sign-in has ended. Sign in again."
                403 -> "This account can't see calling records. Use an approved Management account."
                400 -> "The CRM didn't accept that request."
                else -> "The CRM returned an error (HTTP $code). Try again."
            }, code)
            val text = connection.inputStream.bufferedReader().use { it.readText() }
            return if (text.trim() == "null") JSONObject() else JSONObject(text)
        } catch (error: IOException) {
            throw ManagerError("Could not reach the CRM. Check your internet connection.")
        } finally {
            connection.disconnect()
        }
    }

    private fun firebase(url: String, contentType: String, body: String): JSONObject {
        val endpoint = Uri.parse(url).buildUpon().appendQueryParameter("key", BuildConfig.FIREBASE_API_KEY).build()
        val connection = URL(endpoint.toString()).openConnection() as HttpURLConnection
        try {
            connection.requestMethod = "POST"
            connection.connectTimeout = 6000
            connection.readTimeout = 10000
            connection.doOutput = true
            connection.setRequestProperty("Content-Type", contentType)
            connection.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
            val code = connection.responseCode
            if (code != 200) {
                val reason = runCatching {
                    JSONObject(connection.errorStream.bufferedReader().use { it.readText() })
                        .getJSONObject("error").optString("message")
                }.getOrDefault("")
                if (url.contains("securetoken") && code in 400..403) throw ManagerError("Your sign-in has ended.", 401)
                throw ManagerError("Firebase sign-in failed (HTTP $code${if (reason.isNotBlank()) ", $reason" else ""}).", code)
            }
            return JSONObject(connection.inputStream.bufferedReader().use { it.readText() })
        } catch (error: IOException) {
            throw ManagerError("Could not reach Firebase. Check your internet connection.")
        } finally {
            connection.disconnect()
        }
    }

    private fun uid(jwt: String): String = runCatching {
        JSONObject(String(Base64.decode(jwt.split('.')[1], base64Flags), Charsets.UTF_8)).getString("sub")
    }.getOrDefault("")

    // --- Views ---

    private fun button(text: String, action: () -> Unit) = Button(this).apply {
        this.text = text
        isAllCaps = false
        setTextColor(0xffffffff.toInt())
        background = rounded(0xff2455cf.toInt())
        setOnClickListener { action() }
        layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT)
            .apply { setMargins(0, dp(12), 0, 0) }
    }

    private fun rounded(color: Int) = GradientDrawable().apply {
        setColor(color)
        cornerRadius = dp(14).toFloat()
    }

    private fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()
}
