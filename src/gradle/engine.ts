import JSZip from 'jszip';
import { parseGradleProject } from './dslParser';
import {
  compileSources,
  executeUnitTests,
  generateClassDisassembly,
  runMainEntry,
} from './javaKotlinCompiler';
import {
  BuildArtifact,
  BuildRunResult,
  CachedTaskEntry,
  CompiledClassInfo,
  DependencyTreeNode,
  Diagnostic,
  GradleCliFlags,
  GradleTaskNode,
  LogEntry,
  ParsedGradleProject,
  ParsedModule,
  ProjectFile,
  TaskExecutionRecord,
  TestCaseResult,
} from './types';

function fnv1aHash(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export class GradleBuildEngine {
  private buildCache = new Map<string, CachedTaskEntry>();
  private lastWorkspaceHashes = new Map<string, string>();
  private buildDirectoryArtifacts = new Map<string, BuildArtifact[]>();

  public clearCache(): void {
    this.buildCache.clear();
    this.lastWorkspaceHashes.clear();
    this.buildDirectoryArtifacts.clear();
  }

  public getCacheSize(): number {
    return this.buildCache.size;
  }

  public parseProject(files: ProjectFile[]): ParsedGradleProject {
    return parseGradleProject(files);
  }

  public buildTaskGraph(parsed: ParsedGradleProject): GradleTaskNode[] {
    const nodes: GradleTaskNode[] = [];
    const targetModules =
      parsed.modules.filter((m) => m.modulePath !== '').length > 0
        ? parsed.modules.filter((m) => m.modulePath !== '')
        : parsed.modules;

    const addNode = (node: GradleTaskNode) => {
      if (!nodes.some((n) => n.id === node.id)) {
        nodes.push(node);
      }
    };

    for (const mod of targetModules) {
      const prefix = mod.modulePath ? `${mod.modulePath}:` : ':';
      const isAndroid = Boolean(
        mod.androidConfig || mod.plugins.some((p) => p.id.includes('com.android'))
      );
      const isKotlin =
        isAndroid || mod.plugins.some((p) => p.id.includes('kotlin'));
      const isApp =
        Boolean(mod.mainClass) ||
        mod.plugins.some((p) => p.id === 'application' || p.id.includes('spring.boot'));

      addNode({
        id: `${prefix}clean`,
        name: 'clean',
        module: mod.modulePath,
        group: 'Build',
        description: 'Elimina el directorio build/ y limpia salidas previas.',
        dependsOn: [],
        inputs: [],
        outputs: [`${mod.dirPrefix}build/`],
      });

      const projectDepsCompile = mod.dependencies
        .filter((d) => d.projectPath)
        .map((d) => `${d.projectPath}:jar`);

      const compileTaskName = isKotlin ? 'compileKotlin' : 'compileJava';
      addNode({
        id: `${prefix}${compileTaskName}`,
        name: compileTaskName,
        module: mod.modulePath,
        group: 'Build',
        description: isKotlin
          ? 'Compila el código fuente Kotlin y Java principal.'
          : 'Compila el código fuente Java principal usando javac.',
        dependsOn: projectDepsCompile,
        inputs: [`${mod.dirPrefix}src/main/java`, mod.buildFilePath],
        outputs: [`${mod.dirPrefix}build/classes/main/`],
      });

      if (isKotlin) {
        addNode({
          id: `${prefix}compileJava`,
          name: 'compileJava',
          module: mod.modulePath,
          group: 'Build',
          description: 'Compila las fuentes Java del módulo.',
          dependsOn: [`${prefix}compileKotlin`],
          inputs: [`${mod.dirPrefix}src/main/java`],
          outputs: [`${mod.dirPrefix}build/classes/java/main/`],
        });
      }

      addNode({
        id: `${prefix}processResources`,
        name: 'processResources',
        module: mod.modulePath,
        group: 'Build',
        description: 'Copia y procesa los recursos en src/main/resources.',
        dependsOn: [],
        inputs: [`${mod.dirPrefix}src/main/resources`],
        outputs: [`${mod.dirPrefix}build/resources/main/`],
      });

      addNode({
        id: `${prefix}classes`,
        name: 'classes',
        module: mod.modulePath,
        group: 'Build',
        description: 'Ensambla las clases principales y recursos.',
        dependsOn: [`${prefix}${compileTaskName}`, `${prefix}processResources`],
        inputs: [],
        outputs: [],
      });

      addNode({
        id: `${prefix}compileTestJava`,
        name: 'compileTestJava',
        module: mod.modulePath,
        group: 'Verification',
        description: 'Compila los tests unitarios en src/test/java.',
        dependsOn: [`${prefix}classes`],
        inputs: [`${mod.dirPrefix}src/test/java`, mod.buildFilePath],
        outputs: [`${mod.dirPrefix}build/classes/test/`],
      });

      addNode({
        id: `${prefix}testClasses`,
        name: 'testClasses',
        module: mod.modulePath,
        group: 'Verification',
        description: 'Prepara las clases de prueba.',
        dependsOn: [`${prefix}compileTestJava`],
        inputs: [],
        outputs: [],
      });

      addNode({
        id: `${prefix}test`,
        name: 'test',
        module: mod.modulePath,
        group: 'Verification',
        description: 'Ejecuta las pruebas unitarias con JUnit.',
        dependsOn: [`${prefix}testClasses`],
        inputs: [`${mod.dirPrefix}src/test/java`],
        outputs: [`${mod.dirPrefix}build/reports/tests/test/index.html`],
      });

      addNode({
        id: `${prefix}check`,
        name: 'check',
        module: mod.modulePath,
        group: 'Verification',
        description: 'Ejecuta todas las verificaciones y pruebas.',
        dependsOn: [`${prefix}test`],
        inputs: [],
        outputs: [],
      });

      addNode({
        id: `${prefix}jar`,
        name: 'jar',
        module: mod.modulePath,
        group: 'Build',
        description: 'Empaqueta el artefacto JAR con MANIFEST.MF y clases.',
        dependsOn: [`${prefix}classes`],
        inputs: [`${mod.dirPrefix}build/classes/main/`],
        outputs: [`${mod.dirPrefix}build/libs/`],
      });

      if (isAndroid) {
        addNode({
          id: `${prefix}assembleDebug`,
          name: 'assembleDebug',
          module: mod.modulePath,
          group: 'Build',
          description: 'Genera el paquete APK Debug de Android.',
          dependsOn: [`${prefix}classes`],
          inputs: [`${mod.dirPrefix}src/main/AndroidManifest.xml`],
          outputs: [`${mod.dirPrefix}build/outputs/apk/debug/app-debug.apk`],
        });
      }

      addNode({
        id: `${prefix}assemble`,
        name: 'assemble',
        module: mod.modulePath,
        group: 'Build',
        description: 'Ensambla todos los artefactos distribuibles.',
        dependsOn: isAndroid ? [`${prefix}assembleDebug`, `${prefix}jar`] : [`${prefix}jar`],
        inputs: [],
        outputs: [],
      });

      addNode({
        id: `${prefix}build`,
        name: 'build',
        module: mod.modulePath,
        group: 'Build',
        description: 'Compila, verifica pruebas y ensambla el proyecto completo.',
        dependsOn: [`${prefix}assemble`, `${prefix}check`],
        inputs: [],
        outputs: [],
      });

      if (isApp || isAndroid) {
        addNode({
          id: `${prefix}run`,
          name: 'run',
          module: mod.modulePath,
          group: 'Application',
          description: isAndroid
            ? 'Simula el arranque de la Activity principal.'
            : 'Ejecuta la aplicación JVM usando mainClass.',
          dependsOn: [`${prefix}classes`],
          inputs: [],
          outputs: [],
        });
      }

      for (const ct of mod.customTasks) {
        addNode({
          id: `${prefix}${ct.name}`,
          name: ct.name,
          module: mod.modulePath,
          group: 'Custom',
          description: ct.description,
          dependsOn: ct.dependsOn.map((dep) =>
            dep.includes(':') ? dep : `${prefix}${dep}`
          ),
          inputs: [mod.buildFilePath],
          outputs: [],
        });
      }
    }

    // Root aggregate tasks if multi-module
    if (targetModules.length > 1 || targetModules[0]?.modulePath !== '') {
      const aggregate = (name: string, group: GradleTaskNode['group'], desc: string) => {
        const deps = targetModules
          .map((m) => `${m.modulePath}:${name}`)
          .filter((id) => nodes.some((n) => n.id === id));
        if (deps.length > 0) {
          addNode({
            id: `:${name}`,
            name,
            module: '',
            group,
            description: desc,
            dependsOn: deps,
            inputs: [],
            outputs: [],
          });
        }
      };

      aggregate('clean', 'Build', 'Limpia build/ en todos los módulos.');
      aggregate('compileJava', 'Build', 'Compila Java en todos los módulos.');
      aggregate('classes', 'Build', 'Prepara clases en todos los módulos.');
      aggregate('test', 'Verification', 'Ejecuta pruebas en todos los módulos.');
      aggregate('check', 'Verification', 'Verifica todos los módulos.');
      aggregate('jar', 'Build', 'Genera JARs en todos los módulos.');
      aggregate('assemble', 'Build', 'Ensambla artefactos en todos los módulos.');
      aggregate('build', 'Build', 'Compila y prueba todo el proyecto.');
      aggregate('run', 'Application', 'Ejecuta la aplicación principal.');
    }

    // Help / Insight tasks
    addNode({
      id: ':tasks',
      name: 'tasks',
      module: '',
      group: 'Help',
      description: 'Lista todas las tareas disponibles en el proyecto.',
      dependsOn: [],
      inputs: [],
      outputs: [],
    });

    addNode({
      id: ':dependencies',
      name: 'dependencies',
      module: '',
      group: 'Help',
      description: 'Muestra el árbol completo de dependencias declaradas.',
      dependsOn: [],
      inputs: [],
      outputs: [],
    });

    addNode({
      id: ':wrapper',
      name: 'wrapper',
      module: '',
      group: 'Build Setup',
      description: 'Genera o actualiza los archivos de Gradle Wrapper (gradlew, gradlew.bat y gradle-wrapper.properties).',
      dependsOn: [],
      inputs: [],
      outputs: ['gradle/wrapper/gradle-wrapper.properties', 'gradlew', 'gradlew.bat'],
    });

    return nodes;
  }

  public parseCliCommand(
    rawCommand: string,
    defaultFlags: GradleCliFlags
  ): { requestedTasks: string[]; flags: GradleCliFlags; unknownFlags: string[] } {
    const tokens = rawCommand
      .trim()
      .split(/\s+/)
      .filter(Boolean);

    const flags: GradleCliFlags = { ...defaultFlags };
    const requestedTasks: string[] = [];
    const unknownFlags: string[] = [];

    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      if (token === './gradlew' || token === 'gradlew' || token === 'gradle') {
        continue;
      }
      if (token === '--build-cache') flags.buildCache = true;
      else if (token === '--no-build-cache') flags.buildCache = false;
      else if (token === '--rerun-tasks') flags.rerunTasks = true;
      else if (token === '--offline') flags.offline = true;
      else if (token === '--info' || token === '-i') flags.info = true;
      else if (token === '--stacktrace' || token === '-s') flags.stacktrace = true;
      else if (token === '--parallel') flags.parallel = true;
      else if (token === '--continue') flags.continueOnFailure = true;
      else if (token === '--version' || token === '-v') flags.showVersion = true;
      else if (token.startsWith('--gradle-version=')) {
        flags.gradleVersion = token.split('=')[1];
      } else if (token === '--gradle-version' && tokens[i + 1]) {
        flags.gradleVersion = tokens[++i];
      } else if (token.startsWith('--distribution-type=')) {
        const dist = token.split('=')[1];
        if (dist === 'bin' || dist === 'all') flags.distributionType = dist;
      } else if (token === '--distribution-type' && tokens[i + 1]) {
        const dist = tokens[++i];
        if (dist === 'bin' || dist === 'all') flags.distributionType = dist;
      } else if (token.startsWith('-')) unknownFlags.push(token);
      else requestedTasks.push(token);
    }

    if (requestedTasks.length === 0 && !flags.showVersion) {
      requestedTasks.push('build');
    }

    return { requestedTasks, flags, unknownFlags };
  }

  public async executeBuild(
    files: ProjectFile[],
    rawCommand: string,
    defaultFlags: GradleCliFlags
  ): Promise<BuildRunResult> {
    const runStart = performance.now();
    const { requestedTasks, flags, unknownFlags } = this.parseCliCommand(
      rawCommand,
      defaultFlags
    );

    const logs: LogEntry[] = [];
    const diagnostics: Diagnostic[] = [];
    const taskRecords: TaskExecutionRecord[] = [];
    const artifacts: BuildArtifact[] = [];
    const testResults: TestCaseResult[] = [];
    const programOutput: string[] = [];
    const generatedFiles: ProjectFile[] = [];

    const addLog = (level: LogEntry['level'], text: string) => {
      logs.push({
        id: `${logs.length}-${Math.random().toString(36).slice(2, 7)}`,
        level,
        text,
        timestampMs: Math.round(performance.now() - runStart),
      });
    };

    const parsed = this.parseProject(files);

    // Handle `--version` / `-v`
    if (flags.showVersion) {
      const wrapperProps = files.find(
        (f) => f.path === 'gradle/wrapper/gradle-wrapper.properties'
      );
      const distMatch = wrapperProps?.content.match(/gradle-([0-9.]+)-(?:bin|all)\.zip/);
      const activeGradleVer = distMatch?.[1] ?? '8.11.1';
      const activeJava = parsed.modules[0]?.javaVersion ?? 21;
      const dslLabel =
        parsed.modules.some((m) => m.dsl === 'kotlin') ? 'Kotlin 2.0.21' : 'Groovy 3.0.22';

      addLog('OUTPUT', '');
      addLog('OUTPUT', `------------------------------------------------------------`);
      addLog('OUTPUT', `Gradle ${activeGradleVer}`);
      addLog('OUTPUT', `------------------------------------------------------------`);
      addLog('OUTPUT', '');
      addLog('OUTPUT', `Wrapper activo: ${wrapperProps ? 'gradle/wrapper/gradle-wrapper.properties' : 'Integrado (Gradle Studio)'}`);
      addLog('OUTPUT', `DSL / Script:   ${dslLabel}`);
      addLog('OUTPUT', `JVM Toolchain:  Java ${activeJava}`);
      addLog('OUTPUT', `Proyecto raíz:  ${parsed.rootProjectName}`);

      return {
        id: `build-${Date.now()}`,
        command: rawCommand,
        requestedTasks,
        flags,
        success: true,
        startedAt: Date.now(),
        totalDurationMs: Math.max(4, Math.round(performance.now() - runStart)),
        tasks: [],
        diagnostics: [],
        logs,
        artifacts: [],
        testResults: [],
        programOutput: [],
        dependencyTree: this.buildDependencyTree(parsed),
      };
    }

    addLog('LIFECYCLE', `> Configure project`);

    if (unknownFlags.length > 0) {
      addLog('WARN', `Opciones no reconocidas ignoradas: ${unknownFlags.join(', ')}`);
    }

    diagnostics.push(...parsed.settingsErrors);
    for (const mod of parsed.modules) {
      diagnostics.push(...mod.configErrors);
    }

    // Apply gradle.properties cache flag if not overridden
    if (parsed.properties['org.gradle.caching'] === 'true' && defaultFlags.buildCache) {
      flags.buildCache = true;
    }

    if (flags.info) {
      addLog(
        'INFO',
        `Proyecto raíz '${parsed.rootProjectName}' · Módulos: ${
          parsed.includedModules.length > 0 ? parsed.includedModules.join(', ') : ':root'
        }`
      );
      addLog(
        'INFO',
        `Opciones activas: cache=${flags.buildCache} rerun=${flags.rerunTasks} parallel=${flags.parallel} offline=${flags.offline}`
      );
    }

    const configErrors = diagnostics.filter((d) => d.severity === 'error');
    if (configErrors.length > 0) {
      for (const err of configErrors) {
        addLog('ERROR', `e: ${err.file}:${err.line}:${err.column}: ${err.message}`);
      }
      addLog('ERROR', 'FAILURE: Build failed with an exception.');
      addLog('ERROR', `* What went wrong:\nA problem occurred evaluating project '${parsed.rootProjectName}'.`);
      return {
        id: `build-${Date.now()}`,
        command: rawCommand,
        requestedTasks,
        flags,
        success: false,
        startedAt: Date.now(),
        totalDurationMs: Math.max(8, Math.round(performance.now() - runStart)),
        tasks: [],
        diagnostics,
        logs,
        artifacts: [],
        testResults: [],
        programOutput: [],
        dependencyTree: this.buildDependencyTree(parsed),
      };
    }

    const graph = this.buildTaskGraph(parsed);
    const nodeMap = new Map<string, GradleTaskNode>(graph.map((n) => [n.id, n]));

    // Resolve requested task IDs (e.g. "build" -> ":build", ":app:test" -> ":app:test")
    const resolvedTargets: string[] = [];
    for (const req of requestedTasks) {
      const normalized = req.startsWith(':') ? req : `:${req}`;
      if (nodeMap.has(normalized)) {
        resolvedTargets.push(normalized);
      } else {
        // Fallback match by task name
        const matched = graph.find((n) => n.name === req);
        if (matched) {
          resolvedTargets.push(matched.id);
        } else {
          addLog('ERROR', `FAILURE: Task '${req}' not found in root project '${parsed.rootProjectName}'.`);
          return {
            id: `build-${Date.now()}`,
            command: rawCommand,
            requestedTasks,
            flags,
            success: false,
            startedAt: Date.now(),
            totalDurationMs: Math.max(6, Math.round(performance.now() - runStart)),
            tasks: [],
            diagnostics: [
              {
                severity: 'error',
                file: 'build.gradle',
                line: 1,
                column: 1,
                message: `La tarea '${req}' no existe en el proyecto '${parsed.rootProjectName}'. Ejecuta './gradlew tasks' para ver las disponibles.`,
                source: 'gradle',
              },
            ],
            logs,
            artifacts: [],
            testResults: [],
            programOutput: [],
            dependencyTree: this.buildDependencyTree(parsed),
          };
        }
      }
    }

    // Topological execution order with cycle detection
    const executionOrder: GradleTaskNode[] = [];
    const visiting = new Set<string>();
    const visited = new Set<string>();
    let cycleError: string | null = null;

    const visit = (taskId: string) => {
      if (cycleError || visited.has(taskId)) return;
      if (visiting.has(taskId)) {
        cycleError = `Dependencia circular detectada en la tarea '${taskId}'.`;
        return;
      }
      visiting.add(taskId);
      const node = nodeMap.get(taskId);
      if (node) {
        for (const depId of node.dependsOn) {
          if (nodeMap.has(depId)) visit(depId);
        }
        visited.add(taskId);
        executionOrder.push(node);
      }
      visiting.delete(taskId);
    };

    for (const targetId of resolvedTargets) {
      visit(targetId);
    }

    if (cycleError) {
      addLog('ERROR', `FAILURE: ${cycleError}`);
      return {
        id: `build-${Date.now()}`,
        command: rawCommand,
        requestedTasks,
        flags,
        success: false,
        startedAt: Date.now(),
        totalDurationMs: Math.max(5, Math.round(performance.now() - runStart)),
        tasks: [],
        diagnostics: [
          {
            severity: 'error',
            file: 'build.gradle',
            line: 1,
            column: 1,
            message: cycleError,
            source: 'gradle',
          },
        ],
        logs,
        artifacts: [],
        testResults: [],
        programOutput: [],
        dependencyTree: this.buildDependencyTree(parsed),
      };
    }

    // Per-module compiled state during this build
    const compiledByModule = new Map<string, CompiledClassInfo[]>();
    let buildFailed = false;
    const dependencyTree = this.buildDependencyTree(parsed);

    for (const task of executionOrder) {
      if (buildFailed && !flags.continueOnFailure) {
        taskRecords.push({
          taskId: task.id,
          name: task.name,
          module: task.module,
          group: task.group,
          outcome: 'SKIPPED',
          durationMs: 0,
          startOffsetMs: Math.round(performance.now() - runStart),
          cacheKey: '-',
          reason: 'Omitida por fallo previo',
          dependsOn: task.dependsOn,
        });
        continue;
      }

      const taskStart = performance.now();
      const startOffsetMs = Math.round(taskStart - runStart);
      const mod =
        parsed.modules.find((m) => m.modulePath === task.module) ?? parsed.modules[0];

      // Compute deterministic input hash
      const modFiles = files.filter((f) =>
        task.module ? f.path.startsWith(mod.dirPrefix) : true
      );
      const inputFingerprint = JSON.stringify({
        taskId: task.id,
        files: modFiles.map((f) => `${f.path}:${fnv1aHash(f.content)}`),
        javaVersion: mod?.javaVersion,
        deps: mod?.dependencies.map((d) => d.raw),
      });
      const cacheKey = fnv1aHash(inputFingerprint);

      // Handle :clean
      if (task.name === 'clean') {
        this.buildDirectoryArtifacts.delete(task.module);
        // Wipe workspace up-to-date tracking for this module so next run executes or hits FROM-CACHE
        for (const key of [...this.lastWorkspaceHashes.keys()]) {
          if (key.startsWith(`${task.module}:`)) {
            this.lastWorkspaceHashes.delete(key);
          }
        }
        const dur = Math.max(4, Math.round(performance.now() - taskStart));
        addLog('LIFECYCLE', `> Task ${task.id}`);
        if (flags.info) addLog('INFO', `Eliminado directorio ${mod?.dirPrefix ?? ''}build/`);
        taskRecords.push({
          taskId: task.id,
          name: task.name,
          module: task.module,
          group: task.group,
          outcome: 'EXECUTED',
          durationMs: dur,
          startOffsetMs,
          cacheKey,
          reason: 'Limpieza de artefactos y estado local',
          dependsOn: task.dependsOn,
        });
        continue;
      }

      // Handle :tasks
      if (task.name === 'tasks') {
        addLog('LIFECYCLE', `> Task ${task.id}`);
        addLog('OUTPUT', `------------------------------------------------------------`);
        addLog('OUTPUT', `Tasks runnable from root project '${parsed.rootProjectName}'`);
        addLog('OUTPUT', `------------------------------------------------------------`);
        for (const group of ['Application', 'Build', 'Verification', 'Help', 'Custom'] as const) {
          const groupTasks = graph.filter((g) => g.group === group);
          if (groupTasks.length === 0) continue;
          addLog('OUTPUT', `\n${group} tasks`);
          for (const gt of groupTasks) {
            addLog('OUTPUT', `  ${gt.id.padEnd(28, ' ')} - ${gt.description}`);
          }
        }
        taskRecords.push({
          taskId: task.id,
          name: task.name,
          module: task.module,
          group: task.group,
          outcome: 'EXECUTED',
          durationMs: 6,
          startOffsetMs,
          cacheKey,
          reason: 'Listado de tareas',
          dependsOn: task.dependsOn,
        });
        continue;
      }

      // Handle :dependencies
      if (task.name === 'dependencies') {
        addLog('LIFECYCLE', `> Task ${task.id}`);
        for (const rootNode of dependencyTree) {
          addLog('OUTPUT', `${rootNode.label}`);
          for (const scopeNode of rootNode.children) {
            addLog('OUTPUT', `+--- ${scopeNode.label}`);
            for (const depNode of scopeNode.children) {
              addLog('OUTPUT', `|    +--- ${depNode.label}`);
            }
          }
        }
        taskRecords.push({
          taskId: task.id,
          name: task.name,
          module: task.module,
          group: task.group,
          outcome: 'EXECUTED',
          durationMs: 8,
          startOffsetMs,
          cacheKey,
          reason: 'Resolución del grafo de dependencias',
          dependsOn: task.dependsOn,
        });
        continue;
      }

      // Handle :wrapper
      if (task.name === 'wrapper') {
        const gradleVer = flags.gradleVersion ?? '8.11.1';
        const distType = flags.distributionType ?? 'bin';
        const wrapperPropsContent = `distributionBase=GRADLE_USER_HOME
distributionPath=wrapper/dists
distributionUrl=https\\://services.gradle.org/distributions/gradle-${gradleVer}-${distType}.zip
networkTimeout=10000
validateDistributionUrl=true
zipStoreBase=GRADLE_USER_HOME
zipStorePath=wrapper/dists
`;
        const gradlewSh = `#!/bin/sh
# Gradle Wrapper (${parsed.rootProjectName}) -> Gradle ${gradleVer}
if [ -f "gradle/wrapper/gradle-wrapper.jar" ]; then
  exec java -Xmx64m -Xms64m -jar "gradle/wrapper/gradle-wrapper.jar" "$@"
elif command -v gradle >/dev/null 2>&1; then
  exec gradle "$@"
else
  echo "Error: No se encontró gradle-wrapper.jar ni 'gradle' en PATH. Ejecuta 'gradle wrapper' para descargar el JAR del wrapper." >&2
  exit 1
fi
`;
        const gradlewBat = `@rem Gradle Wrapper (${parsed.rootProjectName}) -> Gradle ${gradleVer}
@echo off
if exist "gradle\\wrapper\\gradle-wrapper.jar" (
  java -Xmx64m -Xms64m -jar "gradle\\wrapper\\gradle-wrapper.jar" %*
) else (
  gradle %*
)
`;
        generatedFiles.push(
          {
            path: 'gradle/wrapper/gradle-wrapper.properties',
            language: 'properties',
            content: wrapperPropsContent,
          },
          {
            path: 'gradlew',
            language: 'text',
            content: gradlewSh,
          },
          {
            path: 'gradlew.bat',
            language: 'text',
            content: gradlewBat,
          }
        );

        addLog('LIFECYCLE', `> Task ${task.id}`);
        addLog('OUTPUT', `Gradle Wrapper configurado para Gradle ${gradleVer} (${distType}).`);
        addLog('OUTPUT', `Actualizados: gradle/wrapper/gradle-wrapper.properties, gradlew, gradlew.bat`);

        taskRecords.push({
          taskId: task.id,
          name: task.name,
          module: task.module,
          group: task.group,
          outcome: 'EXECUTED',
          durationMs: 11,
          startOffsetMs,
          cacheKey,
          reason: `Wrapper actualizado a Gradle ${gradleVer}-${distType}`,
          dependsOn: task.dependsOn,
        });
        continue;
      }

      // Check Incremental UP-TO-DATE / Build Cache FROM-CACHE
      const cacheable = [
        'compileJava',
        'compileKotlin',
        'processResources',
        'compileTestJava',
        'test',
        'jar',
        'assembleDebug',
      ].includes(task.name);

      if (cacheable && !flags.rerunTasks) {
        const lastKey = this.lastWorkspaceHashes.get(task.id);
        const hasOutputs = this.buildDirectoryArtifacts.has(`${task.id}`);
        if (lastKey === cacheKey && hasOutputs) {
          const cachedOutputs = this.buildDirectoryArtifacts.get(task.id) ?? [];
          artifacts.push(...cachedOutputs);
          const cachedEntry = this.buildCache.get(cacheKey);
          if (cachedEntry) {
            if (cachedEntry.compiledClasses.length > 0) {
              const existing = compiledByModule.get(task.module) ?? [];
              compiledByModule.set(task.module, [...existing, ...cachedEntry.compiledClasses]);
            }
            if (cachedEntry.testResults.length > 0) {
              testResults.push(...cachedEntry.testResults);
            }
          }

          addLog('LIFECYCLE', `> Task ${task.id} UP-TO-DATE`);
          if (flags.info) addLog('INFO', `Task ${task.id} is up-to-date (hash ${cacheKey}).`);
          taskRecords.push({
            taskId: task.id,
            name: task.name,
            module: task.module,
            group: task.group,
            outcome: 'UP-TO-DATE',
            durationMs: 2,
            startOffsetMs,
            cacheKey,
            reason: 'Entradas y salidas sin cambios desde la última compilación',
            dependsOn: task.dependsOn,
          });
          continue;
        }

        if (flags.buildCache && this.buildCache.has(cacheKey)) {
          const cached = this.buildCache.get(cacheKey)!;
          artifacts.push(...cached.artifacts);
          this.buildDirectoryArtifacts.set(task.id, cached.artifacts);
          this.lastWorkspaceHashes.set(task.id, cacheKey);
          if (cached.compiledClasses.length > 0) {
            const existing = compiledByModule.get(task.module) ?? [];
            compiledByModule.set(task.module, [...existing, ...cached.compiledClasses]);
          }
          if (cached.testResults.length > 0) {
            testResults.push(...cached.testResults);
          }

          addLog('LIFECYCLE', `> Task ${task.id} FROM-CACHE`);
          if (flags.info) addLog('INFO', `Restaurado desde Build Cache local (clave ${cacheKey}).`);
          taskRecords.push({
            taskId: task.id,
            name: task.name,
            module: task.module,
            group: task.group,
            outcome: 'FROM-CACHE',
            durationMs: 4,
            startOffsetMs,
            cacheKey,
            reason: `Recuperado desde caché de Gradle (${cacheKey})`,
            dependsOn: task.dependsOn,
          });
          continue;
        }
      }

      // Execute task logic
      if (task.name === 'compileJava' || task.name === 'compileKotlin') {
        const srcPrefix = `${mod.dirPrefix}src/main/`;
        const mainSources = files.filter(
          (f) =>
            f.path.startsWith(srcPrefix) &&
            (task.name === 'compileKotlin'
              ? f.path.endsWith('.kt') || f.path.endsWith('.java')
              : f.path.endsWith('.java'))
        );

        if (mainSources.length === 0) {
          addLog('LIFECYCLE', `> Task ${task.id} NO-SOURCE`);
          taskRecords.push({
            taskId: task.id,
            name: task.name,
            module: task.module,
            group: task.group,
            outcome: 'NO-SOURCE',
            durationMs: 1,
            startOffsetMs,
            cacheKey,
            reason: 'Sin archivos fuente en src/main',
            dependsOn: task.dependsOn,
          });
          continue;
        }

        // Gather upstream compiled classes from project(':...') dependencies
        const upstreamClasses: CompiledClassInfo[] = [];
        for (const dep of mod.dependencies) {
          if (dep.projectPath) {
            upstreamClasses.push(...(compiledByModule.get(dep.projectPath) ?? []));
          }
        }

        const compiled = compileSources(
          mainSources,
          task.module,
          mod.javaVersion,
          mod.dependencies,
          upstreamClasses,
          false
        );

        diagnostics.push(...compiled.diagnostics);
        const errors = compiled.diagnostics.filter((d) => d.severity === 'error');

        if (errors.length > 0) {
          buildFailed = true;
          addLog('LIFECYCLE', `> Task ${task.id} FAILED`);
          for (const err of errors) {
            addLog('ERROR', `e: ${err.file}:${err.line}:${err.column}: ${err.message}`);
          }
          taskRecords.push({
            taskId: task.id,
            name: task.name,
            module: task.module,
            group: task.group,
            outcome: 'FAILED',
            durationMs: Math.max(8, Math.round(performance.now() - taskStart)),
            startOffsetMs,
            cacheKey,
            reason: `${errors.length} error(es) de compilación`,
            dependsOn: task.dependsOn,
          });
          continue;
        }

        const taskArtifacts: BuildArtifact[] = compiled.classes.map((cls) => {
          const disasm = generateClassDisassembly(cls);
          const relClassPath = `${mod.dirPrefix}build/classes/${
            task.name === 'compileKotlin' ? 'kotlin' : 'java'
          }/main/${cls.fqcn.replace(/\./g, '/')}.class`;
          return {
            path: relClassPath,
            kind: 'class',
            sizeBytes: new Blob([disasm]).size + 128,
            content: disasm,
          };
        });

        compiledByModule.set(task.module, compiled.classes);
        artifacts.push(...taskArtifacts);
        this.buildDirectoryArtifacts.set(task.id, taskArtifacts);
        this.lastWorkspaceHashes.set(task.id, cacheKey);
        this.buildCache.set(cacheKey, {
          cacheKey,
          artifacts: taskArtifacts,
          testResults: [],
          compiledClasses: compiled.classes,
          timestamp: Date.now(),
        });

        addLog('LIFECYCLE', `> Task ${task.id}`);
        if (flags.info) {
          addLog(
            'INFO',
            `Compiladas ${compiled.classes.length} clase(s) con objetivo Java ${mod.javaVersion}.`
          );
        }
        taskRecords.push({
          taskId: task.id,
          name: task.name,
          module: task.module,
          group: task.group,
          outcome: 'EXECUTED',
          durationMs: Math.max(14, Math.round(performance.now() - taskStart)),
          startOffsetMs,
          cacheKey,
          reason: `${compiled.classes.length} clase(s) compilada(s)`,
          dependsOn: task.dependsOn,
        });
        continue;
      }

      if (task.name === 'processResources') {
        const resPrefix = `${mod.dirPrefix}src/main/resources/`;
        const resFiles = files.filter((f) => f.path.startsWith(resPrefix));
        if (resFiles.length === 0) {
          addLog('LIFECYCLE', `> Task ${task.id} NO-SOURCE`);
          taskRecords.push({
            taskId: task.id,
            name: task.name,
            module: task.module,
            group: task.group,
            outcome: 'NO-SOURCE',
            durationMs: 1,
            startOffsetMs,
            cacheKey,
            reason: 'Sin archivos en src/main/resources',
            dependsOn: task.dependsOn,
          });
          continue;
        }

        const resArtifacts: BuildArtifact[] = resFiles.map((f) => ({
          path: `${mod.dirPrefix}build/resources/main/${f.path.slice(resPrefix.length)}`,
          kind: 'resource',
          sizeBytes: new Blob([f.content]).size,
          content: f.content,
        }));
        artifacts.push(...resArtifacts);
        this.buildDirectoryArtifacts.set(task.id, resArtifacts);
        this.lastWorkspaceHashes.set(task.id, cacheKey);

        addLog('LIFECYCLE', `> Task ${task.id}`);
        taskRecords.push({
          taskId: task.id,
          name: task.name,
          module: task.module,
          group: task.group,
          outcome: 'EXECUTED',
          durationMs: 6,
          startOffsetMs,
          cacheKey,
          reason: `${resArtifacts.length} recurso(s) procesado(s)`,
          dependsOn: task.dependsOn,
        });
        continue;
      }

      if (task.name === 'compileTestJava') {
        const testPrefix = `${mod.dirPrefix}src/test/`;
        const testSources = files.filter(
          (f) => f.path.startsWith(testPrefix) && (f.path.endsWith('.java') || f.path.endsWith('.kt'))
        );

        if (testSources.length === 0) {
          addLog('LIFECYCLE', `> Task ${task.id} NO-SOURCE`);
          taskRecords.push({
            taskId: task.id,
            name: task.name,
            module: task.module,
            group: task.group,
            outcome: 'NO-SOURCE',
            durationMs: 1,
            startOffsetMs,
            cacheKey,
            reason: 'Sin archivos de prueba en src/test',
            dependsOn: task.dependsOn,
          });
          continue;
        }

        const mainClasses = compiledByModule.get(task.module) ?? [];
        const upstreamClasses: CompiledClassInfo[] = [...mainClasses];
        for (const dep of mod.dependencies) {
          if (dep.projectPath) {
            upstreamClasses.push(...(compiledByModule.get(dep.projectPath) ?? []));
          }
        }

        const compiled = compileSources(
          testSources,
          task.module,
          mod.javaVersion,
          mod.dependencies,
          upstreamClasses,
          true
        );

        diagnostics.push(...compiled.diagnostics);
        const errors = compiled.diagnostics.filter((d) => d.severity === 'error');
        if (errors.length > 0) {
          buildFailed = true;
          addLog('LIFECYCLE', `> Task ${task.id} FAILED`);
          for (const err of errors) {
            addLog('ERROR', `e: ${err.file}:${err.line}:${err.column}: ${err.message}`);
          }
          taskRecords.push({
            taskId: task.id,
            name: task.name,
            module: task.module,
            group: task.group,
            outcome: 'FAILED',
            durationMs: 9,
            startOffsetMs,
            cacheKey,
            reason: `${errors.length} error(es) en pruebas`,
            dependsOn: task.dependsOn,
          });
          continue;
        }

        const testArtifacts: BuildArtifact[] = compiled.classes.map((cls) => ({
          path: `${mod.dirPrefix}build/classes/test/${cls.fqcn.replace(/\./g, '/')}.class`,
          kind: 'class',
          sizeBytes: 256,
          content: generateClassDisassembly(cls),
        }));

        compiledByModule.set(`${task.module}:test`, compiled.classes);
        artifacts.push(...testArtifacts);
        this.buildDirectoryArtifacts.set(task.id, testArtifacts);
        this.lastWorkspaceHashes.set(task.id, cacheKey);
        this.buildCache.set(cacheKey, {
          cacheKey,
          artifacts: testArtifacts,
          testResults: [],
          compiledClasses: compiled.classes,
          timestamp: Date.now(),
        });

        addLog('LIFECYCLE', `> Task ${task.id}`);
        taskRecords.push({
          taskId: task.id,
          name: task.name,
          module: task.module,
          group: task.group,
          outcome: 'EXECUTED',
          durationMs: 12,
          startOffsetMs,
          cacheKey,
          reason: `${compiled.classes.length} clase(s) de test compilada(s)`,
          dependsOn: task.dependsOn,
        });
        continue;
      }

      if (task.name === 'test') {
        const testClasses = compiledByModule.get(`${task.module}:test`) ?? [];
        if (testClasses.length === 0) {
          addLog('LIFECYCLE', `> Task ${task.id} NO-SOURCE`);
          taskRecords.push({
            taskId: task.id,
            name: task.name,
            module: task.module,
            group: task.group,
            outcome: 'NO-SOURCE',
            durationMs: 1,
            startOffsetMs,
            cacheKey,
            reason: 'No hay clases de test compiladas',
            dependsOn: task.dependsOn,
          });
          continue;
        }

        const allAvailableMain = [
          ...(compiledByModule.get(task.module) ?? []),
          ...mod.dependencies
            .filter((d) => d.projectPath)
            .flatMap((d) => compiledByModule.get(d.projectPath!) ?? []),
        ];

        const results = executeUnitTests(allAvailableMain, testClasses, task.module);
        testResults.push(...results);

        const failedTests = results.filter((r) => r.status === 'FAILED');
        const reportContent = `JUnit Test Report (${task.module || ':root'})
Total: ${results.length} | Passed: ${results.length - failedTests.length} | Failed: ${failedTests.length}
------------------------------------------------------------
${results
  .map(
    (r) =>
      `[${r.status}] ${r.className}#${r.methodName} (${r.durationMs}ms)${
        r.message ? ` -> ${r.message}` : ''
      }`
  )
  .join('\n')}
`;

        const reportArtifact: BuildArtifact = {
          path: `${mod.dirPrefix}build/reports/tests/test/summary.txt`,
          kind: 'report',
          sizeBytes: new Blob([reportContent]).size,
          content: reportContent,
        };
        artifacts.push(reportArtifact);

        if (failedTests.length > 0) {
          buildFailed = true;
          addLog('LIFECYCLE', `> Task ${task.id} FAILED`);
          for (const ft of failedTests) {
            diagnostics.push({
              severity: 'error',
              file: `${mod.dirPrefix}src/test`,
              line: 1,
              column: 1,
              message: `Test fallido ${ft.className}.${ft.methodName}: ${ft.message}`,
              source: 'test',
            });
            addLog('ERROR', `${ft.className} > ${ft.methodName}() FAILED: ${ft.message}`);
          }
          taskRecords.push({
            taskId: task.id,
            name: task.name,
            module: task.module,
            group: task.group,
            outcome: 'FAILED',
            durationMs: 18,
            startOffsetMs,
            cacheKey,
            reason: `${failedTests.length} de ${results.length} pruebas fallaron`,
            dependsOn: task.dependsOn,
          });
          continue;
        }

        this.buildDirectoryArtifacts.set(task.id, [reportArtifact]);
        this.lastWorkspaceHashes.set(task.id, cacheKey);
        this.buildCache.set(cacheKey, {
          cacheKey,
          artifacts: [reportArtifact],
          testResults: results,
          compiledClasses: [],
          timestamp: Date.now(),
        });

        addLog('LIFECYCLE', `> Task ${task.id}`);
        if (flags.info) {
          addLog('INFO', `${results.length} prueba(s) ejecutada(s), 0 fallos.`);
        }
        taskRecords.push({
          taskId: task.id,
          name: task.name,
          module: task.module,
          group: task.group,
          outcome: 'EXECUTED',
          durationMs: Math.max(15, results.reduce((a, b) => a + b.durationMs, 8)),
          startOffsetMs,
          cacheKey,
          reason: `${results.length} prueba(s) superada(s)`,
          dependsOn: task.dependsOn,
        });
        continue;
      }

      if (task.name === 'jar') {
        const artifactBase =
          mod.modulePath
            ? mod.modulePath.replace(/^:/, '').replace(/:/g, '-')
            : parsed.rootProjectName;
        const jarName = `${artifactBase}-${mod.version}.jar`;
        const jarPath = `${mod.dirPrefix}build/libs/${jarName}`;

        const manifestContent = [
          'Manifest-Version: 1.0',
          `Implementation-Title: ${artifactBase}`,
          `Implementation-Version: ${mod.version}`,
          `Build-Jdk-Spec: ${mod.javaVersion}`,
          ...(mod.mainClass ? [`Main-Class: ${mod.mainClass}`] : []),
          'Created-By: Gradle Studio',
          '',
        ].join('\n');

        const zip = new JSZip();
        zip.file('META-INF/MANIFEST.MF', manifestContent);

        const modArtifacts = artifacts.filter(
          (a) =>
            a.path.startsWith(`${mod.dirPrefix}build/classes/`) ||
            a.path.startsWith(`${mod.dirPrefix}build/resources/`)
        );
        for (const art of modArtifacts) {
          const internalPath = art.path
            .replace(`${mod.dirPrefix}build/classes/java/main/`, '')
            .replace(`${mod.dirPrefix}build/classes/kotlin/main/`, '')
            .replace(`${mod.dirPrefix}build/resources/main/`, '');
          zip.file(internalPath, art.content);
        }

        const base64 = await zip.generateAsync({ type: 'base64' });
        const jarArtifact: BuildArtifact = {
          path: jarPath,
          kind: 'jar',
          sizeBytes: Math.round((base64.length * 3) / 4),
          content: manifestContent,
          binaryBase64: base64,
        };
        const manifestArtifact: BuildArtifact = {
          path: `${mod.dirPrefix}build/tmp/jar/MANIFEST.MF`,
          kind: 'manifest',
          sizeBytes: new Blob([manifestContent]).size,
          content: manifestContent,
        };

        artifacts.push(jarArtifact, manifestArtifact);
        this.buildDirectoryArtifacts.set(task.id, [jarArtifact, manifestArtifact]);
        this.lastWorkspaceHashes.set(task.id, cacheKey);
        this.buildCache.set(cacheKey, {
          cacheKey,
          artifacts: [jarArtifact, manifestArtifact],
          testResults: [],
          compiledClasses: [],
          timestamp: Date.now(),
        });

        addLog('LIFECYCLE', `> Task ${task.id}`);
        if (flags.info) addLog('INFO', `Artefacto empaquetado en ${jarPath}`);
        taskRecords.push({
          taskId: task.id,
          name: task.name,
          module: task.module,
          group: task.group,
          outcome: 'EXECUTED',
          durationMs: 16,
          startOffsetMs,
          cacheKey,
          reason: `Empaquetado ${jarName}`,
          dependsOn: task.dependsOn,
        });
        continue;
      }

      if (task.name === 'assembleDebug') {
        const apkPath = `${mod.dirPrefix}build/outputs/apk/debug/${
          mod.modulePath.replace(/^:/, '') || 'app'
        }-debug.apk`;
        const apkSummary = `Android Debug Package Summary
ApplicationId: ${mod.androidConfig?.applicationId ?? 'com.example.app'}
Namespace: ${mod.androidConfig?.namespace ?? 'com.example.app'}
CompileSdk: ${mod.androidConfig?.compileSdk ?? 35}
MinSdk: ${mod.androidConfig?.minSdk ?? 24}
TargetSdk: ${mod.androidConfig?.targetSdk ?? 35}
VersionName: ${mod.androidConfig?.versionName ?? mod.version}
`;
        const zip = new JSZip();
        zip.file('AndroidManifest.xml', files.find((f) => f.path.endsWith('AndroidManifest.xml'))?.content ?? '<manifest/>');
        zip.file('build-info.txt', apkSummary);
        const base64 = await zip.generateAsync({ type: 'base64' });

        const apkArt: BuildArtifact = {
          path: apkPath,
          kind: 'apk',
          sizeBytes: Math.round((base64.length * 3) / 4),
          content: apkSummary,
          binaryBase64: base64,
        };
        artifacts.push(apkArt);
        this.buildDirectoryArtifacts.set(task.id, [apkArt]);
        this.lastWorkspaceHashes.set(task.id, cacheKey);

        addLog('LIFECYCLE', `> Task ${task.id}`);
        taskRecords.push({
          taskId: task.id,
          name: task.name,
          module: task.module,
          group: task.group,
          outcome: 'EXECUTED',
          durationMs: 22,
          startOffsetMs,
          cacheKey,
          reason: 'Generado APK debug con recursos y clases DEX simuladas',
          dependsOn: task.dependsOn,
        });
        continue;
      }

      if (task.name === 'run') {
        const moduleClasses = [
          ...(compiledByModule.get(task.module) ?? []),
          ...mod.dependencies
            .filter((d) => d.projectPath)
            .flatMap((d) => compiledByModule.get(d.projectPath!) ?? []),
        ];

        addLog('LIFECYCLE', `> Task ${task.id}`);
        if (moduleClasses.length === 0 && task.module === '' && parsed.modules.length > 1) {
          // Root aggregate `:run` delegates to submodule `:app:run`
          taskRecords.push({
            taskId: task.id,
            name: task.name,
            module: task.module,
            group: task.group,
            outcome: 'EXECUTED',
            durationMs: 2,
            startOffsetMs,
            cacheKey,
            reason: 'Ejecución delegada a sub-módulo',
            dependsOn: task.dependsOn,
          });
          continue;
        }

        const runResult = runMainEntry(moduleClasses, mod.mainClass);
        if (runResult.error) {
          buildFailed = true;
          diagnostics.push({
            severity: 'error',
            file: mod.buildFilePath,
            line: 1,
            column: 1,
            message: runResult.error,
            source: 'gradle',
          });
          addLog('ERROR', runResult.error);
          taskRecords.push({
            taskId: task.id,
            name: task.name,
            module: task.module,
            group: task.group,
            outcome: 'FAILED',
            durationMs: 6,
            startOffsetMs,
            cacheKey,
            reason: runResult.error,
            dependsOn: task.dependsOn,
          });
          continue;
        }

        for (const line of runResult.output) {
          programOutput.push(line);
          addLog('OUTPUT', line);
        }

        taskRecords.push({
          taskId: task.id,
          name: task.name,
          module: task.module,
          group: task.group,
          outcome: 'EXECUTED',
          durationMs: 11,
          startOffsetMs,
          cacheKey,
          reason: `Salida estándar: ${runResult.output.length} línea(s)`,
          dependsOn: task.dependsOn,
        });
        continue;
      }

      // Custom tasks defined in build.gradle
      const customTask = mod?.customTasks.find((ct) => ct.name === task.name);
      if (customTask) {
        addLog('LIFECYCLE', `> Task ${task.id}`);
        for (const msg of customTask.printMessages) {
          programOutput.push(msg);
          addLog('OUTPUT', msg);
        }
        taskRecords.push({
          taskId: task.id,
          name: task.name,
          module: task.module,
          group: task.group,
          outcome: 'EXECUTED',
          durationMs: 5,
          startOffsetMs,
          cacheKey,
          reason: 'Tarea personalizada ejecutada',
          dependsOn: task.dependsOn,
        });
        continue;
      }

      // Lifecycle aggregator tasks (`classes`, `testClasses`, `check`, `assemble`, `build`)
      addLog('LIFECYCLE', `> Task ${task.id}`);
      taskRecords.push({
        taskId: task.id,
        name: task.name,
        module: task.module,
        group: task.group,
        outcome: 'EXECUTED',
        durationMs: 2,
        startOffsetMs,
        cacheKey,
        reason: 'Tarea de ciclo de vida completada',
        dependsOn: task.dependsOn,
      });
    }

    const totalDurationMs = Math.max(
      12,
      Math.round(performance.now() - runStart) +
        taskRecords.reduce((acc, t) => acc + t.durationMs, 0)
    );

    if (buildFailed) {
      addLog('ERROR', '');
      addLog('ERROR', `BUILD FAILED in ${totalDurationMs}ms`);
    } else {
      const executedCount = taskRecords.filter((t) => t.outcome === 'EXECUTED').length;
      const upToDateCount = taskRecords.filter((t) => t.outcome === 'UP-TO-DATE').length;
      const cachedCount = taskRecords.filter((t) => t.outcome === 'FROM-CACHE').length;
      addLog('LIFECYCLE', '');
      addLog('LIFECYCLE', `BUILD SUCCESSFUL in ${totalDurationMs}ms`);
      addLog(
        'LIFECYCLE',
        `${taskRecords.length} actionable tasks: ${executedCount} executed${
          cachedCount > 0 ? `, ${cachedCount} from cache` : ''
        }${upToDateCount > 0 ? `, ${upToDateCount} up-to-date` : ''}`
      );
    }

    return {
      id: `build-${Date.now()}`,
      command: rawCommand,
      requestedTasks,
      flags,
      success: !buildFailed,
      startedAt: Date.now(),
      totalDurationMs,
      tasks: taskRecords,
      diagnostics,
      logs,
      artifacts,
      testResults,
      programOutput,
      dependencyTree,
      generatedFiles: generatedFiles.length > 0 ? generatedFiles : undefined,
    };
  }

  public buildDependencyTree(parsed: ParsedGradleProject): DependencyTreeNode[] {
    return parsed.modules.map((mod) => {
      const byScope = new Map<string, DependencyTreeNode[]>();
      for (const dep of mod.dependencies) {
        const list = byScope.get(dep.scope) ?? [];
        const label = dep.projectPath
          ? `project ${dep.projectPath}`
          : `${dep.group}:${dep.artifact}:${dep.version}`;
        list.push({
          label,
          scope: dep.scope,
          resolvedVersion: dep.version,
          children: [],
        });
        byScope.set(dep.scope, list);
      }

      const scopeChildren: DependencyTreeNode[] = [];
      for (const [scope, items] of byScope.entries()) {
        scopeChildren.push({
          label: scope,
          children: items,
        });
      }

      return {
        label: mod.modulePath
          ? `project '${mod.modulePath}' (${mod.group}:${mod.version})`
          : `root project '${parsed.rootProjectName}' (${mod.group}:${mod.version})`,
        children: scopeChildren,
      };
    });
  }

  public async exportProjectZip(files: ProjectFile[], projectName: string): Promise<Blob> {
    const zip = new JSZip();
    const filePaths = new Set(files.map((f) => f.path));
    for (const file of files) {
      zip.file(file.path, file.content);
    }

    if (!filePaths.has('gradle/wrapper/gradle-wrapper.properties')) {
      zip.file(
        'gradle/wrapper/gradle-wrapper.properties',
        `distributionBase=GRADLE_USER_HOME
distributionPath=wrapper/dists
distributionUrl=https\\://services.gradle.org/distributions/gradle-8.11.1-bin.zip
networkTimeout=10000
validateDistributionUrl=true
zipStoreBase=GRADLE_USER_HOME
zipStorePath=wrapper/dists
`
      );
    }
    if (!filePaths.has('gradlew')) {
      zip.file(
        'gradlew',
        `#!/bin/sh
# Gradle Wrapper generado por Gradle Studio (${projectName})
if [ -f "gradle/wrapper/gradle-wrapper.jar" ]; then
  exec java -Xmx64m -Xms64m -jar "gradle/wrapper/gradle-wrapper.jar" "$@"
else
  exec gradle "$@"
fi
`
      );
    }
    if (!filePaths.has('gradlew.bat')) {
      zip.file(
        'gradlew.bat',
        `@rem Gradle Wrapper generado por Gradle Studio (${projectName})
@echo off
if exist "gradle\\wrapper\\gradle-wrapper.jar" (
  java -Xmx64m -Xms64m -jar "gradle\\wrapper\\gradle-wrapper.jar" %*
) else (
  gradle %*
)
`
      );
    }

    return zip.generateAsync({ type: 'blob' });
  }
}

export const gradleEngine = new GradleBuildEngine();
