package com.careersync.dialer

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.app.DatePickerDialog
import android.app.TimePickerDialog
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.role.RoleManager
import android.content.Intent
import android.content.ActivityNotFoundException
import android.content.pm.PackageManager
import android.content.res.ColorStateList
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
import android.telecom.TelecomManager
import android.telephony.PhoneStateListener
import android.telephony.TelephonyManager
import android.text.InputType
import android.text.InputFilter
import android.util.Base64
import android.text.method.PasswordTransformationMethod
import android.view.View
import android.view.Gravity
import android.view.WindowManager
import android.view.WindowInsets
import android.view.inputmethod.InputMethodManager
import android.widget.Button
import android.widget.CheckBox
import android.widget.EditText
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.io.IOException
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.security.SecureRandom
import java.security.MessageDigest
import java.util.Locale
import java.util.concurrent.Executors

class DialerActivity : Activity() {
    private val worker = Executors.newSingleThreadExecutor()
    private val handler = Handler(Looper.getMainLooper())
    private val numberUri = Regex("tel:\\+91[6-9][0-9]{9}")
    private lateinit var status: TextView
    private lateinit var open: Button
    private lateinit var reject: Button
    private lateinit var messageAction: Button
    private lateinit var followUpAction: Button
    private lateinit var deviceHealth: TextView
    private lateinit var pendingRequests: TextView
    private lateinit var testConnection: Button
    private lateinit var phoneMode: Button
    private lateinit var phoneModeState: TextView
    private lateinit var pair: Button
    private lateinit var signInButton: Button
    private lateinit var switchAccount: Button
    private lateinit var pushStatus: TextView
    private lateinit var enablePush: Button
    @Volatile private var idToken = ""
    @Volatile private var refreshToken: String? = null
    @Volatile private var tokenRenewAt = 0L
    private var pendingRestore: SessionVault.Saved? = null
    private var powerMode = false
    private var powerQueue = ""
    private var powerPromptedFor: String? = null
    private var powerCountdown: Runnable? = null
    private var powerResumeOnOpen = false
    private lateinit var powerButton: Button
    private lateinit var powerNext: Button
    private lateinit var powerStatus: TextView
    private lateinit var powerCard: TextView
    private lateinit var powerSkip: Button
    private lateinit var powerPause: Button
    private var powerPaused = false
    // Set when dialing starts or resumes, so the live team status goes back to Available.
    private var powerBackAtWork = false
    // The lead shown before its call starts.
    private var powerLead: JSONObject? = null
    private var pauseDialog: AlertDialog? = null
    private var outcomeDialog: AlertDialog? = null
    private var refusedOutcomeFor: String? = null
    private lateinit var myDay: TextView
    private lateinit var records: Button
    private lateinit var todayList: Button
    private lateinit var updateNotice: Button
    private var updateCheckedAt = 0L
    @Volatile private var myDayAt = 0L
    @Volatile private var callbacksAt = 0L
    private data class FirebaseSession(val idToken: String, val refreshToken: String?, val lifetimeSeconds: Long)
    private var deviceKey = ""
    private var commandId: String? = null
    private var messageId: String? = null
    private var messageChannel: String? = null
    private var outcomeRequest: JSONObject? = null
    private var requestFeedback: String? = null
    private var foreground = false
    private var busy = false
    private var pendingPushToken: String? = null
    private var registeredPushToken: String? = null
    private data class DesktopRequest(val proof: String, val deadline: Long)
    private var desktopRequest: DesktopRequest? = null
    private var showPairing: ((String, String) -> Unit)? = null
    private lateinit var renderConnection: (String?, Boolean) -> Unit
    private lateinit var resetSession: (String) -> Unit
    private var pairingPreference = ""
    private var callObserver: PhoneStateListener? = null
    private val base64Flags = Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP
    private val india = ZoneId.of("Asia/Kolkata")
    private val syncClock = DateTimeFormatter.ofPattern("h:mm a", Locale.ENGLISH).withZone(india)

