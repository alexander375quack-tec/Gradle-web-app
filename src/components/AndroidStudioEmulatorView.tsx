import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Archive,
  BatteryCharging,
  Camera,
  CheckCircle2,
  Circle,
  Cpu,
  FolderOpen,
  Layers,
  Link2,
  Lock,
  MapPin,
  Moon,
  Package,
  Play,
  Power,
  RefreshCw,
  RotateCw,
  Search,
  Settings,
  Smartphone,
  Square,
  Sun,
  Terminal,
  Trash2,
  Triangle,
  Vibrate,
  Volume2,
  Wifi,
  WifiOff,
  XCircle,
} from 'lucide-react';
import {
  AndroidRuntimeExecution,
  executeProjectInAndroidSandbox,
  parseAndroidLayouts,
  parseAndroidManifest,
} from '../gradle/androidInspector';
import {
  ArtifactVerificationReport,
  verifyAndExecuteDeb,
  verifyAndExecuteJar,
} from '../gradle/artifactVerifier';
import {
  BuildArtifact,
  BuildRunResult,
  ParsedGradleProject,
  ProjectFile,
} from '../gradle/types';

interface AndroidStudioEmulatorViewProps {
  files: ProjectFile[];
  parsedProject: ParsedGradleProject;
  latestRun: BuildRunResult | null;
  artifacts?: BuildArtifact[];
  isRunning: boolean;
  onExecuteCommand: (cmd: string) => Promise<void>;
  onJumpToFile: (path: string) => void;
  onSwitchToAndroidTemplate: () => void;
}

type AvdDeviceId = 'pixel-8-pro' | 'pixel-7a' | 'nexus-5x' | 'pixel-tablet';
type EmulatorScreen =
  | 'launcher'
  | 'app'
  | 'settings'
  | 'apk-inspector'
  | 'pkg-runner'
  | 'adb-shell'
  | 'recents';
type ToolWindowTab = 'logcat' | 'inspector' | 'controls';
type LogcatLevel = 'V' | 'D' | 'I' | 'W' | 'E';
type NetworkProfile = 'wifi-5g' | 'wifi-only' | 'lte' | 'airplane';
type LifecycleState = 'CREATED' | 'STARTED' | 'RESUMED' | 'PAUSED' | 'STOPPED';
type ZoomMode = 'auto' | 0.85 | 1;

interface AvdProfile {
  id: AvdDeviceId;
  name: string;
  androidVersion: string;
  apiLevel: number;
  resolution: string;
  dpi: string;
  ram: string;
  portraitWidth: number;
  portraitHeight: number;
  isTablet?: boolean;
}

interface LogcatEntry {
  id: string;
  time: string;
  pid: number;
  level: LogcatLevel;
  tag: string;
  message: string;
}

const AVD_PROFILES: AvdProfile[] = [
  {
    id: 'pixel-8-pro',
    name: 'Pixel 8 Pro',
    androidVersion: 'Android 15',
    apiLevel: 35,
    resolution: '1344 × 2992',
    dpi: '489 dpi',
    ram: '12 GB',
    portraitWidth: 340,
    portraitHeight: 650,
  },
  {
    id: 'pixel-7a',
    name: 'Pixel 7a',
    androidVersion: 'Android 14',
    apiLevel: 34,
    resolution: '1080 × 2400',
    dpi: '429 dpi',
    ram: '8 GB',
    portraitWidth: 326,
    portraitHeight: 630,
  },
  {
    id: 'nexus-5x',
    name: 'Nexus 5X',
    androidVersion: 'Android 11',
    apiLevel: 30,
    resolution: '1080 × 1920',
    dpi: '420 dpi',
    ram: '2 GB',
    portraitWidth: 316,
    portraitHeight: 580,
  },
  {
    id: 'pixel-tablet',
    name: 'Pixel Tablet',
    androidVersion: 'Android 15',
    apiLevel: 35,
    resolution: '2560 × 1600',
    dpi: '320 dpi',
    ram: '8 GB',
    portraitWidth: 420,
    portraitHeight: 590,
    isTablet: true,
  },
];

function formatLogcatTime(): string {
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  const ss = String(now.getSeconds()).padStart(2, '0');
  const ms = String(now.getMilliseconds()).padStart(3, '0');
  return `${hh}:${mm}:${ss}.${ms}`;
}

function formatClockTime(): string {
  const now = new Date();
  return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
}

