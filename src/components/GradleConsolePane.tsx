import React, { useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Play,
  Terminal,
  Trash2,
} from 'lucide-react';
import { BuildRunResult, GradleCliFlags } from '../gradle/types';

interface GradleConsolePaneProps {
  commandInput: string;
  onChangeCommandInput: (val: string) => void;
  onExecuteCommand: (cmd: string) => void;
  flags: GradleCliFlags;
  onToggleFlag: (key: keyof GradleCliFlags) => void;
  latestRun: BuildRunResult | null;
  isRunning: boolean;
  onClearBuildCache: () => void;
  cacheEntryCount: number;
  onJumpToFile: (path: string) => void;
}

export const GradleConsolePane: React.FC<GradleConsolePaneProps> = ({
  commandInput,
  onChangeCommandInput,
  onExecuteCommand,
  flags,
  onToggleFlag,
  latestRun,
  isRunning,
  onClearBuildCache,
  cacheEntryCount,
  onJumpToFile,
}) => {
  const [consoleTab, setConsoleTab] = useState<
    'output' | 'tests' | 'problems' | 'timeline'
  >('output');
  const [history, setHistory] = useState<string[]>(['./gradlew build']);
  const [historyIdx, setHistoryIdx] = useState<number>(-1);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = commandInput.trim();
    if (!trimmed) return;
    setHistory((prev) => [trimmed, ...prev.slice(0, 19)]);
    setHistoryIdx(-1);
    onExecuteCommand(trimmed);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowUp' && history.length > 0) {
      e.preventDefault();
      const nextIdx = Math.min(historyIdx + 1, history.length - 1);
      setHistoryIdx(nextIdx);
      onChangeCommandInput(history[nextIdx]);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      const nextIdx = historyIdx - 1;
      if (nextIdx < 0) {
        setHistoryIdx(-1);
        onChangeCommandInput('./gradlew build');
      } else {
        setHistoryIdx(nextIdx);
        onChangeCommandInput(history[nextIdx]);
      }
    }
  };

  const flagOptions: Array<{ key: keyof GradleCliFlags; label: string }> = [
    { key: 'buildCache', label: '--build-cache' },
    { key: 'rerunTasks', label: '--rerun-tasks' },
    { key: 'dryRun', label: '--dry-run' },
    { key: 'info', label: '--info' },
    { key: 'parallel', label: '--parallel' },
    { key: 'offline', label: '--offline' },
  ];

  const subcommandPresets = [
    { label: 'Subcomandos Gradle...', value: '' },
    { label: './gradlew build', value: './gradlew build' },
    { label: './gradlew assembleDebug', value: './gradlew assembleDebug' },
    { label: './gradlew clean build', value: './gradlew clean build' },
    { label: './gradlew build -x test', value: './gradlew build -x test' },
    { label: './gradlew test --info', value: './gradlew test --info' },
    { label: './gradlew run', value: './gradlew run' },
    { label: './gradlew jar', value: './gradlew jar' },
    { label: './gradlew packageDeb', value: './gradlew packageDeb' },
    { label: './gradlew distZip', value: './gradlew distZip' },
    { label: './gradlew javadoc', value: './gradlew javadoc' },
    { label: './gradlew checkstyleMain', value: './gradlew checkstyleMain' },
    { label: './gradlew jacocoTestReport', value: './gradlew jacocoTestReport' },
    { label: './gradlew publishToMavenLocal', value: './gradlew publishToMavenLocal' },
    { label: './gradlew tasks --all', value: './gradlew tasks --all' },
    { label: './gradlew projects', value: './gradlew projects' },
    { label: './gradlew properties', value: './gradlew properties' },
    { label: './gradlew dependencies', value: './gradlew dependencies' },
    { label: './gradlew dependencyInsight --dependency junit', value: './gradlew dependencyInsight --dependency junit' },
    { label: './gradlew buildEnvironment', value: './gradlew buildEnvironment' },
    { label: './gradlew outgoingVariants', value: './gradlew outgoingVariants' },
    { label: './gradlew components', value: './gradlew components' },
    { label: './gradlew help --task build', value: './gradlew help --task build' },
    { label: './gradlew wrapper --gradle-version 8.11.1', value: './gradlew wrapper --gradle-version 8.11.1' },
    { label: './gradlew --version', value: './gradlew --version' },
    { label: './gradlew --status', value: './gradlew --status' },
    { label: './gradlew --stop', value: './gradlew --stop' },
    { label: './gradlew --help', value: './gradlew --help' },
  ];

  const errorCount =
    latestRun?.diagnostics.filter((d) => d.severity === 'error').length ?? 0;
  const passedTests =
    latestRun?.testResults.filter((t) => t.status === 'PASSED').length ?? 0;
  const totalTests = latestRun?.testResults.length ?? 0;

  return (
    <section
      aria-label="Consola y resultados de compilación Gradle"
      className="flex-1 lg:flex-none lg:h-[300px] min-h-0 shrink-0 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 flex flex-col"
    >
      {/* Console Tab Bar + Build Flags */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 sm:px-4 py-2 border-b border-slate-200 dark:border-slate-800">
        <div className="flex items-center gap-1 overflow-x-auto max-w-full">
          <button
            type="button"
            onClick={() => setConsoleTab('output')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              consoleTab === 'output'
                ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-slate-800'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            Salida Gradle
          </button>
          <button
            type="button"
            onClick={() => setConsoleTab('tests')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap tabular-nums ${
              consoleTab === 'tests'
                ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-slate-800'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            Pruebas ({passedTests}/{totalTests})
          </button>
          <button
            type="button"
            onClick={() => setConsoleTab('problems')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap tabular-nums ${
              consoleTab === 'problems'
                ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-slate-800'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            Problemas ({errorCount})
          </button>
          <button
            type="button"
            onClick={() => setConsoleTab('timeline')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              consoleTab === 'timeline'
                ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-slate-800'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            Ejecución de tareas
          </button>
        </div>

        {/* Interactive CLI flags */}
        <div className="flex items-center gap-1.5 sm:gap-2 overflow-x-auto max-w-full">
          {flagOptions.map((opt) => (
            <button
              key={opt.key}
              type="button"
              onClick={() => onToggleFlag(opt.key)}
              className={`px-2.5 py-1 text-xs font-mono rounded border transition-colors whitespace-nowrap ${
                flags[opt.key]
                  ? 'border-emerald-600/50 bg-emerald-600/10 text-emerald-700 dark:text-emerald-300'
                  : 'border-slate-300 dark:border-slate-700 text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              {opt.label}
            </button>
          ))}
          <button
            type="button"
            onClick={onClearBuildCache}
            title="Vaciar Build Cache local"
            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs text-slate-600 dark:text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 transition-colors whitespace-nowrap tabular-nums"
          >
            <Trash2 className="w-3 h-3" aria-hidden="true" />
            Caché ({cacheEntryCount})
          </button>
        </div>
      </div>

      {/* CLI Input Bar + Quick Subcommand Selector */}
      <form
        onSubmit={handleSubmit}
        className="flex flex-wrap items-center gap-2 px-4 py-2 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950"
      >
        <Terminal className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" aria-hidden="true" />
        <input
          type="text"
          value={commandInput}
          onChange={(e) => onChangeCommandInput(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="./gradlew build --info"
          aria-label="Comando Gradle CLI"
          className="flex-1 min-w-[200px] bg-transparent font-mono text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none"
        />
        <select
          value=""
          aria-label="Seleccionar subcomando Gradle"
          onChange={(e) => {
            if (e.target.value) {
              onExecuteCommand(e.target.value);
            }
          }}
          className="max-w-full px-2.5 py-1.5 text-xs font-mono rounded-md border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-700 dark:text-slate-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600"
        >
          {subcommandPresets.map((preset) => (
            <option key={preset.label} value={preset.value}>
              {preset.label}
            </option>
          ))}
        </select>
        {latestRun && (
          <span
            className={`text-xs font-medium tabular-nums whitespace-nowrap flex items-center gap-1 ${
              latestRun.success
                ? 'text-emerald-700 dark:text-emerald-400'
                : 'text-rose-700 dark:text-rose-400'
            }`}
          >
            {latestRun.success ? (
              <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
            ) : (
              <AlertCircle className="w-3.5 h-3.5" aria-hidden="true" />
            )}
            {latestRun.success ? 'BUILD SUCCESSFUL' : 'BUILD FAILED'} · {latestRun.totalDurationMs} ms
          </span>
        )}
        <button
          type="submit"
          disabled={isRunning}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50 transition-colors whitespace-nowrap"
        >
          <Play className="w-3 h-3" aria-hidden="true" />
          Ejecutar
        </button>
      </form>

      {/* Console Body */}
      <div className="flex-1 overflow-y-auto p-4 font-mono text-xs leading-5 bg-white dark:bg-slate-950">
        {!latestRun ? (
          <div className="text-slate-500 dark:text-slate-400">
            Ejecuta un comando como <span className="text-slate-900 dark:text-slate-200">./gradlew build</span>,{' '}
            <span className="text-slate-900 dark:text-slate-200">./gradlew run</span> o{' '}
            <span className="text-slate-900 dark:text-slate-200">./gradlew tasks</span> para ver la salida de compilación.
          </div>
        ) : consoleTab === 'output' ? (
          <div className="space-y-0.5">
            {latestRun.logs.map((entry) => (
              <div
                key={entry.id}
                className={
                  entry.level === 'ERROR'
                    ? 'text-rose-600 dark:text-rose-400 whitespace-pre-wrap'
                    : entry.level === 'WARN'
                    ? 'text-amber-600 dark:text-amber-400 whitespace-pre-wrap'
                    : entry.level === 'OUTPUT'
                    ? 'text-emerald-700 dark:text-emerald-300 whitespace-pre-wrap'
                    : entry.level === 'INFO'
                    ? 'text-slate-500 dark:text-slate-400 whitespace-pre-wrap'
                    : 'text-slate-800 dark:text-slate-200 whitespace-pre-wrap'
                }
              >
                {entry.text || '\u00A0'}
              </div>
            ))}
          </div>
        ) : consoleTab === 'tests' ? (
          latestRun.testResults.length === 0 ? (
            <div className="text-slate-500 dark:text-slate-400">
              No se ejecutaron pruebas unitarias en esta compilación. Ejecuta <span className="text-slate-900 dark:text-slate-200">./gradlew test</span>.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[460px] text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                  <th className="py-1.5 pr-4 font-medium">Estado</th>
                  <th className="py-1.5 pr-4 font-medium">Clase y método</th>
                  <th className="py-1.5 pr-4 font-medium">Detalle</th>
                  <th className="py-1.5 text-right font-medium">Duración</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-900">
                {latestRun.testResults.map((tr, i) => (
                  <tr key={`${tr.className}-${tr.methodName}-${i}`}>
                    <td className="py-2 pr-4 whitespace-nowrap">
                      <span
                        className={`inline-flex items-center gap-1 font-medium ${
                          tr.status === 'PASSED'
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-rose-600 dark:text-rose-400'
                        }`}
                      >
                        {tr.status === 'PASSED' ? (
                          <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                        ) : (
                          <AlertCircle className="w-3.5 h-3.5" aria-hidden="true" />
                        )}
                        {tr.status}
                      </span>
                    </td>
                    <td className="py-2 pr-4 text-slate-900 dark:text-slate-100">
                      {tr.className}#{tr.methodName}
                    </td>
                    <td className="py-2 pr-4 text-slate-600 dark:text-slate-400">
                      {tr.message ?? 'Aserciones correctas'}
                    </td>
                    <td className="py-2 text-right tabular-nums text-slate-500 dark:text-slate-400">
                      {tr.durationMs} ms
                    </td>
                  </tr>
                ))}
              </tbody>
              </table>
            </div>
          )
        ) : consoleTab === 'problems' ? (
          latestRun.diagnostics.length === 0 ? (
            <div className="text-emerald-700 dark:text-emerald-400 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
              Sin errores ni advertencias de compilación.
            </div>
          ) : (
            <div className="space-y-2">
              {latestRun.diagnostics.map((d, i) => (
                <button
                  key={`${d.file}-${d.line}-${i}`}
                  type="button"
                  onClick={() => onJumpToFile(d.file)}
                  className="w-full text-left flex items-start gap-2.5 p-2 rounded border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-900 transition-colors"
                >
                  <AlertCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" aria-hidden="true" />
                  <div className="min-w-0">
                    <div className="text-slate-900 dark:text-slate-100">
                      {d.file}:{d.line}:{d.column} · {d.source}
                    </div>
                    <div className="text-rose-700 dark:text-rose-300">{d.message}</div>
                  </div>
                </button>
              ))}
            </div>
          )
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[520px] text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                <th className="py-1.5 pr-4 font-medium">Tarea</th>
                <th className="py-1.5 pr-4 font-medium">Resultado</th>
                <th className="py-1.5 pr-4 font-medium">Clave caché</th>
                <th className="py-1.5 pr-4 font-medium">Motivo</th>
                <th className="py-1.5 text-right font-medium">Tiempo</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-900">
              {latestRun.tasks.map((t) => (
                <tr key={t.taskId}>
                  <td className="py-2 pr-4 text-slate-900 dark:text-slate-100 font-medium">
                    {t.taskId}
                  </td>
                  <td className="py-2 pr-4 whitespace-nowrap">
                    <span
                      className={
                        t.outcome === 'FAILED'
                          ? 'text-rose-600 dark:text-rose-400 font-medium'
                          : t.outcome === 'FROM-CACHE' || t.outcome === 'UP-TO-DATE'
                          ? 'text-emerald-700 dark:text-emerald-400 font-medium'
                          : 'text-slate-700 dark:text-slate-300'
                      }
                    >
                      {t.outcome}
                    </span>
                  </td>
                  <td className="py-2 pr-4 text-slate-500 dark:text-slate-400 tabular-nums">
                    {t.cacheKey}
                  </td>
                  <td className="py-2 pr-4 text-slate-600 dark:text-slate-400 font-sans">
                    {t.reason}
                  </td>
                  <td className="py-2 text-right tabular-nums text-slate-600 dark:text-slate-400">
                    <span className="inline-flex items-center gap-1">
                      <Clock className="w-3 h-3 opacity-70" aria-hidden="true" />
                      {t.durationMs} ms
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
};
