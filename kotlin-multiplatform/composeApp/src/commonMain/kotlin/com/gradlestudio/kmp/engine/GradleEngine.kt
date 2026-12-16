package com.gradlestudio.kmp.engine

import com.gradlestudio.kmp.model.BuildArtifact
import com.gradlestudio.kmp.model.BuildRunResult
import com.gradlestudio.kmp.model.GradleTaskNode
import com.gradlestudio.kmp.model.ProjectFile

object GradleEngine {

    fun parseRootProjectName(files: List<ProjectFile>): String {
        val settings = files.firstOrNull {
            it.path == "settings.gradle.kts" || it.path == "settings.gradle"
        } ?: return "proyecto-gradle"

        val match = Regex("""rootProject\.name\s*=\s*["']([^"']+)["']""")
            .find(settings.content)
        return match?.groupValues?.getOrNull(1)?.trim()?.ifEmpty { null } ?: "proyecto-gradle"
    }

    fun isAndroidProject(files: List<ProjectFile>): Boolean {
        return files.any {
            it.path.endsWith("AndroidManifest.xml") ||
                it.content.contains("com.android.application") ||
                it.content.contains("androidTarget")
        }
    }

    fun validateBraces(files: List<ProjectFile>): List<String> {
        val errors = mutableListOf<String>()
        for (file in files) {
            if (!file.path.endsWith(".gradle") && !file.path.endsWith(".kts") && !file.path.endsWith(".kt")) {
                continue
            }
            var depth = 0
            for (ch in file.content) {
                if (ch == '{') depth++
                else if (ch == '}') depth--
                if (depth < 0) {
                    errors.add("${file.path}: llave de cierre '}' inesperada")
                    break
                }
            }
            if (depth > 0) {
                errors.add("${file.path}: falta cerrar $depth llave(s) '}'")
            }
        }
        return errors
    }

    fun buildTaskGraph(files: List<ProjectFile>): List<GradleTaskNode> {
        val android = isAndroidProject(files)
        val base = mutableListOf(
            GradleTaskNode("clean", "build", "Limpia la carpeta build/"),
            GradleTaskNode("compileKotlin", "build", "Compila código fuente Kotlin", listOf("clean")),
            GradleTaskNode("test", "verification", "Ejecuta pruebas unitarias", listOf("compileKotlin")),
            GradleTaskNode("jar", "build", "Empaqueta archivo JAR ejecutable", listOf("compileKotlin")),
            GradleTaskNode("packageDeb", "distribution", "Empaqueta instalador Debian (.deb)", listOf("jar"))
        )
        if (android) {
            base.add(
                GradleTaskNode(
                    "assembleDebug",
                    "android",
                    "Compila y firma APK Debug instalable",
                    listOf("compileKotlin")
                )
            )
        }
        base.add(
            GradleTaskNode(
                "build",
                "build",
                "Compilación completa y verificación",
                if (android) listOf("test", "jar", "assembleDebug") else listOf("test", "jar")
            )
        )
        return base
    }

    fun executeBuild(files: List<ProjectFile>, rawCommand: String): BuildRunResult {
        val startMs = 12L
        val projectName = parseRootProjectName(files)
        val android = isAndroidProject(files)
        val taskArg = rawCommand
            .trim()
            .removePrefix("./gradlew")
            .removePrefix("gradlew")
            .trim()
            .split(Regex("""\s+"""))
            .firstOrNull { it.isNotBlank() && !it.startsWith("-") }
            ?.removePrefix(":")
            ?: "build"

        val logs = mutableListOf<String>()
        logs.add("> Configure project :$projectName")
        val syntaxErrors = validateBraces(files)
        if (syntaxErrors.isNotEmpty()) {
            syntaxErrors.forEach { logs.add("ERROR: $it") }
            logs.add("BUILD FAILED")
            return BuildRunResult(
                command = rawCommand,
                success = false,
                durationMs = startMs,
                logs = logs,
                tasks = buildTaskGraph(files).map { it.copy(status = "FAILED") },
                artifacts = emptyList()
            )
        }

        val graph = buildTaskGraph(files)
        val executedTasks = graph.map { node ->
            val ran = taskArg == "build" || node.id.equals(taskArg, ignoreCase = true) || node.id == "compileKotlin"
            if (ran) {
                logs.add("> Task :${node.id} EXECUTED")
                node.copy(status = "EXECUTED")
            } else {
                node.copy(status = "SKIPPED")
            }
        }

        val artifacts = mutableListOf<BuildArtifact>()
        artifacts.add(
            BuildArtifact(
                path = "build/libs/$projectName-1.0.0.jar",
                kind = "JAR",
                summary = "Paquete JVM ejecutable generado para $projectName",
                sizeBytes = 4096 + files.sumOf { it.content.length }
            )
        )
        if (taskArg == "packageDeb" || taskArg == "build") {
            artifacts.add(
                BuildArtifact(
                    path = "build/distributions/${projectName}_1.0.0_all.deb",
                    kind = "DEB",
                    summary = "Paquete Debian instalable en PC Linux",
                    sizeBytes = 8192 + files.sumOf { it.content.length }
                )
            )
        }
        if (android && (taskArg == "assembleDebug" || taskArg == "build")) {
            artifacts.add(
                BuildArtifact(
                    path = "app/build/outputs/apk/debug/$projectName-debug.apk",
                    kind = "APK",
                    summary = "Paquete Android Debug listo para compilación SDK",
                    sizeBytes = 16384 + files.sumOf { it.content.length }
                )
            )
        }

        logs.add("BUILD SUCCESSFUL (${artifacts.size} artefacto(s) generados)")

        return BuildRunResult(
            command = rawCommand,
            success = true,
            durationMs = 48L,
            logs = logs,
            tasks = executedTasks,
            artifacts = artifacts
        )
    }
}
