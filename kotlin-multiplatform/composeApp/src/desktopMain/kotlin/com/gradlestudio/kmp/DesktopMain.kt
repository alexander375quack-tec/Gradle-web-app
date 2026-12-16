package com.gradlestudio.kmp

import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Window
import androidx.compose.ui.window.application
import androidx.compose.ui.window.rememberWindowState
import com.gradlestudio.kmp.ui.GradleStudioApp

fun main() = application {
    Window(
        onCloseRequest = ::exitApplication,
        state = rememberWindowState(width = 1180.dp, height = 780.dp),
        title = "Gradle Studio · Kotlin Desktop"
    ) {
        GradleStudioApp(platformLabel = "Desktop PC")
    }
}
