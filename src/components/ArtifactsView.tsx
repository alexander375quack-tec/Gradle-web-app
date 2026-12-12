import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Cloud,
  Download,
  FileCode2,
  FileText,
  GitBranch,
  Package,
  Play,
  Server,
  ShieldCheck,
  Smartphone,
  Terminal,
  XCircle,
} from 'lucide-react';
import {
  ArtifactVerificationReport,
  verifyAndExecuteDeb,
  verifyAndExecuteJar,
} from '../gradle/artifactVerifier';
import { BuildArtifact, ParsedGradleProject, ProjectFile } from '../gradle/types';

export interface RemoteCompilerStatus {
  available: boolean;
  mode: 'remote-server' | 'host-sdk' | 'unconfigured';
}

interface ArtifactsViewProps {
  artifacts: BuildArtifact[];
  files: ProjectFile[];
  parsedProject: ParsedGradleProject;
  isAndroid: boolean;
  onRunBuild: () => void;
  onRunCommand: (cmd: string) => void;
  onOpenEmulator: () => void;
  onExportAndroidCiZip: () => void;
  onOpenNativeStructure: () => void;
  onDownloadRemoteServer: () => void;
  onRunRemoteBuild: (task: 'assembleDebug' | 'build' | 'jar') => void;
  onOpenGitHub: () => void;
  remoteStatus: RemoteCompilerStatus | null;
  isRemoteBuilding: boolean;
  remoteLogs: string[];
  remoteError: string | null;
  isRunning: boolean;
}

const ARTIFACT_PRIORITY: Record<BuildArtifact['kind'], number> = {
  apk: 0,
  deb: 1,
  bundle: 2,
  jar: 3,
  zip: 4,
  manifest: 5,
  report: 6,
  coverage: 7,
  docs: 8,
  pom: 9,
  resource: 10,
  class: 11,
};

