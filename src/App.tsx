import React, { useEffect, useMemo, useState } from 'react';
import JSZip from 'jszip';
import {
  Archive,
  Code2,
  FolderTree,
  GitBranch,
  GitFork,
  Moon,
  Package,
  Play,
  Smartphone,
  Sun,
} from 'lucide-react';
import { AndroidStudioEmulatorView } from './components/AndroidStudioEmulatorView';
import { ArtifactsView, RemoteCompilerStatus } from './components/ArtifactsView';
import { CodeEditorPane } from './components/CodeEditorPane';
import { DependenciesView } from './components/DependenciesView';
import { FileExplorerSidebar } from './components/FileExplorerSidebar';
import { GitHubPanel } from './components/GitHubPanel';
import { GradleConsolePane } from './components/GradleConsolePane';
import { OfflineIndicator, PWAInstallControl } from './components/PWAInstallControl';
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
  ImportedGitHubRepoPayload,
  LinkedGitHubRepo,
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
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState<boolean>(false);
  const [mobileEditorTab, setMobileEditorTab] = useState<'code' | 'console'>('code');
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
  const [linkedGitHubRepo, setLinkedGitHubRepo] = useState<LinkedGitHubRepo | null>(null);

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

  const repoChanges = useMemo(() => {
    if (!linkedGitHubRepo) return null;
    const orig = linkedGitHubRepo.originalFiles;
    const currentMap = new Map(files.map((f) => [f.path, f.content]));
    const modifiedPaths: string[] = [];
    const addedPaths: string[] = [];
    const deletedPaths: string[] = [];

    for (const [p, content] of currentMap.entries()) {
      if (!(p in orig)) {
        addedPaths.push(p);
      } else if (orig[p] !== content) {
        modifiedPaths.push(p);
      }
    }
    for (const p of Object.keys(orig)) {
      if (!currentMap.has(p)) {
        deletedPaths.push(p);
      }
    }
    return {
      modifiedPaths: modifiedPaths.sort(),
      addedPaths: addedPaths.sort(),
      deletedPaths: deletedPaths.sort(),
      total: modifiedPaths.length + addedPaths.length + deletedPaths.length,
    };
  }, [files, linkedGitHubRepo]);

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
    setLinkedGitHubRepo(null);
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
    setLinkedGitHubRepo(null);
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

  const handleOpenGitHubRepository = (payload: ImportedGitHubRepoPayload) => {
    const snapshot: Record<string, string> = {};
    for (const f of payload.files) {
      snapshot[f.path] = f.content;
    }

    const baseFiles: ProjectFile[] =
      payload.files.length > 0
        ? payload.files.map((f) => ({
            path: f.path,
            content: f.content,
            language: inferLanguage(f.path),
          }))
        : [
            {
              path: 'README.md',
              content: `# ${payload.repo}\n\nEditado desde Gradle Studio.\n`,
              language: 'text',
            },
          ];

    const hasGradleBuild = baseFiles.some(
      (f) =>
        f.path.endsWith('build.gradle') ||
        f.path.endsWith('build.gradle.kts') ||
        f.path.endsWith('settings.gradle') ||
        f.path.endsWith('settings.gradle.kts')
    );

    const workspaceFiles = hasGradleBuild
      ? applyAutoWorkflowsIfEnabled(baseFiles)
      : baseFiles;

    gradleEngine.clearCache();
    setCacheCount(0);
    setLinkedGitHubRepo({
      owner: payload.owner,
      repo: payload.repo,
      fullName: payload.fullName,
      branch: payload.branch,
      defaultBranch: payload.defaultBranch,
      commitSha: payload.commitSha,
      htmlUrl: payload.htmlUrl,
      private: payload.private,
      originalFiles: snapshot,
      skippedCount: payload.skippedCount,
      truncated: payload.truncated,
    });
    setFiles(workspaceFiles);

    const preferredFile =
      workspaceFiles.find((f) => f.path.endsWith('build.gradle.kts'))?.path ??
      workspaceFiles.find((f) => f.path.endsWith('build.gradle'))?.path ??
      workspaceFiles.find((f) => f.path.toLowerCase() === 'readme.md')?.path ??
      workspaceFiles.find((f) => /\.(kt|java|ts|tsx|js|py|go|rs)$/.test(f.path))?.path ??
      workspaceFiles[0]?.path ??
      '';

    setActiveFilePath(preferredFile);
    setLatestRun(null);
    setWorkspaceArtifacts([]);
    setBuildHistory([]);
    setRemoteLogs([]);
    setRemoteError(null);
    setMobileEditorTab('code');
    setActiveView('editor');

    if (hasGradleBuild) {
      void executeGradleCommand('./gradlew build', workspaceFiles);
    }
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

  const handleOpenKotlinKmp = () => {
    handleSelectTemplate('gradle-studio-kmp');
    setActiveView('editor');
  };

  const handleDownloadKotlinKmpZip = async () => {
    const kmpTemplate = PROJECT_TEMPLATES.find((t) => t.id === 'gradle-studio-kmp');
    if (!kmpTemplate) return;
    const blob = await gradleEngine.exportProjectZip(
      kmpTemplate.files,
      'gradle-studio-kmp'
    );
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'gradle-studio-kmp-kotlin.zip';
    a.click();
    URL.revokeObjectURL(url);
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
    const hasGradleBuild = files.some(
      (f) =>
        f.path.endsWith('build.gradle') ||
        f.path.endsWith('build.gradle.kts') ||
        f.path.endsWith('settings.gradle') ||
        f.path.endsWith('settings.gradle.kts')
    );
    if (linkedGitHubRepo && !hasGradleBuild) {
      return files;
    }
    const ensured = autoWorkflows ? handleEnsureWorkflowNow(false) : files;
    return ensureGradleWrapperForRemoteCi(ensured, parsedProject.rootProjectName);
  };

  const handleGitHubPushSuccess = (info: {
    owner: string;
    repo: string;
    fullName: string;
    branch: string;
    commitSha: string;
    pushedFiles: ProjectFile[];
  }) => {
    const nextSnapshot: Record<string, string> = {};
    for (const f of info.pushedFiles) {
      nextSnapshot[f.path] = f.content;
    }
    setLinkedGitHubRepo((prev) => ({
      owner: info.owner,
      repo: info.repo,
      fullName: info.fullName,
      branch: info.branch,
      defaultBranch: prev?.fullName === info.fullName ? prev.defaultBranch : info.branch,
      commitSha: info.commitSha,
      htmlUrl: prev?.fullName === info.fullName ? prev.htmlUrl : `https://github.com/${info.fullName}`,
      private: prev?.fullName === info.fullName ? prev.private : false,
      originalFiles: nextSnapshot,
      skippedCount: prev?.fullName === info.fullName ? prev.skippedCount : 0,
      truncated: prev?.fullName === info.fullName ? prev.truncated : false,
    }));
  };

  const activeFile = files.find((f) => f.path === activeFilePath);

  const navItems: Array<{
    id: WorkspaceView;
    label: string;
    shortLabel: string;
    icon: React.ComponentType<{ className?: string }>;
  }> = [
    { id: 'editor', label: 'Editor', shortLabel: 'Editor', icon: Code2 },
    { id: 'dag', label: 'Tareas y DAG', shortLabel: 'DAG', icon: GitFork },
    { id: 'dependencies', label: 'Dependencias', shortLabel: 'Deps', icon: Package },
    { id: 'artifacts', label: 'Artefactos', shortLabel: 'APK', icon: Archive },
    { id: 'emulator', label: 'Android Studio', shortLabel: 'Emulador', icon: Smartphone },
    { id: 'github', label: 'GitHub', shortLabel: 'GitHub', icon: GitBranch },
  ];

  const errorBadgeCount = liveDiagnostics.filter((d) => d.severity === 'error').length;

  return (
    <div className="min-h-screen h-[100dvh] flex flex-col bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      {/* Top Bar Contract: Zone 1 (1-line brand) — Zone 2 (nav links on desktop) — Zone 3 (1 primary CTA) */}
      <header className="h-12 lg:h-14 shrink-0 sticky top-0 z-30 flex items-center justify-between gap-3 lg:gap-8 px-3 sm:px-6 border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-950/95 backdrop-blur-md">
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={() => setMobileSidebarOpen(true)}
            aria-label="Abrir explorador de archivos y tareas"
            className="lg:hidden min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
          >
            <FolderTree className="w-4 h-4" aria-hidden="true" />
          </button>
          <a
            href="#top"
            onClick={(e) => {
              e.preventDefault();
              setActiveView('editor');
            }}
            className="text-sm sm:text-base font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0"
          >
            Gradle Studio
          </a>
        </div>

        <nav
          aria-label="Vistas principales"
          className="hidden lg:flex items-center gap-6 text-sm font-medium overflow-x-auto"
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
            onClick={() => {
              setMobileEditorTab('console');
              void executeGradleCommand('./gradlew build');
            }}
            className="inline-flex items-center gap-1.5 sm:gap-2 min-h-[38px] lg:min-h-0 px-3 sm:px-4 py-1.5 sm:py-2 text-xs font-semibold rounded-lg bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
          >
            <Play className="w-3.5 h-3.5" aria-hidden="true" />
            <span className="sm:hidden">{isRunning ? 'Compilando' : 'Compilar'}</span>
            <span className="hidden sm:inline">
              {isRunning ? 'Compilando...' : 'Compilar proyecto'}
            </span>
          </button>
        </div>
      </header>

      {/* Secondary Workspace Context Strip (Project summary, Install PWA & Theme Toggle, outside <header>) */}
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 px-3 sm:px-6 py-2 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 text-xs text-slate-600 dark:text-slate-400">
        <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 tabular-nums min-w-0">
          <span className="font-medium text-slate-900 dark:text-slate-200 truncate max-w-[140px] sm:max-w-none">
            {parsedProject.rootProjectName}
          </span>
          <span className="hidden sm:inline" aria-hidden="true">·</span>
          <span className="hidden sm:inline">
            {parsedProject.includedModules.length > 0
              ? `${parsedProject.includedModules.length} módulos (${parsedProject.includedModules.join(', ')})`
              : 'Módulo único'}
          </span>
          <span aria-hidden="true">·</span>
          <span>
            Java {parsedProject.modules[0]?.javaVersion ?? 21}
          </span>
          {linkedGitHubRepo && (
            <>
              <span aria-hidden="true">·</span>
              <button
                type="button"
                onClick={() => setActiveView('github')}
                className="inline-flex items-center gap-1.5 font-mono text-emerald-700 dark:text-emerald-400 hover:underline truncate max-w-[220px] sm:max-w-none"
                title={`Repositorio abierto: ${linkedGitHubRepo.fullName} (${linkedGitHubRepo.branch})`}
              >
                <GitBranch className="w-3 h-3 shrink-0" aria-hidden="true" />
                <span className="truncate">
                  {linkedGitHubRepo.fullName} ({linkedGitHubRepo.branch})
                </span>
                {repoChanges && repoChanges.total > 0 && (
                  <span className="font-sans font-semibold text-amber-700 dark:text-amber-300 tabular-nums">
                    · {repoChanges.total} {repoChanges.total === 1 ? 'cambio' : 'cambios'}
                  </span>
                )}
              </button>
            </>
          )}
          {latestRun && (
            <>
              <span className="hidden md:inline" aria-hidden="true">·</span>
              <span
                className={`hidden md:inline ${
                  latestRun.success
                    ? 'text-emerald-700 dark:text-emerald-400 font-medium'
                    : 'text-rose-600 dark:text-rose-400 font-medium'
                }`}
              >
                Última compilación: {latestRun.success ? 'Exitosa' : 'Fallida'} ({latestRun.totalDurationMs} ms)
              </span>
            </>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <PWAInstallControl
            compact
            onOpenKotlinKmp={handleOpenKotlinKmp}
            onDownloadKotlinKmpZip={() => void handleDownloadKotlinKmpZip()}
          />
          <button
            type="button"
            onClick={() => setDarkMode((prev) => !prev)}
            aria-label={darkMode ? 'Cambiar a tema claro' : 'Cambiar a tema oscuro'}
            className="inline-flex items-center gap-1.5 min-h-[40px] lg:min-h-0 px-2.5 py-1 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
          >
            {darkMode ? (
              <Sun className="w-3.5 h-3.5" aria-hidden="true" />
            ) : (
              <Moon className="w-3.5 h-3.5" aria-hidden="true" />
            )}
            <span className="hidden sm:inline">
              {darkMode ? 'Tema claro' : 'Tema oscuro'}
            </span>
          </button>
        </div>
      </div>

      {/* Main Workspace Split */}
      <div className="flex-1 flex flex-col lg:flex-row min-h-0 overflow-hidden pb-[52px] lg:pb-0">
        {/* Desktop Sidebar */}
        <FileExplorerSidebar
          className="hidden lg:flex w-[272px] shrink-0 border-r border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 flex-col min-h-0"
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
          onOpenGitHubRepos={() => setActiveView('github')}
          tasks={taskGraph}
          onRunTask={(taskId) => void executeGradleCommand(`./gradlew ${taskId}`)}
          isRunning={isRunning}
        />

        {/* Mobile Slide-Over Explorer Drawer */}
        {mobileSidebarOpen && (
          <div className="fixed inset-0 z-50 lg:hidden flex">
            <div
              className="fixed inset-0 bg-black/50 backdrop-blur-xs"
              onClick={() => setMobileSidebarOpen(false)}
              aria-hidden="true"
            />
            <div className="relative z-10 w-[86vw] max-w-[320px] h-full flex flex-col bg-slate-50 dark:bg-slate-900 shadow-2xl">
              <FileExplorerSidebar
                className="flex-1 w-full h-full flex flex-col min-h-0 border-r border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900"
                onCloseDrawer={() => setMobileSidebarOpen(false)}
                templates={PROJECT_TEMPLATES}
                activeTemplateId={activeTemplateId}
                onSelectTemplate={(id) => {
                  handleSelectTemplate(id);
                  setMobileSidebarOpen(false);
                }}
                files={files}
                activeFilePath={activeFilePath}
                onSelectFile={(path) => {
                  setActiveFilePath(path);
                  setActiveView('editor');
                  setMobileEditorTab('code');
                  setMobileSidebarOpen(false);
                }}
                onCreateFile={handleCreateFile}
                onDeleteFile={handleDeleteFile}
                onImportZip={(file) => {
                  void handleImportZip(file);
                  setMobileSidebarOpen(false);
                }}
                onImportFolder={(list) => {
                  void handleImportFolder(list);
                  setMobileSidebarOpen(false);
                }}
                onExportZip={handleExportZip}
                onOpenGitHubRepos={() => {
                  setMobileSidebarOpen(false);
                  setActiveView('github');
                }}
                tasks={taskGraph}
                onRunTask={(taskId) => {
                  setActiveView('editor');
                  setMobileEditorTab('console');
                  setMobileSidebarOpen(false);
                  void executeGradleCommand(`./gradlew ${taskId}`);
                }}
                isRunning={isRunning}
              />
            </div>
          </div>
        )}

        <main className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden">
          {activeView === 'editor' && (
            <>
              {/* Mobile Editor / Console Switcher */}
              <div className="lg:hidden shrink-0 flex items-center gap-1 p-1.5 border-b border-slate-200 dark:border-slate-800 bg-slate-100/80 dark:bg-slate-900/70">
                <button
                  type="button"
                  onClick={() => setMobileEditorTab('code')}
                  className={`flex-1 min-h-[38px] px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                    mobileEditorTab === 'code'
                      ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  Código ({activeFile?.path.split('/').pop() ?? 'Archivo'})
                </button>
                <button
                  type="button"
                  onClick={() => setMobileEditorTab('console')}
                  className={`flex-1 min-h-[38px] px-3 py-1.5 text-xs font-medium rounded-md transition-colors tabular-nums ${
                    mobileEditorTab === 'console'
                      ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  Consola Gradle{errorBadgeCount > 0 ? ` (${errorBadgeCount})` : ''}
                </button>
              </div>

              <div
                className={
                  mobileEditorTab === 'code'
                    ? 'flex-1 flex flex-col min-h-0'
                    : 'hidden lg:flex lg:flex-1 lg:flex-col lg:min-h-0'
                }
              >
                <CodeEditorPane
                  file={activeFile}
                  diagnostics={liveDiagnostics}
                  onChangeContent={handleUpdateFileContent}
                  onQuickTask={(cmd) => {
                    setMobileEditorTab('console');
                    void executeGradleCommand(cmd);
                  }}
                  isRunning={isRunning}
                />
              </div>

              <div
                className={
                  mobileEditorTab === 'console'
                    ? 'flex-1 flex flex-col min-h-0'
                    : 'hidden lg:flex lg:flex-col lg:shrink-0'
                }
              >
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
                      setMobileEditorTab('code');
                    }
                  }}
                />
              </div>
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
              files={files}
              parsedProject={parsedProject}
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
              artifacts={workspaceArtifacts}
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
              linkedRepo={linkedGitHubRepo}
              repoChanges={repoChanges}
              onToggleAutoWorkflows={handleToggleAutoWorkflows}
              onEnsureWorkflowNow={handleEnsureWorkflowNow}
              onPushFilesPreparation={handlePushFilesPreparation}
              onOpenGitHubRepository={handleOpenGitHubRepository}
              onUnlinkGitHubRepository={() => setLinkedGitHubRepo(null)}
              onGitHubPushSuccess={handleGitHubPushSuccess}
              onOpenFileInEditor={(path) => {
                setActiveFilePath(path);
                setMobileEditorTab('code');
                setActiveView('editor');
              }}
            />
          )}
        </main>
      </div>

      {/* Mobile Fixed Bottom Tab Bar */}
      <nav
        aria-label="Navegación móvil"
        className="lg:hidden fixed bottom-0 left-0 right-0 z-40 h-[52px] bg-white/95 dark:bg-slate-950/95 backdrop-blur-md border-t border-slate-200 dark:border-slate-800 grid grid-cols-6 items-center px-1 pb-[env(safe-area-inset-bottom)]"
      >
        {navItems.map((item) => {
          const Icon = item.icon;
          const isActive = activeView === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveView(item.id)}
              className={`min-h-[44px] flex flex-col items-center justify-center gap-0.5 rounded-md transition-colors ${
                isActive
                  ? 'text-emerald-600 dark:text-emerald-400 font-semibold'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span className="text-[10px] leading-none tracking-tight whitespace-nowrap">
                {item.shortLabel}
              </span>
            </button>
          );
        })}
      </nav>

      <OfflineIndicator />
    </div>
  );
}
