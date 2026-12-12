import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Download,
  FileCode2,
  Folder,
  FolderOpen,
  FolderUp,
  GitBranch,
  List,
  Play,
  Plus,
  Trash2,
  Upload,
  X,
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
  onImportFolder: (fileList: FileList) => void;
  onExportZip: () => void;
  onOpenGitHubRepos?: () => void;
  tasks: GradleTaskNode[];
  onRunTask: (taskId: string) => void;
  isRunning: boolean;
  className?: string;
  onCloseDrawer?: () => void;
}

interface FolderTreeNode {
  name: string;
  fullPath: string;
  folders: FolderTreeNode[];
  files: ProjectFile[];
}

function buildFolderTree(files: ProjectFile[]): FolderTreeNode {
  const root: FolderTreeNode = {
    name: '',
    fullPath: '',
    folders: [],
    files: [],
  };

  for (const file of files) {
    const segments = file.path.split('/').filter(Boolean);
    let current = root;
    for (let i = 0; i < segments.length - 1; i++) {
      const seg = segments[i];
      const folderPath = segments.slice(0, i + 1).join('/');
      let child = current.folders.find((f) => f.name === seg);
      if (!child) {
        child = {
          name: seg,
          fullPath: folderPath,
          folders: [],
          files: [],
        };
        current.folders.push(child);
      }
      current = child;
    }
    current.files.push(file);
  }

  const sortTree = (node: FolderTreeNode) => {
    node.folders.sort((a, b) => a.name.localeCompare(b.name));
    node.files.sort((a, b) => a.path.localeCompare(b.path));
    node.folders.forEach(sortTree);
  };
  sortTree(root);

  return root;
}

