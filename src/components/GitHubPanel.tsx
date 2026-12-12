import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  FileCode2,
  FolderGit2,
  GitBranch,
  GitCommitHorizontal,
  Link2Off,
  LogOut,
  Play,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  UploadCloud,
  XCircle,
} from 'lucide-react';
import {
  ImportedGitHubRepoPayload,
  LinkedGitHubRepo,
  ProjectFile,
} from '../gradle/types';
import {
  ANDROID_WORKFLOW_PATH,
  JVM_WORKFLOW_PATH,
  listWorkflowPaths,
} from '../gradle/workflows';
import { isTrustedOAuthOrigin } from '../lib/oauthOrigin';
import { importPublicGitHubRepoFromBrowser } from '../lib/publicGitHubImport';

interface GitHubUser {
  login: string;
  name: string;
  avatarUrl: string;
  htmlUrl: string;
}

interface AuthStatusResponse {
  connected: boolean;
  configured: boolean;
  redirectUri?: string;
  scope?: string;
  user: GitHubUser | null;
}

interface GitHubRepoItem {
  id: number;
  name: string;
  owner: string;
  fullName: string;
  description?: string;
  private: boolean;
  defaultBranch: string;
  htmlUrl: string;
  updatedAt?: string;
}

interface GitHubBranchItem {
  name: string;
  sha: string;
  protected: boolean;
}

interface WorkflowRunItem {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  event: string;
  headBranch: string;
  htmlUrl: string;
  createdAt: string;
}

interface PushResultState {
  repoFullName: string;
  branch: string;
  commitUrl: string;
  actionsUrl: string;
  pushedCount: number;
  deletedCount: number;
  pushedWorkflows: string[];
}

export interface RepoChangesSummary {
  modifiedPaths: string[];
  addedPaths: string[];
  deletedPaths: string[];
  total: number;
}

interface GitHubPanelProps {
  files: ProjectFile[];
  projectName: string;
  isAndroid: boolean;
  autoWorkflows: boolean;
  linkedRepo: LinkedGitHubRepo | null;
  repoChanges: RepoChangesSummary | null;
  onToggleAutoWorkflows: (enabled: boolean) => void;
  onEnsureWorkflowNow: (forceRegenerate?: boolean) => ProjectFile[];
  onPushFilesPreparation: () => ProjectFile[];
  onOpenGitHubRepository: (payload: ImportedGitHubRepoPayload) => void;
  onUnlinkGitHubRepository: () => void;
  onGitHubPushSuccess: (info: {
    owner: string;
    repo: string;
    fullName: string;
    branch: string;
    commitSha: string;
    pushedFiles: ProjectFile[];
  }) => void;
  onOpenFileInEditor: (path: string) => void;
}

function isSafeGitHubUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return (
      parsed.protocol === 'https:' &&
      (parsed.hostname === 'github.com' ||
        parsed.hostname.endsWith('.github.com') ||
        parsed.hostname === 'avatars.githubusercontent.com')
    );
  } catch {
    return false;
  }
}

