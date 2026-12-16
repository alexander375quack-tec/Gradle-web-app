package com.gradlestudio.kmp

import com.gradlestudio.kmp.model.ProjectFile
import kotlin.test.Test
import kotlin.test.assertEquals

class GradleEngineTest {
    @Test
    fun verifiesProjectModel() {
        val file = ProjectFile(
            "settings.gradle.kts",
            "rootProject.name = \"mi-app-kotlin\"",
            "kotlin"
        )
        assertEquals("settings.gradle.kts", file.path)
        assertEquals("kotlin", file.language)
    }
}
