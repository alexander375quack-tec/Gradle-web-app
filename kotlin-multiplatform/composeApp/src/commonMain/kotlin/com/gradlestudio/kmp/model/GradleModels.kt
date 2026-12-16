package com.gradlestudio.kmp.model

enum class WorkspaceTab(val label: String) {
    EDITOR("Editor"),
    DAG("Tareas"),
    ARTIFACTS("Artefactos"),
    EMULATOR("Emulador")
}

data class ProjectFile(
    val path: String,
    val content: String,
    val language: String
)

data class ProjectTemplate(
    val id: String,
    val name: String,
    val subtitle: String,
    val files: List<ProjectFile>
)

data class GradleTaskNode(
    val id: String,
    val group: String,
    val description: String,
    val dependsOn: List<String> = emptyList(),
    val status: String = "READY"
)

data class BuildArtifact(
    val path: String,
    val kind: String,
    val summary: String,
    val sizeBytes: Int
)

data class BuildRunResult(
    val command: String,
    val success: Boolean,
    val durationMs: Long,
    val logs: List<String>,
    val tasks: List<GradleTaskNode>,
    val artifacts: List<BuildArtifact>
)