export const AndroidStudioEmulatorView: React.FC<AndroidStudioEmulatorViewProps> = ({
  files,
  parsedProject,
  latestRun,
  artifacts,
  isRunning,
  onExecuteCommand,
  onJumpToFile,
  onSwitchToAndroidTemplate,
}) => {
  const allArtifacts = useMemo(() => {
    const byPath = new Map<string, BuildArtifact>();
    for (const art of artifacts ?? []) {
      byPath.set(art.path, art);
    }
    for (const art of latestRun?.artifacts ?? []) {
      byPath.set(art.path, art);
    }
    return Array.from(byPath.values());
  }, [artifacts, latestRun]);

  const packageArtifacts = useMemo(
    () =>
      allArtifacts.filter(
        (a) => (a.kind === 'jar' && !a.path.endsWith('-sources.jar')) || a.kind === 'deb'
      ),
    [allArtifacts]
  );
  const manifest = useMemo(
    () => parseAndroidManifest(files, parsedProject),
    [files, parsedProject]
  );
  const layouts = useMemo(() => parseAndroidLayouts(files), [files]);

  const androidModule = useMemo(
    () =>
      parsedProject.modules.find((m) => m.androidConfig) ??
      parsedProject.modules.find((m) => m.mainClass) ??
      parsedProject.modules[0],
    [parsedProject]
  );

  const isAndroidProject = Boolean(
    manifest ||
      androidModule?.androidConfig ||
      parsedProject.modules.some((m) =>
        m.plugins.some((p) => p.id.includes('android'))
      )
  );

  const appPackage =
    manifest?.packageName ??
    androidModule?.androidConfig?.applicationId ??
    androidModule?.androidConfig?.namespace ??
    androidModule?.group ??
    'com.ejemplo.app';

  const appLabel = manifest?.appLabel ?? parsedProject.rootProjectName;
  const appVersionName =
    androidModule?.androidConfig?.versionName ?? androidModule?.version ?? '1.0.0';

  const availableEntries = useMemo(() => {
    const entries: Array<{ label: string; fqcn: string }> = [];
    if (manifest) {
      for (const act of manifest.activities) {
        entries.push({ label: act.shortName, fqcn: act.name });
      }
    }
    if (androidModule?.mainClass && !entries.some((e) => e.fqcn === androidModule.mainClass)) {
      entries.push({
        label: androidModule.mainClass.split('.').pop() ?? androidModule.mainClass,
        fqcn: androidModule.mainClass,
      });
    }
    if (entries.length === 0) {
      entries.push({ label: 'MainActivity', fqcn: `${appPackage}.MainActivity` });
    }
    return entries;
  }, [manifest, androidModule, appPackage]);

  const [selectedDeviceId, setSelectedDeviceId] = useState<AvdDeviceId>('pixel-8-pro');
  const [selectedEntryFqcn, setSelectedEntryFqcn] = useState<string>(
    availableEntries[0]?.fqcn ?? 'MainActivity'
  );
  const [isLandscape, setIsLandscape] = useState<boolean>(false);
  const [isBooting, setIsBooting] = useState<boolean>(false);
  const [isScreenLocked, setIsScreenLocked] = useState<boolean>(false);
  const [quickSettingsOpen, setQuickSettingsOpen] = useState<boolean>(false);
  const [activeScreen, setActiveScreen] = useState<EmulatorScreen>('launcher');
  const [screenHistory, setScreenHistory] = useState<EmulatorScreen[]>(['launcher']);
  const [installedApk, setInstalledApk] = useState<boolean>(false);
  const [lifecycleState, setLifecycleState] = useState<LifecycleState>('RESUMED');
  const [runtimeExecution, setRuntimeExecution] = useState<AndroidRuntimeExecution | null>(
    null
  );
  const [androidDarkTheme, setAndroidDarkTheme] = useState<boolean>(false);
  const [batteryLevel, setBatteryLevel] = useState<number>(86);
  const [isCharging, setIsCharging] = useState<boolean>(true);
  const [networkProfile, setNetworkProfile] = useState<NetworkProfile>('wifi-5g');
  const [volumeLevel, setVolumeLevel] = useState<number>(7);
  const [showVolumeHud, setShowVolumeHud] = useState<boolean>(false);
  const [gpsCoords, setGpsCoords] = useState<{ label: string; lat: string; lon: string }>({
    label: 'Ciudad de México',
    lat: '19.4326',
    lon: '-99.1332',
  });
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [launcherSearch, setLauncherSearch] = useState<string>('');
  const [intentExtraInput, setIntentExtraInput] = useState<string>('A84920');
  const [deepLinkInput, setDeepLinkInput] = useState<string>('myapp://detalle?id=42');
  const [widgetValues, setWidgetValues] = useState<Record<string, string | boolean>>({});
  const [zoomMode, setZoomMode] = useState<ZoomMode>('auto');
  const [stageWidth, setStageWidth] = useState<number>(0);
  const [pkgReport, setPkgReport] = useState<ArtifactVerificationReport | null>(null);
  const [isVerifyingPkg, setIsVerifyingPkg] = useState<boolean>(false);

  // Right Tool Window State
  const [toolTab, setToolTab] = useState<ToolWindowTab>('logcat');
  const [logcatFilterLevel, setLogcatFilterLevel] = useState<'ALL' | LogcatLevel>('ALL');
  const [logcatSearch, setLogcatSearch] = useState<string>('');
  const [logcatEntries, setLogcatEntries] = useState<LogcatEntry[]>(() => [
    {
      id: 'boot-1',
      time: formatLogcatTime(),
      pid: 512,
      level: 'I',
      tag: 'SystemServer',
      message: 'AVD inicializado · Android Runtime listo para recibir APK, JAR y DEB.',
    },
  ]);

  // Mini ADB shell inside emulated device
  const [adbInput, setAdbInput] = useState<string>('');
  const [adbLines, setAdbLines] = useState<string[]>([
    'emulator_arm64:/ $ getprop ro.build.version.sdk',
    '35',
  ]);

  const stageContainerRef = useRef<HTMLDivElement | null>(null);
  const logcatEndRef = useRef<HTMLDivElement | null>(null);
  const volumeTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const el = stageContainerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        setStageWidth(entry.contentRect.width);
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    setSelectedEntryFqcn((prev) =>
      availableEntries.some((e) => e.fqcn === prev)
        ? prev
        : availableEntries[0]?.fqcn ?? prev
    );
  }, [availableEntries]);

  const activeDevice =
    AVD_PROFILES.find((d) => d.id === selectedDeviceId) ?? AVD_PROFILES[0];

  const appendLogcat = (level: LogcatLevel, tag: string, message: string, pid = 2410) => {
    setLogcatEntries((prev) => [
      ...prev.slice(-199),
      {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        time: formatLogcatTime(),
        pid,
        level,
        tag,
        message,
      },
    ]);
  };

  const showAndroidToast = (msg: string) => {
    setToastMessage(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToastMessage(null), 2400);
  };

  useEffect(() => {
    logcatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [logcatEntries.length]);

  const navigateScreen = (next: EmulatorScreen) => {
    setQuickSettingsOpen(false);
    setScreenHistory((prev) =>
      prev[prev.length - 1] === next ? prev : [...prev.slice(-7), next]
    );
    setActiveScreen(next);
  };

  const handleNavBack = () => {
    if (quickSettingsOpen) {
      setQuickSettingsOpen(false);
      return;
    }
    if (screenHistory.length > 1) {
      const updated = screenHistory.slice(0, -1);
      setScreenHistory(updated);
      const target = updated[updated.length - 1];
      if (activeScreen === 'app' && target !== 'app') {
        setLifecycleState('PAUSED');
        appendLogcat('D', 'ActivityLifecycle', `${selectedEntryFqcn} -> onPause()`);
      }
      setActiveScreen(target);
    } else {
      setActiveScreen('launcher');
    }
  };

  const handleNavHome = () => {
    setQuickSettingsOpen(false);
    if (activeScreen === 'app') {
      setLifecycleState('STOPPED');
      appendLogcat('D', 'ActivityLifecycle', `${selectedEntryFqcn} -> onStop()`);
    }
    navigateScreen('launcher');
  };

  const handleLaunchApp = (entryOverride?: string) => {
    const entry = entryOverride ?? selectedEntryFqcn;
    const execResult = executeProjectInAndroidSandbox(files, parsedProject, entry);
    setRuntimeExecution(execResult);
    setInstalledApk(execResult.compiledOk);
    setIsScreenLocked(false);

    if (!execResult.compiledOk) {
      appendLogcat(
        'E',
        'AndroidRuntime',
        `Fallo al compilar o iniciar ${entry}: ${execResult.errors[0] ?? 'Error desconocido'}`
      );
      showAndroidToast('Error de compilación: revisa Logcat');
      navigateScreen('app');
      return;
    }

    setLifecycleState('RESUMED');
    appendLogcat(
      'I',
      'ActivityTaskManager',
      `START u0 {act=android.intent.action.MAIN cmp=${appPackage}/${entry}}`
    );
    appendLogcat('D', 'ActivityLifecycle', `${entry} -> onCreate() -> onStart() -> onResume()`);
    for (const line of execResult.stdout) {
      appendLogcat('I', 'System.out', line, 3104);
    }
    navigateScreen('app');
  };

  const handleCompileAndInstall = async () => {
    const taskCmd = isAndroidProject
      ? './gradlew assembleDebug'
      : './gradlew build';
    appendLogcat('I', 'GradleBuild', `Iniciando ${taskCmd} para ${appPackage}...`, 1120);
    await onExecuteCommand(taskCmd);

    const execResult = executeProjectInAndroidSandbox(
      files,
      parsedProject,
      selectedEntryFqcn
    );
    setRuntimeExecution(execResult);

    if (execResult.compiledOk) {
      setInstalledApk(true);
      setIsScreenLocked(false);
      appendLogcat(
        'I',
        'PackageManager',
        `APK instalado correctamente (${execResult.classCount} clases) · ${appPackage} v${appVersionName}`,
        1402
      );
      appendLogcat(
        'I',
        'ActivityManager',
        `Lanzando ${selectedEntryFqcn}...`,
        1402
      );
      setLifecycleState('RESUMED');
      for (const line of execResult.stdout) {
        appendLogcat('I', 'System.out', line, 3104);
      }
      navigateScreen('app');
      showAndroidToast(`Instalado: ${appLabel}`);
    } else {
      appendLogcat(
        'E',
        'GradleBuild',
        execResult.errors[0] ?? 'Error de compilación al generar APK.',
        1120
      );
      showAndroidToast('La compilación falló · Revisa Logcat');
    }
  };

  const handleColdBoot = () => {
    setIsBooting(true);
    setQuickSettingsOpen(false);
    setIsScreenLocked(false);
    appendLogcat(
      'I',
      'EmulatorConsole',
      `Reiniciando AVD ${activeDevice.name} (${activeDevice.androidVersion})...`,
      500
    );
    window.setTimeout(() => {
      setIsBooting(false);
      setActiveScreen('launcher');
      setScreenHistory(['launcher']);
      appendLogcat(
        'I',
        'SystemServer',
        `Sistema listo · API ${activeDevice.apiLevel} (${activeDevice.resolution})`,
        512
      );
    }, 850);
  };

  const handleVolumeChange = (delta: number) => {
    const next = Math.max(0, Math.min(15, volumeLevel + delta));
    setVolumeLevel(next);
    setShowVolumeHud(true);
    appendLogcat('D', 'AudioManager', `Volumen multimedia ajustado a ${next}/15`);
    if (volumeTimerRef.current) window.clearTimeout(volumeTimerRef.current);
    volumeTimerRef.current = window.setTimeout(() => setShowVolumeHud(false), 1800);
  };

  const handleScreenshot = () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="540" height="960" viewBox="0 0 540 960">
  <rect width="540" height="960" rx="36" fill="${androidDarkTheme ? '#0f172a' : '#f8fafc'}"/>
  <rect x="0" y="0" width="540" height="56" fill="#059669"/>
  <text x="28" y="36" fill="#ffffff" font-family="sans-serif" font-size="18" font-weight="700">${appLabel} (${activeDevice.name})</text>
  <text x="28" y="100" fill="${androidDarkTheme ? '#e2e8f0' : '#0f172a'}" font-family="sans-serif" font-size="16" font-weight="600">Pantalla: ${activeScreen} · ${appPackage}</text>
  <text x="28" y="136" fill="#64748b" font-family="monospace" font-size="13">API ${activeDevice.apiLevel} · ${activeDevice.resolution} · Batería ${batteryLevel}%</text>
  ${(runtimeExecution?.stdout ?? ['Sistema Android listo'])
    .slice(0, 12)
    .map(
      (line, idx) =>
        `<text x="28" y="${188 + idx * 28}" fill="${androidDarkTheme ? '#34d399' : '#065f46'}" font-family="monospace" font-size="14">${line
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')}</text>`
    )
    .join('\n  ')}
</svg>`;
    const blob = new Blob([svg], { type: 'image/svg+xml' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${parsedProject.rootProjectName}-avd-screenshot.svg`;
    a.click();
    URL.revokeObjectURL(url);
    appendLogcat('I', 'ScreenshotManager', 'Captura de pantalla exportada desde el emulador.');
    showAndroidToast('Captura guardada');
  };

  const handleRunPackageArtifact = async (art: BuildArtifact) => {
    if (art.kind !== 'jar' && art.kind !== 'deb') return;
    setIsVerifyingPkg(true);
    try {
      const report =
        art.kind === 'jar'
          ? await verifyAndExecuteJar(art, files, parsedProject)
          : await verifyAndExecuteDeb(art, files, parsedProject);
      setPkgReport(report);
      appendLogcat(
        report.validFormat && report.executedOk ? 'I' : 'E',
        art.kind === 'jar' ? 'JvmSandbox' : 'PackageInstaller',
        `${art.path.split('/').pop()} · formato=${report.validFormat ? 'OK' : 'ERR'} · exec=${report.executedOk ? 'OK' : 'ERR'}`,
        3410
      );
      for (const line of report.stdout.slice(0, 8)) {
        appendLogcat('I', 'System.out', line, 3410);
      }
      showAndroidToast(
        report.validFormat && report.executedOk
          ? `${art.kind.toUpperCase()} ejecutado OK`
          : `Error en ${art.kind.toUpperCase()}`
      );
    } finally {
      setIsVerifyingPkg(false);
    }
  };

  const handleAdbCommand = async (e: React.FormEvent) => {
    e.preventDefault();
    const cmd = adbInput.trim();
    if (!cmd) return;
    setAdbInput('');
    const nextLines = [...adbLines, `emulator_arm64:/ $ ${cmd}`];

    if (cmd === 'help') {
      nextLines.push(
        'Comandos: ls /build, java -jar <jar>, dpkg-deb -I <deb>, dpkg-deb -c <deb>, dpkg -i <deb>, pm list packages, getprop ro.build.version.sdk, dumpsys battery, am start, logcat -c, clear'
      );
    } else if (cmd === 'clear') {
      setAdbLines([]);
      return;
    } else if (cmd === 'ls /build' || cmd === 'ls build') {
      if (allArtifacts.length === 0) {
        nextLines.push('(sin artefactos; ejecuta ./gradlew build, jar o packageDeb)');
      } else {
        for (const a of allArtifacts.slice(0, 20)) {
          nextLines.push(`${a.kind.padEnd(8)} ${a.sizeBytes}B  ${a.path}`);
        }
      }
    } else if (cmd.startsWith('java -jar')) {
      const arg = cmd.replace(/^java\s+-jar\s*/, '').trim();
      const targetJar =
        allArtifacts.find(
          (a) => a.kind === 'jar' && !a.path.endsWith('-sources.jar') && (arg ? a.path.endsWith(arg) || a.path === arg : true)
        ) ?? null;
      if (!targetJar) {
        nextLines.push(`Error: no se encontró el JAR '${arg || '*.jar'}'. Ejecuta ./gradlew jar primero.`);
      } else {
        const rep = await verifyAndExecuteJar(targetJar, files, parsedProject);
        nextLines.push(`Main-Class: ${rep.mainClass ?? '(sin Main-Class)'}`);
        nextLines.push(...(rep.stdout.length > 0 ? rep.stdout : [rep.error ?? 'Sin salida']));
        appendLogcat('I', 'JvmSandbox', `adb java -jar ${targetJar.path.split('/').pop()}`);
      }
    } else if (cmd.startsWith('dpkg-deb -I') || cmd.startsWith('dpkg-deb -c') || cmd.startsWith('dpkg -i')) {
      const isInfo = cmd.startsWith('dpkg-deb -I');
      const isContents = cmd.startsWith('dpkg-deb -c');
      const arg = cmd.replace(/^dpkg(?:-deb)?\s+-[Ici]\s*/, '').trim();
      const targetDeb =
        allArtifacts.find(
          (a) => a.kind === 'deb' && (arg ? a.path.endsWith(arg) || a.path === arg : true)
        ) ?? null;
      if (!targetDeb) {
        nextLines.push(`dpkg: error: no se encontró '${arg || '*.deb'}'. Ejecuta ./gradlew packageDeb primero.`);
      } else {
        const rep = await verifyAndExecuteDeb(targetDeb, files, parsedProject);
        if (isInfo) {
          nextLines.push(...(rep.controlText ?? '').trim().split('\n'));
        } else if (isContents) {
          for (const ent of rep.entries) {
            nextLines.push(`${ent.mode ?? '0644'}  ${String(ent.sizeBytes).padStart(7)}  ${ent.path}`);
          }
        } else {
          nextLines.push(...rep.stdout);
        }
        appendLogcat('I', 'PackageInstaller', `adb ${cmd}`);
      }
    } else if (cmd === 'pm list packages') {
      nextLines.push('package:com.android.settings');
      nextLines.push('package:com.android.shell');
      if (installedApk) nextLines.push(`package:${appPackage}`);
    } else if (cmd.startsWith('getprop')) {
      nextLines.push(String(activeDevice.apiLevel));
    } else if (cmd === 'dumpsys battery') {
      nextLines.push(`  level: ${batteryLevel}`);
      nextLines.push(`  AC powered: ${isCharging}`);
    } else if (cmd.startsWith('am start')) {
      nextLines.push(`Starting: Intent { cmp=${appPackage}/${selectedEntryFqcn} }`);
      setAdbLines(nextLines);
      handleLaunchApp();
      return;
    } else if (cmd === 'logcat -c') {
      setLogcatEntries([]);
      nextLines.push('Logcat buffer limpiado.');
    } else {
      const debMatch = allArtifacts.find(
        (a) => a.kind === 'deb' && a.path.split('/').pop()?.startsWith(`${cmd}_`)
      );
      if (debMatch) {
        const rep = await verifyAndExecuteDeb(debMatch, files, parsedProject);
        nextLines.push(...rep.stdout);
      } else {
        nextLines.push(`sh: ${cmd}: ejecutado en entorno emulado (usa 'help' para ver comandos)`);
      }
    }

    setAdbLines(nextLines.slice(-45));
  };

  const handleTriggerLifecycle = (targetState: LifecycleState) => {
    setLifecycleState(targetState);
    const hook =
      targetState === 'CREATED'
        ? 'onCreate()'
        : targetState === 'STARTED'
        ? 'onStart()'
        : targetState === 'RESUMED'
        ? 'onResume()'
        : targetState === 'PAUSED'
        ? 'onPause()'
        : 'onStop()';
    appendLogcat('D', 'ActivityLifecycle', `${selectedEntryFqcn} -> ${hook}`);
    showAndroidToast(`Ciclo: ${hook}`);
  };

  const handleSendIntentTest = (e: React.FormEvent) => {
    e.preventDefault();
    const payload = intentExtraInput.trim();
    if (!payload) return;
    const execResult = executeProjectInAndroidSandbox(
      files,
      parsedProject,
      selectedEntryFqcn
    );
    setRuntimeExecution(execResult);
    appendLogcat(
      'I',
      'IntentDispatcher',
      `Intent enviado a ${selectedEntryFqcn} extra("input"="${payload}")`
    );
    for (const line of execResult.stdout) {
      appendLogcat('I', 'System.out', line, 3104);
    }
    showAndroidToast(`Intent recibido: ${payload}`);
  };

  const filteredLogcat = logcatEntries.filter((entry) => {
    if (logcatFilterLevel !== 'ALL' && entry.level !== logcatFilterLevel) return false;
    if (
      logcatSearch.trim() &&
      !`${entry.tag} ${entry.message}`
        .toLowerCase()
        .includes(logcatSearch.trim().toLowerCase())
    ) {
      return false;
    }
    return true;
  });

  const frameWidth = isLandscape
    ? Math.min(540, activeDevice.portraitHeight)
    : activeDevice.portraitWidth;
  const frameHeight = isLandscape
    ? Math.max(300, activeDevice.portraitWidth - 10)
    : activeDevice.portraitHeight;

  const autoScale =
    stageWidth > 0 ? Math.min(1, Math.max(0.68, (stageWidth - 72) / (frameWidth + 44))) : 1;
  const activeScale = zoomMode === 'auto' ? autoScale : zoomMode;

  const primaryLayout = layouts[0];

  const renderAndroidScreenContent = () => {
    if (isBooting) {
      return (
        <div className="flex-1 bg-slate-950 text-white flex flex-col items-center justify-center p-6 text-center select-none">
          <div className="w-12 h-12 rounded-2xl bg-emerald-600/20 border border-emerald-500/40 flex items-center justify-center mb-4">
            <Smartphone className="w-6 h-6 text-emerald-400" />
          </div>
          <p className="text-sm font-semibold tracking-tight">android</p>
          <p className="text-[11px] text-slate-400 mt-1 tabular-nums">
            Iniciando {activeDevice.androidVersion} · API {activeDevice.apiLevel}
          </p>
        </div>
      );
    }

    if (isScreenLocked) {
      return (
        <div className="flex-1 bg-slate-900 text-white flex flex-col items-center justify-between p-6 text-center select-none">
          <div className="mt-8">
            <p className="text-4xl font-light tabular-nums">{formatClockTime()}</p>
            <p className="text-xs text-slate-400 mt-1">
              {activeDevice.name} · {batteryLevel}% {isCharging ? 'Cargando' : ''}
            </p>
          </div>
          <div className="w-full max-w-[210px] rounded-xl bg-slate-800/80 border border-slate-700 p-3 text-left text-xs">
            <p className="font-medium text-slate-200">{appLabel}</p>
            <p className="text-slate-400 mt-0.5">
              {installedApk
                ? 'APK compilado listo para probar'
                : 'Pulsa desbloquear para probar la app'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              setIsScreenLocked(false);
              appendLogcat('I', 'KeyguardView', 'Pantalla desbloqueada por el usuario.');
            }}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-xs font-semibold text-white transition-colors"
          >
            <Lock className="w-3.5 h-3.5" />
            Desbloquear pantalla
          </button>
        </div>
      );
    }

    if (activeScreen === 'launcher') {
      const apps = [
        {
          id: 'user-app',
          title: appLabel,
          subtitle: installedApk ? 'Instalada' : 'Proyecto',
          onOpen: () => handleLaunchApp(),
          icon: Play,
          accent: true,
        },
        {
          id: 'pkg-runner',
          title: 'Paquetes',
          subtitle: `${packageArtifacts.length} JAR / DEB`,
          onOpen: () => navigateScreen('pkg-runner'),
          icon: Package,
        },
        {
          id: 'apk',
          title: 'Inspector APK',
          subtitle: `${allArtifacts.length} artefactos`,
          onOpen: () => navigateScreen('apk-inspector'),
          icon: FolderOpen,
        },
        {
          id: 'adb',
          title: 'Terminal ADB',
          subtitle: 'Shell + dpkg/jar',
          onOpen: () => navigateScreen('adb-shell'),
          icon: Terminal,
        },
        {
          id: 'settings',
          title: 'Ajustes',
          subtitle: activeDevice.androidVersion,
          onOpen: () => navigateScreen('settings'),
          icon: Settings,
        },
      ].filter((a) =>
        launcherSearch.trim()
          ? a.title.toLowerCase().includes(launcherSearch.toLowerCase())
          : true
      );

      return (
        <div
          className={`flex-1 flex flex-col justify-between p-4 select-none ${
            androidDarkTheme
              ? 'bg-slate-950 text-slate-100'
              : 'bg-slate-100 text-slate-900'
          }`}
        >
          <div>
            <div className="mt-2 mb-4">
              <p className="text-2xl font-semibold tracking-tight tabular-nums">
                {formatClockTime()}
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                {gpsCoords.label} · {activeDevice.androidVersion}
              </p>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              {apps.map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={item.onOpen}
                    className={`flex items-center gap-2.5 p-2.5 rounded-xl border text-left transition-colors ${
                      item.accent
                        ? 'bg-emerald-600/10 border-emerald-500/40 hover:bg-emerald-600/20'
                        : androidDarkTheme
                        ? 'bg-slate-900 border-slate-800 hover:bg-slate-800'
                        : 'bg-white border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    <span
                      className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
                        item.accent
                          ? 'bg-emerald-600 text-white'
                          : androidDarkTheme
                          ? 'bg-slate-800 text-slate-200'
                          : 'bg-slate-100 text-slate-700'
                      }`}
                    >
                      <Icon className="w-4 h-4" />
                    </span>
                    <span className="min-w-0">
                      <span className="block text-xs font-semibold truncate">
                        {item.title}
                      </span>
                      <span className="block text-[10px] text-slate-500 dark:text-slate-400 truncate">
                        {item.subtitle}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-2">
            <div
              className={`flex items-center gap-2 px-3 py-2 rounded-xl border text-xs ${
                androidDarkTheme
                  ? 'bg-slate-900 border-slate-800 text-slate-200'
                  : 'bg-white border-slate-200 text-slate-700'
              }`}
            >
              <Search className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              <input
                type="text"
                value={launcherSearch}
                onChange={(e) => setLauncherSearch(e.target.value)}
                placeholder="Buscar app instalada..."
                className="w-full bg-transparent outline-none text-xs"
              />
            </div>
          </div>
        </div>
      );
    }

    if (activeScreen === 'app') {
      return (
        <div
          className={`flex-1 flex flex-col min-h-0 overflow-hidden ${
            androidDarkTheme
              ? 'bg-slate-950 text-slate-100'
              : 'bg-white text-slate-900'
          }`}
        >
          {/* Material 3 Top AppBar inside emulated Android */}
          <div className="shrink-0 px-3.5 py-2.5 bg-emerald-600 text-white flex items-center justify-between gap-2">
            <div className="min-w-0">
              <p className="text-xs font-semibold truncate">{appLabel}</p>
              <p className="text-[10px] text-emerald-100 truncate font-mono">
                {appPackage} · {lifecycleState}
              </p>
            </div>
            <button
              type="button"
              onClick={() => handleLaunchApp()}
              className="px-2 py-1 rounded text-[10px] font-semibold bg-emerald-700 hover:bg-emerald-800 whitespace-nowrap shrink-0"
            >
              Relanzar
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-3.5 space-y-3 text-xs">
            {runtimeExecution && !runtimeExecution.compiledOk && (
              <div className="p-2.5 rounded-lg border border-rose-500/40 bg-rose-500/10 text-rose-600 dark:text-rose-400 space-y-1">
                <p className="font-semibold">Error en tiempo de compilación/ejecución</p>
                {runtimeExecution.errors.map((err, idx) => (
                  <p key={idx} className="font-mono text-[11px] break-words">
                    {err}
                  </p>
                ))}
              </div>
            )}

            {/* Parsed XML Layout Interactive Preview if layout XML exists */}
            {primaryLayout && primaryLayout.widgets.length > 0 && (
              <div
                className={`p-3 rounded-lg border space-y-2.5 ${
                  androidDarkTheme
                    ? 'bg-slate-900 border-slate-800'
                    : 'bg-slate-50 border-slate-200'
                }`}
              >
                <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                  Vista renderizada ({primaryLayout.name})
                </p>
                {primaryLayout.widgets.map((w) => {
                  if (w.type === 'TextView') {
                    return (
                      <p key={w.id} className="text-xs font-medium">
                        {w.text || w.id}
                      </p>
                    );
                  }
                  if (w.type === 'EditText') {
                    const val =
                      typeof widgetValues[w.id] === 'string'
                        ? (widgetValues[w.id] as string)
                        : w.text ?? '';
                    return (
                      <input
                        key={w.id}
                        type="text"
                        value={val}
                        placeholder={w.hint || w.id}
                        onChange={(e) =>
                          setWidgetValues((prev) => ({ ...prev, [w.id]: e.target.value }))
                        }
                        className={`w-full px-2.5 py-1.5 rounded border text-xs ${
                          androidDarkTheme
                            ? 'bg-slate-950 border-slate-700 text-slate-100'
                            : 'bg-white border-slate-300 text-slate-900'
                        }`}
                      />
                    );
                  }
                  if (w.type === 'Button') {
                    return (
                      <button
                        key={w.id}
                        type="button"
                        onClick={() => {
                          appendLogcat(
                            'I',
                            'ViewClick',
                            `onClick(@+id/${w.id}) texto="${w.text || 'Button'}"`
                          );
                          showAndroidToast(`Botón: ${w.text || w.id}`);
                        }}
                        className="w-full px-3 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-700 text-white font-medium text-xs transition-colors"
                      >
                        {w.text || w.id}
                      </button>
                    );
                  }
                  if (w.type === 'Switch' || w.type === 'CheckBox') {
                    const checked = Boolean(widgetValues[w.id]);
                    return (
                      <label
                        key={w.id}
                        className="flex items-center justify-between gap-2 cursor-pointer"
                      >
                        <span>{w.text || w.id}</span>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => {
                            setWidgetValues((prev) => ({
                              ...prev,
                              [w.id]: e.target.checked,
                            }));
                            appendLogcat(
                              'D',
                              'CompoundButton',
                              `@+id/${w.id} cambiado a ${e.target.checked}`
                            );
                          }}
                        />
                      </label>
                    );
                  }
                  if (w.type === 'ProgressBar') {
                    return (
                      <div key={w.id} className="space-y-1">
                        <div className="h-1.5 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                          <div className="h-full w-2/3 rounded-full bg-emerald-600" />
                        </div>
                      </div>
                    );
                  }
                  return null;
                })}
              </div>
            )}

            {/* Activity Execution Output */}
            <div
              className={`p-3 rounded-lg border space-y-1.5 ${
                androidDarkTheme
                  ? 'bg-slate-900 border-slate-800'
                  : 'bg-slate-50 border-slate-200'
              }`}
            >
              <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                <span className="font-semibold">Salida de {selectedEntryFqcn.split('.').pop()}</span>
                <span className="font-mono tabular-nums">
                  {runtimeExecution?.classCount ?? 0} clases
                </span>
              </div>
              {runtimeExecution && runtimeExecution.stdout.length > 0 ? (
                <div className="font-mono text-[11px] space-y-1 text-emerald-700 dark:text-emerald-400">
                  {runtimeExecution.stdout.map((line, i) => (
                    <div key={i} className="break-words">
                      {line}
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Sin salida estándar en este punto de entrada. Usa Intent de prueba o edita la clase para emitir con println().
                </p>
              )}
            </div>

            {/* Interactive Intent / Input Tester */}
            <form
              onSubmit={handleSendIntentTest}
              className={`p-3 rounded-lg border space-y-2 ${
                androidDarkTheme
                  ? 'bg-slate-900 border-slate-800'
                  : 'bg-slate-50 border-slate-200'
              }`}
            >
              <label className="block text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                Probar Intent / entrada de datos
              </label>
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={intentExtraInput}
                  onChange={(e) => setIntentExtraInput(e.target.value)}
                  placeholder="Valor extra del Intent..."
                  className={`flex-1 min-w-0 px-2.5 py-1.5 rounded border text-xs font-mono ${
                    androidDarkTheme
                      ? 'bg-slate-950 border-slate-700 text-slate-100'
                      : 'bg-white border-slate-300 text-slate-900'
                  }`}
                />
                <button
                  type="submit"
                  className="px-2.5 py-1.5 rounded bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-medium whitespace-nowrap shrink-0"
                >
                  Enviar
                </button>
              </div>
            </form>

            {/* Activity Lifecycle Simulator */}
            <div
              className={`p-3 rounded-lg border space-y-2 ${
                androidDarkTheme
                  ? 'bg-slate-900 border-slate-800'
                  : 'bg-slate-50 border-slate-200'
              }`}
            >
              <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                Simular ciclo de vida Activity
              </p>
              <div className="flex flex-wrap gap-1.5">
                {(
                  [
                    ['CREATED', 'onCreate'],
                    ['STARTED', 'onStart'],
                    ['RESUMED', 'onResume'],
                    ['PAUSED', 'onPause'],
                    ['STOPPED', 'onStop'],
                  ] as Array<[LifecycleState, string]>
                ).map(([st, label]) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => handleTriggerLifecycle(st)}
                    className={`px-2 py-1 rounded text-[11px] font-mono border transition-colors ${
                      lifecycleState === st
                        ? 'bg-emerald-600 text-white border-emerald-600'
                        : androidDarkTheme
                        ? 'bg-slate-950 border-slate-700 text-slate-300 hover:bg-slate-800'
                        : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      );
    }

    if (activeScreen === 'settings') {
      return (
        <div
          className={`flex-1 flex flex-col min-h-0 overflow-hidden ${
            androidDarkTheme
              ? 'bg-slate-950 text-slate-100'
              : 'bg-slate-50 text-slate-900'
          }`}
        >
          <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 font-semibold text-sm">
            Ajustes del sistema
          </div>
          <div className="flex-1 overflow-y-auto p-3.5 space-y-2.5 text-xs">
            <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
              <p className="font-semibold">Dispositivo emulado</p>
              <p className="text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                {activeDevice.name} · {activeDevice.androidVersion} (API {activeDevice.apiLevel})
              </p>
              <p className="text-slate-500 dark:text-slate-400 font-mono text-[11px] mt-0.5">
                {activeDevice.resolution} · {activeDevice.dpi} · RAM {activeDevice.ram}
              </p>
            </div>
            <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex items-center justify-between">
              <div>
                <p className="font-semibold">Tema oscuro del sistema</p>
                <p className="text-slate-500 dark:text-slate-400 text-[11px]">
                  Configuración UI_MODE_NIGHT
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setAndroidDarkTheme((v) => !v);
                  appendLogcat('I', 'UiModeManager', `Tema oscuro Android: ${!androidDarkTheme}`);
                }}
                className="px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 text-xs font-medium"
              >
                {androidDarkTheme ? 'Activado' : 'Desactivado'}
              </button>
            </div>
            <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
              <p className="font-semibold">Aplicación configurada</p>
              <p className="font-mono text-[11px] text-emerald-700 dark:text-emerald-400 mt-0.5">
                {appPackage}
              </p>
              <p className="text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                minSdk {androidModule?.androidConfig?.minSdk ?? 24} · targetSdk{' '}
                {androidModule?.androidConfig?.targetSdk ?? 35} · v{appVersionName}
              </p>
            </div>
          </div>
        </div>
      );
    }

    if (activeScreen === 'pkg-runner') {
      return (
        <div
          className={`flex-1 flex flex-col min-h-0 overflow-hidden ${
            androidDarkTheme
              ? 'bg-slate-950 text-slate-100'
              : 'bg-slate-50 text-slate-900'
          }`}
        >
          <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 font-semibold text-sm flex items-center justify-between gap-2">
            <span>Ejecutor .JAR y .DEB</span>
            <span className="text-[11px] font-mono text-slate-500 tabular-nums">
              {packageArtifacts.length} paq.
            </span>
          </div>
          <div className="flex-1 overflow-y-auto p-3.5 space-y-2.5 text-xs">
            {packageArtifacts.length === 0 ? (
              <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-2.5">
                <p className="text-slate-500 dark:text-slate-400">
                  Compila primero un archivo <span className="font-mono">.jar</span> o <span className="font-mono">.deb</span> para verificarlo y ejecutarlo aquí.
                </p>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    disabled={isRunning}
                    onClick={() => void onExecuteCommand('./gradlew jar')}
                    className="px-2.5 py-1.5 rounded bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 font-medium"
                  >
                    Compilar .JAR
                  </button>
                  <button
                    type="button"
                    disabled={isRunning}
                    onClick={() => void onExecuteCommand('./gradlew packageDeb')}
                    className="px-2.5 py-1.5 rounded bg-emerald-600 text-white font-medium"
                  >
                    Compilar .DEB
                  </button>
                </div>
              </div>
            ) : (
              packageArtifacts.map((art) => (
                <div
                  key={art.path}
                  className="p-2.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <p className="font-mono text-[11px] font-medium truncate flex items-center gap-1.5">
                      {art.kind === 'deb' ? (
                        <Package className="w-3.5 h-3.5 text-sky-600 shrink-0" />
                      ) : (
                        <Archive className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                      )}
                      {art.path.split('/').pop()}
                    </p>
                    <p className="text-[10px] text-slate-500 dark:text-slate-400 tabular-nums mt-0.5">
                      {art.kind.toUpperCase()} · {art.sizeBytes} bytes
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={isVerifyingPkg}
                    onClick={() => void handleRunPackageArtifact(art)}
                    className="px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-medium whitespace-nowrap shrink-0"
                  >
                    Ejecutar
                  </button>
                </div>
              ))
            )}

            {pkgReport && (
              <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-semibold flex items-center gap-1">
                    {pkgReport.validFormat && pkgReport.executedOk ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                    ) : (
                      <XCircle className="w-3.5 h-3.5 text-rose-600" />
                    )}
                    {pkgReport.artifactPath.split('/').pop()}
                  </span>
                  <span className="font-mono text-[10px] text-slate-500 tabular-nums">
                    {pkgReport.durationMs} ms
                  </span>
                </div>
                <div className="space-y-1">
                  {pkgReport.checks.map((c) => (
                    <div key={c.id} className="text-[11px] flex items-start gap-1.5">
                      {c.passed ? (
                        <CheckCircle2 className="w-3 h-3 text-emerald-600 shrink-0 mt-0.5" />
                      ) : (
                        <XCircle className="w-3 h-3 text-rose-600 shrink-0 mt-0.5" />
                      )}
                      <span className="text-slate-600 dark:text-slate-300 break-words">
                        <strong>{c.label}:</strong> {c.detail}
                      </span>
                    </div>
                  ))}
                </div>
                <div className="p-2 rounded bg-slate-950 text-emerald-300 font-mono text-[10px] space-y-0.5 max-h-32 overflow-y-auto">
                  {pkgReport.stdout.length > 0 ? (
                    pkgReport.stdout.map((line, i) => (
                      <div key={i} className="break-words">
                        {line}
                      </div>
                    ))
                  ) : (
                    <div className="text-slate-400">
                      {pkgReport.error ?? 'Sin salida estándar.'}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      );
    }

    if (activeScreen === 'apk-inspector') {
      return (
        <div
          className={`flex-1 flex flex-col min-h-0 overflow-hidden ${
            androidDarkTheme
              ? 'bg-slate-950 text-slate-100'
              : 'bg-slate-50 text-slate-900'
          }`}
        >
          <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 font-semibold text-sm">
            Inspector de APK y salidas
          </div>
          <div className="flex-1 overflow-y-auto p-3.5 space-y-2 text-xs">
            {allArtifacts.length === 0 ? (
              <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-2">
                <p className="text-slate-500 dark:text-slate-400">
                  Aún no hay artefactos compilados en memoria.
                </p>
                <button
                  type="button"
                  onClick={() => void handleCompileAndInstall()}
                  className="px-3 py-1.5 rounded bg-emerald-600 text-white font-medium"
                >
                  Compilar e instalar ahora
                </button>
              </div>
            ) : (
              allArtifacts.map((art) => (
                <div
                  key={art.path}
                  className="p-2.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900"
                >
                  <p className="font-mono text-[11px] break-all font-medium">
                    {art.path}
                  </p>
                  <p className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                    {art.kind} · {art.sizeBytes} bytes
                  </p>
                </div>
              ))
            )}
          </div>
        </div>
      );
    }

    if (activeScreen === 'adb-shell') {
      return (
        <div className="flex-1 flex flex-col min-h-0 bg-slate-950 text-emerald-300 font-mono text-[11px]">
          <div className="px-3 py-2 border-b border-slate-800 text-slate-300 font-sans font-semibold text-xs flex items-center justify-between">
            <span>Terminal ADB ({activeDevice.id})</span>
            <span className="text-[10px] text-slate-400">help · java -jar · dpkg-deb</span>
          </div>
          <div className="flex-1 overflow-y-auto p-3 space-y-1">
            {adbLines.map((line, i) => (
              <div key={i} className="break-words whitespace-pre-wrap">
                {line}
              </div>
            ))}
          </div>
          <form
            onSubmit={(ev) => void handleAdbCommand(ev)}
            className="p-2 border-t border-slate-800 flex items-center gap-1.5"
          >
            <span className="text-emerald-500">$</span>
            <input
              type="text"
              value={adbInput}
              onChange={(e) => setAdbInput(e.target.value)}
              placeholder="ls /build | java -jar | dpkg-deb -I"
              className="flex-1 bg-transparent text-slate-100 outline-none text-[11px]"
            />
          </form>
        </div>
      );
    }

    // Recents screen
    return (
      <div
        className={`flex-1 flex flex-col p-4 justify-between ${
          androidDarkTheme ? 'bg-slate-900 text-slate-100' : 'bg-slate-200 text-slate-900'
        }`}
      >
        <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">
          Aplicaciones recientes
        </p>
        <div className="space-y-2.5">
          <button
            type="button"
            onClick={() => handleLaunchApp()}
            className="w-full p-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-left hover:border-emerald-500 transition-colors"
          >
            <p className="text-xs font-semibold">{appLabel}</p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 font-mono">
              {appPackage} · {lifecycleState}
            </p>
          </button>
          <button
            type="button"
            onClick={() => navigateScreen('settings')}
            className="w-full p-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-left hover:border-emerald-500 transition-colors"
          >
            <p className="text-xs font-semibold">Ajustes</p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              {activeDevice.androidVersion}
            </p>
          </button>
        </div>
        <button
          type="button"
          onClick={() => navigateScreen('launcher')}
          className="w-full py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 bg-white/80 dark:bg-slate-950/80"
        >
          Cerrar recientes
        </button>
      </div>
    );
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden bg-white dark:bg-slate-950">
      {/* Android Studio IDE Action Toolbar */}
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900">
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor="avd-select" className="sr-only">
            Dispositivo virtual Android
          </label>
          <select
            id="avd-select"
            value={selectedDeviceId}
            onChange={(e) => {
              const nextId = e.target.value as AvdDeviceId;
              setSelectedDeviceId(nextId);
              const prof = AVD_PROFILES.find((p) => p.id === nextId);
              if (prof) {
                appendLogcat(
                  'I',
                  'AVDManager',
                  `Perfil cambiado a ${prof.name} (${prof.androidVersion}, API ${prof.apiLevel})`
                );
              }
            }}
            className="px-2.5 py-1.5 text-xs rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
          >
            {AVD_PROFILES.map((dev) => (
              <option key={dev.id} value={dev.id}>
                {dev.name} · API {dev.apiLevel} ({dev.androidVersion})
              </option>
            ))}
          </select>

          <label htmlFor="entry-select" className="sr-only">
            Activity o clase de entrada
          </label>
          <select
            id="entry-select"
            value={selectedEntryFqcn}
            onChange={(e) => setSelectedEntryFqcn(e.target.value)}
            className="px-2.5 py-1.5 text-xs font-mono rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
          >
            {availableEntries.map((entry) => (
              <option key={entry.fqcn} value={entry.fqcn}>
                {entry.label}
              </option>
            ))}
          </select>

          {!isAndroidProject && (
            <button
              type="button"
              onClick={onSwitchToAndroidTemplate}
              className="px-2.5 py-1.5 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
            >
              Cargar plantilla Android
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={isRunning || isBooting}
            onClick={() => void handleCompileAndInstall()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
          >
            <Play className="w-3.5 h-3.5" />
            {isRunning ? 'Instalando...' : 'Compilar y ejecutar en AVD'}
          </button>

          <button
            type="button"
            onClick={() => {
              setIsLandscape((v) => !v);
              appendLogcat(
                'I',
                'WindowManager',
                `Orientación cambiada a ${!isLandscape ? 'Horizontal' : 'Vertical'}`
              );
            }}
            title="Rotar pantalla"
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
          >
            <RotateCw className="w-3.5 h-3.5" />
            Rotar
          </button>

          <button
            type="button"
            onClick={handleColdBoot}
            title="Reiniciar sistema Android"
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Reiniciar AVD
          </button>

          <button
            type="button"
            onClick={() => {
              const next: ZoomMode =
                zoomMode === 'auto' ? 0.85 : zoomMode === 0.85 ? 1 : 'auto';
              setZoomMode(next);
            }}
            title="Escala de pantalla del emulador"
            className="px-2.5 py-1.5 text-xs font-mono font-medium rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 tabular-nums"
          >
            Zoom: {zoomMode === 'auto' ? `Auto (${Math.round(activeScale * 100)}%)` : `${Math.round(zoomMode * 100)}%`}
          </button>

          <button
            type="button"
            onClick={handleScreenshot}
            title="Exportar captura de pantalla"
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
          >
            <Camera className="w-3.5 h-3.5" />
            Captura
          </button>
        </div>
      </div>

      {/* Main Emulator + Android Studio Tool Windows Split */}
      <div className="flex-1 grid grid-cols-1 xl:grid-cols-12 min-h-0 overflow-y-auto xl:overflow-hidden">
        {/* Left/Center: Device Emulator Stage */}
        <div
          ref={stageContainerRef}
          className="xl:col-span-6 flex flex-col items-center justify-start p-3 sm:p-4 overflow-auto bg-slate-100/70 dark:bg-slate-900/40 border-b xl:border-b-0 xl:border-r border-slate-200 dark:border-slate-800"
        >
          <div className="mb-2 flex flex-wrap items-center justify-center gap-2 text-xs text-slate-600 dark:text-slate-400 tabular-nums">
            <span className="font-medium text-slate-900 dark:text-slate-100">
              {activeDevice.name}
            </span>
            <span aria-hidden="true">·</span>
            <span>{activeDevice.androidVersion}</span>
            <span aria-hidden="true">·</span>
            <span>
              {isLandscape ? 'Horizontal' : 'Vertical'} ({activeDevice.resolution})
            </span>
          </div>

          <div className="mb-3 inline-flex flex-wrap items-center justify-center gap-1 p-1 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 text-[11px]">
            {(
              [
                ['launcher', 'Inicio'],
                ['app', 'App'],
                ['pkg-runner', `Paquetes (${packageArtifacts.length})`],
                ['adb-shell', 'Terminal ADB'],
              ] as Array<[EmulatorScreen, string]>
            ).map(([scr, lbl]) => (
              <button
                key={scr}
                type="button"
                onClick={() => (scr === 'app' ? handleLaunchApp() : navigateScreen(scr))}
                className={`px-2.5 py-1 rounded-md font-medium transition-colors whitespace-nowrap ${
                  activeScreen === scr
                    ? 'bg-emerald-600 text-white'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>

          <div
            style={{
              height: `${Math.round(frameHeight * activeScale) + 12}px`,
            }}
            className="w-full flex justify-center items-start overflow-visible"
          >
            <div
              style={{
                transform: `scale(${activeScale})`,
                transformOrigin: 'top center',
              }}
              className="flex items-center gap-2 py-1"
            >
              {/* AVD Hardware Bezel */}
              <div
                style={{ width: `${frameWidth}px`, height: `${frameHeight}px` }}
                className="relative rounded-[28px] p-2.5 bg-slate-900 border border-slate-700 shadow-lg flex flex-col transition-all duration-200 shrink-0"
              >
              {/* Speaker / Camera Notch */}
              <div className="h-3 flex items-center justify-center shrink-0 mb-1">
                <div className="w-12 h-1 rounded-full bg-slate-700" />
              </div>

              {/* Inner Screen */}
              <div className="relative flex-1 rounded-[18px] overflow-hidden border border-slate-800 bg-slate-950 flex flex-col min-h-0">
                {/* Android Status Bar (clickable to pull down quick settings) */}
                {!isBooting && (
                  <button
                    type="button"
                    onClick={() => setQuickSettingsOpen((v) => !v)}
                    aria-label="Abrir ajustes rápidos de Android"
                    className={`h-6 px-3 shrink-0 flex items-center justify-between text-[10px] font-medium tabular-nums transition-colors ${
                      androidDarkTheme || isScreenLocked || activeScreen === 'adb-shell'
                        ? 'bg-slate-950 text-slate-200'
                        : 'bg-slate-900 text-slate-100'
                    }`}
                  >
                    <span>{formatClockTime()}</span>
                    <span className="flex items-center gap-1.5">
                      {networkProfile === 'airplane' ? (
                        <WifiOff className="w-3 h-3 text-amber-400" />
                      ) : (
                        <>
                          {networkProfile !== 'lte' && <Wifi className="w-3 h-3" />}
                          <span>
                            {networkProfile === 'wifi-5g'
                              ? '5G'
                              : networkProfile === 'lte'
                              ? 'LTE'
                              : 'Wi-Fi'}
                          </span>
                        </>
                      )}
                      {isCharging && <BatteryCharging className="w-3 h-3 text-emerald-400" />}
                      <span>{batteryLevel}%</span>
                    </span>
                  </button>
                )}

                {/* Pull-down Quick Settings Overlay */}
                {quickSettingsOpen && (
                  <div className="absolute inset-x-0 top-6 z-20 p-3 bg-slate-900/95 text-slate-100 border-b border-slate-700 space-y-2.5 text-xs">
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          const next: NetworkProfile =
                            networkProfile === 'airplane' ? 'wifi-5g' : 'airplane';
                          setNetworkProfile(next);
                          appendLogcat(
                            'I',
                            'ConnectivityManager',
                            `Modo red cambiado a ${next}`
                          );
                        }}
                        className={`p-2 rounded-lg text-left border ${
                          networkProfile !== 'airplane'
                            ? 'bg-emerald-600/20 border-emerald-500/50 text-emerald-200'
                            : 'bg-slate-800 border-slate-700 text-slate-300'
                        }`}
                      >
                        {networkProfile === 'airplane' ? 'Modo Avión' : 'Wi-Fi + 5G'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setAndroidDarkTheme((v) => !v)}
                        className={`p-2 rounded-lg text-left border flex items-center gap-1.5 ${
                          androidDarkTheme
                            ? 'bg-emerald-600/20 border-emerald-500/50 text-emerald-200'
                            : 'bg-slate-800 border-slate-700 text-slate-300'
                        }`}
                      >
                        {androidDarkTheme ? (
                          <Moon className="w-3.5 h-3.5" />
                        ) : (
                          <Sun className="w-3.5 h-3.5" />
                        )}
                        {androidDarkTheme ? 'Modo oscuro' : 'Modo claro'}
                      </button>
                    </div>
                    <div className="flex items-center justify-between text-[11px] text-slate-400">
                      <span>APK: {installedApk ? appPackage : 'Sin instalar'}</span>
                      <button
                        type="button"
                        onClick={() => setQuickSettingsOpen(false)}
                        className="text-emerald-400 font-medium"
                      >
                        Cerrar
                      </button>
                    </div>
                  </div>
                )}

                {/* Volume HUD Overlay */}
                {showVolumeHud && (
                  <div className="absolute right-2 top-10 z-20 px-2.5 py-2 rounded-xl bg-slate-900/95 border border-slate-700 text-white text-[11px] flex items-center gap-2 tabular-nums">
                    <Volume2 className="w-3.5 h-3.5 text-emerald-400" />
                    <span>{volumeLevel}/15</span>
                  </div>
                )}

                {/* Toast Overlay */}
                {toastMessage && (
                  <div className="absolute bottom-11 inset-x-4 z-20 flex justify-center pointer-events-none">
                    <div className="px-3 py-1.5 rounded-lg bg-slate-900/95 text-white border border-slate-700 text-[11px] shadow-md">
                      {toastMessage}
                    </div>
                  </div>
                )}

                {/* Screen Viewport */}
                {renderAndroidScreenContent()}

                {/* Android Navigation Bar */}
                {!isBooting && (
                  <div className="h-8 shrink-0 bg-slate-950 border-t border-slate-800 flex items-center justify-around px-6 text-slate-300">
                    <button
                      type="button"
                      onClick={handleNavBack}
                      aria-label="Atrás en Android"
                      className="p-1.5 rounded hover:bg-slate-800 transition-colors"
                    >
                      <Triangle className="w-3.5 h-3.5 -rotate-90" />
                    </button>
                    <button
                      type="button"
                      onClick={handleNavHome}
                      aria-label="Inicio en Android"
                      className="p-1.5 rounded hover:bg-slate-800 transition-colors"
                    >
                      <Circle className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => navigateScreen('recents')}
                      aria-label="Recientes en Android"
                      className="p-1.5 rounded hover:bg-slate-800 transition-colors"
                    >
                      <Square className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </div>
            </div>

            {/* Hardware Side Controls Strip (Power & Volume) */}
            <div className="flex flex-col gap-2">
              <button
                type="button"
                onClick={() => {
                  setIsScreenLocked((v) => !v);
                  appendLogcat(
                    'I',
                    'PowerManager',
                    `Botón Power pulsado (${!isScreenLocked ? 'Bloqueado' : 'Encendido'})`
                  );
                }}
                title="Botón Power / Bloquear pantalla"
                className="p-2 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <Power className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => handleVolumeChange(1)}
                title="Subir volumen"
                className="px-2 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-mono"
              >
                +
              </button>
              <button
                type="button"
                onClick={() => handleVolumeChange(-1)}
                title="Bajar volumen"
                className="px-2 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-mono"
              >
                -
              </button>
            </div>
            </div>
          </div>
        </div>

        {/* Right: Android Studio IDE Tool Windows */}
        <div className="xl:col-span-6 flex flex-col min-h-0 overflow-hidden bg-white dark:bg-slate-950">
          {/* Tool Window Tabs */}
          <div className="shrink-0 flex items-center justify-between gap-3 px-4 py-2 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50">
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setToolTab('logcat')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  toolTab === 'logcat'
                    ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-slate-800'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                <Terminal className="w-3.5 h-3.5" />
                Logcat ({logcatEntries.length})
              </button>
              <button
                type="button"
                onClick={() => setToolTab('inspector')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  toolTab === 'inspector'
                    ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-slate-800'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                <Layers className="w-3.5 h-3.5" />
                Manifiesto y Layout
              </button>
              <button
                type="button"
                onClick={() => setToolTab('controls')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  toolTab === 'controls'
                    ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-slate-800'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                <Cpu className="w-3.5 h-3.5" />
                Controles del sistema
              </button>
            </div>
          </div>

          {/* Tool Window Body */}
          {toolTab === 'logcat' && (
            <div className="flex-1 flex flex-col min-h-0">
              <div className="shrink-0 flex flex-wrap items-center gap-2 px-4 py-2 border-b border-slate-200 dark:border-slate-800">
                <input
                  type="text"
                  value={logcatSearch}
                  onChange={(e) => setLogcatSearch(e.target.value)}
                  placeholder="Filtrar Logcat por etiqueta o mensaje..."
                  className="flex-1 min-w-[180px] px-2.5 py-1.5 text-xs rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 outline-none"
                />
                <select
                  value={logcatFilterLevel}
                  onChange={(e) =>
                    setLogcatFilterLevel(e.target.value as 'ALL' | LogcatLevel)
                  }
                  className="px-2.5 py-1.5 text-xs rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                >
                  <option value="ALL">Todos los niveles</option>
                  <option value="V">Verbose (V)</option>
                  <option value="D">Debug (D)</option>
                  <option value="I">Info (I)</option>
                  <option value="W">Warn (W)</option>
                  <option value="E">Error (E)</option>
                </select>
                <button
                  type="button"
                  onClick={() => setLogcatEntries([])}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs rounded-md border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Limpiar
                </button>
              </div>

              <div className="flex-1 overflow-y-auto p-3 font-mono text-xs space-y-1">
                {filteredLogcat.length === 0 ? (
                  <p className="text-slate-500 dark:text-slate-400 font-sans py-4">
                    Sin eventos Logcat que coincidan con el filtro actual.
                  </p>
                ) : (
                  filteredLogcat.map((entry) => {
                    const levelColor =
                      entry.level === 'E'
                        ? 'text-rose-600 dark:text-rose-400'
                        : entry.level === 'W'
                        ? 'text-amber-600 dark:text-amber-400'
                        : entry.level === 'I'
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-slate-600 dark:text-slate-400';
                    return (
                      <div
                        key={entry.id}
                        className="flex items-start gap-2 leading-relaxed border-b border-slate-100 dark:border-slate-900 pb-1"
                      >
                        <span className="text-slate-400 tabular-nums shrink-0">
                          {entry.time}
                        </span>
                        <span className="text-slate-500 tabular-nums shrink-0 w-10 text-right">
                          {entry.pid}
                        </span>
                        <span className={`font-semibold shrink-0 w-4 ${levelColor}`}>
                          {entry.level}
                        </span>
                        <span className="text-slate-700 dark:text-slate-300 shrink-0 min-w-[110px] truncate">
                          {entry.tag}
                        </span>
                        <span className={`break-words ${levelColor}`}>
                          {entry.message}
                        </span>
                      </div>
                    );
                  })
                )}
                <div ref={logcatEndRef} />
              </div>
            </div>
          )}

          {toolTab === 'inspector' && (
            <div className="flex-1 overflow-y-auto p-4 space-y-5 text-xs">
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    AndroidManifest y configuración
                  </h3>
                  {manifest && (
                    <button
                      type="button"
                      onClick={() => onJumpToFile(manifest.filePath)}
                      className="text-xs font-medium text-emerald-700 dark:text-emerald-400 hover:underline"
                    >
                      Abrir {manifest.filePath}
                    </button>
                  )}
                </div>
                <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 space-y-1.5 tabular-nums">
                  <p>
                    <span className="text-slate-500 dark:text-slate-400">Paquete: </span>
                    <span className="font-mono font-medium">{appPackage}</span>
                  </p>
                  <p>
                    <span className="text-slate-500 dark:text-slate-400">Etiqueta: </span>
                    <span className="font-medium">{appLabel}</span>
                  </p>
                  <p>
                    <span className="text-slate-500 dark:text-slate-400">SDK: </span>
                    <span>
                      minSdk {androidModule?.androidConfig?.minSdk ?? 24} · compileSdk{' '}
                      {androidModule?.androidConfig?.compileSdk ?? 35} · targetSdk{' '}
                      {androidModule?.androidConfig?.targetSdk ?? 35}
                    </span>
                  </p>
                </div>
              </div>

              <div className="space-y-2">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Activities y puntos de entrada
                </h3>
                <div className="border border-slate-200 dark:border-slate-800 rounded-lg divide-y divide-slate-200 dark:divide-slate-800">
                  {availableEntries.map((entry) => (
                    <div
                      key={entry.fqcn}
                      className="flex items-center justify-between gap-3 px-3 py-2.5"
                    >
                      <div className="min-w-0">
                        <p className="font-medium truncate">{entry.label}</p>
                        <p className="font-mono text-[11px] text-slate-500 dark:text-slate-400 truncate">
                          {entry.fqcn}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedEntryFqcn(entry.fqcn);
                          handleLaunchApp(entry.fqcn);
                        }}
                        className="px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 font-medium whitespace-nowrap shrink-0"
                      >
                        Lanzar
                      </button>
                    </div>
                  ))}
                </div>
              </div>

              <div className="space-y-2">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Layouts XML detectados ({layouts.length})
                </h3>
                {layouts.length === 0 ? (
                  <p className="text-slate-500 dark:text-slate-400">
                    No se detectaron archivos en res/layout/*.xml. El emulador muestra la salida interactiva de Activity / JVM y ciclo de vida.
                  </p>
                ) : (
                  layouts.map((ly) => (
                    <div
                      key={ly.filePath}
                      className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 space-y-2"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-mono font-medium">{ly.filePath}</span>
                        <button
                          type="button"
                          onClick={() => onJumpToFile(ly.filePath)}
                          className="text-emerald-700 dark:text-emerald-400 hover:underline"
                        >
                          Editar XML
                        </button>
                      </div>
                      <div className="space-y-1 font-mono text-[11px]">
                        {ly.widgets.map((w) => (
                          <div
                            key={w.id}
                            style={{ paddingLeft: `${w.depth * 10}px` }}
                            className="text-slate-600 dark:text-slate-300"
                          >
                            {w.rawTag} (@id/{w.id}){w.text ? ` · "${w.text}"` : ''}
                          </div>
                        ))}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {toolTab === 'controls' && (
            <div className="flex-1 overflow-y-auto p-4 space-y-5 text-xs">
              {/* Battery */}
              <div className="p-3.5 rounded-lg border border-slate-200 dark:border-slate-800 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-900 dark:text-slate-100">
                    Energía y batería
                  </span>
                  <span className="font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                    {batteryLevel}% {isCharging ? '· Cargando AC' : '· Descargando'}
                  </span>
                </div>
                <input
                  type="range"
                  min={1}
                  max={100}
                  value={batteryLevel}
                  onChange={(e) => {
                    const val = Number(e.target.value);
                    setBatteryLevel(val);
                    appendLogcat('D', 'BatteryService', `Nivel batería simulado: ${val}%`);
                  }}
                  className="w-full accent-emerald-600"
                />
                <label className="inline-flex items-center gap-2 cursor-pointer text-slate-700 dark:text-slate-300">
                  <input
                    type="checkbox"
                    checked={isCharging}
                    onChange={(e) => {
                      setIsCharging(e.target.checked);
                      appendLogcat(
                        'I',
                        'BatteryService',
                        `Cargador conectado: ${e.target.checked}`
                      );
                    }}
                  />
                  Simular cargador conectado
                </label>
              </div>

              {/* Connectivity */}
              <div className="p-3.5 rounded-lg border border-slate-200 dark:border-slate-800 space-y-2.5">
                <span className="block font-semibold text-slate-900 dark:text-slate-100">
                  Red y telefonía
                </span>
                <div className="grid grid-cols-2 gap-2">
                  {(
                    [
                      ['wifi-5g', 'Wi-Fi + 5G'],
                      ['wifi-only', 'Solo Wi-Fi'],
                      ['lte', 'Datos 4G LTE'],
                      ['airplane', 'Modo Avión'],
                    ] as Array<[NetworkProfile, string]>
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => {
                        setNetworkProfile(id);
                        appendLogcat('I', 'ConnectivityManager', `Perfil de red: ${label}`);
                      }}
                      className={`px-3 py-2 rounded-md border text-left font-medium transition-colors ${
                        networkProfile === id
                          ? 'bg-emerald-600 text-white border-emerald-600'
                          : 'bg-white dark:bg-slate-900 border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              {/* GPS Location */}
              <div className="p-3.5 rounded-lg border border-slate-200 dark:border-slate-800 space-y-2.5">
                <div className="flex items-center gap-1.5 font-semibold text-slate-900 dark:text-slate-100">
                  <MapPin className="w-3.5 h-3.5" />
                  Ubicación GPS simulada
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {[
                    { label: 'Ciudad de México', lat: '19.4326', lon: '-99.1332' },
                    { label: 'Madrid', lat: '40.4168', lon: '-3.7038' },
                    { label: 'Buenos Aires', lat: '-34.6037', lon: '-58.3816' },
                    { label: 'Mountain View', lat: '37.4220', lon: '-122.0841' },
                  ].map((loc) => (
                    <button
                      key={loc.label}
                      type="button"
                      onClick={() => {
                        setGpsCoords(loc);
                        appendLogcat(
                          'I',
                          'LocationManager',
                          `GPS fijado en ${loc.label} (${loc.lat}, ${loc.lon})`
                        );
                        showAndroidToast(`GPS: ${loc.label}`);
                      }}
                      className={`px-2.5 py-1 rounded border text-xs transition-colors ${
                        gpsCoords.label === loc.label
                          ? 'bg-emerald-600 text-white border-emerald-600'
                          : 'bg-white dark:bg-slate-900 border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                      }`}
                    >
                      {loc.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Accelerometer Shake & Deep Link Controls */}
              <div className="p-3.5 rounded-lg border border-slate-200 dark:border-slate-800 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                    <Vibrate className="w-3.5 h-3.5" />
                    Sensores e Intent Deep Link
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      appendLogcat(
                        'I',
                        'SensorManager',
                        'TYPE_ACCELEROMETER sacudida detectada (x=14.2, y=-9.8, z=11.4 m/s²)'
                      );
                      showAndroidToast('Sacudida (Acelerómetro)');
                    }}
                    className="px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 font-medium whitespace-nowrap"
                  >
                    Simular sacudida
                  </button>
                </div>

                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const uri = deepLinkInput.trim();
                    if (!uri) return;
                    appendLogcat(
                      'I',
                      'ActivityTaskManager',
                      `START u0 {act=android.intent.action.VIEW dat=${uri} pkg=${appPackage}}`
                    );
                    handleLaunchApp();
                    showAndroidToast(`Deep Link: ${uri}`);
                  }}
                  className="flex items-center gap-2"
                >
                  <Link2 className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  <input
                    type="text"
                    value={deepLinkInput}
                    onChange={(e) => setDeepLinkInput(e.target.value)}
                    placeholder="myapp://ruta?param=1"
                    className="flex-1 min-w-0 px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 font-mono text-xs"
                  />
                  <button
                    type="submit"
                    className="px-3 py-1.5 rounded bg-emerald-600 hover:bg-emerald-700 text-white font-medium whitespace-nowrap"
                  >
                    Abrir URI
                  </button>
                </form>
              </div>

              {/* Unit tests runner inside Android Studio */}
              <div className="p-3.5 rounded-lg border border-slate-200 dark:border-slate-800 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-slate-900 dark:text-slate-100">
                    Pruebas de verificación en AVD
                  </span>
                  <button
                    type="button"
                    disabled={isRunning}
                    onClick={() =>
                      void onExecuteCommand(
                        isAndroidProject ? './gradlew testDebugUnitTest' : './gradlew test'
                      )
                    }
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 font-medium hover:opacity-90 disabled:opacity-50 whitespace-nowrap"
                  >
                    <Activity className="w-3.5 h-3.5" />
                    Ejecutar pruebas
                  </button>
                </div>

                {latestRun && latestRun.testResults.length > 0 ? (
                  <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-md">
                    {latestRun.testResults.map((tr, i) => (
                      <div
                        key={i}
                        className="flex items-center justify-between px-3 py-2 text-xs"
                      >
                        <span className="inline-flex items-center gap-1.5 font-mono truncate">
                          {tr.status === 'PASSED' ? (
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                          ) : (
                            <XCircle className="w-3.5 h-3.5 text-rose-600 shrink-0" />
                          )}
                          {tr.className}.{tr.methodName}()
                        </span>
                        <span className="text-slate-500 tabular-nums shrink-0">
                          {tr.durationMs} ms
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-slate-500 dark:text-slate-400">
                    Ejecuta pruebas unitarias para validar tus clases dentro del entorno Android Studio.
                  </p>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
