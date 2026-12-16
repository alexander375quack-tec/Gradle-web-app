package com.gradlestudio.kmp.templates

import com.gradlestudio.kmp.model.ProjectFile
import com.gradlestudio.kmp.model.ProjectTemplate

object DefaultTemplates {
    val all: List<ProjectTemplate> = listOf(
        ProjectTemplate(
            id = "kotlin-jvm",
            name = "Aplicación Kotlin JVM",
            subtitle = "Kotlin DSL · JDK 17 · JAR + DEB",
            files = listOf(
                ProjectFile(
                    path = "settings.gradle.kts",
                    language = "kotlin",
                    content = "rootProject.name = \"mi-app-kotlin\"\n"
                ),
                ProjectFile(
                    path = "build.gradle.kts",
                    language = "kotlin",
                    content = """plugins {
    kotlin("jvm") version "2.0.21"
    application
}

group = "com.ejemplo.app"
version = "1.0.0"

repositories {
    mavenCentral()
}

application {
    mainClass.set("com.ejemplo.app.MainKt")
}
"""
                ),
                ProjectFile(
                    path = "src/main/kotlin/com/ejemplo/app/Main.kt",
                    language = "kotlin",
                    content = """package com.ejemplo.app

fun main() {
    println("Hola desde Gradle Studio en Kotlin!")
    val tareas = listOf("compileKotlin", "test", "jar", "packageDeb")
    println("Tareas listas: " + tareas.joinToString(", "))
}
"""
                )
            )
        ),
        ProjectTemplate(
            id = "android-apk",
            name = "App Android Kotlin",
            subtitle = "AGP 8.7 · Compose · APK Debug",
            files = listOf(
                ProjectFile(
                    path = "settings.gradle.kts",
                    language = "kotlin",
                    content = "rootProject.name = \"mi-app-android\"\ninclude(\":app\")\n"
                ),
                ProjectFile(
                    path = "app/build.gradle.kts",
                    language = "kotlin",
                    content = """plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.ejemplo.android"
    compileSdk = 35
    defaultConfig {
        applicationId = "com.ejemplo.android"
        minSdk = 26
        targetSdk = 35
        versionCode = 1
        versionName = "1.0.0"
    }
}
"""
                ),
                ProjectFile(
                    path = "app/src/main/AndroidManifest.xml",
                    language = "xml",
                    content = """<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <application android:label="MiAppAndroid">
        <activity android:name=".MainActivity" android:exported="true">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity>
    </application>
</manifest>
"""
                ),
                ProjectFile(
                    path = "app/src/main/kotlin/com/ejemplo/android/MainActivity.kt",
                    language = "kotlin",
                    content = """package com.ejemplo.android

class MainActivity {
    fun renderText(): String = "Aplicación Android compilada desde Kotlin"
}
"""
                )
            )
        )
    )
}
