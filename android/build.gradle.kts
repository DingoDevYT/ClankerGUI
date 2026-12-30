import java.util.Properties

plugins {
    id("com.android.application") version "8.7.3"
    id("org.jetbrains.kotlin.android") version "2.1.21"
}

val keystore = Properties().apply { file("keystore.properties").takeIf { it.exists() }?.inputStream()?.use(::load) }

android {
    namespace = "com.clankergui.phone"
    compileSdk = 34
    defaultConfig {
        applicationId = "com.clankergui.phone"
        minSdk = 29
        targetSdk = 34
        versionCode = 1
        versionName = "1.0"
    }
    signingConfigs {
        create("release") {
            storeFile = file("release.jks")
            storePassword = keystore.getProperty("password")
            keyAlias = "clankergui"
            keyPassword = keystore.getProperty("password")
        }
    }
    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"))
            signingConfig = signingConfigs["release"]
        }
    }
    lint {
        // Newer ones need an SDK platform or build tools this PC does not have.
        disable += listOf("AndroidGradlePluginVersion", "GradleDependency")
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

kotlin {
    compilerOptions {
        jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17
        allWarningsAsErrors = true
    }
}

dependencies {
    implementation("androidx.webkit:webkit:1.12.1")
    implementation("com.google.android.gms:play-services-code-scanner:16.1.0")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    testImplementation("junit:junit:4.13.2")
    // Android's own copy of this is only a stub outside a phone.
    testImplementation("org.json:json:20240303")
}

tasks.matching { it.name == "assembleRelease" }.configureEach {
    val built = layout.buildDirectory.file("outputs/apk/release/ClankerGUI-release.apk")
    val apk = file("ClankerGUI.apk")
    doLast { built.get().asFile.copyTo(apk, overwrite = true) }
}
