import React, { useRef, useState } from 'react';
import {
  Download,
  FileCode2,
  FolderOpen,
  Play,
  Plus,
  Trash2,
  Upload,
} from 'lucide-react';
import { GradleTaskNode, ProjectFile, ProjectTemplate } from '../gradle/types';

interface FileExplorerSidebarProps {
  templates: ProjectTemplate[];
  activeTemplateId: string;
  onSelectTemplate: (templateId: string) => void;
  files: ProjectFile[];
  activeFilePath: string;
  onSelectFile: (path: string) => void;
  onCreateFile: (path: string) => void;
  onDeleteFile: (path: string) => void;
  onImportZip: (file: File) => void;
  onExportZip: () => void;
  tasks: GradleTaskNode[];
  onRunTask: (taskId: string) => void;
  isRunning: boolean;
}

export const FileExplorerSidebar: React.FC<FileExplorerSidebarProps> = ({
  templates,
  activeTemplateId,
  onSelectTemplate,
  files,
  activeFilePath,
  onSelectFile,
  onCreateFile,
  onDeleteFile,
  onImportZip,
  onExportZip,
  tasks,
  onRunTask,
  isRunning,
}) => {
  const [newFileOpen, setNewFileOpen] = useState(false);
  const [newFilePath, setNewFilePath] = useState('src/main/java/com/ejemplo/app/Nuevo.java');
  const [sidebarTab, setSidebarTab] = useState<'files' | 'tasks'>('files');
  const zipInputRef = useRef<HTMLInputElement>(null);

  const sortedFiles = [...files].sort((a, b) => a.path.localeCompare(b.path));

  const handleCreateSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = newFilePath.trim().replace(/^\/+/, '');
    if (!cleaned) return;
    onCreateFile(cleaned);
    setNewFileOpen(false);
  };

  const taskGroups: Array<GradleTaskNode['group']> = [
    'Build',
    'Verification',
    'Application',
    'Build Setup',
    'Custom',
    'Help',
  ];

  return (
    <aside className="w-full lg:w-[272px] shrink-0 border-b lg:border-b-0 lg:border-r border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 flex flex-col min-h-0">
      {/* Template selector & Project Zip actions */}
      <div className="p-4 border-b border-slate-200 dark:border-slate-800 space-y-3">
        <label
          htmlFor="template-select"
          className="block text-xs font-medium text-slate-600 dark:text-slate-400"
        >
          Plantilla de proyecto
        </label>
        <select
          id="template-select"
          value={activeTemplateId}
          onChange={(e) => onSelectTemplate(e.target.value)}
          className="w-full px-3 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600"
        >
          {templates.map((tpl) => (
            <option key={tpl.id} value={tpl.id}>
              {tpl.name}
            </option>
          ))}
        </select>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => zipInputRef.current?.click()}
            className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
          >
            <Upload className="w-3.5 h-3.5" aria-hidden="true" />
            Importar ZIP
          </button>
          <button
            type="button"
            onClick={onExportZip}
            className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
            Exportar ZIP
          </button>
          <input
            ref={zipInputRef}
            type="file"
            accept=".zip"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) {
                onImportZip(file);
                e.target.value = '';
              }
            }}
          />
        </div>
      </div>

      {/* Segmented switch: Archivos | Tareas Gradle */}
      <div className="px-4 pt-3 pb-2">
        <div className="flex items-center gap-1 p-1 bg-slate-200/70 dark:bg-slate-800/80 rounded-lg">
          <button
            type="button"
            onClick={() => setSidebarTab('files')}
            className={`flex-1 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              sidebarTab === 'files'
                ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            Archivos ({files.length})
          </button>
          <button
            type="button"
            onClick={() => setSidebarTab('tasks')}
            className={`flex-1 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              sidebarTab === 'tasks'
                ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            Tareas ({tasks.length})
          </button>
        </div>
      </div>

      {sidebarTab === 'files' ? (
        <div className="flex-1 overflow-y-auto px-3 pb-4">
          <div className="flex items-center justify-between px-1 py-2">
            <span className="text-xs font-semibold text-slate-600 dark:text-slate-400 flex items-center gap-1.5">
              <FolderOpen className="w-3.5 h-3.5" aria-hidden="true" />
              Estructura del proyecto
            </span>
            <button
              type="button"
              onClick={() => setNewFileOpen((prev) => !prev)}
              aria-label="Crear nuevo archivo"
              className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-emerald-700 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/50 rounded-md transition-colors whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              Nuevo
            </button>
          </div>

          {newFileOpen && (
            <form onSubmit={handleCreateSubmit} className="mb-3 p-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 space-y-2">
              <input
                type="text"
                value={newFilePath}
                onChange={(e) => setNewFilePath(e.target.value)}
                placeholder="src/main/java/..."
                className="w-full px-2.5 py-1.5 text-xs font-mono rounded border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600"
              />
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setNewFileOpen(false)}
                  className="px-2.5 py-1 text-xs text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="px-3 py-1 text-xs font-medium rounded bg-emerald-600 text-white hover:bg-emerald-700 transition-colors"
                >
                  Crear
                </button>
              </div>
            </form>
          )}

          <ul className="space-y-0.5">
            {sortedFiles.map((file) => {
              const isActive = file.path === activeFilePath;
              const isCoreGradle =
                file.path === 'settings.gradle' ||
                file.path === 'settings.gradle.kts' ||
                file.path === 'build.gradle' ||
                file.path === 'build.gradle.kts';

              return (
                <li key={file.path} className="group flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => onSelectFile(file.path)}
                    title={file.path}
                    className={`flex-1 min-w-0 flex items-center gap-2 px-2.5 py-2 rounded-md text-left text-xs font-mono transition-colors ${
                      isActive
                        ? 'bg-emerald-600/12 dark:bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 font-medium'
                        : 'text-slate-700 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-slate-800/70'
                    }`}
                  >
                    <FileCode2 className="w-3.5 h-3.5 shrink-0 opacity-75" aria-hidden="true" />
                    <span className="truncate">{file.path}</span>
                  </button>
                  {!isCoreGradle && (
                    <button
                      type="button"
                      onClick={() => onDeleteFile(file.path)}
                      aria-label={`Eliminar ${file.path}`}
                      className="opacity-0 group-hover:opacity-100 focus:opacity-100 p-1.5 text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 rounded transition-opacity"
                    >
                      <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto px-3 pb-4 space-y-4">
          {taskGroups.map((group) => {
            const groupTasks = tasks.filter((t) => t.group === group);
            if (groupTasks.length === 0) return null;
            return (
              <div key={group} className="pt-2">
                <div className="px-2 pb-1.5 text-xs font-semibold text-slate-500 dark:text-slate-400">
                  {group}
                </div>
                <ul className="space-y-0.5">
                  {groupTasks.map((task) => (
                    <li key={task.id}>
                      <button
                        type="button"
                        disabled={isRunning}
                        onClick={() => onRunTask(task.id)}
                        title={task.description}
                        className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-md text-left text-xs font-mono text-slate-700 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-slate-800/70 disabled:opacity-50 transition-colors"
                      >
                        <span className="truncate">{task.id}</span>
                        <Play className="w-3 h-3 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
        </div>
      )}
    </aside>
  );
};
