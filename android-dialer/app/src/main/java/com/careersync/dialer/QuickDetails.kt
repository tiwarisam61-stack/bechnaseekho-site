package com.careersync.dialer

import android.app.Activity
import android.app.AlertDialog
import android.text.InputFilter
import android.text.InputType
import android.widget.EditText
import org.json.JSONObject

/**
 * City, job role, salary, experience and notice period saved with a tap during or just after a call. The change is kept on
 * the phone until the CRM answers, together with the call telemetry (phase3_android_call_details).
 */
internal object QuickDetails {
    val FIELDS = listOf("city" to "City", "preferred_role" to "Job role", "experience" to "Experience", "current_salary" to "Current salary",
        "expected_salary" to "Expected salary", "notice_period" to "Notice period")
    private val SALARIES = listOf(10, 12, 15, 18, 20, 25, 30, 40).map { "₹$it,000 a month" }
    private val CHOICES = mapOf(
        "city" to listOf("Noida", "Greater Noida", "Delhi", "Gurgaon", "Ghaziabad", "Faridabad", "Mumbai", "Thane"),
        "preferred_role" to listOf("Customer Support", "Telesales", "Sales Executive", "Back Office", "Team Leader"),
        "experience" to listOf("Fresher", "6 months", "1 year", "2 years", "3 years", "4 years", "5+ years"),
        "current_salary" to listOf("Not working") + SALARIES,
        "expected_salary" to SALARIES,
        "notice_period" to listOf("Can join now", "7 days", "15 days", "30 days", "60 days"),
    )

    class Details(val commandId: String, val device: String, val token: String, known: JSONObject?) {
        val values = FIELDS.mapNotNull { (key, _) ->
            known?.takeUnless { it.isNull(key) }?.optString(key)?.trim()?.takeIf { it.isNotEmpty() }?.let { key to it }
        }.toMap().toMutableMap()
        val changed = JSONObject()
    }

    private var current: Details? = null

    /** The details of this call; what was already tapped during the call is kept for the outcome screen. */
    fun forCall(commandId: String, device: String, token: String, known: JSONObject?): Details =
        current?.takeIf { it.commandId == commandId } ?: Details(commandId, device, token, known).also { current = it }

    fun label(details: Details, key: String): String {
        val name = FIELDS.first { it.first == key }.second
        return details.values[key]?.let { "$name\n$it" } ?: "$name\nTap to add"
    }

    fun choose(activity: Activity, details: Details, key: String, done: () -> Unit) {
        val name = FIELDS.first { it.first == key }.second
        val choices = CHOICES.getValue(key)
        fun save(value: String) {
            details.values[key] = value
            details.changed.put(key, value)
            CareerSyncInCallService.sendDetails(activity.applicationContext, details)
            done()
        }
        AlertDialog.Builder(activity).setTitle(name)
            .setItems((choices + "Type it…").toTypedArray()) { _, choice ->
                choices.getOrNull(choice)?.let(::save) ?: run {
                    val input = EditText(activity).apply {
                        hint = name
                        setText(details.values[key].orEmpty())
                        filters = arrayOf(InputFilter.LengthFilter(80))
                        inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES
                        setSingleLine(true)
                    }
                    AlertDialog.Builder(activity).setTitle(name).setView(input)
                        .setNegativeButton("Cancel", null)
                        .setPositiveButton("Save") { _, _ ->
                            input.text.toString().trim().takeIf { it.isNotEmpty() }?.let(::save)
                        }.show()
                }
            }
            .setNegativeButton("Cancel", null)
            .show()
    }
}
