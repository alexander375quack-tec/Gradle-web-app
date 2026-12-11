import React, { useEffect, useMemo, useState } from 'react';
import JSZip from 'jszip';
import { Moon, Play, Sun } from 'lucide-react';
import { AndroidStudioEmulatorView } from './components/AndroidStudioEmulatorView';
import { ArtifactsView, RemoteCompilerStatus } from './components/ArtifactsView';
import { CodeEditorPane } from './components/CodeEditorPane';
import { DependenciesView } from './components/DependenciesView';
import { FileExplorerSidebar } from './components/FileExplorerSidebar';
import { GitHubPanel } from './components/GitHubPanel';
import { GradleConsolePane } from './components/GradleConsolePane';
import { TaskDagView } from './components/TaskDagView';
import { insertDependencyIntoBuildGradle } from './gradle/dslParser';
import { gradleEngine } from './gradle/engine';
import { PROJECT_TEMPLATES } from './gradle/templates';
import {
  BuildArtifact,
  BuildRunResult,
  DependencyScope,
  FileLanguage,
  GradleCliFlags,
  ProjectFile,
} from './gradle/types';
import {
  detectIsAndroidProject,
  ensureGradleWrapperForRemoteCi,
  ensureWorkflowFiles,
} from './gradle/workflows';

type WorkspaceView =
  | 'editor'
  | 'dag'
  | 'dependencies'
  | 'artifacts'
  | 'emulator'
  | 'github';

function inferLanguage(path: string): FileLanguage {
  if (path.endsWith('.gradle')) return 'gradle';
  if (path.endsWith('.kts') || path.endsWith('.kt')) return 'kotlin';
  if (path.endsWith('.java')) return 'java';
  if (path.endsWith('.properties')) return 'properties';
  if (path.endsWith('.xml')) return 'xml';
  return 'text';
}

