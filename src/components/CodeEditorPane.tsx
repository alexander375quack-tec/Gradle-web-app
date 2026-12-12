import React, { useRef } from 'react';
import { AlertCircle, AlertTriangle, Play, RotateCcw, Terminal } from 'lucide-react';
import { Diagnostic, ProjectFile } from '../gradle/types';

interface CodeEditorPaneProps {
  file: ProjectFile | undefined;
  diagnostics: Diagnostic[];
  onChangeContent: (newContent: string) => void;
  onQuickTask: (command: string) => void;
  isRunning: boolean;
}

export const CodeEditorPane: React.FC<CodeEditorPaneProps> = ({
  file,
  diagnostics,
  onChangeContent,
  onQuickTask,
  isRunning,
}) => {
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  if (!file) {
    return (
      <div className="flex-1 flex items-center justify-center p-8 text-sm text-slate-500 dark:text-slate-400">
        Selecciona un archivo en el explorador para editarlo.
      </div>
    );
  }

  const lines = file.content.split('\n');
  const fileDiagnostics = diagnostics.filter((d) => d.file === file.path);
  const errorLines = new Set(
    fileDiagnostics.filter((d) => d.severity === 'error').map((d) => d.line)
  );

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Tab') {
      e.preventDefault();
      const target = e.currentTarget;
      const start = target.selectionStart;
      const end = target.selectionEnd;
      const updated =
        file.content.substring(0, start) + '    ' + file.content.substring(end);
      onChangeContent(updated);
      requestAnimationFrame(() => {
        if (textareaRef.current) {
          textareaRef.current.selectionStart = textareaRef.current.selectionEnd = start + 4;
        }
      });
    }
  };

  return (
    <div className="flex-1 flex flex-col min-h-[320px] lg:min-h-0 bg-white dark:bg-slate-950">
      {/* Workspace File Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 sm:px-4 py-2 border-b border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/40">
        <div className="flex items-center gap-2 min-w-0 max-w-full">
          <span className="text-xs font-mono font-medium text-slate-900 dark:text-slate-100 truncate">
            {file.path}
          </span>
          <span className="text-slate-300 dark:text-slate-700 hidden sm:inline" aria-hidden="true">
            ·
          </span>
          <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums whitespace-nowrap hidden sm:inline">
            {lines.length} líneas
          </span>
          <span className="text-slate-300 dark:text-slate-700 hidden sm:inline" aria-hidden="true">
            ·
          </span>
          <span className="text-xs text-slate-500 dark:text-slate-400 whitespace-nowrap hidden sm:inline">
            {file.language.toUpperCase()}
          </span>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0 overflow-x-auto max-w-full">
          <button
            type="button"
            disabled={isRunning}
            onClick={() => onQuickTask('./gradlew clean')}
            className="inline-flex items-center gap-1.5 min-h-[38px] sm:min-h-0 px-2.5 sm:px-3 py-1.5 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap"
          >
            <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
            Limpiar
          </button>
          <button
            type="button"
            disabled={isRunning}
            onClick={() => onQuickTask('./gradlew test')}
            className="inline-flex items-center gap-1.5 min-h-[38px] sm:min-h-0 px-2.5 sm:px-3 py-1.5 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap"
          >
            <Terminal className="w-3.5 h-3.5" aria-hidden="true" />
            Probar (:test)
          </button>
          <button
            type="button"
            disabled={isRunning}
            onClick={() => onQuickTask('./gradlew run')}
            className="inline-flex items-center gap-1.5 min-h-[38px] sm:min-h-0 px-2.5 sm:px-3 py-1.5 text-xs font-medium rounded-md bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-950 hover:bg-slate-800 dark:hover:bg-slate-200 disabled:opacity-50 transition-colors whitespace-nowrap"
          >
            <Play className="w-3.5 h-3.5" aria-hidden="true" />
            Ejecutar (:run)
          </button>
        </div>
      </div>

      {/* Editor Surface with Gutter */}
      <div className="flex-1 flex min-h-0 overflow-hidden relative">
        <div
          aria-hidden="true"
          className="w-9 sm:w-12 shrink-0 py-3 pr-1.5 sm:pr-2 text-right font-mono text-xs leading-6 select-none bg-slate-50/60 dark:bg-slate-900/40 border-r border-slate-200 dark:border-slate-800 text-slate-400 dark:text-slate-600 overflow-hidden tabular-nums"
        >
          {lines.map((_, idx) => {
            const lineNum = idx + 1;
            const hasErr = errorLines.has(lineNum);
            return (
              <div
                key={lineNum}
                className={
                  hasErr
                    ? 'text-rose-600 dark:text-rose-400 font-semibold bg-rose-500/10 px-1 rounded-sm'
                    : ''
                }
              >
                {lineNum}
              </div>
            );
          })}
        </div>

        <textarea
          ref={textareaRef}
          value={file.content}
          onChange={(e) => onChangeContent(e.target.value)}
          onKeyDown={handleKeyDown}
          spellCheck={false}
          aria-label={`Editor de código para ${file.path}`}
          className="flex-1 w-full h-full p-3 font-mono text-xs leading-6 bg-transparent text-slate-900 dark:text-slate-100 resize-none focus:outline-none overflow-auto whitespace-pre"
        />
      </div>

      {/* Inline File Diagnostics Bar (only when diagnostics exist for this file) */}
      {fileDiagnostics.length > 0 && (
        <div className="border-t border-slate-200 dark:border-slate-800 bg-rose-50/70 dark:bg-rose-950/30 px-4 py-2 space-y-1 max-h-28 overflow-y-auto">
          {fileDiagnostics.map((diag, idx) => (
            <div
              key={`${diag.line}-${idx}`}
              className="flex items-start gap-2 text-xs text-rose-700 dark:text-rose-300"
            >
              {diag.severity === 'error' ? (
                <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0" aria-hidden="true" />
              ) : (
                <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0 text-amber-600" aria-hidden="true" />
              )}
              <span className="font-mono tabular-nums shrink-0">
                L{diag.line}:{diag.column}
              </span>
              <span>{diag.message}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