export const ArtifactsView: React.FC<ArtifactsViewProps> = ({
  artifacts,
  files,
  parsedProject,
  isAndroid,
  onRunBuild,
  onRunCommand,
  onOpenEmulator,
  onExportAndroidCiZip,
  onOpenNativeStructure,
  onDownloadRemoteServer,
  onRunRemoteBuild,
  onOpenGitHub,
  remoteStatus,
  isRemoteBuilding,
  remoteLogs,
  remoteError,
  isRunning,
}) => {
  const sortedArtifacts = useMemo(
    () =>
      [...artifacts].sort(
        (a, b) =>
          (ARTIFACT_PRIORITY[a.kind] ?? 99) - (ARTIFACT_PRIORITY[b.kind] ?? 99) ||
          a.path.localeCompare(b.path)
      ),
    [artifacts]
  );

  const [selectedPath, setSelectedPath] = useState<string>('');
  const [reportsByPath, setReportsByPath] = useState<Record<string, ArtifactVerificationReport>>({});
  const [isVerifying, setIsVerifying] = useState<boolean>(false);

  const activeArtifact =
    sortedArtifacts.find((a) => a.path === selectedPath) ?? sortedArtifacts[0];

  useEffect(() => {
    setReportsByPath({});
  }, [artifacts]);

  const handleVerifyArtifact = async (artifact: BuildArtifact) => {
    if (artifact.kind !== 'jar' && artifact.kind !== 'deb') return;
    setIsVerifying(true);
    try {
      const report =
        artifact.kind === 'jar'
          ? await verifyAndExecuteJar(artifact, files, parsedProject)
          : await verifyAndExecuteDeb(artifact, files, parsedProject);
      setReportsByPath((prev) => ({ ...prev, [artifact.path]: report }));
    } finally {
      setIsVerifying(false);
    }
  };

  const handleVerifyAllPackages = async () => {
    const targets = sortedArtifacts.filter(
      (a) => (a.kind === 'jar' && !a.path.endsWith('-sources.jar')) || a.kind === 'deb'
    );
    if (targets.length === 0) return;
    setIsVerifying(true);
    try {
      const next: Record<string, ArtifactVerificationReport> = {};
      for (const target of targets) {
        next[target.path] =
          target.kind === 'jar'
            ? await verifyAndExecuteJar(target, files, parsedProject)
            : await verifyAndExecuteDeb(target, files, parsedProject);
      }
      setReportsByPath((prev) => ({ ...prev, ...next }));
      if (!targets.some((t) => t.path === activeArtifact?.path)) {
        setSelectedPath(targets[0].path);
      }
    } finally {
      setIsVerifying(false);
    }
  };

  const handleDownloadBinary = (artifact: BuildArtifact) => {
    if (!artifact.binaryBase64) return;
    const byteCharacters = atob(artifact.binaryBase64);
    const byteNumbers = new Array(byteCharacters.length);
    for (let i = 0; i < byteCharacters.length; i++) {
      byteNumbers[i] = byteCharacters.charCodeAt(i);
    }
    const mimeType =
      artifact.kind === 'deb'
        ? 'application/vnd.debian.binary-package'
        : artifact.kind === 'apk'
        ? 'application/vnd.android.package-archive'
        : artifact.kind === 'zip'
        ? 'application/zip'
        : 'application/java-archive';
    const blob = new Blob([new Uint8Array(byteNumbers)], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = artifact.path.split('/').pop() ?? 'artifact.bin';
    a.click();
    URL.revokeObjectURL(url);
  };

  const isPackageKind = (kind: BuildArtifact['kind']) =>
    kind === 'apk' || kind === 'deb' || kind === 'jar' || kind === 'zip' || kind === 'bundle';

  const activeReport = activeArtifact ? reportsByPath[activeArtifact.path] : undefined;
  const hasJarOrDeb = sortedArtifacts.some((a) => a.kind === 'jar' || a.kind === 'deb');

  return (
    <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-6 bg-white dark:bg-slate-950">
      <div className="flex flex-wrap items-end justify-between gap-4 pb-4 border-b border-slate-200 dark:border-slate-800">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 dark:text-slate-100">
            Artefactos generados (build/)
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
            {isAndroid
              ? 'Compila el APK Debug directamente o genera y verifica paquetes JAR y Debian (.deb).'
              : 'Inspecciona clases compiladas, verifica integridad de archivos JAR y Debian (.deb) y ejecútalos en el sandbox.'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={isRunning}
            onClick={onRunBuild}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-lg bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50 transition-colors whitespace-nowrap"
          >
            <Play className="w-3.5 h-3.5" aria-hidden="true" />
            {isAndroid ? 'Compilar APK Debug (:build)' : 'Generar artefactos (:build)'}
          </button>
          <button
            type="button"
            disabled={isRunning}
            onClick={() => onRunCommand('./gradlew jar')}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap"
          >
            <Archive className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" aria-hidden="true" />
            Compilar JAR
          </button>
          <button
            type="button"
            disabled={isRunning}
            onClick={() => onRunCommand('./gradlew packageDeb')}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap"
          >
            <Package className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
            Compilar .DEB
          </button>
          {hasJarOrDeb && (
            <button
              type="button"
              disabled={isRunning || isVerifying}
              onClick={() => void handleVerifyAllPackages()}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-emerald-600/50 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200 hover:bg-emerald-100 dark:hover:bg-emerald-950/60 disabled:opacity-50 transition-colors whitespace-nowrap"
            >
              <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
              {isVerifying ? 'Verificando...' : 'Verificar JAR / .DEB'}
            </button>
          )}
        </div>
      </div>

      {sortedArtifacts.length === 0 ? (
        <div className="p-8 rounded-lg border border-slate-200 dark:border-slate-800 text-center space-y-3">
          <p className="text-sm text-slate-600 dark:text-slate-400">
            No hay artefactos compilados todavía en el directorio <span className="font-mono">build/</span>.
          </p>
          <div className="flex flex-wrap justify-center gap-2">
            <button
              type="button"
              disabled={isRunning}
              onClick={onRunBuild}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-950 hover:bg-slate-800 dark:hover:bg-slate-200 disabled:opacity-50 transition-colors"
            >
              {isAndroid ? 'Ejecutar ./gradlew build (APK Debug)' : 'Ejecutar ./gradlew build'}
            </button>
            <button
              type="button"
              disabled={isRunning}
              onClick={() => onRunCommand('./gradlew packageDeb')}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 transition-colors"
            >
              Compilar .DEB (incluye JAR)
            </button>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-5 border border-slate-200 dark:border-slate-800 rounded-lg divide-y divide-slate-200 dark:divide-slate-800 overflow-hidden max-h-[640px] overflow-y-auto">
            {sortedArtifacts.map((art) => {
              const isSelected = art.path === activeArtifact?.path;
              const rep = reportsByPath[art.path];
              return (
                <div
                  key={art.path}
                  className={`flex items-center justify-between gap-3 px-4 py-3 transition-colors ${
                    isSelected
                      ? 'bg-emerald-50/70 dark:bg-emerald-950/30'
                      : 'hover:bg-slate-50 dark:hover:bg-slate-900/40'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => setSelectedPath(art.path)}
                    className="flex-1 min-w-0 text-left flex items-center gap-2.5"
                  >
                    {art.kind === 'deb' ? (
                      <Package className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" aria-hidden="true" />
                    ) : isPackageKind(art.kind) ? (
                      <Archive className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" aria-hidden="true" />
                    ) : (
                      <FileText className="w-4 h-4 text-slate-500 dark:text-slate-400 shrink-0" aria-hidden="true" />
                    )}
                    <div className="min-w-0">
                      <div className="font-mono text-xs text-slate-900 dark:text-slate-100 truncate">
                        {art.path}
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums flex items-center gap-2">
                        <span>
                          {art.kind.toUpperCase()} · {art.sizeBytes} bytes
                        </span>
                        {rep && (
                          <span
                            className={
                              rep.validFormat && rep.executedOk
                                ? 'text-emerald-700 dark:text-emerald-400 font-medium'
                                : 'text-rose-600 dark:text-rose-400 font-medium'
                            }
                          >
                            {rep.validFormat && rep.executedOk ? 'Verificado OK' : 'Con incidencias'}
                          </span>
                        )}
                      </div>
                    </div>
                  </button>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {(art.kind === 'jar' || art.kind === 'deb') && (
                      <button
                        type="button"
                        disabled={isVerifying}
                        onClick={() => {
                          setSelectedPath(art.path);
                          void handleVerifyArtifact(art);
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
                      >
                        <Play className="w-3 h-3" aria-hidden="true" />
                        Probar
                      </button>
                    )}
                    {art.binaryBase64 && (
                      <button
                        type="button"
                        onClick={() => handleDownloadBinary(art)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded border border-emerald-600/40 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-600/10 transition-colors whitespace-nowrap"
                      >
                        <Download className="w-3.5 h-3.5" aria-hidden="true" />
                        Descargar
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="lg:col-span-7 border border-slate-200 dark:border-slate-800 rounded-lg bg-slate-50/50 dark:bg-slate-900/40 flex flex-col min-h-[380px]">
            {activeArtifact && (
              <>
                <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-b border-slate-200 dark:border-slate-800">
                  <span className="font-mono text-xs font-medium text-slate-900 dark:text-slate-100 truncate">
                    {activeArtifact.path}
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    {(activeArtifact.kind === 'jar' || activeArtifact.kind === 'deb') && (
                      <button
                        type="button"
                        disabled={isVerifying}
                        onClick={() => void handleVerifyArtifact(activeArtifact)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap"
                      >
                        <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                        {isVerifying
                          ? 'Verificando...'
                          : `Verificar y ejecutar ${activeArtifact.kind.toUpperCase()}`}
                      </button>
                    )}
                    {activeArtifact.binaryBase64 && (
                      <button
                        type="button"
                        onClick={() => handleDownloadBinary(activeArtifact)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md bg-emerald-600 text-white hover:bg-emerald-700 transition-colors whitespace-nowrap"
                      >
                        <Download className="w-3.5 h-3.5" aria-hidden="true" />
                        Descargar {activeArtifact.kind.toUpperCase()}
                      </button>
                    )}
                  </div>
                </div>

                {activeReport && (
                  <div className="p-4 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 space-y-3 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                        {activeReport.validFormat && activeReport.executedOk ? (
                          <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                        ) : (
                          <XCircle className="w-4 h-4 text-rose-600 dark:text-rose-400" />
                        )}
                        Resultado de inspección y ejecución ({activeReport.kind.toUpperCase()})
                      </span>
                      <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                        {activeReport.entries.length} entradas · {activeReport.durationMs} ms
                      </span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {activeReport.checks.map((chk) => (
                        <div
                          key={chk.id}
                          className="p-2.5 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 space-y-0.5"
                        >
                          <div className="flex items-center gap-1.5 font-medium text-slate-900 dark:text-slate-100">
                            {chk.passed ? (
                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                            ) : (
                              <XCircle className="w-3.5 h-3.5 text-rose-600 shrink-0" />
                            )}
                            <span className="truncate">{chk.label}</span>
                          </div>
                          <p className="text-[11px] text-slate-600 dark:text-slate-400 font-mono break-words pl-5">
                            {chk.detail}
                          </p>
                        </div>
                      ))}
                    </div>

                    <div className="rounded-md border border-slate-200 dark:border-slate-800 bg-slate-950 text-emerald-300 p-3 space-y-1 font-mono text-[11px]">
                      <div className="flex items-center gap-1.5 text-slate-400 font-sans text-[11px] font-medium mb-1">
                        <Terminal className="w-3.5 h-3.5" />
                        Salida de ejecución ({activeReport.mainClass ?? activeReport.packageName ?? 'sandbox'})
                      </div>
                      {activeReport.stdout.length > 0 ? (
                        activeReport.stdout.map((line, i) => (
                          <div key={i} className="break-words">
                            {line}
                          </div>
                        ))
                      ) : (
                        <div className="text-slate-400">
                          {activeReport.error ?? 'Ejecución completada sin salida estándar.'}
                        </div>
                      )}
                    </div>

                    <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-5">
                      {activeReport.environmentNote}
                    </p>
                  </div>
                )}

                {activeArtifact.kind === 'apk' && (
                  <div className="px-4 py-3 border-b border-amber-200 dark:border-amber-900/60 bg-amber-50/80 dark:bg-amber-950/30 text-xs text-amber-900 dark:text-amber-200 space-y-2">
                    <div className="flex items-start gap-2">
                      <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" aria-hidden="true" />
                      <p className="leading-5">
                        Este <span className="font-mono">.apk</span> es un paquete simulado para el navegador (sin binario <span className="font-mono">aapt2</span>/<span className="font-mono">d8</span>/<span className="font-mono">apksigner</span> del Android SDK), por lo que un dispositivo Android físico mostrará <em>&ldquo;There was a problem parsing the package&rdquo;</em>.
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 pl-6">
                      <button
                        type="button"
                        onClick={onOpenEmulator}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-emerald-600 text-white font-medium hover:bg-emerald-700 transition-colors"
                      >
                        <Smartphone className="w-3.5 h-3.5" aria-hidden="true" />
                        Probar en Emulador Integrado
                      </button>
                      <button
                        type="button"
                        onClick={onExportAndroidCiZip}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-amber-400/60 dark:border-amber-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 font-medium hover:bg-amber-100/60 dark:hover:bg-slate-800 transition-colors"
                      >
                        <Download className="w-3.5 h-3.5" aria-hidden="true" />
                        Exportar ZIP + GitHub Actions (APK real)
                      </button>
                      <button
                        type="button"
                        onClick={onOpenGitHub}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 font-medium hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                      >
                        <GitBranch className="w-3.5 h-3.5" aria-hidden="true" />
                        Subir a GitHub + Workflows
                      </button>
                    </div>
                  </div>
                )}
                <pre className="flex-1 p-4 font-mono text-xs leading-6 text-slate-800 dark:text-slate-200 overflow-auto whitespace-pre-wrap">
                  {activeArtifact.content}
                </pre>
              </>
            )}
          </div>
        </div>
      )}

      {/* Secondary option: Native Android Compiler Structure & Remote Compiler */}
      <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <Cloud className="w-4 h-4 text-sky-600 dark:text-sky-400" aria-hidden="true" />
              Compilador remoto y estructura Android nativa (opción secundaria)
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-400 max-w-2xl leading-5">
              Compila un APK real firmado mediante un servidor remoto con Android SDK (o despliega el servidor incluido en Docker), o abre la estructura completa en Kotlin (<span className="font-mono">aapt2</span> + <span className="font-mono">d8</span> + <span className="font-mono">apksigner</span>) para compilar directamente en Android ARM64.
            </p>
          </div>
          <span className="text-xs font-mono text-slate-600 dark:text-slate-300">
            {remoteStatus?.mode === 'remote-server'
              ? 'Modo: Servidor remoto conectado'
              : remoteStatus?.mode === 'host-sdk'
              ? 'Modo: Android SDK en servidor local'
              : 'Modo: Requiere REMOTE_COMPILER_URL o servidor Docker'}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={isRemoteBuilding || isRunning}
            onClick={() => onRunRemoteBuild(isAndroid ? 'assembleDebug' : 'build')}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg bg-sky-600 text-white hover:bg-sky-700 disabled:opacity-50 transition-colors whitespace-nowrap"
          >
            <Cloud className="w-3.5 h-3.5" aria-hidden="true" />
            {isRemoteBuilding
              ? 'Compilando en servidor remoto...'
              : isAndroid
              ? 'Compilar APK real (Remoto)'
              : 'Compilar en servidor remoto'}
          </button>

          <button
            type="button"
            disabled={isRunning}
            onClick={onOpenNativeStructure}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap"
          >
            <FileCode2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
            Abrir estructura Android Nativa (Kotlin)
          </button>

          <button
            type="button"
            onClick={onDownloadRemoteServer}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
          >
            <Server className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" aria-hidden="true" />
            Descargar servidor remoto (Docker + Node)
          </button>
        </div>

        {remoteError && (
          <div className="p-3 rounded-md border border-rose-200 dark:border-rose-900/60 bg-rose-50/70 dark:bg-rose-950/30 text-xs text-rose-800 dark:text-rose-200">
            {remoteError}
          </div>
        )}

        {remoteLogs.length > 0 && (
          <pre className="p-3 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 font-mono text-[11px] leading-5 text-slate-700 dark:text-slate-300 max-h-40 overflow-auto whitespace-pre-wrap">
            {remoteLogs.join('\n')}
          </pre>
        )}
      </section>
    </div>
  );
};
