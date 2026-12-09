import React, { useState } from 'react';
import { Archive, Download, FileText, Play } from 'lucide-react';
import { BuildArtifact } from '../gradle/types';

interface ArtifactsViewProps {
  artifacts: BuildArtifact[];
  onRunBuild: () => void;
  isRunning: boolean;
}

export const ArtifactsView: React.FC<ArtifactsViewProps> = ({
  artifacts,
  onRunBuild,
  isRunning,
}) => {
  const [selectedPath, setSelectedPath] = useState<string>(
    artifacts[0]?.path ?? ''
  );

  const activeArtifact =
    artifacts.find((a) => a.path === selectedPath) ?? artifacts[0];

  const handleDownloadBinary = (artifact: BuildArtifact) => {
    if (!artifact.binaryBase64) return;
    const byteCharacters = atob(artifact.binaryBase64);
    const byteNumbers = new Array(byteCharacters.length);
    for (let i = 0; i < byteCharacters.length; i++) {
      byteNumbers[i] = byteCharacters.charCodeAt(i);
    }
    const blob = new Blob([new Uint8Array(byteNumbers)], {
      type: 'application/java-archive',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = artifact.path.split('/').pop() ?? 'artifact.jar';
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="flex-1 overflow-y-auto p-6 space-y-6 bg-white dark:bg-slate-950">
      <div className="flex flex-wrap items-end justify-between gap-4 pb-4 border-b border-slate-200 dark:border-slate-800">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 dark:text-slate-100">
            Artefactos generados (build/)
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
            Inspecciona clases JVM compiladas, manifiestos, reportes de pruebas y descarga archivos JAR/APK.
          </p>
        </div>
        <button
          type="button"
          disabled={isRunning}
          onClick={onRunBuild}
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-lg bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50 transition-colors whitespace-nowrap"
        >
          <Play className="w-3.5 h-3.5" aria-hidden="true" />
          Generar artefactos (:build)
        </button>
      </div>

      {artifacts.length === 0 ? (
        <div className="p-8 rounded-lg border border-slate-200 dark:border-slate-800 text-center space-y-3">
          <p className="text-sm text-slate-600 dark:text-slate-400">
            No hay artefactos compilados todavía en el directorio <span className="font-mono">build/</span>.
          </p>
          <button
            type="button"
            onClick={onRunBuild}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-950 hover:bg-slate-800 dark:hover:bg-slate-200 transition-colors"
          >
            Ejecutar ./gradlew build
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-5 border border-slate-200 dark:border-slate-800 rounded-lg divide-y divide-slate-200 dark:divide-slate-800 overflow-hidden">
            {artifacts.map((art) => {
              const isSelected = art.path === activeArtifact?.path;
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
                    {art.kind === 'jar' || art.kind === 'apk' || art.kind === 'zip' || art.kind === 'bundle' ? (
                      <Archive className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" aria-hidden="true" />
                    ) : (
                      <FileText className="w-4 h-4 text-slate-500 dark:text-slate-400 shrink-0" aria-hidden="true" />
                    )}
                    <div className="min-w-0">
                      <div className="font-mono text-xs text-slate-900 dark:text-slate-100 truncate">
                        {art.path}
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                        {art.kind.toUpperCase()} · {art.sizeBytes} bytes
                      </div>
                    </div>
                  </button>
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
              );
            })}
          </div>

          <div className="lg:col-span-7 border border-slate-200 dark:border-slate-800 rounded-lg bg-slate-50/50 dark:bg-slate-900/40 flex flex-col min-h-[340px]">
            {activeArtifact && (
              <>
                <div className="flex items-center justify-between gap-4 px-4 py-3 border-b border-slate-200 dark:border-slate-800">
                  <span className="font-mono text-xs font-medium text-slate-900 dark:text-slate-100 truncate">
                    {activeArtifact.path}
                  </span>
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
                <pre className="flex-1 p-4 font-mono text-xs leading-6 text-slate-800 dark:text-slate-200 overflow-auto whitespace-pre-wrap">
                  {activeArtifact.content}
                </pre>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
