package com.gradlestudio.kmp.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.gradlestudio.kmp.engine.GradleEngine
import com.gradlestudio.kmp.model.BuildRunResult
import com.gradlestudio.kmp.model.ProjectFile
import com.gradlestudio.kmp.model.WorkspaceTab
import com.gradlestudio.kmp.templates.DefaultTemplates

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun GradleStudioApp(platformLabel: String = "Kotlin Multiplatform") {
    var darkMode by remember { mutableStateOf(true) }
    var activeTab by remember { mutableStateOf(WorkspaceTab.EDITOR) }
    var activeTemplateIndex by remember { mutableStateOf(0) }
    var files by remember {
        mutableStateOf(DefaultTemplates.all[0].files)
    }
    var selectedPath by remember {
        mutableStateOf(DefaultTemplates.all[0].files.first().path)
    }
    var commandInput by remember { mutableStateOf("./gradlew build") }
    var lastBuild by remember {
        mutableStateOf<BuildRunResult>(
            GradleEngine.executeBuild(DefaultTemplates.all[0].files, "./gradlew build")
        )
    }

    val colorScheme = if (darkMode) {
        darkColorScheme(
            primary = Color(0xFF10B981),
            background = Color(0xFF020617),
            surface = Color(0xFF0F172A)
        )
    } else {
        lightColorScheme(
            primary = Color(0xFF059669),
            background = Color(0xFFF8FAFC),
            surface = Color.White
        )
    }

    val currentFile = files.firstOrNull { it.path == selectedPath } ?: files.firstOrNull()

    fun switchTemplate(index: Int) {
        val tpl = DefaultTemplates.all[index]
        activeTemplateIndex = index
        files = tpl.files
        selectedPath = tpl.files.firstOrNull()?.path.orEmpty()
        lastBuild = GradleEngine.executeBuild(tpl.files, commandInput)
    }

    MaterialTheme(colorScheme = colorScheme) {
        Scaffold(
            topBar = {
                TopAppBar(
                    title = {
                        Column {
                            Text(
                                text = "Gradle Studio KMP",
                                fontWeight = FontWeight.Bold,
                                fontSize = 16.sp
                            )
                            Text(
                                text = "${GradleEngine.parseRootProjectName(files)} · $platformLabel",
                                fontSize = 11.sp,
                                color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.7f)
                            )
                        }
                    },
                    actions = {
                        OutlinedButton(
                            onClick = { darkMode = !darkMode },
                            modifier = Modifier.padding(end = 6.dp)
                        ) {
                            Text(if (darkMode) "Claro" else "Oscuro", fontSize = 12.sp)
                        }
                        Button(
                            onClick = { lastBuild = GradleEngine.executeBuild(files, commandInput) },
                            modifier = Modifier.padding(end = 8.dp)
                        ) {
                            Text("Compilar", fontSize = 12.sp)
                        }
                    }
                )
            },
            bottomBar = {
                NavigationBar {
                    WorkspaceTab.entries.forEach { tab ->
                        NavigationBarItem(
                            selected = activeTab == tab,
                            onClick = { activeTab = tab },
                            icon = {
                                Text(
                                    text = tab.label.take(3).uppercase(),
                                    fontSize = 10.sp,
                                    fontWeight = FontWeight.Bold
                                )
                            },
                            label = { Text(tab.label, fontSize = 11.sp) }
                        )
                    }
                }
            }
        ) { innerPadding ->
            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(innerPadding)
                    .padding(12.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    DefaultTemplates.all.forEachIndexed { idx, tpl ->
                        val selected = idx == activeTemplateIndex
                        Surface(
                            shape = RoundedCornerShape(8.dp),
                            color = if (selected) {
                                MaterialTheme.colorScheme.primary.copy(alpha = 0.2f)
                            } else {
                                MaterialTheme.colorScheme.surface
                            },
                            modifier = Modifier.clickable { switchTemplate(idx) }
                        ) {
                            Column(modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp)) {
                                Text(tpl.name, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                                Text(
                                    tpl.subtitle,
                                    fontSize = 10.sp,
                                    color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.65f)
                                )
                            }
                        }
                    }
                }

                when (activeTab) {
                    WorkspaceTab.EDITOR -> {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .horizontalScroll(rememberScrollState()),
                            horizontalArrangement = Arrangement.spacedBy(6.dp)
                        ) {
                            files.forEach { f ->
                                val isSelected = f.path == currentFile?.path
                                Surface(
                                    shape = RoundedCornerShape(6.dp),
                                    color = if (isSelected) {
                                        MaterialTheme.colorScheme.primary
                                    } else {
                                        MaterialTheme.colorScheme.surface
                                    },
                                    modifier = Modifier.clickable { selectedPath = f.path }
                                ) {
                                    Text(
                                        text = f.path.substringAfterLast('/'),
                                        fontSize = 11.sp,
                                        fontFamily = FontFamily.Monospace,
                                        color = if (isSelected) Color.White else MaterialTheme.colorScheme.onSurface,
                                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp)
                                    )
                                }
                            }
                        }

                        if (currentFile != null) {
                            OutlinedTextField(
                                value = currentFile.content,
                                onValueChange = { updated ->
                                    files = files.map { item ->
                                        if (item.path == currentFile.path) item.copy(content = updated) else item
                                    }
                                },
                                label = { Text(currentFile.path, fontFamily = FontFamily.Monospace, fontSize = 11.sp) },
                                textStyle = TextStyle(fontFamily = FontFamily.Monospace, fontSize = 12.sp),
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .weight(1f)
                            )
                        }

                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            OutlinedTextField(
                                value = commandInput,
                                onValueChange = { commandInput = it },
                                singleLine = true,
                                label = { Text("Comando Gradle", fontSize = 11.sp) },
                                textStyle = TextStyle(fontFamily = FontFamily.Monospace, fontSize = 12.sp),
                                modifier = Modifier.weight(1f)
                            )
                            Button(onClick = { lastBuild = GradleEngine.executeBuild(files, commandInput) }) {
                                Text("Ejecutar")
                            }
                        }

                        Card(
                            colors = CardDefaults.cardColors(containerColor = Color(0xFF090D16)),
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(130.dp)
                        ) {
                            LazyColumn(modifier = Modifier.padding(10.dp)) {
                                items(lastBuild.logs) { line ->
                                    Text(
                                        text = line,
                                        color = if (line.startsWith("ERROR") || line.contains("FAILED")) {
                                            Color(0xFFFCA5A5)
                                        } else {
                                            Color(0xFF6EE7B7)
                                        },
                                        fontFamily = FontFamily.Monospace,
                                        fontSize = 11.sp
                                    )
                                }
                            }
                        }
                    }

                    WorkspaceTab.DAG -> {
                        LazyColumn(
                            modifier = Modifier.fillMaxSize(),
                            verticalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            items(lastBuild.tasks) { task ->
                                Card(modifier = Modifier.fillMaxWidth()) {
                                    Row(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .padding(12.dp),
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                        verticalAlignment = Alignment.CenterVertically
                                    ) {
                                        Column(modifier = Modifier.weight(1f)) {
                                            Text(
                                                text = ":${task.id}",
                                                fontFamily = FontFamily.Monospace,
                                                fontWeight = FontWeight.Bold,
                                                fontSize = 13.sp
                                            )
                                            Text(task.description, fontSize = 12.sp)
                                        }
                                        Text(
                                            text = task.status,
                                            fontFamily = FontFamily.Monospace,
                                            fontSize = 11.sp,
                                            color = MaterialTheme.colorScheme.primary
                                        )
                                    }
                                }
                            }
                        }
                    }

                    WorkspaceTab.ARTIFACTS -> {
                        LazyColumn(
                            modifier = Modifier.fillMaxSize(),
                            verticalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            items(lastBuild.artifacts) { art ->
                                Card(modifier = Modifier.fillMaxWidth()) {
                                    Column(modifier = Modifier.padding(12.dp)) {
                                        Text(
                                            text = "${art.kind} · ${art.path}",
                                            fontFamily = FontFamily.Monospace,
                                            fontWeight = FontWeight.SemiBold,
                                            fontSize = 12.sp
                                        )
                                        Spacer(Modifier.height(4.dp))
                                        Text(art.summary, fontSize = 12.sp)
                                        Text(
                                            text = "Tamaño estimado: ${art.sizeBytes} bytes",
                                            fontSize = 11.sp,
                                            color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.65f)
                                        )
                                    }
                                }
                            }
                        }
                    }

                    WorkspaceTab.EMULATOR -> {
                        Box(
                            modifier = Modifier.fillMaxSize(),
                            contentAlignment = Alignment.Center
                        ) {
                            Card(
                                shape = RoundedCornerShape(24.dp),
                                modifier = Modifier
                                    .width(280.dp)
                                    .fillMaxHeight(0.88f)
                            ) {
                                Column(
                                    modifier = Modifier
                                        .fillMaxSize()
                                        .background(Color(0xFF0F172A))
                                        .padding(18.dp),
                                    verticalArrangement = Arrangement.SpaceBetween
                                ) {
                                    Text(
                                        text = "Vista previa Android / PC",
                                        color = Color(0xFF10B981),
                                        fontWeight = FontWeight.Bold,
                                        fontSize = 13.sp
                                    )
                                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                        Text(
                                            text = GradleEngine.parseRootProjectName(files),
                                            color = Color.White,
                                            fontWeight = FontWeight.Bold,
                                            fontSize = 16.sp
                                        )
                                        Text(
                                            text = if (lastBuild.success) {
                                                "Estado: Compilación exitosa (${lastBuild.artifacts.size} artefactos)"
                                            } else {
                                                "Estado: Revisa los errores en consola"
                                            },
                                            color = Color(0xFFCBD5E1),
                                            fontSize = 12.sp
                                        )
                                    }
                                    Button(
                                        onClick = { lastBuild = GradleEngine.executeBuild(files, "./gradlew build") },
                                        modifier = Modifier.fillMaxWidth()
                                    ) {
                                        Text("Recompilar app")
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