export default function App() {
  const [darkMode, setDarkMode] = useState<boolean>(true);
  const [activeView, setActiveView] = useState<WorkspaceView>('editor');
  const [activeTemplateId, setActiveTemplateId] = useState<string>(
    PROJECT_TEMPLATES[0].id
  );
  const [autoWorkflows, setAutoWorkflows] = useState<boolean>(true);
  const [files, setFiles] = useState<ProjectFile[]>(() => {
    const initialFiles = PROJECT_TEMPLATES[0].files.map((f) => ({ ...f }));
    const parsedInitial = gradleEngine.parseProject(initialFiles);
    const initialIsAndroid = detectIsAndroidProject(parsedInitial, initialFiles);
    return ensureWorkflowFiles(initialFiles, parsedInitial, initialIsAndroid).files;
  });
  const [activeFilePath, setActiveFilePath] = useState<string>('build.gradle');
  const [commandInput, setCommandInput] = useState<string>('./gradlew build');
  const [flags, setFlags] = useState<GradleCliFlags>({
    buildCache: true,
    rerunTasks: false,
    offline: false,
    info: false,
    stacktrace: false,
    parallel: true,
    continueOnFailure: false,
  });
  const [isRunning, setIsRunning] = useState<boolean>(false);
  const [latestRun, setLatestRun] = useState<BuildRunResult | null>(null);
  const [workspaceArtifacts, setWorkspaceArtifacts] = useState<BuildArtifact[]>([]);
  const [buildHistory, setBuildHistory] = useState<BuildRunResult[]>([]);
  const [cacheCount, setCacheCount] = useState<number>(0);
  const [remoteStatus, setRemoteStatus] = useState<RemoteCompilerStatus | null>(null);
  const [isRemoteBuilding, setIsRemoteBuilding] = useState<boolean>(false);
  const [remoteLogs, setRemoteLogs] = useState<string[]>([]);
  const [remoteError, setRemoteError] = useState<string | null>(null);

  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) root.classList.add('dark');
    else root.classList.remove('dark');
  }, [darkMode]);

  const parsedProject = useMemo(() => gradleEngine.parseProject(files), [files]);
  const isAndroidProject = useMemo(
    () => detectIsAndroidProject(parsedProject, files),
    [parsedProject, files]
  );
  const taskGraph = useMemo(
    () => gradleEngine.buildTaskGraph(parsedProject, files),
    [parsedProject, files]
  );
  const dependencyTree = useMemo(
    () => gradleEngine.buildDependencyTree(parsedProject),
    [parsedProject]
  );

  const liveDiagnostics = useMemo(() => {
    const configDiags = [
      ...parsedProject.settingsErrors,
      ...parsedProject.modules.flatMap((m) => m.configErrors),
    ];
    const runtimeDiags = latestRun?.diagnostics ?? [];
    const seen = new Set<string>();
    const combined = [...configDiags, ...runtimeDiags].filter((d) => {
      const key = `${d.file}:${d.line}:${d.message}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    return combined;
  }, [parsedProject, latestRun]);

  const executeGradleCommand = async (
    rawCmd: string,
    filesOverride?: ProjectFile[]
  ) => {
    setIsRunning(true);
    setCommandInput(rawCmd);
    const targetFiles = filesOverride ?? files;
    try {
      const result = await gradleEngine.executeBuild(targetFiles, rawCmd, flags);
      if (result.generatedFiles && result.generatedFiles.length > 0) {
        setFiles((prev) => {
          const map = new Map(prev.map((f) => [f.path, f]));
          for (const gf of result.generatedFiles!) {
            map.set(gf.path, gf);
          }
          return [...map.values()];
        });
      }
      setLatestRun(result);
      const reqNames = result.requestedTasks.map((t) =>
        (t.includes(':') ? t.split(':').pop() ?? t : t).toLowerCase()
      );
      const isFullReset =
        reqNames.some((n) => n === 'clean' || n === 'build' || n === 'assemble' || n === 'assembledebug');
      if (isFullReset) {
        setWorkspaceArtifacts(result.artifacts);
      } else if (result.artifacts.length > 0) {
        setWorkspaceArtifacts((prev) => {
          const merged = new Map(prev.map((a) => [a.path, a]));
          for (const art of result.artifacts) {
            merged.set(art.path, art);
          }
          return [...merged.values()];
        });
      }
      setBuildHistory((prev) => [result, ...prev.slice(0, 14)]);
      setCacheCount(gradleEngine.getCacheSize());
    } finally {
      setIsRunning(false);
    }
  };

  // Initial build and remote compiler capabilities check on mount
  useEffect(() => {
    void executeGradleCommand('./gradlew build');
    fetch('/api/remote-compiler/status')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data && typeof data.mode === 'string') {
          setRemoteStatus({
            available: Boolean(data.available),
            mode: data.mode,
          });
        }
      })
      .catch(() => {
        setRemoteStatus({ available: false, mode: 'unconfigured' });
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const applyAutoWorkflowsIfEnabled = (
    targetFiles: ProjectFile[],
    force = false
  ): ProjectFile[] => {
    if (!autoWorkflows && !force) return targetFiles;
    const parsed = gradleEngine.parseProject(targetFiles);
    const isAndroid = detectIsAndroidProject(parsed, targetFiles);
    return ensureWorkflowFiles(targetFiles, parsed, isAndroid, {
      forceRegenerate: force,
    }).files;
  };

  const handleSelectTemplate = (templateId: string) => {
    const tpl = PROJECT_TEMPLATES.find((t) => t.id === templateId);
    if (!tpl) return;
    gradleEngine.clearCache();
    setCacheCount(0);
    setActiveTemplateId(tpl.id);
    const cloned = applyAutoWorkflowsIfEnabled(
      tpl.files.map((f) => ({ ...f }))
    );
    setFiles(cloned);
    const preferred =
      cloned.find((f) => f.path.endsWith('build.gradle.kts'))?.path ??
      cloned.find((f) => f.path.endsWith('build.gradle'))?.path ??
      cloned[0]?.path ??
      '';
    setActiveFilePath(preferred);
    setLatestRun(null);
    setWorkspaceArtifacts([]);
    setBuildHistory([]);
    setRemoteLogs([]);
    setRemoteError(null);
    void gradleEngine.executeBuild(cloned, './gradlew build', flags).then((res) => {
      setLatestRun(res);
      setWorkspaceArtifacts(res.artifacts);
      setBuildHistory([res]);
      setCacheCount(gradleEngine.getCacheSize());
    });
  };

  const handleUpdateFileContent = (content: string) => {
    setFiles((prev) =>
      prev.map((f) => (f.path === activeFilePath ? { ...f, content } : f))
    );
  };

  const handleCreateFile = (path: string) => {
    if (files.some((f) => f.path === path)) {
      setActiveFilePath(path);
      return;
    }
    const lang = inferLanguage(path);
    const starter =
      lang === 'java'
        ? `package com.ejemplo.app;\n\npublic class ${
            path.split('/').pop()?.replace('.java', '') || 'Clase'
          } {\n    public String mensaje() {\n        return "Listo";\n    }\n}\n`
        : lang === 'kotlin' && path.endsWith('.kt')
        ? `package com.ejemplo.app\n\nclass ${
            path.split('/').pop()?.replace('.kt', '') || 'Clase'
          } {\n    fun mensaje(): String = "Listo"\n}\n`
        : '';
    setFiles((prev) => [...prev, { path, content: starter, language: lang }]);
    setActiveFilePath(path);
  };

  const handleDeleteFile = (path: string) => {
    setFiles((prev) => {
      const next = prev.filter((f) => f.path !== path);
      if (activeFilePath === path) {
        setActiveFilePath(next[0]?.path ?? '');
      }
      return next;
    });
  };

  const normalizeImportedPaths = (rawFiles: ProjectFile[]): ProjectFile[] => {
    let current = rawFiles.map((f) => ({
      ...f,
      path: f.path.replace(/\\/g, '/').replace(/^\/+/, ''),
    }));
    if (current.length === 0) return current;

    const hasRootMarker = (list: ProjectFile[]) =>
      list.some(
        (f) =>
          f.path === 'settings.gradle' ||
          f.path === 'settings.gradle.kts' ||
          f.path === 'build.gradle' ||
          f.path === 'build.gradle.kts'
      );

    for (let depth = 0; depth < 5; depth++) {
      if (hasRootMarker(current)) break;
      const firstSegments = new Set(
        current
          .map((f) => f.path.split('/'))
          .filter((parts) => parts.length > 1)
          .map((parts) => parts[0])
      );
      const allInSameFolder =
        firstSegments.size === 1 && current.every((f) => f.path.includes('/'));
      if (!allInSameFolder) break;

      const firstSeg = [...firstSegments][0];
      if (['src', 'app', 'test', 'gradle'].includes(firstSeg.toLowerCase())) {
        break;
      }
      const prefix = `${firstSeg}/`;
      current = current.map((f) => ({
        ...f,
        path: f.path.slice(prefix.length),
      }));
    }

    return current;
  };

  const shouldSkipImportedPath = (rawPath: string): boolean => {
    const path = rawPath.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!path) return true;
    const segments = path.split('/');
    const fileName = segments[segments.length - 1] ?? '';
    if (
      fileName === '.DS_Store' ||
      fileName === 'Thumbs.db' ||
      fileName.startsWith('._')
    ) {
      return true;
    }
    if (
      segments.includes('__MACOSX') ||
      segments.includes('build') ||
      segments.includes('.git') ||
      segments.includes('.gradle') ||
      segments.includes('.idea') ||
      segments.includes('.vscode') ||
      segments.includes('node_modules') ||
      segments.includes('out') ||
      segments.includes('target')
    ) {
      return true;
    }
    return /\.(jar|aar|apk|aab|class|dex|keystore|jks|png|jpe?g|gif|webp|ico|svg|pdf|zip|tar|gz|7z|exe|bin|so|dll|dylib|woff2?|ttf|otf|mp3|mp4|wav|ogg)$/i.test(
      path
    );
  };

  const applyImportedProject = (importedRaw: ProjectFile[]) => {
    const normalized = normalizeImportedPaths(importedRaw);
    if (normalized.length === 0) return;
    const imported = applyAutoWorkflowsIfEnabled(normalized);
    gradleEngine.clearCache();
    setCacheCount(0);
    setFiles(imported);
    setActiveFilePath(
      imported.find((f) => f.path.endsWith('build.gradle.kts'))?.path ??
        imported.find((f) => f.path.endsWith('build.gradle'))?.path ??
        imported[0].path
    );
    setLatestRun(null);
    setWorkspaceArtifacts([]);
    setBuildHistory([]);
    setRemoteLogs([]);
    setRemoteError(null);
    setActiveView('editor');
    void executeGradleCommand('./gradlew build', imported);
  };

  const handleImportZip = async (zipFile: File) => {
    try {
      const zip = await JSZip.loadAsync(zipFile);
      const imported: ProjectFile[] = [];
      const entries = Object.values(zip.files);
      for (const entry of entries) {
        if (entry.dir) continue;
        const cleanPath = entry.name.replace(/\\/g, '/').replace(/^\/+/, '');
        if (shouldSkipImportedPath(cleanPath)) continue;
        const content = (await entry.async('string')).replace(/\r\n?/g, '\n');
        if (content.includes('\u0000')) continue;
        imported.push({
          path: cleanPath,
          content,
          language: inferLanguage(cleanPath),
        });
      }
      applyImportedProject(imported);
    } catch {
      // Ignore malformed zip
    }
  };

  const handleImportFolder = async (fileList: FileList) => {
    const imported: ProjectFile[] = [];
    for (const file of Array.from(fileList)) {
      const relPath = (file.webkitRelativePath || file.name)
        .replace(/\\/g, '/')
        .replace(/^\/+/, '');
      if (shouldSkipImportedPath(relPath)) continue;
      try {
        const content = (await file.text()).replace(/\r\n?/g, '\n');
        if (content.includes('\u0000')) continue;
        imported.push({
          path: relPath,
          content,
          language: inferLanguage(relPath),
        });
      } catch {
        // Skip unreadable binary entries
      }
    }
    applyImportedProject(imported);
  };

  const handleExportZip = async () => {
    const blob = await gradleEngine.exportProjectZip(
      files,
      parsedProject.rootProjectName
    );
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${parsedProject.rootProjectName}-gradle.zip`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleExportAndroidCiZip = async () => {
    const blob = await gradleEngine.exportProjectZip(
      files,
      parsedProject.rootProjectName,
      { includeAndroidCi: true }
    );
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${parsedProject.rootProjectName}-android-ci.zip`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleDownloadRemoteServer = async () => {
    const blob = await gradleEngine.exportRemoteCompilerServerZip();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'gradle-remote-compiler-server.zip';
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleOpenNativeStructure = () => {
    handleSelectTemplate('android-native-compiler');
    setActiveView('editor');
  };

  const handleRunRemoteBuild = async (task: 'assembleDebug' | 'build' | 'jar') => {
    setIsRemoteBuilding(true);
    setRemoteError(null);
    setRemoteLogs([]);
    try {
      const resp = await fetch('/api/remote-compiler/build', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectName: parsedProject.rootProjectName,
          task,
          files: files.map((f) => ({ path: f.path, content: f.content })),
        }),
      });
      const data = (await resp.json().catch(() => ({}))) as {
        success?: boolean;
        error?: string;
        logs?: string[];
        artifacts?: Array<{
          path: string;
          kind: BuildArtifact['kind'];
          sizeBytes: number;
          binaryBase64: string;
        }>;
      };
      if (Array.isArray(data.logs)) {
        setRemoteLogs(data.logs);
      }
      if (!resp.ok || !data.success) {
        setRemoteError(data.error ?? 'No se pudo completar la compilación remota.');
        return;
      }
      if (Array.isArray(data.artifacts) && data.artifacts.length > 0) {
        const incoming: BuildArtifact[] = data.artifacts.map((art) => ({
          path: `remote/${art.path}`,
          kind: art.kind,
          sizeBytes: art.sizeBytes,
          binaryBase64: art.binaryBase64,
          content: `Artefacto compilado remotamente (${art.kind.toUpperCase()})\nRuta: ${art.path}\nTamaño: ${art.sizeBytes} bytes\nListo para descargar e instalar.`,
        }));
        setWorkspaceArtifacts((prev) => {
          const map = new Map(prev.map((p) => [p.path, p]));
          for (const art of incoming) map.set(art.path, art);
          return [...map.values()];
        });
      }
    } catch {
      setRemoteError('Error de red al conectar con /api/remote-compiler/build.');
    } finally {
      setIsRemoteBuilding(false);
    }
  };

  const handleAddDependency = (
    buildFilePath: string,
    scope: DependencyScope,
    coordinate: string
  ) => {
    setFiles((prev) =>
      prev.map((f) => {
        if (f.path !== buildFilePath) return f;
        const dsl = f.path.endsWith('.kts') ? 'kotlin' : 'groovy';
        return {
          ...f,
          content: insertDependencyIntoBuildGradle(f.content, dsl, scope, coordinate),
        };
      })
    );
    setActiveFilePath(buildFilePath);
    setActiveView('editor');
  };

  const handleEnsureWorkflowNow = (forceRegenerate = false): ProjectFile[] => {
    const result = ensureWorkflowFiles(files, parsedProject, isAndroidProject, {
      forceRegenerate,
    });
    if (result.addedPaths.length > 0 || forceRegenerate) {
      setFiles(result.files);
    }
    return result.files;
  };

  const handleToggleAutoWorkflows = (enabled: boolean) => {
    setAutoWorkflows(enabled);
    if (enabled) {
      handleEnsureWorkflowNow(false);
    }
  };

  const handlePushFilesPreparation = (): ProjectFile[] => {
    const ensured = handleEnsureWorkflowNow(false);
    return ensureGradleWrapperForRemoteCi(ensured, parsedProject.rootProjectName);
  };

  const activeFile = files.find((f) => f.path === activeFilePath);

  const navItems: Array<{ id: WorkspaceView; label: string }> = [
    { id: 'editor', label: 'Editor' },
    { id: 'dag', label: 'Tareas y DAG' },
    { id: 'dependencies', label: 'Dependencias' },
    { id: 'artifacts', label: 'Artefactos' },
    { id: 'emulator', label: 'Android Studio' },
    { id: 'github', label: 'GitHub' },
  ];

  return (
    <div className="min-h-screen h-screen flex flex-col bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      {/* Top Bar Contract: Zone 1 (1-line brand) — Zone 2 (4 nav links) — Zone 3 (1 primary CTA) */}
      <header className="h-14 shrink-0 flex items-center justify-between gap-8 px-6 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950">
        <a
          href="#top"
          onClick={(e) => {
            e.preventDefault();
            setActiveView('editor');
          }}
          className="text-base font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0"
        >
          Gradle Studio
        </a>

        <nav
          aria-label="Vistas principales"
          className="flex items-center gap-6 text-sm font-medium overflow-x-auto"
        >
          {navItems.map((item) => {
            const isActive = activeView === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveView(item.id)}
                className={`py-1 transition-colors whitespace-nowrap shrink-0 border-b-2 ${
                  isActive
                    ? 'border-emerald-600 text-slate-900 dark:text-slate-100'
                    : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </nav>

        <div className="shrink-0">
          <button
            type="button"
            disabled={isRunning}
            onClick={() => void executeGradleCommand('./gradlew build')}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
          >
            <Play className="w-3.5 h-3.5" aria-hidden="true" />
            {isRunning ? 'Compilando...' : 'Compilar proyecto'}
          </button>
        </div>
      </header>

      {/* Secondary Workspace Context Strip (Project summary & Theme Toggle, outside <header>) */}
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-3 px-6 py-2 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 text-xs text-slate-600 dark:text-slate-400">
        <div className="flex flex-wrap items-center gap-2 tabular-nums">
          <span className="font-medium text-slate-900 dark:text-slate-200">
            {parsedProject.rootProjectName}
          </span>
          <span aria-hidden="true">·</span>
          <span>
            {parsedProject.includedModules.length > 0
              ? `${parsedProject.includedModules.length} módulos (${parsedProject.includedModules.join(', ')})`
              : 'Módulo único'}
          </span>
          <span aria-hidden="true">·</span>
          <span>
            Java {parsedProject.modules[0]?.javaVersion ?? 21}
          </span>
          {latestRun && (
            <>
              <span aria-hidden="true">·</span>
              <span
                className={
                  latestRun.success
                    ? 'text-emerald-700 dark:text-emerald-400 font-medium'
                    : 'text-rose-600 dark:text-rose-400 font-medium'
                }
              >
                Última compilación: {latestRun.success ? 'Exitosa' : 'Fallida'} ({latestRun.totalDurationMs} ms)
              </span>
            </>
          )}
        </div>

        <button
          type="button"
          onClick={() => setDarkMode((prev) => !prev)}
          aria-label={darkMode ? 'Cambiar a tema claro' : 'Cambiar a tema oscuro'}
          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
        >
          {darkMode ? (
            <Sun className="w-3.5 h-3.5" aria-hidden="true" />
          ) : (
            <Moon className="w-3.5 h-3.5" aria-hidden="true" />
          )}
          {darkMode ? 'Tema claro' : 'Tema oscuro'}
        </button>
      </div>

      {/* Main Workspace Split */}
      <div className="flex-1 flex flex-col lg:flex-row min-h-0 overflow-hidden">
        <FileExplorerSidebar
          templates={PROJECT_TEMPLATES}
          activeTemplateId={activeTemplateId}
          onSelectTemplate={handleSelectTemplate}
          files={files}
          activeFilePath={activeFilePath}
          onSelectFile={(path) => {
            setActiveFilePath(path);
            setActiveView('editor');
          }}
          onCreateFile={handleCreateFile}
          onDeleteFile={handleDeleteFile}
          onImportZip={handleImportZip}
          onImportFolder={handleImportFolder}
          onExportZip={handleExportZip}
          tasks={taskGraph}
          onRunTask={(taskId) => void executeGradleCommand(`./gradlew ${taskId}`)}
          isRunning={isRunning}
        />

        <main className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden">
          {activeView === 'editor' && (
            <>
              <CodeEditorPane
                file={activeFile}
                diagnostics={liveDiagnostics}
                onChangeContent={handleUpdateFileContent}
                onQuickTask={(cmd) => void executeGradleCommand(cmd)}
                isRunning={isRunning}
              />
              <GradleConsolePane
                commandInput={commandInput}
                onChangeCommandInput={setCommandInput}
                onExecuteCommand={(cmd) => void executeGradleCommand(cmd)}
                flags={flags}
                onToggleFlag={(key) =>
                  setFlags((prev) => ({ ...prev, [key]: !prev[key] }))
                }
                latestRun={latestRun}
                isRunning={isRunning}
                onClearBuildCache={() => {
                  gradleEngine.clearCache();
                  setCacheCount(0);
                }}
                cacheEntryCount={cacheCount}
                onJumpToFile={(path) => {
                  if (files.some((f) => f.path === path)) {
                    setActiveFilePath(path);
                  }
                }}
              />
            </>
          )}

          {activeView === 'dag' && (
            <TaskDagView
              tasks={taskGraph}
              latestRun={latestRun}
              buildHistory={buildHistory}
              onRunTask={(taskId) => {
                setActiveView('editor');
                void executeGradleCommand(`./gradlew ${taskId}`);
              }}
              isRunning={isRunning}
            />
          )}

          {activeView === 'dependencies' && (
            <DependenciesView
              parsedProject={parsedProject}
              dependencyTree={dependencyTree}
              onAddDependency={handleAddDependency}
            />
          )}

          {activeView === 'artifacts' && (
            <ArtifactsView
              artifacts={workspaceArtifacts}
              isAndroid={isAndroidProject}
              onRunBuild={() => void executeGradleCommand('./gradlew build')}
              onRunCommand={(cmd) => void executeGradleCommand(cmd)}
              onOpenEmulator={() => setActiveView('emulator')}
              onExportAndroidCiZip={() => void handleExportAndroidCiZip()}
              onOpenNativeStructure={handleOpenNativeStructure}
              onDownloadRemoteServer={() => void handleDownloadRemoteServer()}
              onRunRemoteBuild={(t) => void handleRunRemoteBuild(t)}
              onOpenGitHub={() => setActiveView('github')}
              remoteStatus={remoteStatus}
              isRemoteBuilding={isRemoteBuilding}
              remoteLogs={remoteLogs}
              remoteError={remoteError}
              isRunning={isRunning}
            />
          )}

          {activeView === 'emulator' && (
            <AndroidStudioEmulatorView
              files={files}
              parsedProject={parsedProject}
              latestRun={latestRun}
              isRunning={isRunning}
              onExecuteCommand={(cmd) => executeGradleCommand(cmd)}
              onJumpToFile={(path) => {
                if (files.some((f) => f.path === path)) {
                  setActiveFilePath(path);
                  setActiveView('editor');
                }
              }}
              onSwitchToAndroidTemplate={() => handleSelectTemplate('android-app')}
            />
          )}

          {activeView === 'github' && (
            <GitHubPanel
              files={files}
              projectName={parsedProject.rootProjectName}
              isAndroid={isAndroidProject}
              autoWorkflows={autoWorkflows}
              onToggleAutoWorkflows={handleToggleAutoWorkflows}
              onEnsureWorkflowNow={handleEnsureWorkflowNow}
              onPushFilesPreparation={handlePushFilesPreparation}
              onOpenFileInEditor={(path) => {
                setActiveFilePath(path);
                setActiveView('editor');
              }}
            />
          )}
        </main>
      </div>
    </div>
  );
}
