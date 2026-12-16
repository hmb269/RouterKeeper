plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

android {
    namespace = "com.hmb269.routerkeeper"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.hmb269.routerkeeper"
        minSdk = 26
        targetSdk = 35
        versionCode = (System.getenv("RK_VERSION_CODE") ?: "1").toInt()
        versionName = System.getenv("RK_VERSION_NAME") ?: "0.1"
    }

    // 签名：GitHub 上用仓库 Secrets 里固定的 keystore（每次一样，升级能直接覆盖安装）
    val ks = System.getenv("RK_KEYSTORE")
    signingConfigs {
        create("release") {
            if (ks != null && file(ks).exists()) {
                storeFile = file(ks)
                storePassword = System.getenv("RK_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("RK_KEY_ALIAS") ?: "rk"
                keyPassword = System.getenv("RK_KEYSTORE_PASSWORD")
            } else {
                // 没配 keystore 就用本机的 debug 签名
                val dbg = file(System.getProperty("user.home") + "/.android/debug.keystore")
                storeFile = dbg
                storePassword = "android"
                keyAlias = "androiddebugkey"
                keyPassword = "android"
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName("release")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
    buildFeatures {
        compose = true
        buildConfig = true
    }
    packaging {
        resources {
            excludes += "/META-INF/{AL2.0,LGPL2.1}"
        }
    }
}

dependencies {
    val bom = platform("androidx.compose:compose-bom:2024.12.01")
    implementation(bom)
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.activity:activity-compose:1.9.3")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.7")
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.foundation:foundation")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-extended")
    implementation("org.eclipse.paho:org.eclipse.paho.client.mqttv3:1.2.5")
    implementation("androidx.glance:glance-appwidget:1.1.1")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
}
