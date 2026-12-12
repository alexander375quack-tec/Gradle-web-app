import React, { useMemo, useState } from 'react';
import { ArrowRight, CheckCircle2, Clock, Play, XCircle } from 'lucide-react';
import { BuildRunResult, GradleTaskNode } from '../gradle/types';

interface TaskDagViewProps {
  tasks: GradleTaskNode[];
  latestRun: BuildRunResult | null;
  buildHistory: BuildRunResult[];
  onRunTask: (taskId: string) => void;
  isRunning: boolean;
}

export const TaskDagView: React.FC<TaskDagViewProps> = ({
  tasks,
  latestRun,
  buildHistory,
  onRunTask,
  isRunning,
}) => {
  const [selectedTaskId, setSelectedTaskId] = useState<string>(
    tasks.find((t) => t.name === 'build')?.id ?? tasks[0]?.id ?? ''
  );

  // Compute topological depth layer for each task
  const layeredTasks = useMemo(() => {
    const taskMap = new Map(tasks.map((t) => [t.id, t]));
    const depthCache = new Map<string, number>();

    const getDepth = (id: string, visiting = new Set<string>()): number => {
      if (depthCache.has(id)) return depthCache.get(id)!;
      if (visiting.has(id)) return 0;
      visiting.add(id);
      const node = taskMap.get(id);
      if (!node || node.dependsOn.length === 0) {
        depthCache.set(id, 0);
        return 0;
      }
      const maxParent = Math.max(
        ...node.dependsOn.map((dep) => (taskMap.has(dep) ? getDepth(dep, visiting) + 1 : 0))
      );
      depthCache.set(id, maxParent);
      return maxParent;
    };

    const layers = new Map<number, GradleTaskNode[]>();
    for (const t of tasks) {
      if (t.group === 'Help') continue;
      const d = getDepth(t.id);
      const arr = layers.get(d) ?? [];
      arr.push(t);
      layers.set(d, arr);
    }

    return [...layers.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([depth, items]) => ({ depth, items }));
  }, [tasks]);

  const selectedTask = tasks.find((t) => t.id === selectedTaskId) ?? tasks[0];
  const latestTaskMap = new Map(
    (latestRun?.tasks ?? []).map((record) => [record.taskId, record])
  );

  return (
    <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-6 sm:space-y-8 bg-white dark:bg-slate-950">
      {/* Header summary */}
      <div className="flex flex-wrap items-end justify-between gap-4 pb-4 border-b border-slate-200 dark:border-slate-800">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 dark:text-slate-100">
            Grafo de tareas Gradle (DAG)
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
            Orden topológico de ejecución, dependencias entre módulos y estado de caché incremental.
          </p>
        </div>
        {selectedTask && (
          <button
            type="button"
            disabled={isRunning}
            onClick={() => onRunTask(selectedTask.id)}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-lg bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50 transition-colors whitespace-nowrap"
          >
            <Play className="w-3.5 h-3.5" aria-hidden="true" />
            Ejecutar {selectedTask.id}
          </button>
        )}
      </div>

      {/* Topological columns */}
      <div className="overflow-x-auto pb-2">
        <div className="flex items-start gap-6 min-w-max">
          {layeredTasks.map(({ depth, items }, colIdx) => (
            <React.Fragment key={depth}>
              <div className="w-60 shrink-0 space-y-2.5">
                <div className="text-xs font-semibold text-slate-500 dark:text-slate-400 tabular-nums">
                  Etapa {depth + 1} · {items.length} tarea(s)
                </div>
                <div className="space-y-2">
                  {items.map((node) => {
                    const exec = latestTaskMap.get(node.id);
                    const isSelected = node.id === selectedTask?.id;
                    return (
                      <button
                        key={node.id}
                        type="button"
                        onClick={() => setSelectedTaskId(node.id)}
                        className={`w-full text-left p-3 rounded-lg border transition-colors ${
                          isSelected
                            ? 'border-emerald-600 bg-emerald-50/60 dark:bg-emerald-950/30'
                            : 'border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-900/50 hover:border-slate-300 dark:hover:border-slate-700'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                            {node.id}
                          </span>
                          {exec && (
                            <span className="font-mono text-[11px] tabular-nums text-slate-500 dark:text-slate-400 shrink-0">
                              {exec.durationMs} ms
                            </span>
                          )}
                        </div>
                        <div className="mt-1 flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
                          <span>{node.group}</span>
                          {exec && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span
                                className={
                                  exec.outcome === 'FAILED'
                                    ? 'text-rose-600 dark:text-rose-400 font-medium'
                                    : exec.outcome === 'UP-TO-DATE' ||
                                      exec.outcome === 'FROM-CACHE'
                                    ? 'text-emerald-700 dark:text-emerald-400 font-medium'
                                    : 'text-slate-700 dark:text-slate-300'
                                }
                              >
                                {exec.outcome}
                              </span>
                            </>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
              {colIdx < layeredTasks.length - 1 && (
                <div className="pt-10 text-slate-300 dark:text-slate-700 shrink-0">
                  <ArrowRight className="w-5 h-5" aria-hidden="true" />
                </div>
              )}
            </React.Fragment>
          ))}
        </div>
      </div>

      {/* Selected task inspector */}
      {selectedTask && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6 p-5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/40">
          <div>
            <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Tarea seleccionada
            </div>
            <div className="mt-1 font-mono text-sm font-semibold text-slate-900 dark:text-slate-100">
              {selectedTask.id}
            </div>
            <p className="mt-1.5 text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              {selectedTask.description}
            </p>
          </div>
          <div>
            <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Depende de (dependsOn)
            </div>
            <div className="mt-1.5 space-y-1 font-mono text-xs text-slate-800 dark:text-slate-200">
              {selectedTask.dependsOn.length === 0 ? (
                <span className="text-slate-500 dark:text-slate-400 font-sans">
                  Sin dependencias previas
                </span>
              ) : (
                selectedTask.dependsOn.map((dep) => <div key={dep}>{dep}</div>)
              )}
            </div>
          </div>
          <div>
            <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Entradas y salidas declaradas
            </div>
            <div className="mt-1.5 space-y-1 font-mono text-xs text-slate-700 dark:text-slate-300">
              {selectedTask.inputs.map((inp) => (
                <div key={inp} className="truncate">
                  IN: {inp}
                </div>
              ))}
              {selectedTask.outputs.map((out) => (
                <div key={out} className="truncate text-emerald-700 dark:text-emerald-400">
                  OUT: {out}
                </div>
              ))}
              {selectedTask.inputs.length === 0 && selectedTask.outputs.length === 0 && (
                <span className="text-slate-500 dark:text-slate-400 font-sans">
                  Tarea agregadora de ciclo de vida
                </span>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Build History */}
      <div>
        <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100 mb-3">
          Historial de compilaciones (Build Scan)
        </h2>
        {buildHistory.length === 0 ? (
          <div className="p-6 rounded-lg border border-slate-200 dark:border-slate-800 text-sm text-slate-500 dark:text-slate-400">
            Aún no hay compilaciones registradas en esta sesión. Haz clic en Compilar proyecto.
          </div>
        ) : (
          <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-lg">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 text-slate-600 dark:text-slate-400">
                  <th className="py-2.5 px-4 font-medium">Estado</th>
                  <th className="py-2.5 px-4 font-medium">Comando</th>
                  <th className="py-2.5 px-4 font-medium">Resumen de tareas</th>
                  <th className="py-2.5 px-4 text-right font-medium">Duración</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {buildHistory.map((run) => {
                  const executed = run.tasks.filter((t) => t.outcome === 'EXECUTED').length;
                  const cached = run.tasks.filter(
                    (t) => t.outcome === 'UP-TO-DATE' || t.outcome === 'FROM-CACHE'
                  ).length;
                  return (
                    <tr
                      key={run.id}
                      className="hover:bg-slate-50 dark:hover:bg-slate-900/40 transition-colors"
                    >
                      <td className="py-2.5 px-4 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center gap-1.5 font-medium ${
                            run.success
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-rose-600 dark:text-rose-400'
                          }`}
                        >
                          {run.success ? (
                            <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                          ) : (
                            <XCircle className="w-3.5 h-3.5" aria-hidden="true" />
                          )}
                          {run.success ? 'Exitoso' : 'Fallido'}
                        </span>
                      </td>
                      <td className="py-2.5 px-4 font-mono text-slate-900 dark:text-slate-100">
                        {run.command}
                      </td>
                      <td className="py-2.5 px-4 text-slate-600 dark:text-slate-400 tabular-nums">
                        {executed} ejecutadas · {cached} desde caché/up-to-date
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                        <span className="inline-flex items-center gap-1">
                          <Clock className="w-3 h-3 opacity-70" aria-hidden="true" />
                          {run.totalDurationMs} ms
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
