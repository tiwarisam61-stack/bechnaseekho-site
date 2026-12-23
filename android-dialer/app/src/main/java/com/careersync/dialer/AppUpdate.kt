package com.careersync.dialer

import android.net.Uri
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

/**
 * The newest dialer, as published next to the CRM in /dialer/version.json. The download always comes from
 * the CRM's own address, and Android installs it only if it carries the same signature as this app.
 */
internal class AppUpdate private constructor(val name: String, val download: Uri) {
    companion object {
        private val origin = BuildConfig.CRM_ENDPOINT.removeSuffix("/api/careersync-crm")
        private val fileName = Regex("CareerSync-Dialer-[0-9]+\\.[0-9]+\\.apk")

        /** The newer version, or null when this one is current. Throws when the check could not be made. */
        fun check(): AppUpdate? {
            val connection = URL("$origin/dialer/version.json").openConnection() as HttpURLConnection
            try {
                connection.instanceFollowRedirects = false
                connection.useCaches = false
                connection.connectTimeout = 4000
                connection.readTimeout = 5000
                check(connection.responseCode == 200)
                val latest = JSONObject(connection.inputStream.bufferedReader().use { it.readText() })
                val file = latest.getString("file")
                if (latest.getInt("versionCode") <= BuildConfig.VERSION_CODE || !fileName.matches(file)) return null
                return AppUpdate(latest.getString("versionName").take(20), Uri.parse("$origin/dialer/$file"))
            } finally {
                connection.disconnect()
            }
        }
    }
}