export const GitHubPanel: React.FC<GitHubPanelProps> = ({
  files,
  projectName,
  isAndroid,
  autoWorkflows,
  linkedRepo,
  repoChanges,
  onToggleAutoWorkflows,
  onEnsureWorkflowNow,
  onPushFilesPreparation,
  onOpenGitHubRepository,
  onUnlinkGitHubRepository,
  onGitHubPushSuccess,
  onOpenFileInEditor,
}) => {
  const [authStatus, setAuthStatus] = useState<AuthStatusResponse | null>(null);
  const [backendAvailable, setBackendAvailable] = useState<boolean>(true);
  const [isLoadingAuth, setIsLoadingAuth] = useState(true);
  const [isConnecting, setIsConnecting] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [copiedCallback, setCopiedCallback] = useState(false);

  const [repos, setRepos] = useState<GitHubRepoItem[]>([]);
  const [isLoadingRepos, setIsLoadingRepos] = useState(false);
  const [repoSearch, setRepoSearch] = useState('');

  // Open / Import repository state
  const [openSourceMode, setOpenSourceMode] = useState<'list' | 'url'>('list');
  const [openRepoFullName, setOpenRepoFullName] = useState('');
  const [openBranches, setOpenBranches] = useState<GitHubBranchItem[]>([]);
  const [openBranch, setOpenBranch] = useState('main');
  const [isLoadingBranches, setIsLoadingBranches] = useState(false);
  const [repoUrlInput, setRepoUrlInput] = useState('');
  const [repoUrlBranchInput, setRepoUrlBranchInput] = useState('');
  const [isImportingRepo, setIsImportingRepo] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [importNotice, setImportNotice] = useState<string | null>(null);

  // Push state
  const [pushMode, setPushMode] = useState<'existing' | 'create'>(
    linkedRepo ? 'existing' : 'create'
  );
  const [selectedRepoFullName, setSelectedRepoFullName] = useState(
    linkedRepo?.fullName ?? ''
  );
  const [newRepoName, setNewRepoName] = useState(() =>
    (projectName || 'gradle-studio-app').replace(/[^a-zA-Z0-9._-]/g, '-').slice(0, 60)
  );
  const [newRepoPrivate, setNewRepoPrivate] = useState(false);
  const [newRepoDescription, setNewRepoDescription] = useState(
    'Proyecto Gradle sincronizado desde Gradle Studio'
  );
  const [branch, setBranch] = useState(linkedRepo?.branch ?? 'main');
  const [commitMessage, setCommitMessage] = useState(
    linkedRepo
      ? `Actualizar ${linkedRepo.repo} desde Gradle Studio`
      : 'Sincronizar proyecto Gradle y workflows de GitHub Actions'
  );
  const [isPushing, setIsPushing] = useState(false);
  const [pushError, setPushError] = useState<string | null>(null);
  const [pushResult, setPushResult] = useState<PushResultState | null>(null);

  const [workflowRuns, setWorkflowRuns] = useState<WorkflowRunItem[]>([]);
  const [isLoadingRuns, setIsLoadingRuns] = useState(false);
  const [runsError, setRunsError] = useState<string | null>(null);

  const popupRef = useRef<Window | null>(null);
  const pollTimerRef = useRef<number | null>(null);

  const workflowPaths = useMemo(() => listWorkflowPaths(files), [files]);
  const expectedWorkflowPath = isAndroid ? ANDROID_WORKFLOW_PATH : JVM_WORKFLOW_PATH;
  const hasGradleFiles = useMemo(
    () =>
      files.some(
        (f) =>
          f.path.endsWith('build.gradle') ||
          f.path.endsWith('build.gradle.kts') ||
          f.path.endsWith('settings.gradle') ||
          f.path.endsWith('settings.gradle.kts')
      ),
    [files]
  );

  useEffect(() => {
    setNewRepoName(
      (projectName || 'gradle-studio-app').replace(/[^a-zA-Z0-9._-]/g, '-').slice(0, 60)
    );
  }, [projectName]);

  useEffect(() => {
    if (linkedRepo) {
      setPushMode('existing');
      setSelectedRepoFullName(linkedRepo.fullName);
      setBranch(linkedRepo.branch);
      setCommitMessage(`Actualizar ${linkedRepo.repo} desde Gradle Studio`);
    }
  }, [linkedRepo]);

  const fetchAuthStatus = useCallback(async () => {
    setIsLoadingAuth(true);
    try {
      const resp = await fetch('/api/auth/status');
      const contentType = resp.headers.get('content-type') ?? '';
      if (resp.ok && contentType.includes('application/json')) {
        const data = (await resp.json()) as AuthStatusResponse;
        setBackendAvailable(true);
        setAuthStatus(data);
        if (!data.connected) {
          setOpenSourceMode('url');
        }
      } else {
        setBackendAvailable(false);
        setAuthStatus(null);
        setOpenSourceMode('url');
      }
    } catch {
      setBackendAvailable(false);
      setOpenSourceMode('url');
    } finally {
      setIsLoadingAuth(false);
    }
  }, []);

  const fetchBranchesForRepo = useCallback(async (owner: string, repo: string, fallbackBranch = 'main') => {
    if (!owner || !repo) return;
    setIsLoadingBranches(true);
    try {
      const resp = await fetch(
        `/api/github/branches?owner=${encodeURIComponent(owner)}&repo=${encodeURIComponent(repo)}`
      );
      const data = (await resp.json().catch(() => ({}))) as {
        branches?: GitHubBranchItem[];
        defaultBranch?: string;
      };
      if (resp.ok && Array.isArray(data.branches)) {
        setOpenBranches(data.branches);
        const def = data.defaultBranch || data.branches[0]?.name || fallbackBranch;
        setOpenBranch(def);
      } else {
        setOpenBranches([]);
        setOpenBranch(fallbackBranch);
      }
    } catch {
      setOpenBranches([]);
      setOpenBranch(fallbackBranch);
    } finally {
      setIsLoadingBranches(false);
    }
  }, []);

  const fetchRepos = useCallback(async () => {
    setIsLoadingRepos(true);
    try {
      const resp = await fetch('/api/github/repos');
      if (!resp.ok) return;
      const data = (await resp.json()) as { repos?: GitHubRepoItem[] };
      const list = Array.isArray(data.repos) ? data.repos : [];
      setRepos(list);
      if (list.length > 0) {
        setOpenSourceMode('list');
        setSelectedRepoFullName((prev) => prev || linkedRepo?.fullName || list[0].fullName);
        setOpenRepoFullName((prev) => {
          const chosen = prev || linkedRepo?.fullName || list[0].fullName;
          const found = list.find((r) => r.fullName === chosen) ?? list[0];
          void fetchBranchesForRepo(found.owner, found.name, found.defaultBranch || 'main');
          return found.fullName;
        });
        if (!linkedRepo) {
          setBranch((prev) => prev || list[0].defaultBranch || 'main');
        }
      }
    } finally {
      setIsLoadingRepos(false);
    }
  }, [fetchBranchesForRepo, linkedRepo]);

  const fetchWorkflowRuns = useCallback(async (owner: string, repo: string) => {
    if (!owner || !repo) return;
    setIsLoadingRuns(true);
    setRunsError(null);
    try {
      const resp = await fetch(
        `/api/github/workflows?owner=${encodeURIComponent(owner)}&repo=${encodeURIComponent(repo)}`
      );
      const data = (await resp.json().catch(() => ({}))) as {
        runs?: WorkflowRunItem[];
        error?: string;
      };
      if (!resp.ok) {
        setRunsError(data.error ?? 'No se pudieron obtener las ejecuciones de GitHub Actions.');
        setWorkflowRuns([]);
        return;
      }
      setWorkflowRuns(Array.isArray(data.runs) ? data.runs : []);
    } catch {
      setRunsError('Error de red al consultar GitHub Actions.');
    } finally {
      setIsLoadingRuns(false);
    }
  }, []);

  useEffect(() => {
    void fetchAuthStatus();
  }, [fetchAuthStatus]);

  useEffect(() => {
    if (authStatus?.connected) {
      void fetchRepos();
    } else {
      setRepos([]);
      setWorkflowRuns([]);
    }
  }, [authStatus?.connected, fetchRepos]);

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (!isTrustedOAuthOrigin(event.origin)) return;
      if (popupRef.current && event.source !== popupRef.current) return;

      const payload = event.data as { type?: unknown; message?: unknown } | null;
      if (!payload || typeof payload !== 'object') return;

      if (payload.type === 'OAUTH_AUTH_SUCCESS') {
        if (pollTimerRef.current) {
          window.clearInterval(pollTimerRef.current);
          pollTimerRef.current = null;
        }
        popupRef.current = null;
        setIsConnecting(false);
        setAuthError(null);
        void fetchAuthStatus();
      } else if (payload.type === 'OAUTH_AUTH_ERROR') {
        if (pollTimerRef.current) {
          window.clearInterval(pollTimerRef.current);
          pollTimerRef.current = null;
        }
        popupRef.current = null;
        setIsConnecting(false);
        setAuthError(
          typeof payload.message === 'string'
            ? payload.message
            : 'No se pudo completar la autenticación con GitHub.'
        );
      }
    };

    window.addEventListener('message', handleMessage);
    return () => {
      window.removeEventListener('message', handleMessage);
      if (pollTimerRef.current) {
        window.clearInterval(pollTimerRef.current);
      }
    };
  }, [fetchAuthStatus]);

  const handleConnectGitHub = async () => {
    setAuthError(null);
    setIsConnecting(true);
    try {
      const resp = await fetch('/api/auth/url');
      const data = (await resp.json().catch(() => ({}))) as {
        url?: string;
        error?: string;
      };
      if (!resp.ok || !data.url) {
        setAuthError(
          data.error ?? 'No se pudo iniciar el flujo OAuth de GitHub.'
        );
        setIsConnecting(false);
        return;
      }

      const popup = window.open(
        data.url,
        'oauth_popup',
        'width=620,height=740,menubar=no,toolbar=no,status=no'
      );
      if (!popup || popup.closed) {
        setAuthError(
          'El navegador bloqueó la ventana emergente de GitHub. Permite popups para este sitio e inténtalo de nuevo.'
        );
        setIsConnecting(false);
        return;
      }

      popupRef.current = popup;
      if (pollTimerRef.current) window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = window.setInterval(() => {
        if (!popupRef.current || popupRef.current.closed) {
          if (pollTimerRef.current) {
            window.clearInterval(pollTimerRef.current);
            pollTimerRef.current = null;
          }
          popupRef.current = null;
          setIsConnecting(false);
          void fetchAuthStatus();
        }
      }, 500);
    } catch {
      setAuthError('Error de red al solicitar URL de autenticación.');
      setIsConnecting(false);
    }
  };

  const handleDisconnect = async () => {
    await fetch('/api/auth/logout', { method: 'POST' }).catch(() => undefined);
    setPushResult(null);
    setRepos([]);
    setWorkflowRuns([]);
    await fetchAuthStatus();
  };

  const executeImportRepo = async (params: {
    owner?: string;
    repo?: string;
    repoUrl?: string;
    branch?: string;
  }) => {
    setImportError(null);
    setImportNotice(null);
    setIsImportingRepo(true);
    try {
      if (backendAvailable) {
        const resp = await fetch('/api/github/import', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(params),
        });
        const contentType = resp.headers.get('content-type') ?? '';
        if (resp.status !== 404 && contentType.includes('application/json')) {
          const data = (await resp.json().catch(() => ({}))) as
            | (ImportedGitHubRepoPayload & { ok?: boolean; error?: string })
            | { error?: string };

          if (!resp.ok || !('ok' in data && data.ok)) {
            setImportError(
              data.error ?? 'No se pudo abrir el repositorio desde GitHub.'
            );
            return;
          }

          const payload = data as ImportedGitHubRepoPayload;
          setImportNotice(
            `Repositorio ${payload.fullName} (${payload.branch}) abierto con ${payload.files.length} archivos editables${
              payload.skippedCount
                ? ` (${payload.skippedCount} binarios/ignorados omitidos)`
                : ''
            }.`
          );
          onOpenGitHubRepository(payload);
          return;
        }
        setBackendAvailable(false);
      }

      const payload = await importPublicGitHubRepoFromBrowser(params);
      setImportNotice(
        `Repositorio ${payload.fullName} (${payload.branch}) abierto con ${payload.files.length} archivos editables${
          payload.skippedCount
            ? ` (${payload.skippedCount} binarios/ignorados omitidos)`
            : ''
        }.`
      );
      onOpenGitHubRepository(payload);
    } catch (err) {
      setImportError(
        err instanceof Error
          ? err.message
          : 'Error de red al descargar el repositorio desde GitHub.'
      );
    } finally {
      setIsImportingRepo(false);
    }
  };

  const handleOpenSelectedRepo = async (targetRepo?: GitHubRepoItem, branchOverride?: string) => {
    const repoObj = targetRepo ?? repos.find((r) => r.fullName === openRepoFullName);
    if (!repoObj) {
      setImportError('Selecciona un repositorio para abrirlo.');
      return;
    }
    await executeImportRepo({
      owner: repoObj.owner,
      repo: repoObj.name,
      branch: branchOverride ?? (repoObj.fullName === openRepoFullName ? openBranch : repoObj.defaultBranch),
    });
  };

  const handleOpenByUrlSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const raw = repoUrlInput.trim();
    if (!raw) {
      setImportError('Escribe una URL de GitHub o usuario/repositorio.');
      return;
    }
    await executeImportRepo({
      repoUrl: raw,
      branch: repoUrlBranchInput.trim() || undefined,
    });
  };

  const handlePushToGitHub = async (e: React.FormEvent) => {
    e.preventDefault();
    setPushError(null);
    setPushResult(null);
    setIsPushing(true);

    try {
      const preparedFiles = onPushFilesPreparation();
      const targetBranch = branch.trim() || 'main';
      const selectedRepo = repos.find((r) => r.fullName === selectedRepoFullName);

      if (pushMode === 'existing' && !selectedRepo && !linkedRepo) {
        setPushError('Selecciona un repositorio de destino.');
        setIsPushing(false);
        return;
      }

      const targetOwner =
        pushMode === 'existing'
          ? selectedRepo?.owner ?? linkedRepo?.owner
          : undefined;
      const targetRepoName =
        pushMode === 'existing'
          ? selectedRepo?.name ?? linkedRepo?.repo
          : undefined;
      const targetFullName =
        pushMode === 'existing'
          ? selectedRepo?.fullName ?? linkedRepo?.fullName
          : undefined;

      const isPushingLinkedSameBranch = Boolean(
        pushMode === 'existing' &&
          linkedRepo &&
          targetFullName === linkedRepo.fullName &&
          targetBranch === linkedRepo.branch &&
          repoChanges
      );

      let filesToUpload = preparedFiles;
      let deletedPaths: string[] = [];

      if (isPushingLinkedSameBranch && repoChanges) {
        const changedSet = new Set([
          ...repoChanges.modifiedPaths,
          ...repoChanges.addedPaths,
        ]);
        const filteredChanged = preparedFiles.filter((f) => changedSet.has(f.path));
        if (filteredChanged.length === 0 && repoChanges.deletedPaths.length === 0) {
          setPushError(
            'No hay cambios locales respecto al último commit cargado. Edita algún archivo o cambia el nombre de la rama.'
          );
          setIsPushing(false);
          return;
        }
        filesToUpload = filteredChanged;
        deletedPaths = repoChanges.deletedPaths;
      }

      const resp = await fetch('/api/github/push', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: pushMode,
          owner: targetOwner,
          repo: targetRepoName,
          newRepoName: pushMode === 'create' ? newRepoName.trim() : undefined,
          newRepoPrivate,
          newRepoDescription,
          branch: targetBranch,
          commitMessage: commitMessage.trim(),
          files: filesToUpload.map((f) => ({ path: f.path, content: f.content })),
          deletedPaths,
        }),
      });

      const data = (await resp.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        owner?: string;
        repo?: string;
        repoFullName?: string;
        branch?: string;
        commitSha?: string;
        commitUrl?: string;
        actionsUrl?: string;
        pushedCount?: number;
        pushedWorkflows?: string[];
      };

      if (!resp.ok || !data.ok) {
        setPushError(data.error ?? 'No se pudo subir el proyecto a GitHub.');
        return;
      }

      setPushResult({
        repoFullName: data.repoFullName ?? '',
        branch: data.branch ?? targetBranch,
        commitUrl: data.commitUrl ?? '',
        actionsUrl: data.actionsUrl ?? '',
        pushedCount: data.pushedCount ?? filesToUpload.length,
        deletedCount: deletedPaths.length,
        pushedWorkflows: Array.isArray(data.pushedWorkflows) ? data.pushedWorkflows : [],
      });

      if (data.owner && data.repo && data.commitSha) {
        onGitHubPushSuccess({
          owner: data.owner,
          repo: data.repo,
          fullName: data.repoFullName ?? `${data.owner}/${data.repo}`,
          branch: data.branch ?? targetBranch,
          commitSha: data.commitSha,
          pushedFiles: preparedFiles,
        });
      }

      await fetchRepos();
      if (data.owner && data.repo) {
        await fetchWorkflowRuns(data.owner, data.repo);
      }
    } catch {
      setPushError('Error de red al sincronizar archivos con GitHub.');
    } finally {
      setIsPushing(false);
    }
  };

  const filteredRepos = useMemo(() => {
    const q = repoSearch.trim().toLowerCase();
    if (!q) return repos;
    return repos.filter(
      (r) =>
        r.fullName.toLowerCase().includes(q) ||
        (r.description ?? '').toLowerCase().includes(q)
    );
  }, [repos, repoSearch]);

  const selectedRepoObj =
    repos.find((r) => r.fullName === selectedRepoFullName) ??
    (linkedRepo && selectedRepoFullName === linkedRepo.fullName
      ? {
          id: 0,
          name: linkedRepo.repo,
          owner: linkedRepo.owner,
          fullName: linkedRepo.fullName,
          private: linkedRepo.private,
          defaultBranch: linkedRepo.defaultBranch,
          htmlUrl: linkedRepo.htmlUrl,
        }
      : undefined);

  const openRepoObj = repos.find((r) => r.fullName === openRepoFullName);

  const isPushingSameLinkedBranch = Boolean(
    pushMode === 'existing' &&
      linkedRepo &&
      selectedRepoFullName === linkedRepo.fullName &&
      branch.trim() === linkedRepo.branch
  );

  return (
    <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-6 bg-white dark:bg-slate-950">
      <div className="flex flex-wrap items-end justify-between gap-4 pb-4 border-b border-slate-200 dark:border-slate-800">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
            <GitBranch className="w-5 h-5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
            Repositorios GitHub y Workflows
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
            Abre repositorios en el editor, modifica su código y vuelve a subir los cambios a cualquier rama.
          </p>
        </div>
      </div>

      {/* Active Linked Repository Banner & Diff Summary */}
      {linkedRepo && (
        <section className="rounded-lg border border-emerald-500/40 bg-emerald-50/50 dark:bg-emerald-950/20 p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1 min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <FolderGit2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" aria-hidden="true" />
                <span className="font-mono text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                  {linkedRepo.fullName}
                </span>
                <span className="text-xs font-mono text-slate-600 dark:text-slate-400">
                  rama {linkedRepo.branch}
                  {linkedRepo.commitSha ? ` · ${linkedRepo.commitSha.slice(0, 7)}` : ''}
                </span>
              </div>
              <p className="text-xs text-slate-600 dark:text-slate-400 tabular-nums">
                {repoChanges && repoChanges.total > 0
                  ? `Cambios locales listos para subir: ${repoChanges.addedPaths.length} añadidos, ${repoChanges.modifiedPaths.length} modificados, ${repoChanges.deletedPaths.length} eliminados.`
                  : 'Espacio de trabajo sincronizado con el último commit abierto.'}
              </p>
              {linkedRepo.truncated && (
                <p className="text-[11px] text-amber-700 dark:text-amber-300">
                  Repositorio grande: se cargaron los primeros 500 archivos de texto.
                </p>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {isSafeGitHubUrl(linkedRepo.htmlUrl) && (
                <a
                  href={linkedRepo.htmlUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                >
                  Ver en GitHub
                  <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                </a>
              )}
              <button
                type="button"
                disabled={isImportingRepo}
                onClick={() =>
                  void executeImportRepo({
                    owner: linkedRepo.owner,
                    repo: linkedRepo.repo,
                    branch: linkedRepo.branch,
                  })
                }
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 transition-colors"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isImportingRepo ? 'animate-spin' : ''}`} aria-hidden="true" />
                Recargar desde GitHub
              </button>
              <button
                type="button"
                onClick={onUnlinkGitHubRepository}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                <Link2Off className="w-3.5 h-3.5" aria-hidden="true" />
                Desvincular
              </button>
            </div>
          </div>

          {repoChanges && repoChanges.total > 0 && (
            <div className="rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 p-3 max-h-40 overflow-y-auto space-y-1 text-xs font-mono">
              {repoChanges.addedPaths.map((p) => (
                <button
                  key={`add-${p}`}
                  type="button"
                  onClick={() => onOpenFileInEditor(p)}
                  className="w-full text-left flex items-center gap-2 px-1.5 py-0.5 rounded hover:bg-slate-100 dark:hover:bg-slate-900 text-emerald-700 dark:text-emerald-400"
                >
                  <span className="w-3 shrink-0">+</span>
                  <span className="truncate">{p}</span>
                </button>
              ))}
              {repoChanges.modifiedPaths.map((p) => (
                <button
                  key={`mod-${p}`}
                  type="button"
                  onClick={() => onOpenFileInEditor(p)}
                  className="w-full text-left flex items-center gap-2 px-1.5 py-0.5 rounded hover:bg-slate-100 dark:hover:bg-slate-900 text-amber-700 dark:text-amber-300"
                >
                  <span className="w-3 shrink-0">~</span>
                  <span className="truncate">{p}</span>
                </button>
              ))}
              {repoChanges.deletedPaths.map((p) => (
                <div
                  key={`del-${p}`}
                  className="flex items-center gap-2 px-1.5 py-0.5 text-rose-700 dark:text-rose-400"
                >
                  <span className="w-3 shrink-0">-</span>
                  <span className="truncate line-through">{p}</span>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Section 1: GitHub OAuth 2.0 Connection */}
      <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            {authStatus?.connected && authStatus.user?.avatarUrl && isSafeGitHubUrl(authStatus.user.avatarUrl) ? (
              <img
                src={authStatus.user.avatarUrl}
                alt={authStatus.user.login}
                className="w-10 h-10 rounded-full border border-slate-200 dark:border-slate-700"
              />
            ) : (
              <div className="w-10 h-10 rounded-full bg-slate-100 dark:bg-slate-800 flex items-center justify-center">
                <ShieldCheck className="w-5 h-5 text-slate-600 dark:text-slate-300" aria-hidden="true" />
              </div>
            )}
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                {isLoadingAuth
                  ? 'Verificando sesión de GitHub...'
                  : !backendAvailable
                  ? 'Modo estático sin servidor (GitHub Pages)'
                  : authStatus?.connected && authStatus.user
                  ? `Conectado como @${authStatus.user.login}`
                  : 'Cuenta de GitHub no conectada'}
              </h2>
              <p className="text-xs text-slate-600 dark:text-slate-400">
                {!backendAvailable
                  ? 'GitHub Pages solo aloja archivos estáticos. Puedes abrir y editar repositorios públicos por URL aquí y exportar el proyecto en ZIP; para iniciar sesión OAuth y subir commits necesitas ejecutar el servidor Node.js (server.ts).'
                  : authStatus?.connected
                  ? 'Puedes abrir repositorios públicos y privados, editarlos y subir commits.'
                  : 'Inicia sesión para abrir repositorios privados y volver a subir tus cambios.'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {!backendAvailable ? (
              <span className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-medium rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 text-amber-800 dark:text-amber-300">
                Solo lectura pública en navegador
              </span>
            ) : authStatus?.connected ? (
              <button
                type="button"
                onClick={() => void handleDisconnect()}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
                Desconectar
              </button>
            ) : (
              <button
                type="button"
                disabled={isConnecting || isLoadingAuth}
                onClick={() => void handleConnectGitHub()}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-950 hover:bg-slate-800 dark:hover:bg-slate-200 disabled:opacity-50 transition-colors"
              >
                <GitBranch className="w-3.5 h-3.5" aria-hidden="true" />
                {isConnecting ? 'Esperando autorización...' : 'Conectar con GitHub'}
              </button>
            )}
          </div>
        </div>

        {backendAvailable && authStatus && !authStatus.connected && (
          <div className="p-3.5 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 text-xs text-slate-700 dark:text-slate-300 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium">
                Authorization callback URL activa para este entorno:
              </span>
              <button
                type="button"
                onClick={() => {
                  const target =
                    authStatus.redirectUri || `${window.location.origin}/auth/callback`;
                  void navigator.clipboard?.writeText(target).then(() => {
                    setCopiedCallback(true);
                    window.setTimeout(() => setCopiedCallback(false), 1800);
                  });
                }}
                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-[11px] font-medium hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                {copiedCallback ? (
                  <>
                    <Check className="w-3 h-3 text-emerald-600" aria-hidden="true" />
                    Copiada
                  </>
                ) : (
                  <>
                    <Copy className="w-3 h-3" aria-hidden="true" />
                    Copiar URL
                  </>
                )}
              </button>
            </div>
            <div className="font-mono text-[11px] bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 px-2.5 py-1.5 rounded break-all select-all">
              {authStatus.redirectUri || `${window.location.origin}/auth/callback`}
            </div>
            {!authStatus.configured && (
              <p className="text-amber-800 dark:text-amber-300 leading-5">
                Añade <code className="font-mono">GITHUB_CLIENT_ID</code> y{' '}
                <code className="font-mono">GITHUB_CLIENT_SECRET</code> en{' '}
                <strong>Settings &gt; Secrets</strong> de la app.
              </p>
            )}
          </div>
        )}

        {authError && (
          <div className="p-3 rounded-md border border-rose-200 dark:border-rose-900/60 bg-rose-50/70 dark:bg-rose-950/30 text-xs text-rose-800 dark:text-rose-200">
            {authError}
          </div>
        )}
      </section>

      {/* Section 2: Open Repository in Editor */}
      <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <FolderGit2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
              Abrir repositorio para editar
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
              Carga los archivos de un repositorio en el editor y conserva el seguimiento de cambios para volver a subirlo.
            </p>
          </div>

          {authStatus?.connected && (
            <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-900 text-xs">
              <button
                type="button"
                onClick={() => setOpenSourceMode('list')}
                className={`px-3 py-1 rounded-md font-medium transition-colors ${
                  openSourceMode === 'list'
                    ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                Mis repositorios ({repos.length})
              </button>
              <button
                type="button"
                onClick={() => setOpenSourceMode('url')}
                className={`px-3 py-1 rounded-md font-medium transition-colors ${
                  openSourceMode === 'url'
                    ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                Por URL o usuario/repo
              </button>
            </div>
          )}
        </div>

        {authStatus?.connected && openSourceMode === 'list' ? (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex-1 min-w-[200px] flex items-center gap-2 px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900">
                <Search className="w-3.5 h-3.5 text-slate-400 shrink-0" aria-hidden="true" />
                <input
                  type="text"
                  value={repoSearch}
                  onChange={(e) => setRepoSearch(e.target.value)}
                  placeholder="Filtrar tus repositorios..."
                  className="w-full bg-transparent text-xs text-slate-900 dark:text-slate-100 outline-none"
                />
              </div>
              <button
                type="button"
                disabled={isLoadingRepos}
                onClick={() => void fetchRepos()}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isLoadingRepos ? 'animate-spin' : ''}`} aria-hidden="true" />
                Actualizar
              </button>
            </div>

            {filteredRepos.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400 py-2">
                {isLoadingRepos
                  ? 'Cargando repositorios de tu cuenta...'
                  : 'No hay repositorios que coincidan con la búsqueda.'}
              </p>
            ) : (
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
                <div className="lg:col-span-7 border border-slate-200 dark:border-slate-800 rounded-lg divide-y divide-slate-200 dark:divide-slate-800 max-h-64 overflow-y-auto">
                  {filteredRepos.map((r) => {
                    const isPicked = r.fullName === openRepoFullName;
                    return (
                      <div
                        key={r.id}
                        className={`flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs transition-colors ${
                          isPicked
                            ? 'bg-emerald-50/70 dark:bg-emerald-950/30'
                            : 'hover:bg-slate-50 dark:hover:bg-slate-900/40'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            setOpenRepoFullName(r.fullName);
                            void fetchBranchesForRepo(r.owner, r.name, r.defaultBranch || 'main');
                          }}
                          className="flex-1 min-w-0 text-left"
                        >
                          <div className="font-mono font-medium text-slate-900 dark:text-slate-100 truncate">
                            {r.fullName}
                          </div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                            {r.private ? 'Privado' : 'Público'} · rama {r.defaultBranch}
                            {r.description ? ` · ${r.description}` : ''}
                          </div>
                        </button>
                        <button
                          type="button"
                          disabled={isImportingRepo}
                          onClick={() => {
                            setOpenRepoFullName(r.fullName);
                            void handleOpenSelectedRepo(r, r.defaultBranch);
                          }}
                          className="px-3 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-700 text-white font-medium whitespace-nowrap shrink-0 disabled:opacity-50"
                        >
                          Abrir
                        </button>
                      </div>
                    );
                  })}
                </div>

                <div className="lg:col-span-5 p-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-900/40 space-y-3 text-xs">
                  <div>
                    <p className="font-semibold text-slate-900 dark:text-slate-100">
                      {openRepoObj ? openRepoObj.fullName : 'Selecciona un repositorio'}
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                      Elige la rama que deseas abrir y editar en el espacio de trabajo.
                    </p>
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Rama a abrir
                    </label>
                    {openBranches.length > 0 ? (
                      <select
                        value={openBranch}
                        onChange={(e) => setOpenBranch(e.target.value)}
                        disabled={isLoadingBranches}
                        className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                      >
                        {openBranches.map((b) => (
                          <option key={b.name} value={b.name}>
                            {b.name}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input
                        type="text"
                        value={openBranch}
                        onChange={(e) => setOpenBranch(e.target.value)}
                        placeholder="main"
                        className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                      />
                    )}
                  </div>
                  <button
                    type="button"
                    disabled={isImportingRepo || !openRepoObj}
                    onClick={() => void handleOpenSelectedRepo()}
                    className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-950 font-semibold hover:opacity-90 disabled:opacity-50 transition-opacity"
                  >
                    <FolderGit2 className="w-4 h-4" aria-hidden="true" />
                    {isImportingRepo ? 'Descargando archivos...' : 'Abrir en el editor'}
                  </button>
                </div>
              </div>
            )}
          </div>
        ) : (
          <form onSubmit={(e) => void handleOpenByUrlSubmit(e)} className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
            <div className="sm:col-span-6">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                URL de GitHub o usuario/repositorio
              </label>
              <input
                type="text"
                value={repoUrlInput}
                onChange={(e) => setRepoUrlInput(e.target.value)}
                placeholder="https://github.com/usuario/mi-repo o usuario/mi-repo"
                className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
              />
            </div>
            <div className="sm:col-span-3">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Rama (opcional)
              </label>
              <input
                type="text"
                value={repoUrlBranchInput}
                onChange={(e) => setRepoUrlBranchInput(e.target.value)}
                placeholder="Rama por defecto"
                className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
              />
            </div>
            <div className="sm:col-span-3">
              <button
                type="submit"
                disabled={isImportingRepo}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50 transition-colors whitespace-nowrap"
              >
                <FolderGit2 className="w-4 h-4" aria-hidden="true" />
                {isImportingRepo ? 'Abriendo...' : 'Abrir repositorio'}
              </button>
            </div>
          </form>
        )}

        {importError && (
          <div className="p-3 rounded-md border border-rose-200 dark:border-rose-900/60 bg-rose-50/70 dark:bg-rose-950/30 text-xs text-rose-800 dark:text-rose-200">
            {importError}
          </div>
        )}

        {importNotice && (
          <div className="p-3 rounded-md border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/30 text-xs text-emerald-800 dark:text-emerald-200">
            {importNotice}
          </div>
        )}
      </section>

      {/* Section 3: Push Project / Changes + Workflows to GitHub & Actions Runs */}
      {authStatus?.connected && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <form
            onSubmit={handlePushToGitHub}
            className="lg:col-span-7 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 p-5 space-y-4"
          >
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <UploadCloud className="w-4 h-4 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
              {linkedRepo ? 'Subir cambios editados a GitHub' : 'Subir proyecto y workflows a GitHub'}
            </h2>

            <div className="flex items-center gap-2 p-1 bg-slate-100 dark:bg-slate-900 rounded-lg">
              <button
                type="button"
                onClick={() => setPushMode('existing')}
                className={`flex-1 px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                  pushMode === 'existing'
                    ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                Repositorio existente ({repos.length})
              </button>
              <button
                type="button"
                onClick={() => setPushMode('create')}
                className={`flex-1 px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                  pushMode === 'create'
                    ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                Crear nuevo repositorio
              </button>
            </div>

            {pushMode === 'create' ? (
              <div className="space-y-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Nombre del nuevo repositorio
                  </label>
                  <input
                    type="text"
                    required
                    value={newRepoName}
                    onChange={(e) => setNewRepoName(e.target.value)}
                    placeholder="mi-app-android"
                    className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Descripción
                  </label>
                  <input
                    type="text"
                    value={newRepoDescription}
                    onChange={(e) => setNewRepoDescription(e.target.value)}
                    className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                  />
                </div>
                <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={newRepoPrivate}
                    onChange={(e) => setNewRepoPrivate(e.target.checked)}
                    className="rounded border-slate-300 dark:border-slate-700 text-emerald-600"
                  />
                  Repositorio privado
                </label>
              </div>
            ) : (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Repositorio destino
                  </label>
                  <button
                    type="button"
                    onClick={() => void fetchRepos()}
                    className="inline-flex items-center gap-1 text-[11px] text-slate-500 hover:text-slate-900 dark:hover:text-slate-200"
                  >
                    <RefreshCw className={`w-3 h-3 ${isLoadingRepos ? 'animate-spin' : ''}`} aria-hidden="true" />
                    Actualizar lista
                  </button>
                </div>
                <select
                  value={selectedRepoFullName}
                  onChange={(e) => {
                    const nextFull = e.target.value;
                    setSelectedRepoFullName(nextFull);
                    const found = repos.find((r) => r.fullName === nextFull);
                    if (found) {
                      setBranch(found.defaultBranch || 'main');
                      void fetchWorkflowRuns(found.owner, found.name);
                    }
                  }}
                  className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                >
                  {repos.length === 0 && !linkedRepo && (
                    <option value="">Sin repositorios disponibles</option>
                  )}
                  {linkedRepo && !repos.some((r) => r.fullName === linkedRepo.fullName) && (
                    <option value={linkedRepo.fullName}>
                      {linkedRepo.fullName} (abierto actualmente)
                    </option>
                  )}
                  {repos.map((r) => (
                    <option key={r.id} value={r.fullName}>
                      {r.fullName} {r.private ? '(privado)' : '(público)'}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Rama destino (puedes crear una nueva)
                </label>
                <input
                  type="text"
                  value={branch}
                  onChange={(e) => setBranch(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Mensaje del commit
                </label>
                <input
                  type="text"
                  value={commitMessage}
                  onChange={(e) => setCommitMessage(e.target.value)}
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                />
              </div>
            </div>

            <div className="text-xs text-slate-600 dark:text-slate-400 flex items-center gap-1.5">
              <GitCommitHorizontal className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" aria-hidden="true" />
              <span>
                {isPushingSameLinkedBranch && repoChanges
                  ? repoChanges.total > 0
                    ? `Se subirán ${repoChanges.addedPaths.length + repoChanges.modifiedPaths.length} archivos cambiados y ${repoChanges.deletedPaths.length} eliminaciones sin alterar archivos binarios.`
                    : 'No hay cambios locales pendientes en esta rama. Edita archivos o escribe un nombre de rama nuevo.'
                  : hasGradleFiles && autoWorkflows
                  ? `Se subirán ${files.length} archivos incluyendo ${expectedWorkflowPath} y Gradle Wrapper.`
                  : `Se subirán ${files.length} archivos del espacio de trabajo actual.`}
              </span>
            </div>

            <button
              type="submit"
              disabled={isPushing}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold rounded-lg bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50 transition-colors"
            >
              <UploadCloud className="w-4 h-4" aria-hidden="true" />
              {isPushing
                ? 'Subiendo cambios a GitHub...'
                : isPushingSameLinkedBranch
                ? 'Subir cambios a GitHub'
                : 'Subir proyecto a GitHub'}
            </button>

            {pushError && (
              <div className="p-3 rounded-md border border-rose-200 dark:border-rose-900/60 bg-rose-50/70 dark:bg-rose-950/30 text-xs text-rose-800 dark:text-rose-200">
                {pushError}
              </div>
            )}

            {pushResult && (
              <div className="p-4 rounded-md border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/30 text-xs text-emerald-900 dark:text-emerald-200 space-y-2">
                <div className="font-semibold flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                  Sincronizado en {pushResult.repoFullName} ({pushResult.branch}) · {pushResult.pushedCount} subidos
                  {pushResult.deletedCount > 0 ? ` · ${pushResult.deletedCount} eliminados` : ''}
                </div>
                {pushResult.pushedWorkflows.length > 0 && (
                  <div className="font-mono text-[11px]">
                    Workflows actualizados: {pushResult.pushedWorkflows.join(', ')}
                  </div>
                )}
                <div className="flex flex-wrap gap-3 pt-1">
                  {isSafeGitHubUrl(pushResult.commitUrl) && (
                    <a
                      href={pushResult.commitUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 font-medium underline hover:no-underline"
                    >
                      Ver commit
                      <ExternalLink className="w-3 h-3" aria-hidden="true" />
                    </a>
                  )}
                  {isSafeGitHubUrl(pushResult.actionsUrl) && (
                    <a
                      href={pushResult.actionsUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 font-medium underline hover:no-underline"
                    >
                      Abrir GitHub Actions
                      <ExternalLink className="w-3 h-3" aria-hidden="true" />
                    </a>
                  )}
                </div>
              </div>
            )}
          </form>

          {/* Workflow Runs Panel */}
          <div className="lg:col-span-5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <Play className="w-4 h-4 text-sky-600 dark:text-sky-400" aria-hidden="true" />
                Ejecuciones de GitHub Actions
              </h2>
              {selectedRepoObj && (
                <button
                  type="button"
                  disabled={isLoadingRuns}
                  onClick={() =>
                    void fetchWorkflowRuns(selectedRepoObj.owner, selectedRepoObj.name)
                  }
                  className="inline-flex items-center gap-1 text-xs text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isLoadingRuns ? 'animate-spin' : ''}`} aria-hidden="true" />
                  Actualizar
                </button>
              )}
            </div>

            {runsError && (
              <div className="p-3 rounded-md border border-rose-200 dark:border-rose-900/60 bg-rose-50/70 dark:bg-rose-950/30 text-xs text-rose-800 dark:text-rose-200">
                {runsError}
              </div>
            )}

            {workflowRuns.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400 leading-5">
                {selectedRepoObj || pushResult
                  ? 'No hay ejecuciones recientes para mostrar todavía. Tras hacer push, el workflow comenzará en unos segundos.'
                  : 'Selecciona un repositorio existente o sube un proyecto para ver las ejecuciones de CI/CD.'}
              </p>
            ) : (
              <ul className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-md overflow-hidden">
                {workflowRuns.map((run) => {
                  const isSuccess = run.conclusion === 'success';
                  const isFailure = run.conclusion === 'failure';
                  return (
                    <li key={run.id} className="p-3 flex items-center justify-between gap-3 text-xs">
                      <div className="min-w-0">
                        <div className="font-medium text-slate-900 dark:text-slate-100 truncate flex items-center gap-1.5">
                          {isSuccess ? (
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" aria-hidden="true" />
                          ) : isFailure ? (
                            <XCircle className="w-3.5 h-3.5 text-rose-600 shrink-0" aria-hidden="true" />
                          ) : (
                            <RefreshCw className="w-3.5 h-3.5 text-amber-500 animate-spin shrink-0" aria-hidden="true" />
                          )}
                          <span className="truncate">{run.name}</span>
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono mt-0.5">
                          {run.headBranch} · {run.status}
                          {run.conclusion ? ` (${run.conclusion})` : ''}
                        </div>
                      </div>
                      {isSafeGitHubUrl(run.htmlUrl) && (
                        <a
                          href={run.htmlUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                        >
                          Ver
                          <ExternalLink className="w-3 h-3" aria-hidden="true" />
                        </a>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      )}

      {/* Section 4: Automatic Workflows Management */}
      <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
              Archivos de workflow automáticos (.github/workflows/)
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-400 max-w-2xl leading-5">
              {isAndroid
                ? `Proyecto Android detectado: se añade ${ANDROID_WORKFLOW_PATH} con JDK 17 + Android SDK para compilar APK Debug real.`
                : `Proyecto Gradle JVM detectado: se añade ${JVM_WORKFLOW_PATH} para compilar, probar y empaquetar artefactos automáticamente.`}
            </p>
          </div>

          <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-800 dark:text-slate-200 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={autoWorkflows}
              onChange={(e) => onToggleAutoWorkflows(e.target.checked)}
              className="rounded border-slate-300 dark:border-slate-700 text-emerald-600 focus:ring-emerald-600"
            />
            Añadir workflows automáticamente
          </label>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div className="flex flex-wrap items-center gap-2">
            {workflowPaths.length > 0 ? (
              workflowPaths.map((wfPath) => (
                <button
                  key={wfPath}
                  type="button"
                  onClick={() => onOpenFileInEditor(wfPath)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-emerald-600/30 bg-emerald-50/70 dark:bg-emerald-950/30 text-xs font-mono text-emerald-800 dark:text-emerald-300 hover:bg-emerald-100/80 dark:hover:bg-emerald-950/60 transition-colors"
                >
                  <FileCode2 className="w-3.5 h-3.5" aria-hidden="true" />
                  {wfPath}
                </button>
              ))
            ) : (
              <span className="text-xs text-slate-500 dark:text-slate-400">
                No hay archivos en <span className="font-mono">.github/workflows/</span> todavía.
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                onEnsureWorkflowNow(true);
                onOpenFileInEditor(expectedWorkflowPath);
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              <Plus className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
              {workflowPaths.includes(expectedWorkflowPath)
                ? 'Regenerar y abrir workflow'
                : 'Añadir archivo de workflow ahora'}
            </button>
          </div>
        </div>
      </section>
    </div>
  );
};