function collectAllFolderPaths(node: FolderTreeNode): string[] {
  const result: string[] = [];
  for (const folder of node.folders) {
    result.push(folder.fullPath);
    result.push(...collectAllFolderPaths(folder));
  }
  return result;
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
  onImportFolder,
  onExportZip,
  onOpenGitHubRepos,
  tasks,
  onRunTask,
  isRunning,
  className,
  onCloseDrawer,
}) => {
  const [newFileOpen, setNewFileOpen] = useState(false);
  const [newFilePath, setNewFilePath] = useState('src/main/java/com/ejemplo/app/Nuevo.java');
  const [sidebarTab, setSidebarTab] = useState<'files' | 'tasks'>('files');
  const [fileViewMode, setFileViewMode] = useState<'tree' | 'flat'>('tree');
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(() => new Set());
  const [taskQuery, setTaskQuery] = useState('');
  const zipInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);

  const sortedFiles = useMemo(
    () => [...files].sort((a, b) => a.path.localeCompare(b.path)),
    [files]
  );

  const folderTree = useMemo(() => buildFolderTree(files), [files]);
  const allFolderPaths = useMemo(
    () => collectAllFolderPaths(folderTree),
    [folderTree]
  );

  // Auto-expand folders when files change (e.g., template switch or import) and keep active file ancestors open
  useEffect(() => {
    setExpandedFolders((prev) => {
      const next = new Set(prev);
      for (const fp of allFolderPaths) {
        if (!prev.has(fp) && prev.size === 0) {
          next.add(fp);
        }
      }
      if (prev.size === 0) {
        return new Set(allFolderPaths);
      }
      // Always ensure ancestors of activeFilePath are expanded
      const parts = activeFilePath.split('/').filter(Boolean);
      for (let i = 1; i < parts.length; i++) {
        next.add(parts.slice(0, i).join('/'));
      }
      return next;
    });
  }, [allFolderPaths, activeFilePath]);

  const toggleFolder = (folderPath: string) => {
    setExpandedFolders((prev) => {
      const next = new Set(prev);
      if (next.has(folderPath)) next.delete(folderPath);
      else next.add(folderPath);
      return next;
    });
  };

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
    'Distribution',
    'Publishing',
    'Documentation',
    'Android',
    'Build Setup',
    'Custom',
    'Help',
  ];

  const normalizedTaskQuery = taskQuery.trim().toLowerCase();
  const filteredTasks = normalizedTaskQuery
    ? tasks.filter(
        (t) =>
          t.id.toLowerCase().includes(normalizedTaskQuery) ||
          t.description.toLowerCase().includes(normalizedTaskQuery)
      )
    : tasks;

  const isCoreGradle = (path: string) =>
    path === 'settings.gradle' ||
    path === 'settings.gradle.kts' ||
    path === 'build.gradle' ||
    path === 'build.gradle.kts';

  const renderFileRow = (file: ProjectFile, displayName: string, depth: number) => {
    const isActive = file.path === activeFilePath;
    return (
      <li key={file.path} className="group flex items-center gap-1">
        <button
          type="button"
          onClick={() => onSelectFile(file.path)}
          title={file.path}
          style={depth > 0 ? { paddingLeft: `${depth * 14 + 10}px` } : undefined}
          className={`flex-1 min-w-0 flex items-center gap-2 px-2.5 py-1.5 rounded-md text-left text-xs font-mono transition-colors ${
            isActive
              ? 'bg-emerald-600/12 dark:bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 font-medium'
              : 'text-slate-700 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-slate-800/70'
          }`}
        >
          <FileCode2 className="w-3.5 h-3.5 shrink-0 opacity-75" aria-hidden="true" />
          <span className="truncate">{displayName}</span>
        </button>
        {!isCoreGradle(file.path) && (
          <button
            type="button"
            onClick={() => onDeleteFile(file.path)}
            aria-label={`Eliminar ${file.path}`}
            className="opacity-0 group-hover:opacity-100 focus:opacity-100 p-1 text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 rounded transition-opacity"
          >
            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        )}
      </li>
    );
  };

  const renderFolderNode = (node: FolderTreeNode, depth: number): React.ReactNode => {
    const isExpanded = expandedFolders.has(node.fullPath);

    return (
      <li key={node.fullPath}>
        <button
          type="button"
          onClick={() => toggleFolder(node.fullPath)}
          style={{ paddingLeft: `${depth * 14 + 6}px` }}
          className="w-full flex items-center gap-1.5 px-2 py-1.5 rounded-md text-left text-xs font-mono text-slate-700 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-slate-800/70 transition-colors"
        >
          {isExpanded ? (
            <ChevronDown className="w-3.5 h-3.5 shrink-0 text-slate-400" aria-hidden="true" />
          ) : (
            <ChevronRight className="w-3.5 h-3.5 shrink-0 text-slate-400" aria-hidden="true" />
          )}
          {isExpanded ? (
            <FolderOpen className="w-3.5 h-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
          ) : (
            <Folder className="w-3.5 h-3.5 shrink-0 text-slate-500 dark:text-slate-400" aria-hidden="true" />
          )}
          <span className="truncate font-medium">{node.name}</span>
        </button>

        {isExpanded && (
          <ul className="space-y-0.5">
            {node.folders.map((sub) => renderFolderNode(sub, depth + 1))}
            {node.files.map((file) => {
              const fileName = file.path.split('/').pop() ?? file.path;
              return renderFileRow(file, fileName, depth + 1);
            })}
          </ul>
        )}
      </li>
    );
  };

  return (
    <aside
      className={
        className ??
        'w-full lg:w-[272px] shrink-0 border-b lg:border-b-0 lg:border-r border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 flex flex-col min-h-0'
      }
    >
      {onCloseDrawer && (
        <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950">
          <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
            Explorador del proyecto
          </span>
          <button
            type="button"
            onClick={onCloseDrawer}
            aria-label="Cerrar explorador"
            className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
      )}
      {/* Template selector & Project Import/Export actions */}
      <div className="p-4 border-b border-slate-200 dark:border-slate-800 space-y-2.5">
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

        <div className="grid grid-cols-3 gap-1.5">
          <button
            type="button"
            onClick={() => zipInputRef.current?.click()}
            title="Importar proyecto desde archivo .zip"
            className="inline-flex items-center justify-center gap-1 px-2 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
          >
            <Upload className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            ZIP
          </button>
          <button
            type="button"
            onClick={() => folderInputRef.current?.click()}
            title="Importar carpeta local con subcarpetas"
            className="inline-flex items-center justify-center gap-1 px-2 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
          >
            <FolderUp className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            Carpeta
          </button>
          <button
            type="button"
            onClick={onExportZip}
            title="Exportar proyecto completo en .zip"
            className="inline-flex items-center justify-center gap-1 px-2 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            Exportar
          </button>
        </div>

        {onOpenGitHubRepos && (
          <button
            type="button"
            onClick={onOpenGitHubRepos}
            className="w-full inline-flex items-center justify-center gap-1.5 px-2.5 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
          >
            <GitBranch className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" aria-hidden="true" />
            Abrir repositorio GitHub
          </button>
        )}

        <div className="hidden">
          <input
            ref={zipInputRef}
            type="file"
            accept=".zip"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) {
                setFileViewMode('tree');
                setExpandedFolders(new Set());
                onImportZip(file);
                e.target.value = '';
              }
            }}
          />
          <input
            ref={(el) => {
              folderInputRef.current = el;
              if (el) {
                el.setAttribute('webkitdirectory', '');
                el.setAttribute('directory', '');
              }
            }}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => {
              if (e.target.files && e.target.files.length > 0) {
                setFileViewMode('tree');
                setExpandedFolders(new Set());
                onImportFolder(e.target.files);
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
          <div className="flex items-center justify-between gap-1 px-1 py-2">
            <div className="flex items-center gap-1 bg-slate-200/60 dark:bg-slate-800/70 p-0.5 rounded-md">
              <button
                type="button"
                onClick={() => setFileViewMode('tree')}
                title="Vista en subcarpetas"
                className={`inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap ${
                  fileViewMode === 'tree'
                    ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                <FolderOpen className="w-3 h-3" aria-hidden="true" />
                Subcarpetas
              </button>
              <button
                type="button"
                onClick={() => setFileViewMode('flat')}
                title="Vista en lista plana"
                className={`inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap ${
                  fileViewMode === 'flat'
                    ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                <List className="w-3 h-3" aria-hidden="true" />
                Lista
              </button>
            </div>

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

          {fileViewMode === 'tree' && allFolderPaths.length > 0 && (
            <div className="flex items-center justify-end gap-3 px-1 pb-1.5 text-[11px] text-slate-500 dark:text-slate-400">
              <button
                type="button"
                onClick={() => setExpandedFolders(new Set(allFolderPaths))}
                className="hover:text-slate-900 dark:hover:text-slate-200 transition-colors"
              >
                Expandir todo
              </button>
              <span aria-hidden="true">·</span>
              <button
                type="button"
                onClick={() => setExpandedFolders(new Set())}
                className="hover:text-slate-900 dark:hover:text-slate-200 transition-colors"
              >
                Contraer todo
              </button>
            </div>
          )}

          {newFileOpen && (
            <form
              onSubmit={handleCreateSubmit}
              className="mb-3 p-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 space-y-2"
            >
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

          {fileViewMode === 'tree' ? (
            <ul className="space-y-0.5">
              {folderTree.folders.map((folder) => renderFolderNode(folder, 0))}
              {folderTree.files.map((file) =>
                renderFileRow(file, file.path.split('/').pop() ?? file.path, 0)
              )}
            </ul>
          ) : (
            <ul className="space-y-0.5">
              {sortedFiles.map((file) => renderFileRow(file, file.path, 0))}
            </ul>
          )}
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto px-3 pb-4 space-y-3">
          <div className="pt-1">
            <input
              type="text"
              value={taskQuery}
              onChange={(e) => setTaskQuery(e.target.value)}
              placeholder="Filtrar subcomando o tarea..."
              aria-label="Filtrar tareas Gradle"
              className="w-full px-2.5 py-1.5 text-xs font-mono rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600"
            />
          </div>
          {taskGroups.map((group) => {
            const groupTasks = filteredTasks.filter((t) => t.group === group);
            if (groupTasks.length === 0) return null;
            return (
              <div key={group} className="pt-1">
                <div className="px-2 pb-1 text-xs font-semibold text-slate-500 dark:text-slate-400">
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
          {filteredTasks.length === 0 && (
            <div className="px-2 py-4 text-xs text-slate-500 dark:text-slate-400">
              Ninguna tarea coincide con "{taskQuery}".
            </div>
          )}
        </div>
      )}
    </aside>
  );
};