    private val poll = object : Runnable {
        override fun run() {
            if (!foreground) return
            if (!busy && idToken.isEmpty()) {
                val restore = pendingRestore
                if (restore != null) restoreSession(restore) else desktopRequest?.let(::checkDesktopSignIn)
            }
            val pushToken = pendingPushToken
            val reportKey = "sim:$pairingPreference"
            val outcomeKey = "outcome:$pairingPreference"
            val callReport = if (deviceKey.isEmpty()) null else getPreferences(MODE_PRIVATE)
                .getString(reportKey, null)
            val savedOutcome = if (deviceKey.isEmpty()) null else getPreferences(MODE_PRIVATE).getString(outcomeKey, null)
            if (!busy && deviceKey.isNotEmpty()) execute({
                val reported = callReport != null && runCatching {
                    val report = JSONObject(callReport)
                    crm("call_report", report.getString("command_id"), report).optString("state") == "recorded"
                }.getOrDefault(false)
                flushCallTelemetry()
                val pushRegistered = pushToken != null && runCatching {
                    crm("register_push", extra = JSONObject().put("fcm_token", pushToken))
                }.isSuccess
                val outcomeState = savedOutcome?.let { encoded ->
                    val payload = JSONObject(encoded)
                    try {
                        val saved = crm("save_outcome", payload.getString("command_id"), payload)
                        if (saved.optString("id").isNotBlank()) "Outcome saved to CRM." else null
                    } catch (error: DialerError) {
                        if (error.httpStatus == 400 || error.httpStatus == 403) OUTCOME_REFUSED else null
                    }
                }
                val pending = crm("poll").put("outcome_sync_feedback", outcomeState)
                if (System.currentTimeMillis() - myDayAt > 60_000) runCatching {
                    authed(JSONObject().put("operation", "phase2_my_day").put("input", JSONObject()))
                }.onSuccess { pending.put("my_day", it); myDayAt = System.currentTimeMillis() }
                if (System.currentTimeMillis() - callbacksAt > 60_000) runCatching { crm("callbacks").getJSONArray("rows") }
                    .onSuccess { pending.put("callbacks", it); callbacksAt = System.currentTimeMillis() }
                Triple(pending, pushRegistered, reported)
            }, { (pending, pushRegistered, reported) ->
                val id = pending.optString("id").ifBlank { null }
                messageId = pending.optString("message_id").ifBlank { null }
                messageChannel = pending.optString("message_channel").ifBlank { null }
                val preferences = getPreferences(MODE_PRIVATE)
                if (reported && preferences.getString(reportKey, null) == callReport) {
                    preferences.edit().remove(reportKey).apply()
                }
                pending.optString("outcome_sync_feedback").takeIf { it.isNotBlank() }?.let {
                    if (it == "Outcome saved to CRM." && preferences.getString(outcomeKey, null) == savedOutcome) {
                        preferences.edit().remove(outcomeKey).apply()
                        myDayAt = 0L
                        callbacksAt = 0L
                        powerCard.text = ""
                        if (powerPaused) powerStatus.text = "Paused · outcome saved. Tap Resume dialing when you are back."
                        else if (powerMode) startPowerCountdown(0, { "" }, ::nextPowerCall)
                    } else if (it == OUTCOME_REFUSED && preferences.getString(outcomeKey, null) == savedOutcome) {
                        // Sending it again can't succeed. Ask once more while the call is still open.
                        preferences.edit().remove(outcomeKey).apply()
                        refusedOutcomeFor = JSONObject(savedOutcome.orEmpty()).optString("command_id")
                        powerPromptedFor = null
                        Toast.makeText(this@DialerActivity, it, Toast.LENGTH_LONG).show()
                        if (powerMode && pending.optJSONObject("outcome_request") == null)
                            startPowerCountdown(0, { "" }, ::nextPowerCall)
                    }
                    requestFeedback = it
                }
                if (pushToken != null && pendingPushToken == pushToken) {
                    pendingPushToken = null
                    if (pushRegistered) registeredPushToken = pushToken
                    pushStatus.text = if (pushRegistered) "Notifications registered" else "Notification registration failed. Tap Enable desktop notifications to retry."
                }
                if (id == null && commandId != null) requestFeedback = "Call request expired or was cancelled."
                if (id != null) requestFeedback = null
                commandId = id
                outcomeRequest = pending.optJSONObject("outcome_request")
                renderInbox(pending)
                pending.optJSONObject("my_day")?.let(::renderMyDay)
                pending.optJSONArray("callbacks")?.let { CallbackAlerts.update(this@DialerActivity, it) }
                // In power dialing, ask for the outcome as soon as the call has ended.
                outcomeRequest?.let { request ->
                    val requestId = request.optString("id")
                    val inCall = runCatching { getSystemService(TelecomManager::class.java)?.isInCall == true }.getOrDefault(false)
                    if (powerMode && foreground && callObserver == null && !inCall && powerPromptedFor != requestId &&
                        !preferences.contains(outcomeKey) && !preferences.contains(reportKey)) {
                        powerPromptedFor = requestId
                        powerStatus.text = "Call ended. Save the outcome to continue."
                        val ended = CareerSyncInCallService.lastEnded
                        if (ended?.id == requestId && ended.unanswered && refusedOutcomeFor != requestId) autoSaveNoAnswer(request)
                        else editOutcome(request)
                    }
                }
                renderConnection("Phone Connected", true)
                status.text = when {
                    preferences.contains(outcomeKey) -> requestFeedback ?: "Call outcome waiting to sync"
                    preferences.contains(reportKey) -> "Call details waiting to sync"
                    id != null -> "Desktop requested a call"
                    messageId != null -> "Desktop sent a message draft request"
                    else -> requestFeedback ?: "Online · waiting for desktop"
                }
            }, onFailure = { error ->
                if ((error as? DialerError)?.httpStatus == 403) {
                    stopPower("")
                    CallbackAlerts.clear(this@DialerActivity)
                    callbacksAt = 0L
                    getPreferences(MODE_PRIVATE).edit().remove(pairingPreference).apply()
                    deviceKey = ""
                    commandId = null
                    messageId = null
                    messageChannel = null
                    outcomeRequest = null
                    pendingPushToken = null
                    registeredPushToken = null
                    pushStatus.text = ""
                    renderConnection(null, false)
                    status.text = "Phone pairing is no longer authorized. Generate a fresh desktop pairing code."
                } else {
                    renderConnection("Reconnecting…", false)
                    deviceHealth.text = connectionChecks()
                    status.text = (error.message ?: "Could not check the phone connection.") +
                        if (callReport != null || savedOutcome != null) " Call updates are saved on this phone." else " Retrying…"
                }
            })
            handler.postDelayed(this, if (BuildConfig.CRM_ENDPOINT.startsWith("https:")) 10_000L else 2500L)
        }
    }

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()
        window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE or
            WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_HIDDEN)
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), dp(12), dp(16), dp(12))
            isFocusableInTouchMode = true
            setBackgroundColor(0xffedf3ff.toInt())
            if (Build.VERSION.SDK_INT >= 30) setOnApplyWindowInsetsListener { view, insets ->
                val bars = insets.getInsets(WindowInsets.Type.systemBars())
                view.setPadding(dp(16) + bars.left, dp(12) + bars.top, dp(16) + bars.right, dp(12) + bars.bottom)
                insets
            }
        }
        val fields = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(0, dp(12), 0, dp(12))
        }
        fun panel() = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        fun LinearLayout.field(label: String, input: Int) =
            EditText(this@DialerActivity).apply { hint = label; inputType = input; setSingleLine(true); addView(this) }
        root.addView(LinearLayout(this).apply {
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(12), dp(10), dp(12), dp(10))
            background = rounded(0xff10264b.toInt(), dp(18))
            addView(ImageView(this@DialerActivity).apply {
                setImageResource(R.drawable.bechnaseekho_logo)
                contentDescription = "BechNaSeekho"
                scaleType = ImageView.ScaleType.FIT_CENTER
                background = rounded(0xffffffff.toInt(), dp(12))
                clipToOutline = true
            }, LinearLayout.LayoutParams(dp(48), dp(48)))
            addView(TextView(this@DialerActivity).apply {
                text = "CareerSync Dialer"
                textSize = 22f
                setTextColor(0xffffffff.toInt())
                setTypeface(null, Typeface.BOLD)
                setPadding(dp(12), 0, 0, 0)
            })
        })
        val login = panel()
        val pairing = panel().apply { visibility = View.GONE }
        val email = login.field("Recruiter email", InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS)
        val password = login.field("Password", InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD)
        email.setAutofillHints(View.AUTOFILL_HINT_USERNAME, View.AUTOFILL_HINT_EMAIL_ADDRESS)
        password.setAutofillHints(View.AUTOFILL_HINT_PASSWORD)
        val reveal = CheckBox(this).apply {
            text = "Show password"
            setOnCheckedChangeListener { _, checked ->
                password.transformationMethod = if (checked) null else PasswordTransformationMethod.getInstance()
                password.setSelection(password.length())
            }
        }
        val account = TextView(this).apply { gravity = Gravity.CENTER }
        val connection = TextView(this).apply {
            gravity = Gravity.CENTER
            textSize = 22f
            accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
            setPadding(0, dp(8), 0, dp(8))
        }
        val code = pairing.field("Six-digit pairing code", InputType.TYPE_CLASS_NUMBER)
        code.filters = arrayOf(InputFilter.LengthFilter(6))
        val desktopSignIn = BuildConfig.DESKTOP_SIGN_IN
        showPairing = { jwt, name ->
            idToken = jwt
            val payload = JSONObject(String(Base64.decode(jwt.split('.')[1], base64Flags), Charsets.UTF_8))
            pairingPreference = "device:${payload.getString("sub")}"
            deviceKey = getPreferences(MODE_PRIVATE).getString(pairingPreference, "").orEmpty()
            val remembered = refreshToken?.let { token ->
                runCatching { SessionVault.save(this, SessionVault.Saved(token, payload.getString("sub"), name)) }.isSuccess
            } == true
            account.text = "Signed in as $name" +
                if (remembered) "\nStays signed in on this phone until you tap Sign out." else ""
            login.visibility = View.GONE
            pairing.visibility = View.VISIBLE
            val savedPairing = deviceKey.isNotEmpty()
            renderConnection(if (savedPairing) "Checking connection…" else null, false)
            status.text = if (savedPairing) "" else "Generate a code in desktop Calling & Follow-ups, then enter it here."
            if (savedPairing) {
                refreshPushToken()
                handler.removeCallbacks(poll)
                handler.post(poll)
            }
        }
        if (desktopSignIn) {
            email.visibility = View.GONE
            password.visibility = View.GONE
            reveal.visibility = View.GONE
        }
        status = TextView(this).apply {
            gravity = Gravity.CENTER
            text = "Sign in with your recruiter account."
        }
        status.accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        signInButton = Button(this).apply {
            text = if (desktopSignIn) "Get desktop sign-in code" else "Sign in"
            setOnClickListener {
                if (desktopSignIn) {
                    beginDesktopSignIn()
                    return@setOnClickListener
                }
                val address = email.text.toString().trim().lowercase(Locale.ROOT)
                val pass = password.text.toString()
                if (address.isBlank() || pass.isEmpty()) {
                    status.text = "Enter your recruiter email and password."
                    return@setOnClickListener
                }
                password.text.clear()
                reveal.isChecked = false
                status.text = "Signing in…"
                execute({
                    val jwt = adopt(signIn(address, pass))
                    verifiedRecruiter(jwt)
                    jwt
                }, { jwt ->
                    showPairing?.invoke(jwt, address)
                })
            }
        }
        resetSession = { message ->
                stopPower("")
                CallbackAlerts.clear(this)
                callbacksAt = 0L
                SessionVault.clear(this)
                pendingRestore = null
                refreshToken = null
                tokenRenewAt = 0L
                idToken = ""
                deviceKey = ""
                pairingPreference = ""
                desktopRequest = null
                commandId = null
                messageId = null
                messageChannel = null
                outcomeRequest = null
                requestFeedback = null
                registeredPushToken = null
                pendingPushToken = null
                code.text.clear()
                renderConnection(null, false)
                pushStatus.text = ""
                pairing.visibility = View.GONE
                login.visibility = View.VISIBLE
                status.text = message
        }
        switchAccount = Button(this).apply {
            text = "Sign out"
            setOnClickListener { resetSession("Sign in with your recruiter account.") }
        }
        phoneMode = Button(this).apply {
            setOnClickListener { requestPhoneRole() }
        }
        phoneModeState = TextView(this).apply {
            gravity = Gravity.CENTER
            accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        }
        val phoneSettings = Button(this).apply {
            text = "Open default app settings"
            setOnClickListener { openDefaultApps() }
        }
        pair = Button(this).apply {
            text = "Pair phone"
            setOnClickListener {
                val pairingCode = code.text.toString().trim()
                if (!Regex("[0-9]{6}").matches(pairingCode)) {
                    status.text = "Enter the six-digit pairing code."
                    return@setOnClickListener
                }
                status.text = "Pairing phone…"
                execute({
                    authed(JSONObject().put("operation", "phase3_android_bind")
                        .put("input", JSONObject().put("code", pairingCode))).getString("device_key")
                }, { device ->
                    deviceKey = device
                    getPreferences(MODE_PRIVATE).edit().putString(pairingPreference, device).apply()
                    registeredPushToken = null
                    pendingPushToken = null
                    code.text.clear()
                    getSystemService(InputMethodManager::class.java)?.hideSoftInputFromWindow(code.windowToken, 0)
                    root.requestFocus()
                    status.text = ""
                    renderConnection("Checking connection…", false)
                    refreshPushToken()
                    handler.removeCallbacks(poll)
                    handler.post(poll)
                })
            }
        }
        open = Button(this).apply {
            text = "Dial the call"
            isEnabled = false
            setOnClickListener {
                commandId?.let { dialSelectedRequest(it) }
            }
        }
        reject = Button(this).apply {
            text = "Reject"
            isEnabled = false
            setOnClickListener {
                commandId?.let(::rejectRequest)
            }
        }
        messageAction = Button(this).apply {
            setOnClickListener { messageId?.let(::openMessage) }
        }
        followUpAction = Button(this).apply {
            text = "Log outcome or callback"
            setOnClickListener { outcomeRequest?.let(::editOutcome) }
        }
        pendingRequests = TextView(this).apply {
            textSize = 14f
            setTextColor(0xff10264b.toInt())
            setPadding(dp(14), dp(12), dp(14), dp(12))
            background = rounded(0xffffffff.toInt(), dp(14))
        }
        powerButton = Button(this).apply {
            text = "Start power dialing"
            setOnClickListener {
                if (!powerMode) startPower() else {
                    val lead = powerLead
                    stopPower(if (powerPaused) "Power dialing stopped. Your break stays on until you start again."
                        else "Power dialing stopped.")
                    if (lead != null) handBackLead(lead.getString("id"))
                }
            }
        }
        powerNext = Button(this).apply {
            text = "Call next lead now"
            setOnClickListener { if (powerLead != null) callPowerLead() else nextPowerCall() }
        }
        powerSkip = Button(this).apply {
            text = "Skip this lead today"
            setOnClickListener { skipPowerLead() }
        }
        powerPause = Button(this).apply {
            setOnClickListener { if (powerPaused) resumePower() else choosePause() }
        }
        powerCard = TextView(this).apply {
            textSize = 17f
            setTextColor(0xff10264b.toInt())
            setPadding(dp(14), dp(12), dp(14), dp(12))
            background = rounded(0xffe3f5ea.toInt(), dp(14))
            visibility = View.GONE
        }
        powerStatus = TextView(this).apply {
            gravity = Gravity.CENTER
            textSize = 15f
            setTextColor(0xff0b5d33.toInt())
            setPadding(0, dp(6), 0, dp(6))
            accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        }
        myDay = TextView(this).apply {
            textSize = 14f
            setTextColor(0xff10264b.toInt())
            setPadding(dp(14), dp(12), dp(14), dp(12))
            background = rounded(0xffeef4ff.toInt(), dp(14))
            visibility = View.GONE
        }
        records = Button(this).apply {
            text = "My records"
            setOnClickListener { chooseRecordsPeriod() }
        }
        todayList = Button(this).apply {
            text = "Today's callbacks and interviews"
            setOnClickListener { openTodayList() }
        }
        updateNotice = Button(this).apply {
            isAllCaps = false
            visibility = View.GONE
        }
        val reportProblem = Button(this).apply {
            text = "Report a problem"
            setOnClickListener { reportProblem() }
        }
        val version = TextView(this).apply {
            gravity = Gravity.CENTER
            text = "Version ${BuildConfig.VERSION_NAME}"
            setTextColor(0xff355277.toInt())
        }
        deviceHealth = TextView(this).apply {
            gravity = Gravity.CENTER
            setTextColor(0xff355277.toInt())
        }
        testConnection = Button(this).apply {
            text = "Test connection"
            setOnClickListener {
                execute({ crm("poll") }, { pending ->
                    renderInbox(pending)
                    status.text = "Connection test passed. This phone can reach the CRM."
                })
            }
        }
        for ((button, color) in listOf(
            signInButton to 0xff2455cf.toInt(), pair to 0xff2455cf.toInt(),
            open to 0xff1559ce.toInt(), reject to 0xffa02838.toInt(),
            powerButton to 0xff0b7a3e.toInt(), powerNext to 0xff0b7a3e.toInt(),
            powerSkip to 0xff8a5a00.toInt(), powerPause to 0xff355277.toInt(), records to 0xff2455cf.toInt(),
            todayList to 0xff2455cf.toInt(), updateNotice to 0xff8a5a00.toInt(),
            messageAction to 0xff08735a.toInt(), followUpAction to 0xff6945b5.toInt()
        )) {
            button.backgroundTintList = ColorStateList.valueOf(color)
            button.setTextColor(0xffffffff.toInt())
        }
        login.addView(reveal)
        login.addView(signInButton)
        pairing.addView(account, 0)
        pairing.addView(connection, 1)
        pairing.addView(pair)
        fields.addView(updateNotice)
        fields.addView(login)
        fields.addView(pairing)
        fields.addView(status)
        pushStatus = TextView(this).apply { gravity = Gravity.CENTER }
        enablePush = Button(this).apply {
            text = "Enable desktop notifications"
            isEnabled = false
            setOnClickListener {
                if (Build.VERSION.SDK_INT >= 33 &&
                    checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                    requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), NOTIFICATION_PERMISSION)
                } else refreshPushToken()
            }
        }
        pairing.addView(deviceHealth)
        pairing.addView(myDay)
        pairing.addView(records)
        pairing.addView(todayList)
        pairing.addView(powerButton)
        pairing.addView(powerCard)
        pairing.addView(powerStatus)
        pairing.addView(powerNext)
        pairing.addView(powerSkip)
        pairing.addView(powerPause)
        pairing.addView(pendingRequests)
        pairing.addView(open)
        pairing.addView(reject)
        pairing.addView(messageAction)
        pairing.addView(followUpAction)
        pairing.addView(testConnection)
        pairing.addView(enablePush)
        pairing.addView(pushStatus)
        pairing.addView(reportProblem)
        pairing.addView(switchAccount)
        fields.addView(version)
        if (Build.VERSION.SDK_INT >= 29) {
            pairing.addView(phoneModeState)
            pairing.addView(phoneMode)
            pairing.addView(phoneSettings)
        }
        renderConnection = { label, connected ->
            if (connection.text.toString() != label.orEmpty()) connection.text = label.orEmpty()
            connection.visibility = if (label == null) View.GONE else View.VISIBLE
            code.visibility = if (label == null) View.VISIBLE else View.GONE
            pair.visibility = code.visibility
            enablePush.visibility = if (connected) View.VISIBLE else View.GONE
            enablePush.isEnabled = connected
            pushStatus.visibility = enablePush.visibility
            deviceHealth.visibility = if (connected) View.VISIBLE else View.GONE
            pendingRequests.visibility = deviceHealth.visibility
            testConnection.visibility = deviceHealth.visibility
            powerButton.visibility = deviceHealth.visibility
            powerStatus.visibility = deviceHealth.visibility
            renderRequestActions()
        }
        renderConnection(null, false)
        root.addView(ScrollView(this).apply { isFillViewport = true; addView(fields) },
            LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f))
        setContentView(root)
        root.requestFocus()
        SessionVault.load(this)?.let(::restoreSession)
    }

    /** Signs the saved recruiter back in after an app restart or phone reboot. */
    private fun restoreSession(saved: SessionVault.Saved) {
        pendingRestore = saved
        refreshToken = saved.refreshToken
        tokenRenewAt = 0L
        status.text = "Restoring your sign-in…"
        execute({
            val jwt = freshToken()
            Pair(jwt, verifiedRecruiter(jwt))
        }, { (jwt, label) ->
            if (pendingRestore !== saved) return@execute
            pendingRestore = null
            showPairing?.invoke(jwt, label.ifBlank { saved.label })
        }, onFailure = { error ->
            idToken = ""
            val status401or403 = (error as? DialerError)?.httpStatus.let { it == 401 || it == 403 }
            if (status401or403) {
                resetSession("Your saved sign-in has ended. Sign in again." +
                    ((error as? DialerError)?.message?.let { "\n$it" } ?: ""))
            } else {
                status.text = "Could not reach staging to restore your sign-in. Retrying…"
            }
        })
    }

    private fun beginDesktopSignIn() {
        val proof = Base64.encodeToString(ByteArray(32).also { SecureRandom().nextBytes(it) }, base64Flags)
        val code = MessageDigest.getInstance("SHA-256").digest(proof.toByteArray(Charsets.US_ASCII))
            .take(8).joinToString("") { "%02X".format(Locale.ROOT, it.toInt() and 0xff) }
            .chunked(4).joinToString("-")
        desktopRequest = DesktopRequest(proof, SystemClock.elapsedRealtime() + 300_000)
        status.text = "On desktop, open Calling & Follow-ups → Approve phone sign-in. Enter this code:\n\n$code\n\nKeep the Dialer open. This code expires in five minutes."
    }

    private fun checkDesktopSignIn(attempt: DesktopRequest) {
        if (SystemClock.elapsedRealtime() >= attempt.deadline) {
            desktopRequest = null
            status.text = "Sign-in code expired. Get a new desktop sign-in code."
            return
        }
        execute({
            val reply = post(JSONObject().put("proof", attempt.proof), "", desktopClaim = true)
            val desktopToken = reply.optString("idToken")
            val customToken = reply.optString("customToken")
            val jwt = when {
                desktopToken.isBlank() -> ""
                // Exchange for this phone's own Firebase session so it can stay signed in.
                customToken.isNotBlank() -> runCatching { adopt(exchangeCustomToken(customToken)) }
                    .getOrElse { adopt(FirebaseSession(desktopToken, null, 3000)) }
                else -> adopt(FirebaseSession(desktopToken, null, 3000))
            }
            if (jwt.isBlank()) null else Pair(jwt, verifiedRecruiter(jwt))
        }, { session ->
            if (session != null && desktopRequest == attempt) {
                desktopRequest = null
                showPairing?.invoke(session.first, session.second)
            }
        }, onFailure = { error ->
            desktopRequest = null
            status.text = (error as? DialerError)?.message ?: "Could not finish desktop sign-in. Get a new code and retry."
        })
    }

    private fun verifiedRecruiter(jwt: String): String {
        val session = post(JSONObject().put("operation", "session").put("input", JSONObject()), jwt)
        if (session.optString("role") != "recruiter") throw DialerError("Use an approved CRM recruiter account.")
        return session.optString("label", "Recruiter")
    }

    override fun onResume() {
        super.onResume()
        showPhoneRole()
        foreground = true
        handler.post(poll)
        refreshPushToken()
        checkForUpdate()
        if (powerMode && powerResumeOnOpen) {
            powerResumeOnOpen = false
            nextPowerCall()
        }
    }

    private fun showPhoneRole() {
        if (Build.VERSION.SDK_INT < 29) return
        val enabled = getSystemService(RoleManager::class.java)?.isRoleHeld(RoleManager.ROLE_DIALER) == true
        phoneMode.text = if (enabled) "Default Phone mode enabled" else "Enable default Phone mode"
        phoneMode.isEnabled = !enabled
        phoneModeState.text = if (enabled) "CareerSync is your default Phone app."
            else "Choose CareerSync Dialer as your Phone app to report connected talk time."
    }

    @Suppress("DEPRECATION")
    private fun requestPhoneRole() {
        if (Build.VERSION.SDK_INT < 29) return
        val roles = getSystemService(RoleManager::class.java)
        if (roles?.isRoleHeld(RoleManager.ROLE_DIALER) == true) {
            showPhoneRole()
            return
        }
        if (roles?.isRoleAvailable(RoleManager.ROLE_DIALER) == true) {
            try {
                startActivityForResult(roles.createRequestRoleIntent(RoleManager.ROLE_DIALER), PHONE_ROLE_REQUEST)
                return
            } catch (_: ActivityNotFoundException) {
                // Some devices expose the role only through Settings.
            } catch (_: SecurityException) {
                // Settings can still show policy or profile restrictions.
            }
        }
        openDefaultApps()
    }

    private fun openDefaultApps() {
        try {
            startActivity(Intent(Settings.ACTION_MANAGE_DEFAULT_APPS_SETTINGS))
        } catch (_: ActivityNotFoundException) {
            phoneModeState.text = "Open Settings → Apps → Default apps → Phone app."
        } catch (_: SecurityException) {
            phoneModeState.text = "Open Settings → Apps → Default apps → Phone app."
        }
    }

    @Deprecated("Activity result callback for the Android Phone role request.")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != PHONE_ROLE_REQUEST) return
        showPhoneRole()
        if (resultCode != RESULT_OK && phoneMode.isEnabled) {
            AlertDialog.Builder(this)
                .setTitle("Default Phone mode is off")
                .setMessage("Open Android settings and choose CareerSync Dialer under Phone app.")
                .setPositiveButton("Open settings") { _, _ -> openDefaultApps() }
                .setNegativeButton("Cancel", null)
                .show()
        }
    }
    override fun onPause() { foreground = false; handler.removeCallbacks(poll); super.onPause() }
    override fun onDestroy() { stopObservingCall(); worker.shutdownNow(); super.onDestroy() }

    private fun dialSelectedRequest(id: String, lead: JSONObject? = null) {
        if (checkSelfPermission(Manifest.permission.CALL_PHONE) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(arrayOf(Manifest.permission.CALL_PHONE, Manifest.permission.READ_PHONE_STATE), PHONE_PERMISSION)
            return
        }
        if (callObserver != null || getPreferences(MODE_PRIVATE).contains("sim:$pairingPreference")) {
            status.text = "Wait for the current call to finish and sync before dialing again."
            return
        }
        val telecom = getSystemService(TelecomManager::class.java)
        if (telecom == null || runCatching { telecom.isInCall }.getOrDefault(false)) {
            status.text = "Finish any active phone call before dialing."
            return
        }
        val lastDialKey = "last-dial:$pairingPreference"
        val preferences = getPreferences(MODE_PRIVATE)
        if (preferences.getString(lastDialKey, null) == id) {
            finishRequest("This call request was already handed to Android.")
            return
        }
        execute({
            // Power dialing already has the details; a call requested from the desktop fetches them first.
            val details = lead ?: runCatching { crm("script", id) }.getOrNull()
            Pair(crm("redeem", id), details)
        }, { (request, details) ->
            finishRequest("Request expired. Reopen the call from desktop.")
            val uri = request.optString("uri")
            if (!foreground || !numberUri.matches(uri) ||
                !Instant.parse(request.getString("expires_at")).isAfter(Instant.now())) {
                return@execute
            }
            val reportKey = "sim:$pairingPreference"
            val dialedAt = Instant.now()
            val tracked = telecom.defaultDialerPackage == packageName
            if (!preferences.edit().putString(lastDialKey, id).commit()) {
                execute({ crm("failed", id) }, { finishRequest("Could not safely save the call request.") })
                return@execute
            }
            if (!tracked) observeCall(reportKey, id, dialedAt)
            val extras = if (tracked) CareerSyncInCallService.prepare(id, uri, dialedAt, deviceKey, idToken,
                    details?.let { CareerSyncInCallService.Lead(leadCard(it), it.optJSONObject("script"),
                        QuickDetails.forCall(id, deviceKey, idToken, it.optJSONObject("lead"))) })
                else Bundle()
            val result = runCatching { telecom.placeCall(Uri.parse(uri), extras) }
            if (result.isFailure) {
                CareerSyncInCallService.cancel(id)
                stopObservingCall()
                execute({ crm("failed", id) }, { finishRequest("Android could not place the SIM call.") })
                return@execute
            }
            saveCallReport(reportKey, id, dialedAt)
            finishRequest(if (tracked) "SIM call requested. Waiting for Android call status."
                else "SIM call requested. Set CareerSync Dialer as the default Phone app to capture talk time.")
            if (tracked) startActivity(Intent(this, PhoneActivity::class.java))
        })
    }

    private fun saveCallReport(key: String, id: String, dialedAt: Instant, endedAt: Instant? = null) {
        val report = JSONObject().put("command_id", id).put("dialed_at", dialedAt.toString())
        if (endedAt != null) report.put("disconnected_at", endedAt.toString())
        getPreferences(MODE_PRIVATE).edit().putString(key, report.toString()).apply()
    }

    @Suppress("DEPRECATION")
    private fun observeCall(reportKey: String, id: String, dialedAt: Instant) {
        if (checkSelfPermission(Manifest.permission.READ_PHONE_STATE) != PackageManager.PERMISSION_GRANTED) return
        val telephony = getSystemService(TelephonyManager::class.java) ?: return
        val listener = object : PhoneStateListener() {
            private var observedOffHook = false
            override fun onCallStateChanged(state: Int, ignoredNumber: String?) {
                if (callObserver !== this) return
                if (state == TelephonyManager.CALL_STATE_OFFHOOK) observedOffHook = true
                if (state == TelephonyManager.CALL_STATE_IDLE && observedOffHook) {
                    saveCallReport(reportKey, id, dialedAt, Instant.now())
                    stopObservingCall()
                }
            }
        }
        callObserver = listener
        if (runCatching { telephony.listen(listener, PhoneStateListener.LISTEN_CALL_STATE) }.isFailure) {
            stopObservingCall()
            return
        }
        handler.postDelayed({ if (callObserver === listener) stopObservingCall() }, 7_200_000)
    }

    @Suppress("DEPRECATION")
    private fun stopObservingCall() {
        val listener = callObserver ?: return
        callObserver = null
        runCatching {
            getSystemService(TelephonyManager::class.java)?.listen(listener, PhoneStateListener.LISTEN_NONE)
        }
    }

    private fun rejectRequest(id: String) {
        execute({ crm("reject", id) }, { result ->
            finishRequest(if (result.optString("state") == "rejected") "Call request rejected."
                else "Call request is no longer available.")
        })
    }

    private fun openMessage(id: String) {
        execute({ crm("open_message", id) }, { target ->
            messageId = null
            messageChannel = null
            renderRequestActions()
            launchMessage(target)
        })
    }

    private fun launchMessage(target: JSONObject) {
            val channel = target.optString("channel")
            val uri = target.optString("uri")
            if (!foreground || channel !in listOf("sms", "whatsapp") || !numberUri.matches(uri) ||
                !Instant.parse(target.getString("expires_at")).isAfter(Instant.now())) {
                status.text = "The message request expired. Ask for a fresh request from desktop."
                return
            }
            val number = uri.removePrefix("tel:")
            val draft = target.optString("message_text").take(1000)
            try {
                if (channel == "sms") {
                    startActivity(Intent(Intent.ACTION_SENDTO, Uri.fromParts("smsto", number, null))
                        .putExtra("sms_body", draft))
                } else {
                    val address = Uri.Builder().scheme("whatsapp").authority("send")
                        .appendQueryParameter("phone", number.removePrefix("+"))
                        .appendQueryParameter("text", draft).build()
                    try {
                        startActivity(Intent(Intent.ACTION_VIEW, address).setPackage("com.whatsapp"))
                    } catch (_: ActivityNotFoundException) {
                        startActivity(Intent(Intent.ACTION_VIEW, address).setPackage("com.whatsapp.w4b"))
                    }
                }
            } catch (_: ActivityNotFoundException) {
                status.text = if (channel == "sms") "No SMS app is available." else "Install WhatsApp or WhatsApp Business to open this chat."
            }
    }

    private fun finishRequest(message: String) {
        commandId = null
        requestFeedback = message
        status.text = message
        renderRequestActions()
    }

    private fun rounded(color: Int, radius: Int) = GradientDrawable().apply {
        setColor(color)
        cornerRadius = radius.toFloat()
    }

    private fun flushCallTelemetry() {
        val outbox = CareerSyncInCallService.telemetryOutbox(this)
        val prefix = "$deviceKey:"
        for ((key, value) in outbox.all) {
            if (!key.startsWith(prefix) || value !is String) continue
            runCatching {
                val payload = JSONObject(value)
                if (authed(payload).optString("state") == "recorded") {
                    CareerSyncInCallService.ackTelemetry(outbox, key, value)
                }
            }
        }
    }

    private fun connectionChecks(): String {
        val network = getSystemService(ConnectivityManager::class.java)
        val validated = network?.getNetworkCapabilities(network.activeNetwork)
            ?.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) == true
        val notifications = getSystemService(NotificationManager::class.java)?.areNotificationsEnabled() == true
        val canDial = checkSelfPermission(Manifest.permission.CALL_PHONE) == PackageManager.PERMISSION_GRANTED
        val defaultPhone = getSystemService(TelecomManager::class.java)?.defaultDialerPackage == packageName
        return listOf(
            if (validated) "Internet available" else "Internet connection unverified",
            if (deviceKey.isNotEmpty()) "Pairing saved" else "Phone unpaired",
            if (notifications) "Notifications allowed" else "Notifications off",
            if (canDial) "Call permission allowed" else "Call permission needed",
            if (defaultPhone) "Live call tracking enabled" else "Default Phone role needed for live tracking",
        ).joinToString(" · ")
    }

    private fun renderInbox(data: JSONObject) {
        val rows = data.optJSONArray("pending")
        val lines = (0 until (rows?.length() ?: 0)).mapNotNull { index ->
            val row = rows?.optJSONObject(index) ?: return@mapNotNull null
            val action = when (row.optString("kind")) {
                "call" -> "Call"
                "sms" -> "SMS draft"
                "whatsapp" -> "WhatsApp draft"
                else -> return@mapNotNull null
            }
            val expiry = runCatching { syncClock.format(Instant.parse(row.getString("expires_at"))) }.getOrNull()
            "${row.optString("candidate_code")} · $action" + (expiry?.let { " · expires $it IST" } ?: "")
        }
        pendingRequests.text = "Pending requests\n" + if (lines.isEmpty()) "No requests waiting" else lines.joinToString("\n")
        val lastSync = runCatching { syncClock.format(Instant.parse(data.getString("checked_at"))) }.getOrNull()
        deviceHealth.text = listOfNotNull(
            lastSync?.let { "Last sync $it IST" },
            connectionChecks()
        ).joinToString(" · ")
    }

    // Every CRM outcome as a one-tap button. An optional note typed first is saved with it.
    private fun editOutcome(request: JSONObject, note: String = "") {
        if (busy || callObserver != null || outcomeDialog?.isShowing == true) return
        val commandId = request.getString("id")
        val pad = (12 * resources.displayMetrics.density).toInt()
        val notes = EditText(this).apply {
            hint = "Optional note"
            setText(note)
            filters = arrayOf(InputFilter.LengthFilter(1000))
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES or InputType.TYPE_TEXT_FLAG_MULTI_LINE
        }
        val followUp = CheckBox(this).apply { text = "No answer / Busy: also open a WhatsApp follow-up" }
        val form = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(pad, pad / 2, pad, 0)
            isFocusableInTouchMode = true
            addView(notes)
            addView(followUp)
        }
        fun save(outcome: String) {
            val payload = JSONObject().put("command_id", commandId).put("outcome", outcome)
            val text = notes.text.toString()
            val back = { whenFree { editOutcome(request, text) } }
            when {
                outcome == "Interview Rescheduled" -> moveInterview(payload, request.getJSONObject("interview"), text, back)
                outcome == "Interview Confirmed" || outcome == "Interview Not Coming" ->
                    storeOutcome(payload.put("interview_id", request.getJSONObject("interview").getString("id")), text)
                outcome == "Callback Requested" -> pickDateTime("Callback", back) { date, time ->
                    storeOutcome(payload.put("date", date).put("time", time), text)
                }
                outcome == "Interview Scheduled" -> bookInterview(payload, text, back)
                outcome == "Interested" -> offerJobDetails(payload, text, back)
                outcome == "Not Interested" -> askRefusalReason(payload, text, back)
                outcome == "Do Not Call" -> AlertDialog.Builder(this)
                    .setTitle("Mark Do not call?")
                    .setMessage("Nobody on the team will be able to call this candidate again.")
                    .setNegativeButton("Go back") { _, _ -> back() }
                    .setOnCancelListener { back() }
                    .setPositiveButton("Do not call") { _, _ -> storeOutcome(payload, text) }
                    .show()
                followUp.isChecked && outcome in listOf("Not Answered", "Busy") ->
                    sendFollowUp(payload) { storeOutcome(payload, text) }
                else -> storeOutcome(payload, text)
            }
        }
        fun heading(value: String) = form.addView(TextView(this).apply {
            text = value
            textSize = 16f
            setTypeface(null, Typeface.BOLD)
            setPadding(0, pad, 0, pad / 3)
        })
        val interview = request.optJSONObject("interview")
        if (interview != null) heading("Interview ${interviewTime(interview)}\n${interview.text("role_title")} · ${interview.text("company")}")
        val outcomes = if (interview == null) OUTCOMES.chunked(2)
            else INTERVIEW_ANSWERS.chunked(1) + OUTCOMES.filter { it.second != "Interview Scheduled" }.chunked(2)
        for (options in outcomes) {
            form.addView(LinearLayout(this).apply {
                for ((label, outcome, color) in options) addView(Button(this@DialerActivity).apply {
                    text = label
                    isAllCaps = false
                    textSize = 16f
                    minHeight = pad * 5
                    backgroundTintList = ColorStateList.valueOf(color.toInt())
                    setTextColor(0xffffffff.toInt())
                    setOnClickListener {
                        // A double tap must not save twice.
                        if (outcomeDialog?.isShowing != true) return@setOnClickListener
                        outcomeDialog?.dismiss()
                        save(outcome)
                    }
                }, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.MATCH_PARENT, 1f))
            }, LinearLayout.LayoutParams(-1, -2))
        }
        form.addView(Button(this).apply {
            text = "Ask for resume on WhatsApp"
            isAllCaps = false
            setOnClickListener {
                if (outcomeDialog?.isShowing != true) return@setOnClickListener
                outcomeDialog?.dismiss()
                val text = notes.text.toString()
                // The outcome is still to be saved, so this screen comes back after WhatsApp opens.
                sendWhatsApp(commandId, "followup_message", JSONObject().put("template_id", "resume-request")) {
                    whenFree { editOutcome(request, text) }
                }
            }
        }, LinearLayout.LayoutParams(-1, -2))
        if (interview != null) form.addView(Button(this).apply {
            text = "Send interview details on WhatsApp"
            isAllCaps = false
            setOnClickListener {
                if (outcomeDialog?.isShowing != true) return@setOnClickListener
                outcomeDialog?.dismiss()
                val text = notes.text.toString()
                sendWhatsApp(commandId, "good_call", JSONObject().put("kind", "interview").put("interview_id", interview.getString("id"))) {
                    whenFree { editOutcome(request, text) }
                }
            }
        }, LinearLayout.LayoutParams(-1, -2))
        heading("Candidate details")
        val quick = QuickDetails.forCall(commandId, deviceKey, idToken, request.optJSONObject("details"))
        for (fields in QuickDetails.FIELDS.chunked(2)) form.addView(LinearLayout(this).apply {
            for ((key, _) in fields) addView(Button(this@DialerActivity).apply {
                text = QuickDetails.label(quick, key)
                isAllCaps = false
                setOnClickListener { QuickDetails.choose(this@DialerActivity, quick, key) { text = QuickDetails.label(quick, key) } }
            }, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.MATCH_PARENT, 1f))
        }, LinearLayout.LayoutParams(-1, -2))
        outcomeDialog = AlertDialog.Builder(this)
            .setTitle("Call outcome · ${request.optString("candidate_code")}")
            .setView(ScrollView(this).apply { addView(form) })
            .setNegativeButton("Later", null)
            .show()
    }

    // Nobody picked up: "Not Answered" saves itself after a few seconds unless the recruiter changes it.
    private fun autoSaveNoAnswer(request: JSONObject) {
        if (busy || outcomeDialog?.isShowing == true) return
        val payload = JSONObject().put("command_id", request.getString("id")).put("outcome", "Not Answered")
        var left = 5
        var done = false
        fun finish(action: () -> Unit) {
            if (done) return
            done = true
            outcomeDialog?.dismiss()
            action()
        }
        fun message() = "The call was not picked up. Saving No answer in $left s."
        val dialog = AlertDialog.Builder(this)
            .setTitle("No answer · ${request.optString("candidate_code")}")
            .setMessage(message())
            .setCancelable(false)
            .setPositiveButton("Save now") { _, _ -> finish { storeOutcome(payload, "") } }
            .setNegativeButton("Change") { _, _ -> finish { whenFree { editOutcome(request) } } }
            .setNeutralButton("Save + WhatsApp") { _, _ -> finish { sendFollowUp(payload) { storeOutcome(payload, "") } } }
            .show()
        outcomeDialog = dialog
        handler.postDelayed(object : Runnable {
            override fun run() {
                if (done || isDestroyed || !dialog.isShowing) return
                if (foreground) left -= 1
                if (left <= 0) {
                    finish { storeOutcome(payload, "") }
                    return
                }
                dialog.setMessage(message())
                handler.postDelayed(this, 1000)
            }
        }, 1000)
    }

    // Dates and times follow the CRM's booking window: 9:30 AM to 7:00 PM IST, up to a year ahead.
    private fun pickDateTime(what: String, cancelled: () -> Unit, picked: (String, String) -> Unit) {
        val today = LocalDate.now(india)
        val deviceZone = ZoneId.systemDefault()
        val picker = DatePickerDialog(this, { _, year, month, day ->
            val selected = LocalDate.of(year, month + 1, day)
            TimePickerDialog(this, { _, hour, minute ->
                val time = LocalTime.of(hour, minute)
                if (time < LocalTime.of(9, 30) || time > LocalTime.of(19, 0) ||
                    !selected.atTime(time).atZone(india).toInstant().isAfter(Instant.now())) {
                    Toast.makeText(this, "Choose a future time from 9:30 AM to 7:00 PM IST.", Toast.LENGTH_LONG).show()
                    pickDateTime(what, cancelled, picked)
                } else picked(selected.toString(), time.format(DateTimeFormatter.ofPattern("HH:mm", Locale.ROOT)))
            }, 11, 0, false).apply {
                setTitle("$what time (IST)")
                setOnCancelListener { cancelled() }
            }.show()
        }, today.year, today.monthValue - 1, today.dayOfMonth)
        picker.datePicker.minDate = today.atStartOfDay(deviceZone).toInstant().toEpochMilli()
        picker.datePicker.maxDate = today.plusYears(1).atStartOfDay(deviceZone).toInstant().toEpochMilli()
        picker.setTitle("$what date (IST)")
        picker.setOnCancelListener { cancelled() }
        picker.show()
    }

    // Interview Scheduled: pick an opening from the requirements board, or a company and role, then the time.
    // The server records the call as Interested and books the interview together.
    private fun bookInterview(payload: JSONObject, note: String, back: () -> Unit) {
        fun chooseTime() = chooseInterviewTime(payload, note, back)
        fun chooseRole(company: String) {
            val role = EditText(this).apply {
                hint = "Role"
                filters = arrayOf(InputFilter.LengthFilter(120))
                inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_WORDS
                setSingleLine(true)
            }
            AlertDialog.Builder(this).setTitle("Role at $company").setView(role)
                .setNegativeButton("Go back") { _, _ -> back() }
                .setOnCancelListener { back() }
                .setPositiveButton("Next") { _, _ ->
                    val title = role.text.toString().trim()
                    if (title.isEmpty()) {
                        Toast.makeText(this, "Enter the role.", Toast.LENGTH_LONG).show()
                        chooseRole(company)
                    } else {
                        payload.put("company", company).put("role_title", title)
                        chooseTime()
                    }
                }.show()
        }
        fun chooseCompany() {
            AlertDialog.Builder(this).setTitle("Interview company")
                .setItems(INTERVIEW_COMPANIES) { _, choice -> chooseRole(INTERVIEW_COMPANIES[choice]) }
                .setNegativeButton("Go back") { _, _ -> back() }
                .setOnCancelListener { back() }
                .show()
        }
        fun chooseOpening(openings: List<JSONObject>) {
            val labels = openings.map(::openingLabel) + "Other company or role"
            AlertDialog.Builder(this).setTitle("Interview for which opening?")
                .setItems(labels.toTypedArray()) { _, choice ->
                    val opening = openings.getOrNull(choice)
                    if (opening == null) chooseCompany() else {
                        payload.put("requirement_id", opening.getString("id")).put("company", opening.text("company"))
                            .put("role_title", opening.text("role_title"))
                        chooseTime()
                    }
                }
                .setNegativeButton("Go back") { _, _ -> back() }
                .setOnCancelListener { back() }
                .show()
        }
        withOpenings { openings -> if (openings.isEmpty()) chooseCompany() else chooseOpening(openings) }
    }

    // "Wants another time" on a reminder call: the same interview, moved to the time the candidate asks for.
    private fun moveInterview(payload: JSONObject, interview: JSONObject, note: String, back: () -> Unit) =
        chooseInterviewTime(payload.put("interview_id", interview.getString("id")).put("company", interview.text("company"))
            .put("role_title", interview.text("role_title")), note, back)

    private fun chooseInterviewTime(payload: JSONObject, note: String, back: () -> Unit) =
        pickDateTime("Interview", back) { date, time ->
            payload.put("interview_at", "${date}T$time")
            AlertDialog.Builder(this).setTitle("Send interview details on WhatsApp?")
                .setMessage("${payload.text("role_title")} · ${payload.text("company")}\n$date, $time IST\n\n" +
                    "WhatsApp opens with the message ready. You press Send.")
                .setPositiveButton("Save + WhatsApp") { _, _ ->
                    val message = JSONObject().put("kind", "interview")
                    for (key in listOf("interview_id", "requirement_id", "company", "role_title", "interview_at"))
                        if (payload.has(key)) message.put(key, payload.getString(key))
                    sendWhatsApp(payload.getString("command_id"), "good_call", message) { storeOutcome(payload, note) }
                }
                .setNeutralButton("Save only") { _, _ -> storeOutcome(payload, note) }
                .setNegativeButton("Go back") { _, _ -> back() }
                .setOnCancelListener { back() }
                .show()
        }

    private fun interviewTime(interview: JSONObject) = runCatching {
        DateTimeFormatter.ofPattern("d MMM, h:mm a", Locale.ENGLISH).withZone(india)
            .format(java.time.OffsetDateTime.parse(interview.getString("interview_at")))
    }.getOrDefault("")

    // Interested: offer the job details on WhatsApp. The server writes the message from the chosen opening.
    private fun offerJobDetails(payload: JSONObject, note: String, back: () -> Unit) = withOpenings { openings ->
        val labels = listOf("Save without WhatsApp") + openings.map { "WhatsApp: " + openingLabel(it) } + "WhatsApp: general message"
        AlertDialog.Builder(this).setTitle("Interested · send job details?")
            .setItems(labels.toTypedArray()) { _, choice ->
                if (choice == 0) storeOutcome(payload, note) else {
                    val message = JSONObject().put("kind", "job")
                    openings.getOrNull(choice - 1)?.let { message.put("requirement_id", it.getString("id")) }
                    sendWhatsApp(payload.getString("command_id"), "good_call", message) { storeOutcome(payload, note) }
                }
            }
            .setNegativeButton("Go back") { _, _ -> back() }
            .setOnCancelListener { back() }
            .show()
    }

    // Not interested: one tap for the reason and, when it is about a job, one for the opening they refused.
    private fun askRefusalReason(payload: JSONObject, note: String, back: () -> Unit) {
        AlertDialog.Builder(this).setTitle("Why not interested?")
            .setItems(REFUSAL_REASONS) { _, choice ->
                val reason = REFUSAL_REASONS[choice]
                payload.put("refusal_reason", reason)
                if (reason == "Already got a job" || reason == "Other") storeOutcome(payload, note)
                else withOpenings { openings ->
                    if (openings.isEmpty()) storeOutcome(payload, note)
                    else AlertDialog.Builder(this).setTitle("$reason · which opening?")
                        .setItems((listOf("No particular opening") + openings.map(::openingLabel)).toTypedArray()) { _, picked ->
                            openings.getOrNull(picked - 1)?.let { payload.put("requirement_id", it.getString("id")) }
                            storeOutcome(payload, note)
                        }
                        .setNegativeButton("Go back") { _, _ -> back() }
                        .setOnCancelListener { back() }
                        .show()
                }
            }
            .setNegativeButton("Go back") { _, _ -> back() }
            .setOnCancelListener { back() }
            .show()
    }

    private fun openingLabel(opening: JSONObject) =
        listOf(opening.text("company"), opening.text("role_title"), opening.text("city")).filter { it.isNotEmpty() }.joinToString(" · ")

    /** The open requirements; empty when the CRM can't be reached, so the recruiter can still continue. */
    private fun withOpenings(then: (List<JSONObject>) -> Unit) = whenFree {
        execute({
            runCatching { authed(JSONObject().put("operation", "phase2_requirements").put("input", JSONObject())) }
                .getOrNull()?.optJSONArray("rows")
        }, { rows ->
            then((0 until (rows?.length() ?: 0)).mapNotNull { rows?.optJSONObject(it) }
                .filter { it.optString("status") == "Open" })
        })
    }

    private fun storeOutcome(payload: JSONObject, notes: String) {
        if (pairingPreference.isBlank()) return
        payload.put("notes", notes)
        getPreferences(MODE_PRIVATE).edit().putString("outcome:$pairingPreference", payload.toString()).apply()
        status.text = "Call outcome waiting to sync"
        renderRequestActions()
        handler.removeCallbacks(poll)
        handler.post(poll)
    }

    // One-tap "Sorry I missed you": the server queues the approved "Missed call follow-up"
    // template for this call's candidate (only while the call's reservation is open, so it runs
    // before the outcome is saved). WhatsApp then opens with the draft for the recruiter to send.
    private fun sendFollowUp(payload: JSONObject, then: () -> Unit) =
        sendWhatsApp(payload.getString("command_id"), "followup_message", JSONObject().put("template_id", "missed-call"), then)

    private fun sendWhatsApp(command: String, operation: String, message: JSONObject, then: () -> Unit) {
        whenFree { execute({
            val queued = crm(operation, command, message)
            if (queued.optString("state") == "queued") crm("open_message", queued.getString("id")) else null
        }, { target ->
            if (target == null) status.text = "WhatsApp follow-up isn't available for this candidate."
            else launchMessage(target)
            then()
        }, { error ->
            status.text = (error as? DialerError)?.message ?: "Could not prepare the WhatsApp follow-up."
            then()
        }) }
    }

    // My records: dials, connected calls and talk time for a chosen period, with one line per day
    // (phase2_calling_report; the server only ever returns this recruiter's own records).
    private fun chooseRecordsPeriod() {
        val today = LocalDate.now(india)
        val periods = listOf(
            "Today" to (today to today),
            "Yesterday" to (today.minusDays(1) to today.minusDays(1)),
            "Last 7 days" to (today.minusDays(6) to today),
            "This month" to (today.withDayOfMonth(1) to today),
            "Last month" to (today.minusMonths(1).withDayOfMonth(1) to today.withDayOfMonth(1).minusDays(1)),
        )
        AlertDialog.Builder(this)
            .setTitle("My records")
            .setItems(periods.map { it.first }.toTypedArray()) { _, choice ->
                val (label, range) = periods[choice]
                execute({
                    authed(JSONObject().put("operation", "phase2_calling_report").put("input",
                        JSONObject().put("from", range.first.toString()).put("to", range.second.toString())))
                }, { report -> showRecords(label, report) })
            }
            .setNegativeButton("Close", null)
            .show()
    }

    private fun showRecords(label: String, report: JSONObject) {
        val totals = report.optJSONObject("totals") ?: JSONObject()
        val dayFormat = DateTimeFormatter.ofPattern("EEE d MMM", Locale.ENGLISH)
        val lines = mutableListOf(
            "Total dials: ${totals.optLong("total_dials")}  (${totals.optLong("unique_dials")} candidates)",
            "Connected: ${totals.optLong("connected_calls")}  (${percent(totals.optLong("connected_calls"), totals.optLong("total_dials"))})",
            "Talk time: ${talkTime(totals.optLong("talk_seconds"))}",
            "No answer: ${totals.optLong("unanswered")} · Busy: ${totals.optLong("busy")}",
            "Interviews arranged: ${totals.optLong("interviews")}",
        )
        val days = report.optJSONArray("days")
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
            .setTitle("My records · $label")
            .setMessage(lines.joinToString("\n"))
            .setPositiveButton("Close", null)
            .setNeutralButton("Other period") { _, _ -> chooseRecordsPeriod() }
            .show()
    }

    private fun percent(part: Long, whole: Long) = if (whole <= 0) "0%" else "${part * 100 / whole}%"

    private fun talkTime(seconds: Long): String = when {
        seconds >= 3600 -> "${seconds / 3600} h ${"%02d".format(Locale.ROOT, seconds % 3600 / 60)} min"
        seconds >= 60 -> "${seconds / 60} min ${"%02d".format(Locale.ROOT, seconds % 60)} s"
        else -> "$seconds s"
    }

    // Today's callbacks and interviews (phase2_recruiter_today), each with a Call button.
    private fun openTodayList() = whenFree {
        execute({ authed(JSONObject().put("operation", "phase2_recruiter_today").put("input", JSONObject())) }, { day ->
            fun rows(key: String, time: String) = day.optJSONArray(key).let { list ->
                (0 until (list?.length() ?: 0)).mapNotNull { list?.optJSONObject(it) }.mapNotNull { row ->
                    runCatching { java.time.OffsetDateTime.parse(row.getString(time)).toInstant() }.getOrNull()?.let { it to row }
                }
            }
            val entries = (rows("callbacks", "scheduled_at").map { (at, row) ->
                Triple(at, "Callback" + if (at.isBefore(Instant.now())) " · due" else "", row)
            } + rows("interviews", "interview_at").map { (at, row) ->
                Triple(at, listOf("Interview", row.text("company"), row.text("confirmation")).filter { it.isNotEmpty() }.joinToString(" · "), row)
            }).sortedBy { it.first }
            val pad = (12 * resources.displayMetrics.density).toInt()
            var dialog: AlertDialog? = null
            val content = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(pad * 2, pad, pad * 2, 0)
            }
            if (entries.isEmpty()) content.addView(TextView(this).apply { text = "No callbacks or interviews today." })
            for ((at, what, row) in entries) content.addView(LinearLayout(this).apply {
                gravity = Gravity.CENTER_VERTICAL
                addView(TextView(this@DialerActivity).apply {
                    text = "${syncClock.format(at)} · $what\n${row.text("candidate_name")} · ${row.text("candidate_code")}"
                    textSize = 16f
                }, LinearLayout.LayoutParams(0, -2, 1f))
                addView(Button(this@DialerActivity).apply {
                    text = "Call"
                    contentDescription = "Call ${row.text("candidate_name")}"
                    setOnClickListener {
                        if (dialog?.isShowing != true) return@setOnClickListener
                        dialog?.dismiss()
                        callChosenLead(row.getString("candidate_id"))
                    }
                })
            }, LinearLayout.LayoutParams(-1, -2))
            dialog = AlertDialog.Builder(this).setTitle("Today")
                .setView(ScrollView(this).apply { addView(content) })
                .setNegativeButton("Close", null).show()
        })
    }

    private fun callChosenLead(candidate: String) = whenFree {
        val preferences = getPreferences(MODE_PRIVATE)
        if (callObserver != null || preferences.contains("sim:$pairingPreference") || preferences.contains("outcome:$pairingPreference")) {
            showNote("The last call is still syncing. Try again in a few seconds.")
            return@whenFree
        }
        execute({ crm("call_lead", extra = JSONObject().put("candidate_id", candidate)) }, { reply ->
            when (reply.optString("state")) {
                "queued" -> {
                    commandId = reply.getString("id")
                    dialSelectedRequest(reply.getString("id"), reply)
                    renderRequestActions()
                }
                "call_waiting" -> showNote("Another call request is waiting. Dial or reject it first.")
                "call_in_progress" -> showNote("Finish the current call first.")
                "outcome_needed" -> {
                    showNote("Save the last call's outcome first.")
                    outcomeRequest?.let { request -> whenFree { editOutcome(request) } }
                }
                else -> showNote(when (reply.optString("reason")) {
                    "called_recently" -> "This candidate was called less than 30 minutes ago."
                    "limit_reached" -> "This candidate has reached the call limit."
                    else -> "This candidate can't be called right now."
                })
            }
        }, onFailure = { error -> showNote((error as? DialerError)?.message ?: "Could not start the call. Try again.") })
    }

    private fun showNote(message: String) = Toast.makeText(this, message, Toast.LENGTH_LONG).show()

    // A short note to Management, with the app version and phone model.
    private fun reportProblem(draft: String = "") {
        val input = EditText(this).apply {
            hint = "What went wrong?"
            setText(draft)
            minLines = 3
            filters = arrayOf(InputFilter.LengthFilter(500))
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES or InputType.TYPE_TEXT_FLAG_MULTI_LINE
        }
        val phone = "${Build.MANUFACTURER} ${Build.MODEL}, Android ${Build.VERSION.RELEASE}".take(120)
        AlertDialog.Builder(this).setTitle("Report a problem")
            .setMessage("Sent to Management with your app version (${BuildConfig.VERSION_NAME}) and phone model ($phone).")
            .setView(input)
            .setNegativeButton("Cancel", null)
            .setPositiveButton("Send") { _, _ ->
                val message = input.text.toString().trim()
                if (message.length < 5) {
                    showNote("Write a few words about the problem.")
                    reportProblem(message)
                    return@setPositiveButton
                }
                val isDefault = getSystemService(TelecomManager::class.java)?.defaultDialerPackage == packageName
                whenFree {
                    execute({
                        authed(JSONObject().put("operation", "phase3_android_report_problem").put("input", JSONObject()
                            .put("message", message).put("app_version", BuildConfig.VERSION_NAME)
                            .put("phone_model", phone).put("default_phone_app", isDefault)))
                    }, { reply ->
                        showNote(if (reply.optString("state") == "sent") "Problem sent to Management."
                            else "You have sent many reports today. Please tell your manager directly.")
                    }, onFailure = {
                        showNote("Could not send the problem. Check your internet and try again.")
                        reportProblem(message)
                    })
                }
            }.show()
    }

    // At most once an hour, when the app comes to the front.
    private fun checkForUpdate() {
        if (!BuildConfig.CRM_ENDPOINT.startsWith("https:") || System.currentTimeMillis() - updateCheckedAt < 3_600_000L) return
        updateCheckedAt = System.currentTimeMillis()
        worker.execute {
            val result = runCatching { AppUpdate.check() }
            handler.post {
                if (isDestroyed) return@post
                result.onFailure { updateCheckedAt = 0L }.onSuccess { update ->
                    updateNotice.visibility = if (update == null) View.GONE else View.VISIBLE
                    if (update == null) return@onSuccess
                    updateNotice.text = "Version ${update.name} is ready. Tap to download, then open the file and tap Install."
                    updateNotice.setOnClickListener {
                        runCatching { startActivity(Intent(Intent.ACTION_VIEW, update.download)) }
                            .onFailure { showNote("No browser found to download the update.") }
                    }
                }
            }
        }
    }

    private fun renderMyDay(day: JSONObject) {
        fun line(label: String, done: Long, target: Long, unit: String = ""): String {
            if (target <= 0) return "$label  $done$unit"
            val mark = if (done >= target) "  ✓" else ""
            return "$label  $done / $target$unit  (${minOf(100L, done * 100 / target)}%)$mark"
        }
        val talkMinutes = day.optLong("talk_seconds") / 60
        val pending = day.optLong("callbacks_pending")
        myDay.text = listOf(
            "My day",
            line("Calls made", day.optLong("total_dials"), day.optLong("target_dials")),
            line("Connected", day.optLong("connected_calls"), day.optLong("target_connected")),
            line("Talk time", talkMinutes, day.optLong("target_talk_minutes"), " min"),
            "Callbacks  ${day.optLong("callbacks_done")} done" + if (pending > 0) " · $pending still due today" else ""
        ).joinToString("\n")
        myDay.visibility = View.VISIBLE
    }

    private fun renderRequestActions() {
        val pending = commandId != null
        val preview = powerMode && powerLead != null
        open.visibility = if (pending && !preview) View.VISIBLE else View.GONE
        reject.visibility = open.visibility
        open.isEnabled = pending && !busy
        reject.isEnabled = open.isEnabled
        messageAction.text = if (messageChannel == "whatsapp") "Open WhatsApp draft" else "Open SMS draft"
        messageAction.visibility = if (messageId != null) View.VISIBLE else View.GONE
        messageAction.isEnabled = messageId != null && !busy
        val awaitingOutcome = outcomeRequest != null &&
            !getPreferences(MODE_PRIVATE).contains("outcome:$pairingPreference")
        followUpAction.visibility = if (awaitingOutcome && callObserver == null) View.VISIBLE else View.GONE
        followUpAction.isEnabled = followUpAction.visibility == View.VISIBLE && !busy
        testConnection.isEnabled = !busy
        powerButton.text = if (powerMode) "Stop power dialing" else "Start power dialing"
        powerButton.isEnabled = !busy || powerMode
        val dialing = powerMode && powerButton.visibility == View.VISIBLE
        powerNext.text = if (preview) "Call now" else "Call next lead now"
        powerNext.visibility = if (dialing && !powerPaused) View.VISIBLE else View.GONE
        powerNext.isEnabled = preview || (!busy && !pending && callObserver == null)
        powerSkip.visibility = if (dialing && preview) View.VISIBLE else View.GONE
        // Power dialing picks the leads itself, so a chosen lead can be called when it is stopped or paused.
        todayList.visibility = if (powerButton.visibility == View.VISIBLE && (!powerMode || powerPaused)) View.VISIBLE else View.GONE
        todayList.isEnabled = !busy
        powerPause.text = if (powerPaused) "Resume dialing" else "Pause (tea, lunch…)"
        powerPause.visibility = if (dialing) View.VISIBLE else View.GONE
        powerCard.visibility = if (dialing && powerCard.text.isNotEmpty()) View.VISIBLE else View.GONE
    }

    private fun startPower() {
        if (checkSelfPermission(Manifest.permission.CALL_PHONE) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(arrayOf(Manifest.permission.CALL_PHONE, Manifest.permission.READ_PHONE_STATE), PHONE_PERMISSION)
            return
        }
        AlertDialog.Builder(this)
            .setTitle("Start power dialing?")
            .setMessage("CareerSync will call your queued leads one after another on this phone's SIM. " +
                "You see each candidate's details for $PREVIEW_SECONDS seconds before the call starts. " +
                "Use Skip, Pause or Stop at any time.")
            .setNegativeButton("Cancel", null)
            .setPositiveButton("Start") { _, _ ->
                powerMode = true
                powerPaused = false
                powerBackAtWork = true
                powerQueue = java.util.UUID.randomUUID().toString()
                powerPromptedFor = null
                renderRequestActions()
                nextPowerCall()
            }
            .show()
    }

    private fun stopPower(message: String) {
        cancelPowerCountdown()
        powerResumeOnOpen = false
        powerMode = false
        powerPaused = false
        if (powerLead != null) commandId = null
        powerLead = null
        if (::powerStatus.isInitialized) {
            powerCard.text = ""
            powerStatus.text = message
            renderRequestActions()
        }
    }

    private fun cancelPowerCountdown() {
        powerCountdown?.let(handler::removeCallbacks)
        powerCountdown = null
    }

    private fun startPowerCountdown(seconds: Int, label: (Int) -> String, then: () -> Unit) {
        cancelPowerCountdown()
        var left = seconds
        val tick = object : Runnable {
            override fun run() {
                if (!powerMode || powerPaused || powerCountdown !== this) return
                if (!foreground) {
                    powerCountdown = null
                    powerResumeOnOpen = true
                    return
                }
                // Hold while the recruiter is choosing a pause, or while a background check uses the connection.
                if (pauseDialog?.isShowing == true || (left <= 0 && busy)) {
                    handler.postDelayed(this, 200)
                    return
                }
                if (left <= 0) {
                    powerCountdown = null
                    then()
                    return
                }
                powerStatus.text = label(left)
                left -= 1
                handler.postDelayed(this, 1000)
            }
        }
        powerCountdown = tick
        handler.post(tick)
    }

    /** Runs the action once the current CRM request, if any, has finished. */
    private fun whenFree(action: () -> Unit) {
        if (isDestroyed) return
        if (busy) handler.postDelayed({ whenFree(action) }, 200) else action()
    }

    private fun nextPowerCall() {
        cancelPowerCountdown()
        if (!powerMode || powerPaused) return
        if (!foreground) {
            powerResumeOnOpen = true
            return
        }
        if (powerLead != null) {
            // Coming back to a lead that was waiting: ask again, because its request may have run out.
            powerLead = null
            commandId = null
        }
        val preferences = getPreferences(MODE_PRIVATE)
        if (callObserver != null || commandId != null || preferences.contains("sim:$pairingPreference") ||
            preferences.contains("outcome:$pairingPreference")) {
            startPowerCountdown(3, { "Waiting for the last call to finish syncing…" }, ::nextPowerCall)
            return
        }
        powerStatus.text = "Finding your next lead…"
        if (busy) {
            startPowerCountdown(0, { "" }, ::nextPowerCall)
            return
        }
        val backAtWork = powerBackAtWork
        execute({
            if (backAtWork) runCatching { setAvailability("available") }
            crm("next", extra = JSONObject().put("queue_id", powerQueue))
        }, { reply ->
            powerBackAtWork = false
            if (!powerMode || powerPaused) {
                if (reply.optString("state") == "queued") handBackLead(reply.getString("id"))
                return@execute
            }
            val skipped = reply.optJSONArray("skipped")?.length() ?: 0
            val skippedNote = if (skipped > 0) "\nPassed over $skipped lead(s) that can't be called from this phone right now." else ""
            when (reply.optString("state")) {
                "queued" -> {
                    powerLead = reply
                    commandId = reply.getString("id")
                    powerCard.text = leadCard(reply)
                    renderRequestActions()
                    startPowerCountdown(PREVIEW_SECONDS, { "Calling in $it s$skippedNote" }, ::callPowerLead)
                }
                "call_in_progress" -> powerStatus.text = "Finish the current call first."
                "outcome_needed" -> {
                    powerStatus.text = "Save the last call's outcome to continue."
                    outcomeRequest?.let { powerPromptedFor = it.optString("id"); editOutcome(it) }
                }
                "empty" -> {
                    val later = reply.optInt("later")
                    stopPower("No more leads in your queue right now.$skippedNote" + if (later > 0)
                        "\n$later lead(s) that did not answer will be tried again at a different time today." else "")
                }
                else -> powerStatus.text = "Passed over $skipped leads that can't be called from this phone right now. " +
                    "Tap Call next lead now to keep going."
            }
        }, onFailure = { error ->
            powerStatus.text = (error as? DialerError)?.message ?: "Could not get the next lead. Tap Call next lead now to retry."
        })
    }

    private fun callPowerLead() {
        cancelPowerCountdown()
        val lead = powerLead ?: return
        whenFree {
            if (!powerMode || powerPaused || powerLead !== lead) return@whenFree
            powerLead = null
            powerStatus.text = "Calling ${lead.optString("candidate_code")} · ${lead.optString("candidate_name")}"
            dialSelectedRequest(lead.getString("id"), lead)
            renderRequestActions()
        }
    }

    private fun skipPowerLead() {
        cancelPowerCountdown()
        val lead = powerLead ?: return
        whenFree {
            if (!powerMode || powerLead !== lead) return@whenFree
            powerStatus.text = "Skipping ${lead.optString("candidate_code")} for today…"
            execute({
                crm("skip", lead.getString("id"), JSONObject().put("action", "skip").put("queue_id", powerQueue))
            }, { nextPowerCall() }, onFailure = { error ->
                powerLead = null
                commandId = null
                powerCard.text = ""
                powerStatus.text = ((error as? DialerError)?.message ?: "Could not skip this lead.") +
                    " Tap Call next lead now to continue."
                renderRequestActions()
            })
        }
    }

    /** Gives a lead that has not been called back to the queue. */
    private fun handBackLead(id: String, then: () -> Unit = {}) = whenFree {
        if (deviceKey.isNotEmpty()) {
            execute({ crm("skip", id, JSONObject().put("action", "release").put("queue_id", powerQueue)) },
                { then() }, onFailure = { then() })
        }
    }

    private fun setAvailability(value: String) =
        authed(JSONObject().put("operation", "phase2_set_availability").put("input", JSONObject().put("status", value)))

    private fun choosePause() {
        val waiting = powerCountdown != null
        val resume = {
            if (powerMode && !powerPaused && (waiting || powerLead != null)) nextPowerCall()
        }
        pauseDialog = AlertDialog.Builder(this)
            .setTitle("Pause power dialing for…")
            .setItems(BREAKS.map { it.second }.toTypedArray()) { _, choice -> pausePower(BREAKS[choice].first, BREAKS[choice].second) }
            .setNegativeButton("Keep dialing") { _, _ -> resume() }
            .setOnCancelListener { resume() }
            .show()
    }

    private fun pausePower(status: String, label: String) {
        if (!powerMode) return
        val lead = powerLead
        cancelPowerCountdown()
        powerPaused = true
        powerResumeOnOpen = false
        powerLead = null
        if (lead != null) {
            commandId = null
            powerCard.text = ""
        }
        powerStatus.text = "Paused · $label"
        renderRequestActions()
        val share = {
            whenFree {
                if (powerPaused) execute({ setAvailability(status) }, {
                    if (powerPaused) powerStatus.text = "Paused · $label. Your team can see this. Tap Resume dialing when you are back."
                }, onFailure = {
                    if (powerPaused) powerStatus.text = "Paused · $label. The live team status could not be updated."
                })
            }
        }
        if (lead != null) handBackLead(lead.getString("id"), share) else share()
    }

    private fun resumePower() {
        powerPaused = false
        powerBackAtWork = true
        renderRequestActions()
        nextPowerCall()
    }

    private fun JSONObject.text(key: String) = if (isNull(key)) "" else optString(key).trim()

    private fun leadCard(reply: JSONObject) =
        "${reply.optString("candidate_name")} · ${reply.optString("candidate_code")}\n" + leadDetails(reply).joinToString("\n")

    private fun leadDetails(reply: JSONObject): List<String> {
        val lead = reply.optJSONObject("lead") ?: return emptyList()
        val moment = DateTimeFormatter.ofPattern("d MMM, h:mm a", Locale.ENGLISH).withZone(india)
        fun at(key: String) = runCatching { moment.format(java.time.OffsetDateTime.parse(lead.getString(key))) }.getOrDefault("")
        fun joined(vararg parts: String) = parts.filter { it.isNotEmpty() }.joinToString(" · ")
        val reason = when (lead.text("reason")) {
            "interview" -> joined("Interview reminder", at("interview_at"), lead.text("interview_company"), lead.text("interview_role"), lead.text("interview_response"))
            "callback" -> joined("Callback due", at("callback_at"))
            "new" -> "New lead"
            "interested" -> "Interested candidate"
            else -> "Trying again"
        }
        val profile = listOf("City" to "city", "Job role" to "preferred_role", "Experience" to "experience", "Qualification" to "qualification", "Company" to "current_company",
            "Current salary" to "current_salary", "Expected salary" to "expected_salary", "Notice period" to "notice_period")
            .mapNotNull { (label, key) -> lead.text(key).takeIf { it.isNotEmpty() }?.let { "$label: $it" } }
        val calls = lead.optInt("calls")
        return listOfNotNull(lead.text("pinned_note").takeIf { it.isNotEmpty() }?.let { "Pinned: $it" }, "Why: $reason") + profile + listOfNotNull(
            if (calls > 0) "Last call: " + joined(lead.text("last_outcome"), at("last_call_at"),
                if (calls == 1) "1 call so far" else "$calls calls so far") else null,
            lead.text("last_note").takeIf { it.isNotEmpty() }?.let { "Last note: $it" })
    }

    private fun <T> execute(task: () -> T, success: (T) -> Unit) = execute(task, success, null)

    private fun <T> execute(task: () -> T, success: (T) -> Unit, onFailure: ((Throwable) -> Unit)?) {
        if (busy) return
        busy = true
        renderRequestActions()
        pair.isEnabled = false
        signInButton.isEnabled = false
        switchAccount.isEnabled = false
        worker.execute {
            val result = runCatching(task)
            handler.post {
                if (isDestroyed) return@post
                busy = false
                renderRequestActions()
                pair.isEnabled = true
                signInButton.isEnabled = true
                switchAccount.isEnabled = true
                result.fold(success) {
                    if (idToken.isNotEmpty() && (it as? DialerError)?.httpStatus == 401) resetSession(it.message)
                    else if (onFailure != null) onFailure(it)
                    else status.text = if (it is DialerError) it.message else "The dialer could not complete the request. Try again."
                }
            }
        }
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, results: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, results)
        if (requestCode == NOTIFICATION_PERMISSION) refreshPushToken()
        if (requestCode == PHONE_PERMISSION) {
            status.text = if (checkSelfPermission(Manifest.permission.CALL_PHONE) == PackageManager.PERMISSION_GRANTED)
                "Phone permission enabled. Tap Dial the call."
            else "Allow phone permission to place SIM calls."
        }
    }

    private fun refreshPushToken() {
        if (deviceKey.isEmpty()) return
        if (stagingFirebase() == null) {
            pushStatus.text = "Staging notification configuration is missing."
            return
        }
        val notifications = getSystemService(NotificationManager::class.java)
        if (!notifications.areNotificationsEnabled()) {
            pushStatus.text = "Allow notifications to receive requests while the app is in the background."
            return
        }
        notifications.createNotificationChannel(NotificationChannel(
            "staging_dial_requests", "Staging dial requests", NotificationManager.IMPORTANCE_HIGH
        ))
        val pairedDevice = deviceKey
        FirebaseMessaging.getInstance().token.addOnCompleteListener(this) { task ->
            if (deviceKey != pairedDevice) return@addOnCompleteListener
            if (!task.isSuccessful) {
                pushStatus.text = "Firebase notifications could not register. Foreground polling is available."
            } else if (registeredPushToken != task.result) {
                pendingPushToken = task.result
            }
        }
    }

    private fun stagingFirebase(): FirebaseApp? = FirebaseApp.getApps(this).firstOrNull {
        it.name == FirebaseApp.DEFAULT_APP_NAME && it.options.projectId == "careersync-crm-staging"
    }

    private fun signIn(email: String, password: String): FirebaseSession = firebase(
        "https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword", "application/json; charset=UTF-8",
        JSONObject().put("email", email).put("password", password).put("returnSecureToken", true).toString()
    ) { reason, responseStatus ->
        when (reason) {
            "INVALID_LOGIN_CREDENTIALS", "INVALID_PASSWORD", "EMAIL_NOT_FOUND", "INVALID_EMAIL" ->
                "Firebase did not accept this email or password. Check both and try again."
            "USER_DISABLED" -> "This recruiter account is disabled. Contact your CRM administrator."
            "TOO_MANY_ATTEMPTS_TRY_LATER" -> "Firebase temporarily limited sign-in attempts. Try again later."
            else -> "Firebase sign-in failed (HTTP $responseStatus). Contact your CRM administrator."
        }
    }.let { session(it, "idToken", "refreshToken", "expiresIn") }

    private fun exchangeCustomToken(customToken: String): FirebaseSession = firebase(
        "https://identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken", "application/json; charset=UTF-8",
        JSONObject().put("token", customToken).put("returnSecureToken", true).toString()
    ) { _, responseStatus -> "Firebase could not start the phone session (HTTP $responseStatus)." }
        .let { session(it, "idToken", "refreshToken", "expiresIn") }

    /** Renews the one-hour Firebase ID token from the saved refresh token. */
    private fun renewSession(token: String): FirebaseSession = firebase(
        "https://securetoken.googleapis.com/v1/token", "application/x-www-form-urlencoded",
        "grant_type=refresh_token&refresh_token=" + Uri.encode(token)
    ) { reason, responseStatus ->
        if (reason in listOf("TOKEN_EXPIRED", "USER_DISABLED", "USER_NOT_FOUND", "INVALID_REFRESH_TOKEN",
                "INVALID_GRANT_TYPE", "MISSING_REFRESH_TOKEN", "PROJECT_NUMBER_MISMATCH"))
            throw DialerError("Your recruiter sign-in has ended or the account was changed.", 401)
        "Firebase could not renew the sign-in (HTTP $responseStatus). Retrying…"
    }.let { session(it, "id_token", "refresh_token", "expires_in") }

    private fun session(reply: JSONObject, id: String, refresh: String, lifetime: String): FirebaseSession {
        val token = reply.optString(id)
        if (token.isEmpty()) throw DialerError("Firebase did not return a sign-in session.")
        return FirebaseSession(token, reply.optString(refresh).ifBlank { null },
            reply.optString(lifetime).toLongOrNull() ?: 3600L)
    }

    /** Makes this the current session; returns its ID token. */
    private fun adopt(session: FirebaseSession): String {
        idToken = session.idToken
        if (session.refreshToken != null) refreshToken = session.refreshToken
        tokenRenewAt = SystemClock.elapsedRealtime() + (session.lifetimeSeconds - 300).coerceAtLeast(60) * 1000
        return session.idToken
    }

    /** Returns a usable ID token, renewing it first when it is near expiry (worker thread only). */
    @Synchronized
    private fun freshToken(force: Boolean = false): String {
        val saved = refreshToken ?: return idToken
        if (!force && idToken.isNotEmpty() && SystemClock.elapsedRealtime() < tokenRenewAt) return idToken
        val renewed = renewSession(saved)
        adopt(renewed)
        if (renewed.refreshToken != null && renewed.refreshToken != saved) {
            SessionVault.load(this)?.let { runCatching { SessionVault.save(this, it.copy(refreshToken = renewed.refreshToken)) } }
        }
        return renewed.idToken
    }

    /** Posts with the recruiter's Firebase session, renewing it once if the CRM reports it expired. */
    private fun authed(body: JSONObject): JSONObject = try {
        post(body, freshToken())
    } catch (error: DialerError) {
        if (error.httpStatus != 401 || refreshToken == null) throw error
        post(body, freshToken(force = true))
    }

    private fun firebase(url: String, contentType: String, body: String,
                         failure: (String?, Int) -> String): JSONObject {
        val app = stagingFirebase() ?: throw DialerError("This APK is missing its staging configuration.")
        val endpoint = Uri.parse(url).buildUpon().appendQueryParameter("key", app.options.apiKey).build()
        val connection = URL(endpoint.toString()).openConnection() as HttpURLConnection
        try {
            connection.requestMethod = "POST"
            connection.instanceFollowRedirects = false
            connection.connectTimeout = 8000
            connection.readTimeout = 12000
            connection.doOutput = true
            connection.setRequestProperty("Content-Type", contentType)
            connection.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
            val responseStatus = connection.responseCode
            if (responseStatus != 200) {
                val reason = connection.errorStream?.bufferedReader()?.use { reader ->
                    runCatching { JSONObject(reader.readText()).optJSONObject("error")?.optString("message") }.getOrNull()
                }?.substringBefore(" : ")
                throw DialerError(failure(reason, responseStatus))
            }
            return connection.inputStream.bufferedReader().use { JSONObject(it.readText()) }
        } catch (error: IOException) {
            throw DialerError("Unable to reach Firebase. Check your internet connection and try again.")
        } finally {
            connection.disconnect()
        }
    }

    private fun crm(action: String, commandId: String? = null, extra: JSONObject = JSONObject()): JSONObject {
        val input = extra.put("device_key", deviceKey)
        if (commandId != null) input.put("command_id", commandId)
        return authed(JSONObject().put("operation", "phase3_android_" + action).put("input", input))
    }

    private fun post(body: JSONObject, token: String, desktopClaim: Boolean = false): JSONObject {
        val connection = URL(BuildConfig.CRM_ENDPOINT).openConnection() as HttpURLConnection
        try {
            connection.requestMethod = "POST"
            connection.instanceFollowRedirects = false
            connection.connectTimeout = 4000
            connection.readTimeout = 5000
            connection.doOutput = true
            connection.setRequestProperty("Content-Type", "application/json")
            if (desktopClaim) connection.setRequestProperty("X-CareerSync-Desktop-Sign-In", "claim")
            else connection.setRequestProperty("Authorization", "Bearer " + token)
            connection.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
            val status = connection.responseCode
            if (status != 200) {
                val message = when {
                    status == 401 -> "Staging rejected the Firebase session. Sign in again with the staging account."
                    status == 403 && body.optString("operation") == "session" ->
                        "This account does not have approved CRM recruiter access. Contact your CRM administrator."
                    status == 403 && body.optString("operation") == "phase3_android_bind" ->
                        "Pairing was rejected. Generate a fresh desktop code and use the same approved recruiter account."
                    status == 403 -> "Staging rejected the device or call request. Check the desktop pairing status."
                    else -> "The staging CRM returned an error (HTTP $status). Try again."
                }
                throw DialerError(message, status)
            }
            val response = connection.inputStream.bufferedReader().use { it.readText() }
            return when (response.trim().firstOrNull()) {
                '{' -> JSONObject(response)
                '[' -> JSONObject().put("rows", JSONArray(response))
                else -> JSONObject()
            }
        } catch (error: IOException) {
            val hint = if (BuildConfig.CRM_ENDPOINT.startsWith("https:")) "Check your internet connection."
                else "Check ADB reverse for port 5194 on this phone."
            throw DialerError("Could not reach staging. $hint")
        } finally {
            connection.disconnect()
        }
    }

    private class DialerError(override val message: String, val httpStatus: Int? = null) : RuntimeException(message)

    companion object {
        private const val NOTIFICATION_PERMISSION = 100
        private const val PHONE_PERMISSION = 101
        private const val PHONE_ROLE_REQUEST = 102
        private const val PREVIEW_SECONDS = 6
        private const val OUTCOME_REFUSED = "The CRM did not accept the last outcome. Save it again here or in the CRM."
        private val OUTCOMES = listOf(
            Triple("Interested", "Interested", 0xff0b7a3e), Triple("Interview scheduled", "Interview Scheduled", 0xff08735a),
            Triple("Answered", "Answered", 0xff1559ce), Triple("Set callback", "Callback Requested", 0xff6945b5),
            Triple("No answer", "Not Answered", 0xff8a5a00), Triple("Busy", "Busy", 0xff8a5a00),
            Triple("Not interested", "Not Interested", 0xff5b6472), Triple("Not looking for job", "Not Looking for Job", 0xff5b6472),
            Triple("Wrong number", "Wrong Number", 0xff5b6472), Triple("Do not call", "Do Not Call", 0xffa02838),
        )
        // The same reasons as the CRM (refusals.tsx).
        private val REFUSAL_REASONS = arrayOf("Salary too low", "Too far", "Shift timing", "Already got a job", "Not the right role", "Other")
        // Shown first when the candidate has a coming interview.
        private val INTERVIEW_ANSWERS = listOf(
            Triple("Interview confirmed", "Interview Confirmed", 0xff0b7a3e),
            Triple("Wants another time", "Interview Rescheduled", 0xff6945b5),
            Triple("Not coming", "Interview Not Coming", 0xffa02838),
        )
        // Availability values the live team panel already shows.
        private val BREAKS = listOf("tea" to "Tea break", "lunch" to "Lunch break", "bio" to "Bio break",
            "team" to "Team break", "meeting" to "Meeting")
        // The same companies as the CRM's Schedule interview form (joinedCompanies in workspace.tsx).
        private val INTERVIEW_COMPANIES = arrayOf("Smile India Trust", "Policymeta", "Turtlemint", "Cogent", "Frankfinn",
            "AMS BPO", "Pronivy", "Anshuman Marketing", "My MoneyMantra")
    }
}

