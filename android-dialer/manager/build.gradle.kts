// CareerSync Manager: a separate, read-only app for Management to see calling records
// (dials, connected calls, talk time) for the whole team and recruiter-wise.
// It cannot place calls or pair as a Dialer, and has no phone permissions.
plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val hostedCrmOrigin = providers.gradleProperty("careerSyncStagingOrigin").orNull
val liveCrmOrigin = "https://crm-staging.bechnaseekho.com"
if (hostedCrmOrigin != null) {
    require(hostedCrmOrigin == liveCrmOrigin ||
        Regex("https://[a-z0-9][a-z0-9-]*\\.netlify\\.app").matches(hostedCrmOrigin)) {
        "Set the approved CareerSync HTTPS origin."
    }
}

// The staging Firebase web API key (a public project identifier, not a secret), read from the
// Dialer's staging google-services.json so both apps use the same careersync-crm-staging project.
val firebaseConfig = groovy.json.JsonSlurper().parse(rootProject.file("app/google-services.json")) as Map<*, *>
val firebaseProject = (firebaseConfig["project_info"] as Map<*, *>)["project_id"] as String
val firebaseApiKey = (((firebaseConfig["client"] as List<*>).first() as Map<*, *>)["api_key"] as List<*>)
    .let { (it.first() as Map<*, *>)["current_key"] as String }
require(firebaseProject == "careersync-crm-staging") { "CareerSync Manager builds only against staging Firebase." }

android {
    namespace = "com.careersync.manager"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.careersync.manager.staging"
        minSdk = 26
        targetSdk = 35
        versionCode = 2
        versionName = if (hostedCrmOrigin == liveCrmOrigin) "1.1" else "1.1-staging"
        val origin = hostedCrmOrigin ?: "http://127.0.0.1:5194"
        buildConfigField("String", "CRM_ENDPOINT", "\"$origin/api/careersync-crm\"")
        buildConfigField("String", "FIREBASE_API_KEY", "\"$firebaseApiKey\"")
    }

    buildFeatures { buildConfig = true }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }
}
