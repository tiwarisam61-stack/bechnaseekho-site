plugins {
    id("com.android.application") version "8.7.3"
    id("org.jetbrains.kotlin.android") version "2.0.21"
    id("com.google.gms.google-services") version "4.4.4"
}

val hostedCrmOrigin = providers.gradleProperty("careerSyncStagingOrigin").orNull
val liveCrmOrigin = "https://crm-staging.bechnaseekho.com"
if (hostedCrmOrigin != null) {
    require(hostedCrmOrigin == liveCrmOrigin ||
        Regex("https://[a-z0-9][a-z0-9-]*\\.netlify\\.app").matches(hostedCrmOrigin)) {
        "Set the approved CareerSync HTTPS origin."
    }
}

android {
    namespace = "com.careersync.dialer"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.careersync.dialer.staging"
        minSdk = 26
        targetSdk = 35
        versionCode = 20
        versionName = if (hostedCrmOrigin == liveCrmOrigin) "0.20" else "0.20-staging"
        val origin = hostedCrmOrigin ?: "http://127.0.0.1:5194"
        buildConfigField("String", "CRM_ENDPOINT", "\"$origin/api/careersync-crm\"")
        buildConfigField("boolean", "DESKTOP_SIGN_IN", (hostedCrmOrigin != null).toString())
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

dependencies {
    implementation(platform("com.google.firebase:firebase-bom:34.7.0"))
    implementation("com.google.firebase:firebase-auth")
    implementation("com.google.firebase:firebase-messaging")
}
